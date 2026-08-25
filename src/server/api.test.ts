import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from './api.js';
import type { Graph, Insights, QueryDetail } from '../types.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const server = createServer({ logsDir: join(root, 'fixtures', 'demo'), webDir: join(root, 'dist', 'web') });
await new Promise<void>((r) => server.listen(0, r));
const base = `http://localhost:${(server.address() as AddressInfo).port}`;
after(() => server.close());

test('GET /api/graph returns totals', async () => {
  const res = await fetch(`${base}/api/graph?range=all`);
  assert.equal(res.status, 200);
  const g = (await res.json()) as Graph;
  assert.ok(g.meta.totalCost > 0);
  assert.equal(g.projects.length, 2);
});

test('GET /api/insights returns cards', async () => {
  const res = await fetch(`${base}/api/insights?range=all`);
  const ins = (await res.json()) as Insights;
  assert.ok(ins.cards.length >= 4);
});

test('GET /api/query/:id returns full prompt', async () => {
  const g = (await (await fetch(`${base}/api/graph?range=all`)).json()) as Graph;
  const id = g.projects[0].sessions[0].queries[0].id;
  const q = (await (await fetch(`${base}/api/query/${id}`)).json()) as QueryDetail;
  assert.ok(typeof q.prompt === 'string' && q.prompt.length > 0);
});

test('path traversal blocked', async () => {
  const res = await fetch(`${base}/..%2f..%2fpackage.json`);
  assert.equal(res.status, 404);
});
