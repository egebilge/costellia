import { forceSimulation, forceLink, forceManyBody, forceCollide, forceX, forceY, type Simulation, type SimulationNodeDatum } from 'd3-force';
import { zoom, zoomIdentity, type ZoomBehavior, type ZoomTransform } from 'd3-zoom';
import { select } from 'd3-selection';
import { money } from './format.js';
import type { Graph, TokenTotals } from '../types.js';

const HEAT = ['#38BDF8', '#A78BFA', '#FB923C', '#F87171'];
const REDUCED = matchMedia('(prefers-reduced-motion: reduce)').matches;
const COLLAPSE_AT = 10000; // above this many queries, sessions render as aggregates

/// One mark in the sky. Projects are hubs, sessions branch off them, queries are the
/// stars. `x`/`y` are required rather than optional the way d3 declares them: the
/// layout seeds every node with a position before the simulation ever runs.
export interface SkyNode extends SimulationNodeDatum {
  id: string;
  kind: 'project' | 'session' | 'query';
  label: string;
  cost: number | null;
  x: number;
  y: number;
  r: number;
  heat?: number | null;
  color?: string;
  model?: string | null;
  tokens?: TokenTotals;
  subagentCost?: number;
  queries?: number;
}

/// Links are built holding the node objects themselves, not their ids. d3 accepts
/// either and resolves ids in place; handing it objects means every read site here
/// gets a real node without a narrowing dance for an invariant d3 already keeps.
interface SkyLink {
  source: SkyNode;
  target: SkyNode;
}

function hex2rgb(h: string): number[] {
  return [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
}
function mix(a: number[], b: number[], t: number): string {
  return `rgb(${a.map((v, i) => Math.round(v + (b[i] - v) * t)).join(',')})`;
}
const heatStops = HEAT.map(hex2rgb);
function heatColor(t: number): string {
  const x = Math.max(0, Math.min(1, t)) * (heatStops.length - 1);
  const i = Math.min(heatStops.length - 2, Math.floor(x));
  return mix(heatStops[i], heatStops[i + 1], x - i);
}

function quantile(sorted: number[], q: number): number {
  if (!sorted.length) return 0;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  return sorted[lo] + (sorted[Math.min(lo + 1, sorted.length - 1)] - sorted[lo]) * (pos - lo);
}

export interface GraphCallbacks {
  onSelect: (node: SkyNode) => void;
  onSelectProject?: (id: string) => void;
  tooltipEl: HTMLElement;
}

export interface SkyController {
  setData: (graph: Graph) => void;
  setSearch: (term: string) => void;
  focusNode: (id: string) => boolean;
  fit: () => void;
  matchCount: (term: string) => number | null;
}

export function createGraph(
  canvas: HTMLCanvasElement,
  { onSelect, onSelectProject, tooltipEl }: GraphCallbacks
): SkyController {
  const ctx = canvas.getContext('2d')!;
  let nodes: SkyNode[] = [];
  let links: SkyLink[] = [];
  let transform: ZoomTransform = zoomIdentity;
  let hovered: SkyNode | null = null;
  let matcher: ((d: SkyNode) => boolean) | null = null;
  let sim: Simulation<SkyNode, undefined> | null = null;
  const dpr = devicePixelRatio || 1;

  function resize() {
    canvas.width = innerWidth * dpr;
    canvas.height = innerHeight * dpr;
    canvas.style.width = innerWidth + 'px';
    canvas.style.height = innerHeight + 'px';
    scheduleDraw();
  }
  addEventListener('resize', resize);

  function setData(graph: Graph) {
    const totalQueries = graph.meta.queryCount;
    const collapse = totalQueries > COLLAPSE_AT;
    nodes = [];
    links = [];
    const costs: number[] = [];
    for (const p of graph.projects)
      for (const s of p.sessions)
        for (const q of s.queries) if (q.cost !== null) costs.push(q.cost);
    costs.sort((a, b) => a - b);
    const p95 = quantile(costs, 0.95) || 1;
    // crowded skies get smaller stars so clusters stay readable instead of fusing into blobs
    const dense = totalQueries > 2000;
    const rMax = dense ? 20 : 34;
    const rMin = dense ? 1.6 : 3;
    const rOf = (cost: number | null) =>
      cost === null ? rMin + 1 : Math.max(rMin, Math.min(rMax, rMin + (rMax - rMin) * Math.sqrt(cost / (p95 * 3))));
    // heat by rank (ECDF), quantized to 32 steps so marks batch into 32 fills instead of one per star
    const STEPS = 32;
    const heatOf = (cost: number | null) => {
      if (cost === null || !costs.length) return null;
      let lo = 0, hi = costs.length;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (costs[mid] <= cost) lo = mid + 1; else hi = mid; }
      // gamma on the rank: most stars stay cool, so warm ones mean genuinely expensive
      const t = Math.pow(lo / costs.length, 2.4);
      return Math.round(t * (STEPS - 1)) / (STEPS - 1);
    };

    const cx = innerWidth / 2;
    const cy = innerHeight / 2;
    const spread = Math.min(innerWidth, innerHeight) / 3.2;
    graph.projects.forEach((p, pi) => {
      const angle = (pi / graph.projects.length) * 2 * Math.PI;
      const px = cx + (graph.projects.length > 1 ? Math.cos(angle) * spread : 0);
      const py = cy + (graph.projects.length > 1 ? Math.sin(angle) * spread : 0);
      const jitter = () => (Math.random() - 0.5) * 120;
      const pn: SkyNode = { id: 'p:' + p.id, kind: 'project', label: p.name, cost: p.cost, x: px, y: py, r: 16 + Math.min(14, 8 * Math.sqrt(p.cost / (graph.meta.totalCost || 1))) };
      nodes.push(pn);
      for (const s of p.sessions) {
        const sn: SkyNode = { id: 's:' + s.id, kind: 'session', label: s.startedAt ? s.startedAt.slice(0, 10) : s.id.slice(0, 8), cost: s.cost, queries: s.queries.length, x: px + jitter(), y: py + jitter(), r: collapse ? rOf(s.cost) : 7 };
        nodes.push(sn);
        links.push({ source: pn, target: sn });
        if (collapse) continue;
        for (const q of s.queries) {
          const qn: SkyNode = { id: q.id, kind: 'query', label: q.promptPreview, cost: q.cost, model: q.model, tokens: q.tokens, subagentCost: q.subagentCost, x: sn.x + jitter(), y: sn.y + jitter(), r: rOf(q.cost), heat: heatOf(q.cost) };
          nodes.push(qn);
          links.push({ source: sn, target: qn });
        }
      }
    });

    for (const d of nodes) if (d.kind === 'query') d.color = fillOf(d); // cache color once, enables batching
    buildBuckets();
    buildNeighbours();

    sim?.stop();
    const big = nodes.length > 2000;
    sim = forceSimulation<SkyNode>(nodes)
      .force('link', forceLink<SkyNode, SkyLink>(links).id((d) => d.id).distance((l) => (l.source.kind === 'project' ? 90 : 34)).strength(0.6))
      .force('charge', forceManyBody<SkyNode>().strength((d) => (d.kind === 'project' ? -260 : -28)).theta(big ? 1.2 : 0.9).distanceMax(big ? 400 : Infinity))
      .force('collide', forceCollide<SkyNode>((d) => d.r + (big ? 1.5 : 3)).iterations(1))
      .force('x', forceX<SkyNode>(innerWidth / 2).strength(0.04))
      .force('y', forceY<SkyNode>(innerHeight / 2).strength(0.04))
      .alphaDecay(big ? 0.06 : 0.0228) // settle in ~75 ticks instead of ~300 on large skies
      .alphaMin(big ? 0.02 : 0.001)
      .velocityDecay(0.45)
      .on('tick', scheduleDraw)
      .on('end', () => { fitView(); draw(); });
    if (REDUCED) {
      sim.stop();
      for (let i = 0; i < 120; i++) sim.tick();
      fitView();
      draw();
    }
  }

  function fitView() {
    if (!nodes.length) return;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const d of nodes) {
      x0 = Math.min(x0, d.x - d.r); y0 = Math.min(y0, d.y - d.r);
      x1 = Math.max(x1, d.x + d.r); y1 = Math.max(y1, d.y + d.r);
    }
    const pad = 70;
    const k = Math.min(2, 0.95 * Math.min((innerWidth - pad) / (x1 - x0), (innerHeight - pad) / (y1 - y0)));
    const t = zoomIdentity
      .translate(innerWidth / 2 - (k * (x0 + x1)) / 2, innerHeight / 2 - (k * (y0 + y1)) / 2)
      .scale(k);
    select(canvas).call(zoomBehavior.transform, t);
  }

  // Color buckets, built once per layout — the fast path fills 32 paths instead of thousands.
  let buckets = new Map<string, SkyNode[]>();
  function buildBuckets() {
    buckets = new Map();
    for (const d of nodes) {
      if (d.kind === 'project') continue;
      const c = fillOf(d);
      let list = buckets.get(c);
      if (!list) buckets.set(c, (list = []));
      list.push(d);
    }
  }

  // Neighbour sets are built once per layout; hover used to scan every link.
  let neighbours = new Map<SkyNode, Set<SkyNode>>();
  function buildNeighbours() {
    neighbours = new Map();
    for (const l of links) {
      if (!neighbours.has(l.source)) neighbours.set(l.source, new Set());
      if (!neighbours.has(l.target)) neighbours.set(l.target, new Set());
      neighbours.get(l.source)!.add(l.target);
      neighbours.get(l.target)!.add(l.source);
    }
  }

  function nodeAlpha(d: SkyNode): number {
    if (matcher) return matcher(d) ? 1 : 0.14;
    if (!hovered) return 1;
    if (d === hovered) return 1;
    return neighbours.get(hovered)?.has(d) ? 0.95 : 0.35;
  }

  function fillOf(d: SkyNode): string {
    if (d.kind === 'project') return '#E8EAF2';
    if (d.kind === 'session') return '#8A90A8';
    if (d.heat === null || d.heat === undefined) return '#5A6078'; // unknown model: neutral gray
    return d.color || heatColor(d.heat);
  }

  let drawQueued = false;
  function scheduleDraw() {
    if (drawQueued) return;
    drawQueued = true;
    requestAnimationFrame(() => { drawQueued = false; draw(); });
  }

  // Fast path: nothing dimmed, so every mark is opaque — batch by color, one fill per bucket.
  function drawBatched() {
    ctx.strokeStyle = 'rgba(37,43,69,0.9)';
    ctx.lineWidth = 1 / transform.k;
    ctx.beginPath();
    for (const l of links) {
      ctx.moveTo(l.source.x, l.source.y);
      ctx.lineTo(l.target.x, l.target.y);
    }
    ctx.stroke();

    for (const [color, list] of buckets) {
      ctx.fillStyle = color;
      ctx.beginPath();
      for (const d of list) {
        ctx.moveTo(d.x + d.r, d.y);
        ctx.arc(d.x, d.y, d.r, 0, 2 * Math.PI);
      }
      ctx.fill();
    }
  }

  function draw() {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#0B0E1A';
    ctx.fillRect(0, 0, innerWidth, innerHeight);
    ctx.translate(transform.x, transform.y);
    ctx.scale(transform.k, transform.k);

    const plain = !hovered && !matcher;
    if (plain) {
      drawBatched();
      drawProjects();
      return;
    }

    ctx.lineWidth = 1 / transform.k;
    for (const l of links) {
      const a = Math.min(nodeAlpha(l.source), nodeAlpha(l.target));
      ctx.strokeStyle = `rgba(37,43,69,${0.9 * a})`;
      ctx.beginPath();
      ctx.moveTo(l.source.x, l.source.y);
      ctx.lineTo(l.target.x, l.target.y);
      ctx.stroke();
    }

    for (const d of nodes) {
      const a = nodeAlpha(d);
      ctx.globalAlpha = a;
      ctx.beginPath();
      ctx.arc(d.x, d.y, d.r, 0, 2 * Math.PI);
      if (d === hovered) {
        ctx.shadowColor = fillOf(d);
        ctx.shadowBlur = 18;
      }
      if (d.kind === 'project') {
        ctx.strokeStyle = fillOf(d);
        ctx.lineWidth = 1.5 / transform.k;
        ctx.stroke();
        ctx.fillStyle = 'rgba(232,234,242,0.12)';
        ctx.fill();
      } else {
        ctx.fillStyle = fillOf(d);
        ctx.fill();
      }
      ctx.shadowBlur = 0;
    }
    ctx.globalAlpha = 1;
    drawProjectLabels(nodeAlpha);
  }

  function drawProjects() {
    ctx.lineWidth = 1.5 / transform.k;
    for (const d of nodes) {
      if (d.kind !== 'project') continue;
      ctx.beginPath();
      ctx.arc(d.x, d.y, d.r, 0, 2 * Math.PI);
      ctx.strokeStyle = '#E8EAF2';
      ctx.stroke();
      ctx.fillStyle = 'rgba(232,234,242,0.12)';
      ctx.fill();
    }
    drawProjectLabels();
  }

  /// Labels are placed biggest-spend first and a label is skipped when it would collide with
  /// one already placed — an unreadable pile of overlapping names helps nobody.
  function drawProjectLabels(alphaOf: (d: SkyNode) => number = () => 1) {
    const placed: Array<{ x0: number; x1: number; y0: number; y1: number }> = [];
    const size = 12 / transform.k;
    ctx.font = `500 ${size}px 'Space Grotesk', sans-serif`;
    ctx.textAlign = 'center';
    ctx.lineWidth = 3.5 / transform.k;

    const hubs = nodes.filter((d) => d.kind === 'project').sort((a, b) => (b.cost || 0) - (a.cost || 0));
    for (const d of hubs) {
      const a = alphaOf(d);
      if (a < 0.5 && d !== hovered) continue;
      const w = ctx.measureText(d.label).width;
      const y = d.y - d.r - 7 / transform.k;
      const pad = 4 / transform.k;
      const box = { x0: d.x - w / 2 - pad, x1: d.x + w / 2 + pad, y0: y - size, y1: y + pad };
      const collides = placed.some((p) => box.x0 < p.x1 && p.x0 < box.x1 && box.y0 < p.y1 && p.y0 < box.y1);
      if (collides && d !== hovered) continue;
      placed.push(box);

      ctx.strokeStyle = `rgba(11,14,26,${0.85 * a})`;
      ctx.strokeText(d.label, d.x, y);
      ctx.fillStyle = `rgba(232,234,242,${a})`;
      ctx.fillText(d.label, d.x, y);
    }
  }

  const zoomBehavior: ZoomBehavior<HTMLCanvasElement, unknown> = zoom<HTMLCanvasElement, unknown>()
    .scaleExtent([0.2, 6])
    .on('zoom', (ev: { transform: ZoomTransform }) => {
      transform = ev.transform;
      scheduleDraw();
    });
  select(canvas).call(zoomBehavior);

  function pick(ev: MouseEvent): SkyNode | null {
    const [px, py] = [ev.clientX, ev.clientY];
    const x = (px - transform.x) / transform.k;
    const y = (py - transform.y) / transform.k;
    const d = sim?.find(x, y, 44 / transform.k);
    return d && Math.hypot(d.x - x, d.y - y) <= d.r + 6 / transform.k ? d : null;
  }

  canvas.addEventListener('mousemove', (ev) => {
    const d = pick(ev);
    if (d !== hovered) {
      hovered = d;
      scheduleDraw();
    }
    canvas.style.cursor = d ? (d.kind === 'query' ? 'pointer' : 'zoom-in') : '';
    if (d) {
      tooltipEl.hidden = false;
      const flipLeft = ev.clientX + 340 > innerWidth;
      const flipUp = ev.clientY + 150 > innerHeight;
      tooltipEl.style.left = (flipLeft ? Math.max(12, ev.clientX - 334) : ev.clientX + 14) + 'px';
      tooltipEl.style.top = (flipUp ? Math.max(12, ev.clientY - 140) : ev.clientY + 14) + 'px';
      const meta = d.kind === 'query' ? d.model || 'unknown model'
        : d.kind === 'session' ? `session · ${d.queries ?? ''} queries`
        : 'project — click to see only this one';
      tooltipEl.innerHTML = `<div class="t-prompt">${escapeHtml(d.label)}</div><div class="t-cost">${money(d.cost)}</div><div class="t-meta">${escapeHtml(meta)}</div>`;
    } else {
      tooltipEl.hidden = true;
    }
  });
  canvas.addEventListener('mouseleave', () => { hovered = null; tooltipEl.hidden = true; scheduleDraw(); });
  canvas.addEventListener('click', (ev) => {
    const d = pick(ev);
    if (d?.kind === 'query') onSelect(d);
    else if (d?.kind === 'project') onSelectProject?.(d.id.replace(/^p:/, ''));
  });

  function setSearch(term: string) {
    matcher = parseSearch(term);
    scheduleDraw();
  }

  function focusNode(id: string): boolean {
    const d = nodes.find((n) => n.id === id);
    if (!d) return false;
    transform = zoomIdentity.translate(innerWidth / 2 - d.x * 1.4, innerHeight / 2 - d.y * 1.4).scale(1.4);
    select(canvas).call(zoomBehavior.transform, transform);
    hovered = d;
    scheduleDraw();
    return true;
  }

  resize();
  function matchCount(term: string): number | null {
    const m = parseSearch(term);
    if (!m) return null;
    return nodes.reduce((n, d) => n + (d.kind === 'query' && m(d) ? 1 : 0), 0);
  }

  return { setData, setSearch, focusNode, fit: fitView, matchCount };
}

/// Search understands money as well as words: ">1" keeps queries over a dollar, "<0.05 test"
/// keeps cheap ones mentioning test. Everything else is a plain substring.
function parseSearch(term: string | null | undefined): ((d: SkyNode) => boolean) | null {
  const raw = (term || '').trim();
  if (!raw) return null;
  const tests: Array<(d: SkyNode) => boolean> = [];
  const text = raw
    .replace(/([<>])\s*\$?\s*(\d+(?:\.\d+)?)/g, (_, op: string, num: string) => {
      const n = Number(num);
      tests.push((d) => d.cost !== null && d.cost !== undefined && (op === '>' ? d.cost > n : d.cost < n));
      return ' ';
    })
    .trim()
    .toLowerCase();
  if (text) tests.push((d) => (d.label || '').toLowerCase().includes(text));
  if (!tests.length) return null;
  return (d) => d.kind === 'query' && tests.every((t) => t(d));
}

const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export function escapeHtml(s: unknown): string {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ENTITIES[c]);
}
