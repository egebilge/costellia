import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildGraph, computeInsights, projectName } from './aggregate.js';
import { discoverProjects, scanSession } from './scanner.js';
import type { InsightCard, Insights, ScannedProject, ScannedSession } from '../types.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const demoDir = join(root, 'fixtures', 'demo');

async function scanned(): Promise<ScannedProject[]> {
  const projects: ScannedProject[] = [];
  for (const p of await discoverProjects(demoDir)) {
    const sessions: ScannedSession[] = [];
    for (const f of p.files) sessions.push(await scanSession(f));
    projects.push({ slug: p.slug, sessions });
  }
  return projects;
}

/// Narrows the card union by kind, so each assertion below reads the fields that
/// card actually has instead of casting.
function cardOf<K extends InsightCard['kind']>(ins: Insights, kind: K) {
  const c = ins.cards.find((x): x is Extract<InsightCard, { kind: K }> => x.kind === kind);
  assert.ok(c, `expected a ${kind} card`);
  return c;
}

test('buildGraph totals and shape', async () => {
  const g = buildGraph(await scanned(), { range: 'all' });
  assert.equal(g.projects.length, 2);
  assert.ok(g.meta.totalCost > 0);
  assert.equal(g.meta.queryCount, 9);
  assert.ok(g.meta.skipped >= 1);
  assert.ok(g.meta.unknownModels.includes('experimental-model-x'));
  const q = g.projects.flatMap((p) => p.sessions).flatMap((s) => s.queries)[0];
  assert.ok('promptPreview' in q && 'cost' in q && 'subagentCost' in q && 'tokens' in q);
  // project cost = sum of its queries
  for (const p of g.projects) {
    const sum = p.sessions.flatMap((s) => s.queries).reduce((a, q2) => a + (q2.cost || 0), 0);
    assert.ok(Math.abs(p.cost - sum) < 1e-9);
  }
});

test('range filter drops out-of-range queries', async () => {
  const g = buildGraph(await scanned(), { range: '7d', now: new Date('2026-08-16T00:00:00Z') });
  const prompts = g.projects.flatMap((p) => p.sessions).flatMap((s) => s.queries).map((q) => q.promptPreview);
  assert.ok(prompts.some((t) => t.includes('flaky sync')));
  assert.ok(!prompts.some((t) => t.includes('onboarding')));
});

test('unknown-model-only query has null cost', async () => {
  const g = buildGraph(await scanned(), { range: 'all' });
  const q = g.projects.flatMap((p) => p.sessions).flatMap((s) => s.queries).find((x) => x.promptPreview.includes('regression test'));
  assert.equal(q?.cost, null);
});

test('insights: top5 sorted, cache ratio, cheap candidates, subagent share', async () => {
  const g = buildGraph(await scanned(), { range: 'all' });
  const ins = computeInsights(g);
  const top = cardOf(ins, 'top-queries');
  assert.ok(top.items.length >= 5 || top.items.length === g.meta.queryCount);
  for (let i = 1; i < top.items.length; i++) assert.ok(top.items[i - 1].cost >= top.items[i].cost);
  const cache = cardOf(ins, 'cache-health');
  assert.ok(cache.ratio > 0 && cache.ratio < 1);
  const mix = cardOf(ins, 'model-mix');
  assert.ok(mix.items.length >= 3);
  const sub = cardOf(ins, 'subagent-share');
  assert.ok(sub.cost > 0);
});

test('projectName strips slug prefix', () => {
  assert.equal(projectName('-Users-demo-projects-aurora-app'), 'aurora-app');
  assert.equal(projectName('-Users-egebilge-Developer-my-projects'), 'my-projects');
  assert.equal(projectName('-Users-egebilge-Developer-my-projects-working-permits-app'), 'working-permits-app');
  assert.equal(projectName('-Users-egebilge'), 'egebilge');
});
