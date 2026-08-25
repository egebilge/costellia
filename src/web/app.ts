import { createGraph, type SkyNode } from './graph.js';
import { showPanel, closePanel, type PanelContext } from './panel.js';
import { renderInsights } from './insights.js';
import { money } from './format.js';
import { toCSV } from './reprice.js';
import type { Graph, GraphQuery, Insights, LicenseResult, QueryDetail } from '../types.js';

declare global {
  interface Window {
    /// Native surfaces (the Mac app's menu bar feed) drive the sky through this.
    __costellia?: {
      focusQuery: (id: string) => Promise<void>;
      showUnlock: () => void;
      relicense: () => Promise<void>;
    };
    /// Present only inside the Mac app's WKWebView.
    webkit?: {
      messageHandlers?: {
        costellia?: { postMessage: (msg: { action: string; name: string; body: string }) => void };
      };
    };
  }
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const REDUCED = matchMedia('(prefers-reduced-motion: reduce)').matches;

const params = new URLSearchParams(location.search);
let range = params.get('range') || '30d';
let project = params.get('project') || '';
$<HTMLSelectElement>('range').value = range;

let lastGraph: Graph | null = null;
let license: LicenseResult = { pro: true };

/// Everything the panel needs that lives outside one query: prices to compare against,
/// the session it belongs to, and the project's commits.
function panelContext(node: SkyNode): PanelContext {
  const owner = lastGraph?.projects.find((p) => p.sessions.some((s) => s.queries.some((q) => q.id === node.id)));
  const session = owner?.sessions.find((s) => s.queries.some((q) => q.id === node.id));
  return {
    pro: license.pro,
    prices: lastGraph?.meta.prices || [],
    commits: owner?.commits,
    session,
    onJump: (id) => { void openQuery(id); },
    onUnlock: showUnlock,
  };
}

async function openQuery(id: string): Promise<void> {
  const node = findNode(id) ?? ({ id, kind: 'query', label: '', cost: null, subagentCost: 0, x: 0, y: 0, r: 0 } as SkyNode);
  const full = (await (await fetch(`/api/query/${encodeURIComponent(id)}`)).json()) as QueryDetail;
  if (full?.error) return;
  graph.focusNode(id);
  showPanel($('panel'), node as SkyNode, full, panelContext(node as SkyNode));
}

function findNode(id: string): SkyNode | null {
  for (const p of lastGraph?.projects || [])
    for (const s of p.sessions)
      for (const q of s.queries) if (q.id === id) return queryNode(q);
  return null;
}

/// The panel only reads id/cost/subagentCost off a node, so a graph query stands in
/// for one when the star itself is off-screen (search jumped past the current range).
function queryNode(q: GraphQuery): SkyNode {
  return { id: q.id, kind: 'query', label: q.promptPreview, cost: q.cost, subagentCost: q.subagentCost, model: q.model, tokens: q.tokens, x: 0, y: 0, r: 0 };
}

const graph = createGraph($<HTMLCanvasElement>('sky'), {
  tooltipEl: $('tooltip'),
  onSelect: (node) => {
    void (async () => {
      const full = (await (await fetch(`/api/query/${encodeURIComponent(node.id)}`)).json()) as QueryDetail;
      showPanel($('panel'), node, full, panelContext(node));
    })();
  },
  onSelectProject: (id) => {
    // clicking a project hub filters down to it; the dropdown mirrors the state
    project = project === id ? '' : id;
    $<HTMLSelectElement>('project').value = project;
    void load();
  },
});

function animateTotal(to: number) {
  const el = $('total');
  if (REDUCED) { el.textContent = money(to); return; }
  const start = performance.now();
  const dur = 900;
  const tick = (t: number) => {
    const p = Math.min(1, (t - start) / dur);
    el.textContent = money(to * (1 - Math.pow(1 - p, 3)));
    if (p < 1) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

function syncUrl() {
  const q = new URLSearchParams();
  if (range !== '30d') q.set('range', range);
  if (project) q.set('project', project);
  history.replaceState(null, '', q.toString() ? `?${q}` : location.pathname);
}

function fillProjects(g: Graph) {
  // meta.allProjects lists every project in range even while one is selected, so the
  // picker keeps its options (and its label) across reloads and filter changes.
  const sel = $<HTMLSelectElement>('project');
  const known = [...(g.meta.allProjects || [])].sort((a, b) => b.cost - a.cost);
  sel.innerHTML = `<option value="">All projects (${known.length})</option>` +
    known.map((p) => `<option value="${escapeAttr(p.id)}">${escapeAttr(p.name)} — ${money(p.cost)}</option>`).join('');
  sel.value = known.some((p) => p.id === project) ? project : '';
  if (sel.value !== project) { project = sel.value; syncUrl(); }
}

const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

function escapeAttr(s: unknown): string {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ENTITIES[c]);
}

let inFlight = 0;
/// Published rates move. The table is a build-time constant, so past a couple of months
/// the honest thing is to say it may be stale rather than to keep quoting it flatly.
const STALE_DAYS = 60;
function priceAge(asOf: string): string {
  const days = Math.floor((Date.now() - Date.parse(asOf)) / 86400000);
  if (!Number.isFinite(days)) return `prices as of ${asOf}`;
  return days > STALE_DAYS
    ? `prices as of ${asOf} — ${days} days old, check for a newer Costellia`
    : `prices as of ${asOf}`;
}

async function load(): Promise<void> {
  const token = ++inFlight;
  setBusy(true);
  const qs = `range=${range}${project ? `&project=${encodeURIComponent(project)}` : ''}`;
  const g = (await (await fetch(`/api/graph?${qs}`)).json()) as Graph;
  if (token !== inFlight) return; // a newer request already landed
  lastGraph = g;
  setBusy(false);
  graph.setData(g);
  animateTotal(g.meta.totalCost);
  fillProjects(g);
  syncUrl();
  $('empty').hidden = g.meta.queryCount > 0;
  $('foot').innerHTML = [
    `${g.meta.queryCount.toLocaleString()} queries · ${g.meta.sessionCount} sessions${project ? '' : ` · ${g.meta.projectCount} projects`}`,
    g.meta.skipped > 0 ? `${g.meta.skipped} unreadable log ${g.meta.skipped === 1 ? 'line' : 'lines'} skipped` : '',
    g.meta.unknownModels.length
      ? `${g.meta.unknownModels.length} ${g.meta.unknownModels.length === 1 ? 'model has' : 'models have'} no price on file — shown in gray, tokens only`
      : '',
    `100% local · secrets masked · ${priceAge(g.meta.pricesAsOf)}`,
  ].filter(Boolean).join('<br>');
  if (!$('insights').hidden) await loadInsights();
}

async function loadInsights(): Promise<void> {
  const qs = `range=${range}${project ? `&project=${encodeURIComponent(project)}` : ''}`;
  const ins = (await (await fetch(`/api/insights?${qs}`)).json()) as Insights;
  renderInsights($('insights'), ins, {
    pro: license.pro,
    onUnlock: showUnlock,
    onJump: (id) => { $('insights').hidden = true; void openQuery(id); },
  });
}

function setBusy(busy: boolean) {
  $('loading').hidden = !busy;
  for (const id of ['fit', 'insights-toggle', 'range', 'project', 'export'])
    $<HTMLButtonElement>(id).disabled = busy;
  if (busy) $('total').textContent = '—';
}

$<HTMLSelectElement>('range').onchange = (e) => { range = (e.target as HTMLSelectElement).value; void load(); };
$<HTMLSelectElement>('project').onchange = (e) => { project = (e.target as HTMLSelectElement).value; void load(); };
$('fit').onclick = () => graph.fit();
$('insights-toggle').onclick = async () => {
  const d = $('insights');
  if (d.hidden) { await loadInsights(); d.hidden = false; } else d.hidden = true;
};

$('export').onclick = () => {
  if (!license.pro) return showUnlock();
  if (!lastGraph) return;
  const csv = toCSV(lastGraph);
  const name = `costellia-${range}${project ? `-${project}` : ''}.csv`;
  // Inside the Mac app a link download is inert, so the native side saves the file instead.
  if (window.webkit?.messageHandlers?.costellia) {
    window.webkit.messageHandlers.costellia.postMessage({ action: 'save', name, body: csv });
    return;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};

function showUnlock() {
  const el = $('unlock');
  el.hidden = false;
  el.querySelector('input')?.focus();
}

$('unlock').onclick = (e) => {
  if ((e.target as HTMLElement).dataset.close !== undefined) $('unlock').hidden = true;
};

$<HTMLFormElement>('unlock-form').onsubmit = async (e) => {
  e.preventDefault();
  const key = $<HTMLInputElement>('unlock-key').value.trim();
  const res = (await fetch(`/api/license?key=${encodeURIComponent(key)}`)
    .then((r) => r.json())
    .catch(() => null)) as LicenseResult | null;
  const note = $('unlock-note');
  if (res?.pro) {
    license = res;
    document.body.classList.remove('free');
    const until = res.updatesUntil?.slice(0, 10);
    note.classList.add('ok');
    note.textContent = `Pro unlocked${res.email ? ` for ${res.email}` : ''}${until ? ` — updates to ${until}` : ''}. Welcome aboard.`;
    if (!$('insights').hidden) await loadInsights();
    closePanel($('panel'));
    // let the confirmation land before the modal goes
    setTimeout(() => {
      $('unlock').hidden = true;
      note.textContent = '';
      note.classList.remove('ok');
    }, 1800);
  } else {
    note.classList.remove('ok');
    note.textContent = res?.reason ? `That key did not check out: ${res.reason}.` : 'That key did not check out.';
  }
};

$<HTMLInputElement>('search').oninput = (e) => {
  const term = (e.target as HTMLInputElement).value;
  graph.setSearch(term);
  const n = graph.matchCount(term);
  const hint = $('hint');
  hint.classList.remove('faded');
  hint.textContent = n === null
    ? 'Click a star for the full query · try >1 for queries over a dollar'
    : n === 0 ? 'No queries match' : `${n.toLocaleString()} ${n === 1 ? 'query matches' : 'queries match'}`;
};

addEventListener('keydown', (e) => {
  const target = e.target as HTMLElement;
  if (target.tagName === 'INPUT' || target.tagName === 'SELECT') {
    if (e.key === 'Escape') { target.blur(); }
    return;
  }
  if (e.key === 'Escape') { closePanel($('panel')); $('insights').hidden = true; }
  if (e.key === 'f' || e.key === 'F') graph.fit();
  if (e.key === '/') { e.preventDefault(); $('search').focus(); }
});

// the hint has done its job once the user has had a look
setTimeout(() => { if (!$<HTMLInputElement>('search').value) $('hint').classList.add('faded'); }, 9000);

window.__costellia = {
  async focusQuery(id: string) {
    if (project) { project = ''; $<HTMLSelectElement>('project').value = ''; await load(); }
    if (!graph.focusNode(id)) {
      // the query may sit outside the current range — widen once, then try again
      range = 'all';
      $<HTMLSelectElement>('range').value = 'all';
      await load();
      graph.focusNode(id);
    }
    await openQuery(id);
  },
  showUnlock() {
    showUnlock();
  },
  async relicense() {
    license = (await fetch('/api/license').then((r) => r.json()).catch(() => license)) as LicenseResult;
    document.body.classList.toggle('free', !license.pro);
    if (!$('insights').hidden) await loadInsights();
  },
};

async function boot() {
  license = (await fetch('/api/license').then((r) => r.json()).catch(() => ({ pro: true }))) as LicenseResult;
  document.body.classList.toggle('free', !license.pro);
  await load();
}

void boot();
