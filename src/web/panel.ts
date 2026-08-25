import { money, tokens } from './format.js';
import { escapeHtml, type SkyNode } from './graph.js';
import { repriceTokens, commitsAfter } from './reprice.js';
import type { Commit, GraphSession, PriceTier, QueryDetail, TokenTotals } from '../types.js';

/// The bar shows where the tokens went, so it lists the four disjoint buckets only.
/// `cacheWrite1h` is a slice of `cacheWrite`, not a fifth bucket — drawing it would
/// double-count those tokens.
type SegmentKey = 'in' | 'out' | 'cacheWrite' | 'cacheRead';

/// Cost share per token, relative to the input rate. Output is exactly 5x input on every
/// tier currently on the price table, and cache reads are 0.1x by definition, so only the
/// cache-write row varies — it depends on the TTL split of the query being shown and is
/// filled in per query by `cacheWriteWeight`.
const SEGMENTS: Array<[SegmentKey, string, string, number | null]> = [
  ['in', 'Input', 'var(--bar-in)', 1],
  ['out', 'Output', 'var(--bar-out)', 5],
  ['cacheWrite', 'Cache write', 'var(--bar-cw)', null],
  ['cacheRead', 'Cache read', 'var(--bar-cr)', 0.1],
];

/// 1.25x for a 5-minute write, 2x for a 1-hour one — so a query's blended weight is
/// wherever its own split falls between them. A fixed guess in the middle mis-ranks the
/// bar on the sessions that lean hardest on 1-hour caching, which are the expensive ones.
function cacheWriteWeight(tokens: TokenTotals): number {
  const total = tokens.cacheWrite || 0;
  if (total <= 0) return 1.25;
  const w1h = Math.min(tokens.cacheWrite1h || 0, total);
  return ((total - w1h) * 1.25 + w1h * 2) / total;
}

/// Everything the panel needs that lives outside the one query it is showing.
export interface PanelContext {
  pro?: boolean;
  prices?: PriceTier[];
  commits?: Commit[];
  session?: GraphSession;
  onJump?: (id: string) => void;
  onUnlock?: () => void;
}

export function showPanel(
  el: HTMLElement,
  node: SkyNode,
  full: QueryDetail,
  ctx: PanelContext = {}
): void {
  const t = full.tokens;
  const weighted = SEGMENTS.map(([key, label, color, w]) => {
    const weight = w ?? cacheWriteWeight(t);
    return { key, label, color, count: t[key] || 0, w: (t[key] || 0) * weight };
  });
  const totalW = weighted.reduce((a, s) => a + s.w, 0) || 1;
  const biggest = [...weighted].sort((a, b) => b.w - a.w)[0];
  const whyText = {
    in: 'most of this was fresh input tokens — new context sent to the model.',
    out: 'most of this was output tokens — the model wrote a lot.',
    cacheWrite: 'most of this was cache writes — long context uploaded and stored. Keeping the session going makes later turns cheaper.',
    cacheRead: 'most of this was cache reads — cheap re-use of stored context. This query was efficient.',
  }[biggest.key];

  const bar = weighted.filter((s) => s.count > 0)
    .map((s) => `<i style="flex:${s.w / totalW};background:${s.color}" title="${s.label}"></i>`).join('');
  const legend = weighted
    .map((s) => `<div class="row"><span class="dot" style="background:${s.color}"></span>${s.label}<span class="val">${tokens(s.count)}</span></div>`)
    .join('');

  const sub = (node.subagentCost ?? 0) > 0 && node.cost
    ? `<div class="row" style="margin-top:8px;font-size:12.5px"><span class="dot" style="background:var(--text-dim)"></span>Subagents<span class="val">${money(node.subagentCost)} (${Math.round(((node.subagentCost ?? 0) / node.cost) * 100)}%)</span></div>`
    : '';

  el.innerHTML = `
    <button class="btn close" aria-label="Close">✕</button>
    <h2>Query</h2>
    <div class="p-meta">${escapeHtml(full.model || 'unknown model')} · ${full.ts ? new Date(full.ts).toLocaleString() : ''}</div>
    <div class="p-cost">${money(node.cost)}</div>
    <div class="p-why">${node.cost === null ? 'Unknown model — tokens only, no price on file.' : `Why: ${Math.round((biggest.w / totalW) * 100)}% — ${whyText}`}</div>
    <div class="bar">${bar}</div>
    <div class="bar-legend">${legend}${sub}</div>
    ${whatIf(node, full, ctx)}
    ${shipped(full, ctx)}
    ${timeline(node, ctx)}
    <div class="p-prompt">${escapeHtml(full.prompt)}</div>`;
  el.hidden = false;
  requestAnimationFrame(() => el.classList.add('open'));
  (el.querySelector('.close') as HTMLButtonElement).onclick = () => closePanel(el);
  el.querySelectorAll<HTMLElement>('.tl-step').forEach((b) => {
    b.onclick = () => { if (b.dataset.id) ctx.onJump?.(b.dataset.id); };
  });
  el.querySelectorAll<HTMLElement>('[data-unlock]').forEach((b) => { b.onclick = () => ctx.onUnlock?.(); });
}

/// The point of the whole tool: what the same work would have cost elsewhere.
function whatIf(node: SkyNode, full: QueryDetail, ctx: PanelContext): string {
  if (node.cost === null || !full.tokens) return '';
  if (!ctx.pro) return lockedBlock('Same tokens, other models', 'See what this query would cost on Sonnet or Haiku.');
  const prices = ctx.prices || [];
  const rows = prices
    .map((p) => ({ ...p, cost: repriceTokens(full.tokens, p) }))
    .filter((p): p is PriceTier & { cost: number } => p.cost !== null && !(full.model || '').startsWith(p.id));
  if (!rows.length) return '';
  return `<div class="p-block"><h3>Same tokens, other models</h3>${rows.map((r) => {
    const delta = node.cost ? (r.cost - node.cost) / node.cost : 0;
    const cls = delta < 0 ? 'down' : 'up';
    return `<div class="row"><span class="trunc">${escapeHtml(r.label)}</span><span class="val">${money(r.cost)} <em class="${cls}">${delta >= 0 ? '+' : ''}${Math.round(delta * 100)}%</em></span></div>`;
  }).join('')}<p class="p-note">Token counts held fixed. Another model writes a different amount, so read this as a direction.</p></div>`;
}

function shipped(full: QueryDetail, ctx: PanelContext): string {
  if (!ctx.pro) return '';
  const list = commitsAfter(ctx.commits, full.ts);
  if (!list.length) return '';
  return `<div class="p-block"><h3>Shipped within 90 minutes</h3>${list.slice(0, 4).map((c) =>
    `<div class="row"><span class="trunc">${escapeHtml(c.subject)}</span><span class="val mono">${escapeHtml(c.hash)}</span></div>`).join('')}
    ${list.length > 4 ? `<p class="p-note">and ${list.length - 4} more</p>` : ''}</div>`;
}

/// Where this query sits in its session, and what the session had already spent by then.
function timeline(node: SkyNode, ctx: PanelContext): string {
  const qs = ctx.session?.queries;
  if (!qs || qs.length < 2) return '';
  if (!ctx.pro) return lockedBlock('Session timeline', 'See where the money went inside this session.');
  const peak = Math.max(...qs.map((q) => q.cost || 0)) || 1;
  let running = 0;
  const bars = qs.map((q) => {
    running += q.cost || 0;
    const h = Math.max(3, Math.round(Math.sqrt((q.cost || 0) / peak) * 34));
    const on = q.id === node.id;
    return `<button class="tl-step${on ? ' on' : ''}" data-id="${escapeHtml(q.id)}" style="height:${h}px"
      title="${escapeHtml(q.promptPreview.slice(0, 70))} — ${money(q.cost)} (running ${money(running)})"></button>`;
  }).join('');
  const idx = qs.findIndex((q) => q.id === node.id);
  const before = qs.slice(0, idx + 1).reduce((a, q) => a + (q.cost || 0), 0);
  return `<div class="p-block"><h3>Session timeline</h3><div class="tl">${bars}</div>
    <p class="p-note">Query ${idx + 1} of ${qs.length} · ${money(before)} spent by this point · ${money(ctx.session!.cost)} in total</p></div>`;
}

function lockedBlock(title: string, teaser: string): string {
  return `<div class="p-block locked"><h3>${escapeHtml(title)} <span class="pro">PRO</span></h3>
    <p class="p-note">${escapeHtml(teaser)}</p>
    <button class="btn small" data-unlock>Unlock</button></div>`;
}

export function closePanel(el: HTMLElement): void {
  el.classList.remove('open');
}
