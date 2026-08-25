import { money } from './format.js';
import { escapeHtml } from './graph.js';
import type { InsightCard, Insights } from '../types.js';

// Cards that ship in the paid app. The CLI reports pro:true, so nothing is gated there.
const PRO = new Set<InsightCard['kind']>(['what-if', 'tool-weight', 'commits', 'project-trend']);

const TEASER: Partial<Record<InsightCard['kind'], string>> = {
  'what-if': 'Re-price every query on Sonnet, Haiku or Fable and see the gap.',
  'tool-weight': 'See which tools quietly drag the most context into your bill.',
  commits: 'Put spend next to what actually shipped, per project.',
  'project-trend': 'Two weeks of daily spend for every project, side by side.',
};

export interface InsightsOptions {
  onJump: (id: string) => void;
  pro?: boolean;
  onUnlock?: () => void;
}

export function renderInsights(
  el: HTMLElement,
  insights: Insights,
  { onJump, pro = true, onUnlock }: InsightsOptions
): void {
  const cards = insights.cards.map((c) => {
    if (!pro && PRO.has(c.kind)) return locked(c);
    switch (c.kind) {
      case 'cache-health':
        return card(c.title, `<div class="headline">${c.headline}</div><p>${escapeHtml(c.body)}</p>`);
      case 'top-queries':
        return card(c.title, c.items.map((q) =>
          `<div class="row link" data-id="${escapeHtml(q.id)}"><span class="trunc">${escapeHtml(q.promptPreview)}</span><span class="val">${money(q.cost)}</span></div>`
        ).join(''));
      case 'model-mix':
        return card(c.title,
          c.items.map((m) => `<div class="row"><span class="trunc">${escapeHtml(m.model)}</span><span class="val">${money(m.cost)}</span></div>`).join('') +
          `<p>${escapeHtml(c.candidates.body)}${c.candidates.count ? ` (${money(c.candidates.cost)})` : ''}</p>`);
      case 'expensive-sessions':
        return card(c.title, c.items.map((s) =>
          `<div class="row"><span class="trunc">${escapeHtml(s.project)}</span><span class="val">${money(s.cost)} / ${s.queries}q</span></div>`
        ).join('') + `<p>${escapeHtml(c.body)}</p>`);
      case 'subagent-share':
        return card(c.title, `<div class="headline">${money(c.cost)}</div><p>${escapeHtml(c.body)}</p>`);
      case 'what-if': {
        const best = [...c.options].sort((a, b) => a.cost - b.cost)[0];
        const save = c.actual - best.cost;
        return card(c.title,
          `<div class="headline">${money(c.actual)} <span class="sub">actual</span></div>` +
          c.options.map((o) => {
            const d = c.actual ? (o.cost - c.actual) / c.actual : 0;
            return `<div class="row"><span class="trunc">${escapeHtml(o.label)}</span><span class="val">${money(o.cost)} <em class="${d < 0 ? 'down' : 'up'}">${d >= 0 ? '+' : ''}${Math.round(d * 100)}%</em></span></div>`;
          }).join('') +
          (save > 0 ? `<p>All of it on ${escapeHtml(best.label)} would have been ${money(save)} less.</p>` : '') +
          `<p>${escapeHtml(c.body)}</p>`);
      }
      case 'tool-weight':
        return card(c.title, c.items.map((t) =>
          `<div class="row"><span class="trunc">${escapeHtml(t.name)}</span><span class="val">${money(t.cost)} <em class="q">${Math.round(t.chars / 4 / 1000)}k tok${t.images ? ` · ${t.images} img` : ''}</em></span></div>`
        ).join('') + `<p>${escapeHtml(c.body)}</p>`);
      case 'commits':
        return card(c.title,
          `<div class="headline">${c.perCommit === null ? '—' : money(c.perCommit)} <span class="sub">per commit</span></div>` +
          c.items.map((p) => `<div class="row"><span class="trunc">${escapeHtml(p.project)}</span><span class="val">${money(p.cost)} <em class="q">${p.commits} commits</em></span></div>`).join('') +
          `<p>${escapeHtml(c.body)}</p>`);
      case 'project-trend':
        return card(c.title, c.items.map((p) =>
          `<div class="row spark-row"><span class="trunc">${escapeHtml(p.project)}</span>${spark(p.days)}<span class="val">${money(p.cost)}</span></div>`
        ).join('') + `<p>One bar per day, oldest on the left.</p>`);
      case 'trend': {
        const d = c.thisWeek - c.lastWeek;
        const arrow = d > 0 ? '▲' : d < 0 ? '▼' : '—';
        return card(c.title, `<div class="headline">${money(c.thisWeek)} ${arrow}</div><p>Last week: ${money(c.lastWeek)}</p>`);
      }
      default:
        // Every kind above is handled, so this is only reachable if a new card ships
        // from a newer server than this bundle — render nothing rather than break.
        return '';
    }
  });
  el.innerHTML = cards.join('');
  el.querySelectorAll<HTMLElement>('.row.link').forEach((row) => {
    row.onclick = () => { if (row.dataset.id) onJump(row.dataset.id); };
  });
  el.querySelectorAll<HTMLElement>('[data-unlock]').forEach((b) => { b.onclick = () => onUnlock?.(); });
}

/// Inline bars, no chart library — fourteen numbers do not need one.
function spark(days: number[]): string {
  const peak = Math.max(...days) || 1;
  return `<span class="spark">${days
    .map((v) => `<i style="height:${Math.max(2, Math.round((v / peak) * 20))}px" title="${money(v)}"></i>`)
    .join('')}</span>`;
}

function locked(c: InsightCard): string {
  return `<section class="card locked"><h3>${escapeHtml(c.title)} <span class="pro">PRO</span></h3>
    <p>${escapeHtml(TEASER[c.kind] || '')}</p>
    <button class="btn small" data-unlock>Unlock Costellia Pro</button></section>`;
}

function card(title: string, body: string): string {
  return `<section class="card"><h3>${escapeHtml(title)}</h3>${body}</section>`;
}
