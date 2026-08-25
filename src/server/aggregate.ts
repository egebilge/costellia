import { costOf, rateOf, repriceTokens, priceTable, TIERS, PRICES_AS_OF } from './model-costs.js';
import type {
  Graph,
  GraphProject,
  GraphQuery,
  GraphSession,
  InsightCard,
  Insights,
  Query,
  Range,
  ScannedProject,
  ToolRollup,
} from '../types.js';

const RANGES: Record<string, number> = { '7d': 7, '30d': 30, '90d': 90 };

// Heuristic slug prettifier — drops -Users-<name>- and common container dirs.
export function projectName(slug: string): string {
  const HARD = new Set(['Developer', 'code', 'dev', 'workspace', 'repos', 'Documents', 'Desktop', 'src']);
  const SOFT = new Set(['my', 'projects']); // dropped only when a real name still follows
  let parts = slug.split('-').filter(Boolean);
  const original = [...parts];
  if (parts[0] === 'Users') parts = parts.slice(2);
  while (parts.length && ((parts.length > 1 && HARD.has(parts[0])) || (parts.length > 2 && SOFT.has(parts[0]))))
    parts = parts.slice(1);
  return parts.join('-') || original[original.length - 1] || slug;
}

interface QueryCost {
  cost: number | null;
  subagentCost: number;
  unknown: Set<string>;
}

function costQuery(q: Query): QueryCost {
  let cost = 0;
  let subagentCost = 0;
  let known = false;
  const unknown = new Set<string>();
  for (const ev of q.usageEvents) {
    const c = costOf(ev.usage, ev.model);
    if (c === null) {
      if (ev.model) unknown.add(ev.model);
      continue;
    }
    known = true;
    cost += c;
    if (ev.sidechain) subagentCost += c;
  }
  return { cost: known ? cost : null, subagentCost, unknown };
}

function inRange(ts: string | null, range: string, now: number): boolean {
  if (range === 'all' || !RANGES[range]) return true;
  if (!ts) return false;
  return now - Date.parse(ts) <= RANGES[range] * 86400000;
}

export interface BuildGraphOptions {
  range?: Range | string;
  project?: string | null;
  now?: Date;
}

export function buildGraph(
  scannedProjects: ScannedProject[],
  { range = '30d', project = null, now = new Date() }: BuildGraphOptions = {}
): Graph {
  const nowMs = +now;
  const unknownModels = new Set<string>();
  let skipped = 0;
  const projects: GraphProject[] = [];

  const toolRollup = new Map<string, ToolRollup>();

  for (const p of scannedProjects) {
    const sessions: GraphSession[] = [];
    for (const s of p.sessions) {
      skipped += s.skipped;
      const queries: GraphQuery[] = [];
      for (const q of s.queries) {
        if (!inRange(q.ts, range, nowMs)) continue;
        const { cost, subagentCost, unknown } = costQuery(q);
        // `<synthetic>` is Claude Code's placeholder for turns no model produced. It has
        // no price because it is not a model, so listing it as one would read as a gap
        // in the price table rather than what it is.
        unknown.forEach((m) => {
          if (!m.startsWith('<')) unknownModels.add(m);
        });
        // Tool results never show up in the prompt, but every character of them becomes
        // context. Priced at base input rates, so the number is a floor, not a guess.
        const rate = rateOf(q.model);
        for (const [name, t] of Object.entries(q.tools || {})) {
          const row = toolRollup.get(name) || { name, calls: 0, chars: 0, images: 0, cost: 0 };
          row.calls += t.calls;
          row.chars += t.chars;
          row.images += t.images || 0;
          if (rate) row.cost += ((t.chars / 4) * rate.input) / 1e6;
          toolRollup.set(name, row);
        }
        queries.push({
          id: q.id,
          sessionId: s.sessionId,
          promptPreview: q.prompt.slice(0, 120),
          ts: q.ts,
          model: q.model,
          tokens: q.tokens,
          subagentTokens: q.subagentTokens,
          cost,
          subagentCost,
        });
      }
      if (!queries.length) continue;
      sessions.push({
        id: s.sessionId,
        startedAt: s.startedAt,
        cost: queries.reduce((a, q) => a + (q.cost || 0), 0),
        queries,
      });
    }
    if (!sessions.length) continue;
    projects.push({
      id: p.slug,
      name: projectName(p.slug),
      cost: sessions.reduce((a, s) => a + s.cost, 0),
      sessions,
    });
  }

  // The picker needs every project in range even while one is selected, so filtering
  // happens here rather than skipping projects during aggregation.
  const allProjects = projects.map(({ id, name, cost }) => ({ id, name, cost }));
  const visible = project ? projects.filter((p) => p.id === project) : projects;

  const allQueries = visible.flatMap((p) => p.sessions).flatMap((s) => s.queries);
  return {
    meta: {
      totalCost: visible.reduce((a, p) => a + p.cost, 0),
      queryCount: allQueries.length,
      sessionCount: visible.reduce((a, p) => a + p.sessions.length, 0),
      projectCount: visible.length,
      allProjects,
      prices: priceTable(),
      tools: [...toolRollup.values()].sort((a, b) => b.cost - a.cost),
      skipped,
      unknownModels: [...unknownModels],
      pricesAsOf: PRICES_AS_OF,
      range,
    },
    projects: visible,
  };
}

const TOP_TIER = ['claude-opus', 'claude-fable', 'claude-mythos'];

export function computeInsights(graph: Graph, { now = new Date() }: { now?: Date } = {}): Insights {
  const cards: InsightCard[] = [];
  const queries = graph.projects.flatMap((p) =>
    p.sessions.flatMap((s) => s.queries.map((q) => ({ ...q, sessionId: s.id, project: p.name })))
  );
  if (!queries.length) return { cards };

  const sum = (fn: (q: (typeof queries)[number]) => number) => queries.reduce((a, q) => a + fn(q), 0);

  // 1. cache health
  const read = sum((q) => q.tokens.cacheRead);
  const write = sum((q) => q.tokens.cacheWrite);
  if (read + write > 0) {
    const ratio = read / (read + write);
    cards.push({
      kind: 'cache-health',
      title: 'Cache health',
      ratio,
      headline: `${Math.round(ratio * 100)}% cache hits`,
      body: ratio < 0.6
        ? 'Low cache reuse — fresh sessions re-upload context. Keep sessions going instead of restarting.'
        : 'Cache is working well: most context is re-read at a tenth of the price.',
    });
  }

  // 2. top 5 expensive queries
  const priced = queries.filter((q): q is typeof q & { cost: number } => q.cost !== null);
  const top = [...priced].sort((a, b) => b.cost - a.cost).slice(0, 5);
  cards.push({
    kind: 'top-queries',
    title: 'Most expensive queries',
    items: top.map((q) => ({ id: q.id, promptPreview: q.promptPreview, cost: q.cost, project: q.project })),
  });

  // 3. model mix + cheap-model candidates
  const byModel = new Map<string, number>();
  for (const q of queries) {
    const key = q.model || '(unknown)';
    byModel.set(key, (byModel.get(key) || 0) + (q.cost || 0));
  }
  const totalTokens = (q: (typeof queries)[number]) => q.tokens.in + q.tokens.out;
  const candidates = priced.filter(
    (q) => totalTokens(q) < 2000 && TOP_TIER.some((t) => (q.model || '').startsWith(t))
  );
  cards.push({
    kind: 'model-mix',
    title: 'Model mix',
    items: [...byModel.entries()].map(([model, cost]) => ({ model, cost })).sort((a, b) => b.cost - a.cost),
    candidates: {
      count: candidates.length,
      cost: candidates.reduce((a, q) => a + q.cost, 0),
      body: candidates.length
        ? `${candidates.length} small queries ran on a top-tier model — candidates for a lighter model.`
        : 'No obvious downgrade candidates: small queries already run on lighter models.',
    },
  });

  // 4. expensive sessions (cost/query > 3x median)
  const sessions = graph.projects.flatMap((p) => p.sessions.map((s) => ({ ...s, project: p.name })));
  const perQuery = sessions.map((s) => s.cost / s.queries.length).sort((a, b) => a - b);
  const median = perQuery[Math.floor(perQuery.length / 2)] || 0;
  const heavy = sessions.filter((s) => median > 0 && s.cost / s.queries.length > 3 * median);
  if (heavy.length) {
    cards.push({
      kind: 'expensive-sessions',
      title: 'Heavy sessions',
      items: heavy.map((s) => ({ id: s.id, project: s.project, cost: s.cost, queries: s.queries.length })),
      body: 'Long sessions accumulate context. A fresh session with a short summary can be cheaper.',
    });
  }

  // 5. subagent share
  const subCost = sum((q) => q.subagentCost);
  const total = graph.meta.totalCost;
  if (subCost > 0) {
    cards.push({
      kind: 'subagent-share',
      title: 'Subagent share',
      cost: subCost,
      share: total ? subCost / total : 0,
      body: `${Math.round((subCost / total) * 100)}% of spend went to subagents.`,
    });
  }

  // 6. same tokens, other models
  if (priced.length) {
    const actual = priced.reduce((a, q) => a + q.cost, 0);
    const options = TIERS.map((t) => ({
      ...t,
      cost: priced.reduce((a, q) => a + (repriceTokens(q.tokens, t.id) || 0), 0),
    }));
    cards.push({
      kind: 'what-if',
      title: 'Same tokens, other models',
      actual,
      options,
      body: 'Token counts held fixed at each model’s rates. A different model would write a different amount, so read this as a direction, not a quote.',
    });
  }

  // 7. what the tools dragged in
  const tools = (graph.meta.tools || []).filter((t) => t.chars > 0 || t.images > 0);
  if (tools.length) {
    const totalChars = tools.reduce((a, t) => a + t.chars, 0);
    cards.push({
      kind: 'tool-weight',
      title: 'What tools dragged in',
      items: tools.slice(0, 6),
      body: `Tool results carried ${Math.round(totalChars / 4 / 1000)}k tokens of context. Priced at base input rates, so this is a floor — most of it is re-read on every later turn.`,
    });
  }

  // 8. commits per dollar
  const commitProjects = graph.projects.filter(
    (p): p is GraphProject & { commits: NonNullable<GraphProject['commits']> } => Array.isArray(p.commits)
  );
  if (commitProjects.length) {
    const totalCommits = commitProjects.reduce((a, p) => a + p.commits.length, 0);
    const cost = commitProjects.reduce((a, p) => a + p.cost, 0);
    cards.push({
      kind: 'commits',
      title: 'Spend per commit',
      commits: totalCommits,
      cost,
      perCommit: totalCommits ? cost / totalCommits : null,
      items: commitProjects
        .map((p) => ({ project: p.name, commits: p.commits.length, cost: p.cost }))
        .sort((a, b) => b.cost - a.cost)
        .slice(0, 6),
      body: totalCommits
        ? 'Commits in the same window as the spend. Correlation, not attribution — thinking that never lands still costs.'
        : 'No commits in this window.',
    });
  }

  // 9. weekly trend
  const nowMs = +now;
  const week = 7 * 86400000;
  const cost = (from: number, to: number) =>
    queries.filter((q) => q.ts && nowMs - Date.parse(q.ts) >= from && nowMs - Date.parse(q.ts) < to)
      .reduce((a, q) => a + (q.cost || 0), 0);
  const thisWeek = cost(0, week);
  const lastWeek = cost(week, 2 * week);
  cards.push({ kind: 'trend', title: 'This week vs last', thisWeek, lastWeek });

  // 10. per-project shape of the last two weeks
  const DAYS = 14;
  const dayIndex = (ts: string) => Math.floor((nowMs - Date.parse(ts)) / 86400000);
  const series = graph.projects.map((p) => {
    const days = new Array<number>(DAYS).fill(0);
    for (const s of p.sessions)
      for (const q of s.queries) {
        if (!q.ts || q.cost === null) continue;
        const d = dayIndex(q.ts);
        if (d >= 0 && d < DAYS) days[DAYS - 1 - d] += q.cost;
      }
    return { id: p.id, project: p.name, cost: p.cost, days };
  });
  const active = series.filter((s) => s.days.some((d) => d > 0)).sort((a, b) => b.cost - a.cost).slice(0, 8);
  if (active.length) cards.push({ kind: 'project-trend', title: 'Last 14 days by project', items: active });

  return { cards };
}
