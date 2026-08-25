import { createServer as httpServer, type Server } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { join, normalize, extname, sep } from 'node:path';
import { discoverProjects, scanSession } from './scanner.js';
import { buildGraph, computeInsights } from './aggregate.js';
import { resolveProjectPath, commitsSince } from './git.js';
import type { Graph, ScannedProject, ScannedSession } from '../types.js';

const MIME: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
};

// Parsed sessions are cached per file and invalidated by mtime — a full rescan of a
// large log directory takes seconds, and most files never change between requests.
const cache = new Map<string, { mtime: number; session: ScannedSession }>();

async function scanAll(logsDir: string): Promise<ScannedProject[]> {
  const projects: ScannedProject[] = [];
  for (const p of await discoverProjects(logsDir)) {
    const sessions: ScannedSession[] = [];
    for (const f of p.files) {
      const mtime = (await stat(f).catch(() => null))?.mtimeMs ?? 0;
      const hit = cache.get(f);
      if (hit && hit.mtime === mtime) {
        sessions.push(hit.session);
        continue;
      }
      const session = await scanSession(f);
      cache.set(f, { mtime, session });
      sessions.push(session);
    }
    projects.push({ slug: p.slug, sessions });
  }
  return projects;
}

const RANGE_DAYS: Record<string, number> = { '7d': 7, '30d': 30, '90d': 90, all: 3650 };

/// Commits are read from the project's own repo, so spend can be read next to what shipped.
/// Resolved paths are cached: the walk touches the filesystem and the answer never changes.
const pathCache = new Map<string, string | null>();
async function attachCommits(graph: Graph, range: string): Promise<Graph> {
  const since = Date.now() - (RANGE_DAYS[range] || 30) * 86400000;
  await Promise.all(
    graph.projects.map(async (p) => {
      if (!pathCache.has(p.id)) pathCache.set(p.id, await resolveProjectPath(p.id));
      const commits = await commitsSince(pathCache.get(p.id) ?? null, since);
      if (commits) p.commits = commits;
    })
  );
  return graph;
}

export interface ServerOptions {
  logsDir: string;
  webDir: string;
}

export function createServer({ logsDir, webDir }: ServerOptions): Server {
  return httpServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    const send = (code: number, body: unknown, type = 'application/json') => {
      res.writeHead(code, { 'content-type': type });
      res.end(type === 'application/json' ? JSON.stringify(body) : (body as string | Buffer));
    };
    try {
      const opts = {
        range: url.searchParams.get('range') || '30d',
        project: url.searchParams.get('project'),
      };
      // The CLI is free and open; the license gate only has teeth in the Mac app.
      if (url.pathname === '/api/license') return send(200, { pro: true, source: 'cli' });
      if (url.pathname === '/api/graph')
        return send(200, await attachCommits(buildGraph(await scanAll(logsDir), opts), opts.range));
      if (url.pathname === '/api/insights')
        return send(200, computeInsights(await attachCommits(buildGraph(await scanAll(logsDir), opts), opts.range)));
      const qm = url.pathname.match(/^\/api\/query\/(.+)$/);
      if (qm) {
        const id = decodeURIComponent(qm[1]);
        for (const p of await scanAll(logsDir))
          for (const s of p.sessions)
            for (const q of s.queries)
              if (q.id === id)
                return send(200, {
                  id,
                  prompt: q.prompt,
                  ts: q.ts,
                  model: q.model,
                  tokens: q.tokens,
                  subagentTokens: q.subagentTokens,
                });
        return send(404, { error: 'query not found' });
      }
      // static
      const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
      const file = normalize(join(webDir, rel));
      // Compare against the directory *plus* its separator: a bare prefix test also
      // accepts a sibling whose name merely starts with webDir (`/a/web-other`).
      const rootDir = normalize(webDir).replace(new RegExp(`${sep}$`), '');
      if (file !== rootDir && !file.startsWith(rootDir + sep)) return send(404, { error: 'not found' });
      try {
        const body = await readFile(file);
        return send(200, body, MIME[extname(file)] || 'application/octet-stream');
      } catch {
        return send(404, { error: 'not found' });
      }
    } catch (err) {
      return send(500, { error: String(err) });
    }
  });
}
