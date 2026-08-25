#!/usr/bin/env node
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stat } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { createServer } from './server/api.js';
import { discoverProjects, scanSession } from './server/scanner.js';
import { buildGraph } from './server/aggregate.js';
import type { ScannedProject, ScannedSession } from './types.js';

// dist/cli.js sits one level below the package root, the same depth the old
// bin/ entry did, so every path below is unchanged by the move to TypeScript.
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(name);
const opt = (name: string, dflt: string) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};

if (flag('--help') || flag('-h')) {
  console.log(`
  ✦ Costellia — see what every AI query costs you. 100% local.

  Usage: npx costellia [options]

  --port <n>      port (default 4177, auto-increments if busy)
  --dir <path>    logs directory (default ~/.claude/projects)
  --range <r>     7d | 30d | 90d | all (default 30d)
  --demo          use the bundled demo dataset
  --no-open       don't open the browser
`);
  process.exit(0);
}

const demo = flag('--demo');
const logsDir = demo ? join(root, 'fixtures', 'demo') : opt('--dir', join(homedir(), '.claude', 'projects'));
const range = opt('--range', demo ? 'all' : '30d'); // demo timestamps are static → default to all
let port = Number(opt('--port', '4177'));

if (!(await stat(logsDir).catch(() => null))?.isDirectory()) {
  console.error(`\n  No logs found at ${logsDir}`);
  console.error('  Point at your Claude Code logs with --dir <path>, or try --demo.\n');
  process.exit(1);
}

// startup scan for the summary line
const projects: ScannedProject[] = [];
for (const p of await discoverProjects(logsDir)) {
  const sessions: ScannedSession[] = [];
  for (const f of p.files) sessions.push(await scanSession(f));
  projects.push({ slug: p.slug, sessions });
}
const g = buildGraph(projects, { range });

const server = createServer({ logsDir, webDir: join(root, 'dist', 'web') });
await new Promise<void>((resolve, reject) => {
  const tryListen = () => {
    server.once('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'EADDRINUSE' && port < 4277) { port++; tryListen(); } else reject(err);
    });
    // Loopback only. The graph exposes prompts, project names and spend; binding the
    // Node default (all interfaces) would put them on every network the laptop joins.
    server.listen(port, '127.0.0.1', () => { server.removeAllListeners('error'); resolve(); });
  };
  tryListen();
});

const url = `http://localhost:${port}${range !== '30d' ? `/?range=${range}` : ''}`;
console.log(`
  ✦ Costellia
  Scanned ${g.meta.projectCount} projects · ${g.meta.sessionCount} sessions · ${g.meta.queryCount.toLocaleString()} queries
  Total spend (${range}): $${g.meta.totalCost.toFixed(2)}
  → ${url}
`);

if (!flag('--no-open')) {
  const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'start' : 'xdg-open';
  spawn(cmd, [url], { stdio: 'ignore', shell: process.platform === 'win32', detached: true }).on('error', () => {}).unref();
}
