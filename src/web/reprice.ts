import type { Commit, Graph, Rate, TokenTotals } from '../types.js';

/// Same token counts, another model's published rates. Mirrors the server's
/// `repriceTokens` exactly, including the cache-write TTL split: the 1-hour slice bills
/// at 2x input, the rest at 1.25x. Keep the two in step — they must agree to the cent.
export function repriceTokens(
  tokens: TokenTotals | null | undefined,
  rate: Partial<Rate> | null | undefined
): number | null {
  if (!rate || rate.input === undefined || rate.output === undefined || !tokens) return null;
  const w1h = tokens.cacheWrite1h || 0;
  const w5m = Math.max(0, (tokens.cacheWrite || 0) - w1h);
  return (
    ((tokens.in || 0) * rate.input +
      (tokens.out || 0) * rate.output +
      (tokens.cacheRead || 0) * 0.1 * rate.input +
      w5m * 1.25 * rate.input +
      w1h * 2 * rate.input) /
    1e6
  );
}

/// Commits that landed shortly after a query — close enough in time to be its output.
export function commitsAfter(
  commits: Commit[] | null | undefined,
  ts: string | null | undefined,
  windowMinutes = 90
): Commit[] {
  if (!commits || !ts) return [];
  const start = Date.parse(ts);
  return commits
    .filter((c) => {
      const t = Date.parse(c.ts);
      return t >= start && t - start <= windowMinutes * 60000;
    })
    .sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts));
}

/// One row per query, for people who bill clients or keep their own books.
export function toCSV(graph: Graph): string {
  const head = ['timestamp', 'project', 'session', 'model', 'cost_usd', 'subagent_usd', 'input', 'output', 'cache_read', 'cache_write', 'prompt'];
  const rows = [head.join(',')];
  const esc = (v: unknown) => {
    const s = String(v ?? '');
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  for (const p of graph.projects)
    for (const s of p.sessions)
      for (const q of s.queries)
        rows.push([
          q.ts || '', p.name, s.id, q.model || '', q.cost === null ? '' : q.cost.toFixed(6),
          (q.subagentCost || 0).toFixed(6), q.tokens.in, q.tokens.out, q.tokens.cacheRead, q.tokens.cacheWrite,
          q.promptPreview,
        ].map(esc).join(','));
  return rows.join('\n');
}
