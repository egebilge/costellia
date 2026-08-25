/// The shapes that travel between the scanner, the aggregator and the browser.
/// They live in one file because both halves of the app speak them: the server
/// builds a Graph, the browser reads exactly that Graph off `/api/graph`, and a
/// change to either side that the other has not agreed to is now a type error.

/// Anthropic's usage block, verbatim from the log line — snake_case and all.
/// Every field is optional because older log formats omit the ones they predate.
export interface Usage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_creation?: {
    ephemeral_5m_input_tokens?: number;
    ephemeral_1h_input_tokens?: number;
  };
  /// 'standard' | 'fast' — fast mode bills the same model at premium rates.
  speed?: string | null;
}

/// Our own rollup of the numbers that actually get billed.
/// `cacheWrite` is every cache write; `cacheWrite1h` is the slice of it written with a
/// 1-hour TTL, which bills at 2x input instead of 1.25x. They are kept as total + part
/// rather than two disjoint fields so every existing reader of `cacheWrite` stays right.
export interface TokenTotals {
  in: number;
  out: number;
  cacheRead: number;
  cacheWrite: number;
  cacheWrite1h: number;
}

export interface UsageEvent {
  model: string | null;
  usage: Usage;
  sidechain: boolean;
  ts: string | null;
}

/// What one tool dragged into the context window over the life of a query.
export interface ToolUse {
  calls: number;
  chars: number;
  images: number;
}

/// A raw log entry. Claude Code writes many shapes here and adds more over time,
/// so everything is optional and every read is guarded.
export interface LogEntry {
  type?: string;
  uuid?: string;
  timestamp?: string;
  isSidechain?: boolean;
  message?: LogMessage;
}

export interface LogMessage {
  model?: string;
  usage?: Usage;
  content?: string | ContentBlock[];
}

export interface ContentBlock {
  type?: string;
  text?: string;
  id?: string;
  name?: string;
  tool_use_id?: string;
  content?: string | ContentBlock[];
}

/// One prompt and everything the model spent answering it.
export interface Query {
  id: string;
  prompt: string;
  ts: string | null;
  model: string | null;
  tokens: TokenTotals;
  subagentTokens: TokenTotals;
  usageEvents: UsageEvent[];
  tools: Record<string, ToolUse>;
}

export interface ScannedSession {
  sessionId: string;
  startedAt: string | null;
  queries: Query[];
  skipped: number;
}

export interface ScannedProject {
  slug: string;
  sessions: ScannedSession[];
}

export interface DiscoveredProject {
  slug: string;
  path: string;
  files: string[];
}

export interface Commit {
  hash: string;
  ts: string;
  subject: string;
}

/// ─── The graph the browser draws ────────────────────────────────────────────

export interface GraphQuery {
  id: string;
  sessionId: string;
  promptPreview: string;
  ts: string | null;
  model: string | null;
  tokens: TokenTotals;
  subagentTokens: TokenTotals;
  /// null when no model on the query had a price on file — tokens are known, the
  /// dollar figure is not, and guessing one would be worse than saying so.
  cost: number | null;
  subagentCost: number;
}

export interface GraphSession {
  id: string;
  startedAt: string | null;
  cost: number;
  queries: GraphQuery[];
}

export interface GraphProject {
  id: string;
  name: string;
  cost: number;
  sessions: GraphSession[];
  commits?: Commit[];
}

export interface ToolRollup {
  name: string;
  calls: number;
  chars: number;
  images: number;
  cost: number;
}

export interface Rate {
  input: number;
  output: number;
}

export interface PriceTier extends Partial<Rate> {
  id: string;
  label: string;
}

export interface GraphMeta {
  totalCost: number;
  queryCount: number;
  sessionCount: number;
  projectCount: number;
  allProjects: Array<{ id: string; name: string; cost: number }>;
  prices: PriceTier[];
  tools: ToolRollup[];
  skipped: number;
  unknownModels: string[];
  pricesAsOf: string;
  range: string;
}

export interface Graph {
  meta: GraphMeta;
  projects: GraphProject[];
}

export type Range = '7d' | '30d' | '90d' | 'all';

/// ─── Insight cards ──────────────────────────────────────────────────────────
/// A discriminated union: the renderer switches on `kind`, and a card added here
/// without a branch there stops compiling.

export interface CacheHealthCard {
  kind: 'cache-health';
  title: string;
  ratio: number;
  headline: string;
  body: string;
}

export interface TopQueriesCard {
  kind: 'top-queries';
  title: string;
  items: Array<{ id: string; promptPreview: string; cost: number; project: string }>;
}

export interface ModelMixCard {
  kind: 'model-mix';
  title: string;
  items: Array<{ model: string; cost: number }>;
  candidates: { count: number; cost: number; body: string };
}

export interface ExpensiveSessionsCard {
  kind: 'expensive-sessions';
  title: string;
  items: Array<{ id: string; project: string; cost: number; queries: number }>;
  body: string;
}

export interface SubagentShareCard {
  kind: 'subagent-share';
  title: string;
  cost: number;
  share: number;
  body: string;
}

export interface WhatIfCard {
  kind: 'what-if';
  title: string;
  actual: number;
  options: Array<PriceTier & { cost: number }>;
  body: string;
}

export interface ToolWeightCard {
  kind: 'tool-weight';
  title: string;
  items: ToolRollup[];
  body: string;
}

export interface CommitsCard {
  kind: 'commits';
  title: string;
  commits: number;
  cost: number;
  perCommit: number | null;
  items: Array<{ project: string; commits: number; cost: number }>;
  body: string;
}

export interface TrendCard {
  kind: 'trend';
  title: string;
  thisWeek: number;
  lastWeek: number;
}

export interface ProjectTrendCard {
  kind: 'project-trend';
  title: string;
  items: Array<{ id: string; project: string; cost: number; days: number[] }>;
}

export type InsightCard =
  | CacheHealthCard
  | TopQueriesCard
  | ModelMixCard
  | ExpensiveSessionsCard
  | SubagentShareCard
  | WhatIfCard
  | ToolWeightCard
  | CommitsCard
  | TrendCard
  | ProjectTrendCard;

export interface Insights {
  cards: InsightCard[];
}

/// ─── Licensing ──────────────────────────────────────────────────────────────

export interface LicenseResult {
  pro: boolean;
  reason?: string;
  email?: string;
  updatesUntil?: string;
  source?: string;
}

/// What `/api/query/:id` answers with: the full prompt and the token split for one
/// star. The graph carries only a 120-character preview, so the panel fetches this.
export interface QueryDetail {
  id: string;
  prompt: string;
  ts: string | null;
  model: string | null;
  tokens: TokenTotals;
  subagentTokens: TokenTotals;
  error?: string;
}
