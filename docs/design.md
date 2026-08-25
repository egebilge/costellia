# Costellia — Design Spec

**Date:** 2026-08-17
**Status:** Approved design, pre-implementation
**One-liner:** An Obsidian-graph-style visualizer for what every AI query actually costs you — run `npx costellia`, see your Claude Code spending as a living constellation, and learn where to cut it.

---

## 1. Product Overview

### Problem
Developers using AI tools have no per-query visibility into token spend. Usage dashboards show monthly totals; nobody can answer "which *prompt* burned $3?" or "is my cache actually working?". Without that feedback loop, people can't experiment their way to cheaper usage.

### Solution
A local-first visualizer that reads Claude Code's own session logs (`~/.claude/projects/**/*.jsonl`), computes per-query token and dollar cost, and renders it as an interactive force-directed graph — projects as galaxies, sessions as star systems, queries as stars whose size and heat encode cost. An insights panel turns the picture into concrete savings actions.

### Goals
1. **Instant comprehension** — a non-expert sees where money goes within 10 seconds of opening the graph.
2. **Zero setup** — one `npx` command, no accounts, no API keys, no config.
3. **Actionable savings** — every expensive pattern the tool surfaces comes with a "what to do about it" hint.
4. **Fully local** — logs never leave the machine. This is a headline feature, stated on the landing page.

### Non-goals (v1)
- No live proxying of API traffic.
- No support for OpenAI/ChatGPT exports (v2 candidate).
- No cloud sync, sharing, or accounts.
- No in-app playground for re-running prompts cheaper (this is the flagship v2 feature).

### Audience
Claude Code users — developers already paying per token or on capped subscriptions. Same distribution playbook as Wharfy: npm package + landing site + X launch.

---

## 2. Naming & Brand

- **Name:** **Costellia** (cost + constellation). The metaphor *is* the product: your spending rendered as a night sky.
- **npm package / bin:** `costellia`. First implementation task verifies npm availability; fallback name if taken: `tokengraph`.
- **Logo direction:** a minimal constellation glyph — 4–5 dots of varying size joined by thin lines, one dot glowing warm (the expensive one). Works as favicon at 16px.
- **Voice:** calm, observational, slightly cosmic. "Your most expensive star this week." Never scolding about spending.

---

## 3. Design Language

Dark-first "observatory" theme. The graph is a night sky; UI chrome stays nearly invisible so the data glows.

### Palette
| Token | Dark (primary) | Light | Use |
|---|---|---|---|
| `--bg` | `#0B0E1A` (deep indigo-black) | `#F7F7F5` | canvas background |
| `--surface` | `#141829` | `#FFFFFF` | panels, cards |
| `--text` | `#E8EAF2` | `#1A1D2E` | primary text |
| `--text-dim` | `#8A90A8` | `#6B7085` | labels, secondary |
| `--line` | `#252B45` | `#E3E4EA` | edges, borders |
| `--accent` | `#7DD3FC` (ice cyan) | `#0284C7` | interactive elements, links |

**Cost heat scale** (node fill, continuous, perceptually ordered):
cheap `#38BDF8` (cool cyan) → mid `#A78BFA` (violet) → warm `#FB923C` (amber) → hot `#F87171` (red-orange). Scale is per-view normalized (relative to visible nodes) with absolute dollar value always shown on hover — color says "expensive *here*", the tooltip says how much.

### Typography
- **Display / headings:** Space Grotesk (bundled locally, no CDN).
- **Numbers & data:** JetBrains Mono — every token count and dollar figure is monospaced, tabular. Money always shows 2–4 decimals (`$0.0034`), tokens abbreviated (`12.4k`).
- **Body/UI:** system stack (`-apple-system, Segoe UI, ...`).

### Motion & feel
- Force simulation settles in ~2s, then nodes drift almost imperceptibly (sub-pixel jitter) — the sky feels alive, never distracting.
- Hover: node gains a soft glow halo (`box-shadow`-style radial), connected edges brighten, everything else dims to 35% — Obsidian's focus behavior.
- Click: camera eases to node, detail panel slides in from right (250ms ease-out).
- `prefers-reduced-motion`: simulation snaps to settled layout, no drift, no eased camera.

### Layout
- Full-bleed graph canvas. Floating top-left: wordmark + project switcher. Top-right: time-range filter + total-spend counter (the "odometer"). Right: slide-in detail panel (380px). Bottom-left: legend (heat scale + node size key).
- No permanent sidebars — chrome floats over the sky.

---

## 4. Architecture

```
costellia (npm package)
├── bin/costellia.js      CLI entry: parse args, start server, open browser
├── src/server/              Node http server (no framework)
│   ├── scanner.js           discover + stream-parse JSONL logs
│   ├── model-costs.js       pricing table + cost computation
│   ├── aggregate.js         build project→session→query tree + insights
│   └── api.js               JSON endpoints + static file serving
└── src/web/                 frontend (vanilla + d3-force, bundled to static)
```

### Principles
- **Ladder-minimal:** no Express (Node `http` + a tiny router), no React (the app is one graph + one panel; vanilla + d3 modules), no database (aggregation is in-memory, logs re-scanned on demand).
- **Dependencies:** `d3-force`, `d3-selection`, `d3-zoom`, `d3-scale` (frontend, bundled); `esbuild` (dev-only bundler). Nothing else.
- **Units:** scanner, cost model, and aggregator are pure modules with no I/O in their core functions — each independently testable.

### Runtime flow
1. `npx costellia` → CLI resolves `~/.claude/projects/`, starts server on a free port (default 4177), opens browser.
2. Frontend fetches `/api/graph?range=30d` → server scans logs, aggregates, responds.
3. Re-scan on browser refresh or explicit "refresh" button (no file watching in v1).

### CLI UX
```
$ npx costellia
  ✦ Costellia
  Scanned 14 projects · 212 sessions · 4,381 queries
  Total spend (30d): $47.21
  → http://localhost:4177
```
Flags: `--port <n>`, `--dir <path>` (alternate logs dir), `--range <7d|30d|90d|all>` (default 30d), `--no-open`.

---

## 5. Data Pipeline

### Source format (verified against real logs)
Each session = one JSONL file at `~/.claude/projects/<slug>/<session-uuid>.jsonl`.
- User queries: lines with `"type":"user"` and a real prompt (filter out tool results and hook/attachment noise).
- Costs: lines with `"type":"assistant"` carrying `message.usage`: `input_tokens`, `output_tokens`, `cache_creation_input_tokens`, `cache_read_input_tokens`, and `message.model`.
- Chaining: `uuid` / `parentUuid` link each assistant turn back to the user query that triggered it.

### Query attribution
A **query node** = one user prompt + every assistant/tool turn until the next user prompt (walk the parent chain; fall back to file order if chain is broken). Its cost = sum of all `usage` blocks in that span. Sidechains (`isSidechain: true`, subagents) roll up into the query that spawned them, and the detail panel shows the split ("$0.90 of this was subagents").

### Cost model
- Static pricing table in `model-costs.js`: per-MTok rates for input / output / cache-write / cache-read, per model ID, with a `~` prefix match (`claude-sonnet-4*`). Rates verified against the claude-api reference at implementation time.
- Unknown model → cost `null`, node renders in neutral gray sized by tokens; tooltip says "unknown model — tokens only". Never guess prices.
- Pricing table carries a `pricesAsOf` date shown in the UI footer.

### API
- `GET /api/graph?range=30d&project=<slug>` → `{ meta, projects: [{ id, name, cost, sessions: [{ id, startedAt, cost, queries: [{ id, promptPreview, ts, model, tokens: {in, out, cacheWrite, cacheRead}, cost, subagentCost }] }] }] }`
- `GET /api/insights?range=30d&project=<slug>` → computed insights (section 7).
- Prompt previews truncated to 120 chars server-side; full text only via `GET /api/query/:id` when the detail panel opens.

---

## 6. Graph Specification

### Structure
Three-level tree rendered as force-directed graph:
- **Project node** (large, ringed) — hub per project.
- **Session node** (medium) — linked to its project.
- **Query node** (leaf) — linked to its session.

Default view: all projects. Clicking a project focuses its subtree (others fade out, not removed — zoom-out returns).

### Encodings
- **Size:** `sqrt(cost)` scale (area ∝ cost), clamped min 3px / max 40px radius so free queries stay visible and one $5 query doesn't swallow the sky.
- **Color:** cost heat scale (§3). Project/session nodes colored by their aggregate.
- **Edges:** thin `--line` strokes; width subtly scales with child cost share.

### Interactions
- Pan/zoom (d3-zoom), scroll to zoom, drag nodes (pinned until double-click releases).
- Hover: tooltip (prompt preview, cost, tokens) + focus dimming.
- Click query node → **detail panel**: full prompt, timestamp, model, token breakdown as a horizontal stacked bar (input / output / cache-write / cache-read in distinct hues), dollar cost, subagent share, and a "why did this cost so much?" line (largest cost component named in words, e.g. "82% of this was cache writes — long context re-uploaded").
- Time-range filter (7d / 30d / 90d / all) re-queries and animates the graph diff.
- Search box: filter nodes by prompt text; matches glow, rest dim.

### Performance
- Canvas rendering (not SVG) for the graph layer; SVG/HTML only for chrome and panels. Comfortable to ~10k nodes.
- Above 10k visible query nodes, auto-collapse: sessions render as single aggregate nodes until zoomed/focused. The collapse threshold is a named constant (`COLLAPSE_AT`).

---

## 7. Insights Panel ("Save money" layer)

Collapsible left drawer, opened by the "Insights" button next to the spend odometer. Each insight = one card: headline number, one-sentence explanation, one-sentence action. Max 6 cards, ranked by potential savings. v1 set:

1. **Cache health** — cache-read vs cache-write ratio overall. Action example: "Low cache hits — keep sessions going instead of restarting; each fresh session re-uploads context."
2. **Top 5 expensive queries** — list with jump-to-node links.
3. **Model mix** — spend share per model, and "queries under 2k tokens run on <top model>: $X — candidates for a lighter model."
4. **Expensive sessions** — sessions whose cost-per-query is >3× the median ("long sessions accumulate context; a fresh session with a summary can be cheaper").
5. **Subagent share** — what fraction of spend is sidechains.
6. **Trend** — this week vs last week sparkline.

All insights are computed server-side in `aggregate.js` from data already in the tree — no extra scanning pass.

---

## 8. Landing Site

Lives in the `costellia-mac` repo at `site/`, deployed like Wharfy's: a Next.js app (next-intl en/tr) behind Docker on Dokploy at costellia.app. It sits with the Mac app because the purchase page belongs to the Mac product; the npm package stays free of a web build.
- Hero: animated constellation background (the actual graph component with demo data), tagline "See what every AI query costs you.", one copyable command: `npx costellia`.
- Three-beat scroll: *See it* (graph screenshot) → *Understand it* (detail panel) → *Cut it* (insights).
- Privacy line above the fold: "100% local. Your logs never leave your machine."
- Demo mode: the site's hero graph doubles as `costellia --demo` (bundled fake dataset) so screenshots/GIFs and first-run-without-logs both work.

---

## 9. Error Handling

| Case | Behavior |
|---|---|
| `~/.claude/projects` missing | CLI exits with friendly message + `--dir` hint + suggestion to try `--demo`. |
| Corrupt/partial JSONL line | Skip line, count it; footer shows "n lines skipped" if n > 0. |
| Unknown model ID | Token-only gray node (§5). |
| Broken parent chain | Fall back to file-order attribution. |
| Port in use | Auto-increment port, print chosen one. |
| Huge logs (>100MB total) | Streaming line reader throughout; progress line in CLI during scan. |
| No queries in range | Empty-sky state: faint stars + "No queries in this range" + range widener. |

Scanner opens files read-only; the tool never writes anything outside its own process (no cache files in v1).

---

## 10. Testing

- **Parser (`scanner.js`):** fixture JSONL files (real-shaped, anonymized) — normal session, corrupt lines, sidechains, broken chains, empty file. Assert query attribution and token sums.
- **Cost model:** table-driven tests — known usage block × known model → exact dollar figure; unknown model → null; prefix matching.
- **Aggregator + insights:** fixture tree in → asserted totals, top-5, cache ratio out.
- **API:** one integration test — boot server against fixture dir, assert `/api/graph` shape.
- **Graph UI:** manual visual verification against `--demo` dataset (both themes, reduced-motion). No browser automation in v1.
- Runner: `node --test` (stdlib). No test framework dependency.

---

## 11. Milestones

1. **M1 — Data core:** scanner + cost model + aggregator with tests. Output: correct JSON from real logs via CLI dump.
2. **M2 — Graph MVP:** server + canvas graph with size/heat encoding, hover, click panel. Output: `npx` opens a working sky.
3. **M3 — Polish:** insights panel, time filter, search, empty/error states, demo mode, light theme, reduced motion.
4. **M4 — Ship:** README, landing site, npm publish, X launch (Wharfy playbook / release.sh pattern).

---

## 12. v2 Candidates (explicitly deferred)

- **Playground:** re-run a query against a cheaper model/prompt via user's API key, plot the delta on the graph — the "experiment your way cheaper" loop, closing the original product vision.
- OpenAI/ChatGPT export import; other agent CLI logs (aider, cursor).
- Live file watching / auto-refresh.
- Historical snapshots & long-term trend storage.
