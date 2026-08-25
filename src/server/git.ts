import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { Commit } from '../types.js';

const run = promisify(execFile);

/// Log directory names are the project path with every "/" turned into "-", which is lossy:
/// "my-projects" and "my/projects" produce the same slug. Walking the real filesystem and
/// preferring the longest segment that exists resolves it without guessing.
export async function resolveProjectPath(slug: string): Promise<string | null> {
  const parts = slug.split('-').filter(Boolean);
  let path = '/';
  let i = 0;
  while (i < parts.length) {
    let matched = 0;
    for (let k = parts.length - i; k >= 1 && !matched; k--) {
      const name = parts.slice(i, i + k).join('-');
      // a doubled dash in the slug collapsed a dot directory, so ".claude" is worth a try too
      for (const candidate of [join(path, name), join(path, `.${name}`)]) {
        if ((await stat(candidate).catch(() => null))?.isDirectory()) {
          path = candidate;
          matched = k;
          break;
        }
      }
    }
    if (!matched) return null;
    i += matched;
  }
  return path;
}

/// Commits in the window that touched this directory, newest first. The pathspec matters:
/// a project logged from a subfolder of a bigger repo should not inherit the whole repo's
/// history. Returns null when the directory is not a repo —
/// the caller shows nothing rather than pretending the project has no commits.
export async function commitsSince(
  repoPath: string | null,
  sinceMs: number,
  limit = 800
): Promise<Commit[] | null> {
  if (!repoPath) return null;
  const since = new Date(sinceMs).toISOString();
  try {
    const { stdout } = await run(
      'git',
      ['-C', repoPath, 'log', '--all', '--no-merges', `--since=${since}`, `--max-count=${limit}`,
       '--date=iso-strict', '--pretty=format:%H%x1f%aI%x1f%s', '--', '.'],
      { maxBuffer: 8 << 20, timeout: 5000 }
    );
    return stdout.split('\n').filter(Boolean).map((line) => {
      const [hash, ts, subject] = line.split('\x1f');
      return { hash: hash.slice(0, 8), ts, subject };
    });
  } catch {
    return null; // not a repo, git missing, or the directory moved
  }
}
