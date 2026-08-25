import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanSession, discoverProjects } from './scanner.js';

// Compiled to dist/server/, so two levels up is the package root either way.
const root = fileURLToPath(new URL('../../', import.meta.url));
const fx = (name: string) => join(root, 'fixtures', 'scanner', name);

test('normal session: two queries, tool_result does not split, tokens summed', async () => {
  const s = await scanSession(fx('normal.jsonl'));
  assert.equal(s.queries.length, 2);
  assert.equal(s.skipped, 0);
  const [q1, q2] = s.queries;
  assert.equal(q1.prompt, 'fix the login bug');
  assert.deepEqual(q1.tokens, { in: 150, out: 300, cacheRead: 3000, cacheWrite: 500, cacheWrite1h: 0 });
  assert.equal(q1.model, 'claude-opus-5');
  assert.equal(q2.prompt, 'now add tests');
  assert.equal(q2.model, 'claude-haiku-4-5-20251001');
  assert.equal(q1.usageEvents.length, 2);
});

test('sidechain usage rolls up into the spawning query', async () => {
  const s = await scanSession(fx('sidechain.jsonl'));
  assert.equal(s.queries.length, 1);
  const q = s.queries[0];
  assert.deepEqual(q.subagentTokens, { in: 1000, out: 2000, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0 });
  assert.equal(q.tokens.in, 1100); // main + subagent totals combined
  assert.equal(q.usageEvents.filter((e) => e.sidechain).length, 1);
});

test('corrupt line skipped and counted', async () => {
  const s = await scanSession(fx('corrupt.jsonl'));
  assert.equal(s.skipped, 1);
  assert.equal(s.queries.length, 1);
  assert.equal(s.queries[0].tokens.out, 20);
});

test('usage with no prompt becomes session overhead query', async () => {
  const s = await scanSession(fx('overhead.jsonl'));
  assert.equal(s.queries.length, 1);
  assert.equal(s.queries[0].prompt, '(session overhead)');
});

test('subagent transcripts in <session>/subagents/ roll into the active query', async () => {
  const s = await scanSession(fx('nested.jsonl'));
  assert.equal(s.queries.length, 2);
  const [q1, q2] = s.queries;
  assert.deepEqual(q1.subagentTokens, { in: 500, out: 700, cacheRead: 100, cacheWrite: 200, cacheWrite1h: 0 });
  assert.equal(q1.tokens.in, 600); // main 100 + subagent 500
  assert.equal(q2.subagentTokens.in, 0);
});

test('empty file yields no queries', async () => {
  const s = await scanSession(fx('empty.jsonl'));
  assert.equal(s.queries.length, 0);
});

test('demo dataset scans end to end', async () => {
  const projects = await discoverProjects(join(root, 'fixtures', 'demo'));
  assert.ok(projects.length >= 2);
  let queries = 0;
  for (const p of projects) for (const f of p.files) queries += (await scanSession(f)).queries.length;
  assert.ok(queries > 5, `expected >5 queries, got ${queries}`);
});

test('cache writes keep their TTL split', async () => {
  const s = await scanSession(fx('cache-ttl.jsonl'));
  const q = s.queries[0];
  // 1000 (all 1h) + 400 (300 5m + 100 1h) = 1400 total, 1100 of it at the 1h rate
  assert.equal(q.tokens.cacheWrite, 1400);
  assert.equal(q.tokens.cacheWrite1h, 1100);
});
