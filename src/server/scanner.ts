import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { readdir } from 'node:fs/promises';
import { join, basename, dirname } from 'node:path';
import { redactSecrets } from './redact.js';
import type {
  ContentBlock,
  DiscoveredProject,
  LogEntry,
  LogMessage,
  Query,
  ScannedSession,
  TokenTotals,
  ToolUse,
  Usage,
  UsageEvent,
} from '../types.js';

function promptText(message: LogMessage | undefined): string | null {
  const c = message?.content;
  let text: string | null = null;
  if (typeof c === 'string') text = c.trim() || null;
  else if (Array.isArray(c)) {
    if (c.some((b) => b?.type === 'tool_result')) return null;
    text = c.filter((b) => b?.type === 'text').map((b) => b.text ?? '').join('\n').trim() || null;
  }
  if (text === null) return null;
  // attachment markers carry a full local path and crowd out the actual prompt in previews
  text = text.replace(/\[Image(?: #\d+)?(?::[^\]]*)?\]/g, '[image]').replace(/\s+/g, ' ').trim();
  return redactSecrets(text) || null;
}

// Harness-injected turns (task notifications, skill preambles, hook output, command stdout)
// arrive as user messages but nobody typed them. Their cost belongs to the prompt that
// triggered them, so they continue the current query instead of starting a new one.
const INJECTED = [
  /^<task-notification>/,
  /^<system-reminder>/,
  /^<local-command-(caveat|stdout)>/,
  /^<command-(name|message|args)>/,
  /^Base directory for this skill:/,
  /^Caveat: The messages below were generated/,
  /^\[Request interrupted/,
  /^This session is being continued from a previous conversation/,
];
const isInjected = (text: string) => INJECTED.some((re) => re.test(text));

const zeroTokens = (): TokenTotals => ({ in: 0, out: 0, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0 });

interface ResultSize {
  chars: number;
  images: number;
}

/// How much text a tool result carried back. Tool output is the quiet half of a bill:
/// it never appears in the prompt but every character of it becomes context.
function resultSize(block: ContentBlock | undefined): ResultSize {
  const c = block?.content;
  if (typeof c === 'string') return { chars: c.length, images: 0 };
  if (Array.isArray(c))
    return {
      chars: c.reduce((a, b) => a + (typeof b?.text === 'string' ? b.text.length : 0), 0),
      images: c.filter((b) => b?.type === 'image').length,
    };
  return { chars: 0, images: 0 };
}

function noteTool(q: Query, name: string, calls: number, size: ResultSize): void {
  const t: ToolUse = (q.tools[name] ||= { calls: 0, chars: 0, images: 0 });
  t.calls += calls;
  t.chars += size.chars;
  t.images += size.images;
}

function addUsage(t: TokenTotals, u: Usage): void {
  t.in += u.input_tokens || 0;
  t.out += u.output_tokens || 0;
  t.cacheRead += u.cache_read_input_tokens || 0;
  const cc = u.cache_creation;
  // The flat field is the sum of both TTLs; the nested block is the only place the split
  // survives, and the 1h slice bills at 2x input where the 5m slice bills at 1.25x.
  t.cacheWrite += cc
    ? (cc.ephemeral_5m_input_tokens || 0) + (cc.ephemeral_1h_input_tokens || 0)
    : u.cache_creation_input_tokens || 0;
  t.cacheWrite1h += cc ? cc.ephemeral_1h_input_tokens || 0 : 0;
}

// Attribution follows file order. Walking the parentUuid graph would be stricter, but it
// has not been needed — revisit if mis-attribution ever shows up in practice.
function attributeQueries(entries: LogEntry[], sessionId = ''): Query[] {
  const queries: Query[] = [];
  let current: Query | null = null;
  const pending: UsageEvent[] = []; // usage events seen before any prompt

  const applyEvent = (q: Query, ev: UsageEvent) => {
    q.usageEvents.push(ev);
    addUsage(q.tokens, ev.usage);
    if (ev.sidechain) addUsage(q.subagentTokens, ev.usage);
    if (!ev.sidechain && ev.model) q.model = ev.model;
  };

  const toolNames = new Map<string, string>(); // tool_use id -> name, so results can be attributed

  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    const blocks = Array.isArray(e.message?.content) ? e.message.content : [];
    if (e.type === 'user') {
      for (const b of blocks)
        if (b?.type === 'tool_result' && current)
          noteTool(current, (b.tool_use_id && toolNames.get(b.tool_use_id)) || 'unknown', 0, resultSize(b));
    }
    if (e.type === 'assistant') {
      for (const b of blocks)
        if (b?.type === 'tool_use') {
          if (b.id && b.name) toolNames.set(b.id, b.name);
          if (current) noteTool(current, b.name ?? 'unknown', 1, { chars: 0, images: 0 });
        }
    }
    if (e.type === 'user' && !e.isSidechain) {
      const prompt = promptText(e.message);
      if (prompt && !(current && isInjected(prompt))) {
        current = {
          id: e.uuid || `${sessionId}:${i}`,
          prompt,
          ts: e.timestamp || null,
          model: null,
          tokens: zeroTokens(),
          subagentTokens: zeroTokens(),
          usageEvents: [],
          tools: {},
        };
        queries.push(current);
        while (pending.length) applyEvent(current, pending.shift()!);
      }
      continue;
    }
    const usage = e.message?.usage;
    if (e.type === 'assistant' && usage) {
      const ev: UsageEvent = {
        model: e.message?.model ?? null,
        usage,
        sidechain: !!e.isSidechain,
        ts: e.timestamp || null,
      };
      if (current) applyEvent(current, ev);
      else pending.push(ev);
    }
  }

  if (!queries.length && pending.length) {
    const q: Query = {
      id: `${sessionId}:overhead`,
      prompt: '(session overhead)',
      ts: pending[0].ts,
      model: null,
      tokens: zeroTokens(),
      subagentTokens: zeroTokens(),
      usageEvents: [],
      tools: {},
    };
    queries.push(q);
    for (const ev of pending) applyEvent(q, ev);
  }
  return queries;
}

async function readEntries(filePath: string): Promise<{ entries: LogEntry[]; skipped: number }> {
  const entries: LogEntry[] = [];
  let skipped = 0;
  const rl = createInterface({ input: createReadStream(filePath), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.trim()) continue;
    try {
      entries.push(JSON.parse(line) as LogEntry);
    } catch {
      skipped++;
    }
  }
  return { entries, skipped };
}

export async function scanSession(filePath: string): Promise<ScannedSession> {
  const sessionId = basename(filePath, '.jsonl');
  const { entries, skipped } = await readEntries(filePath);
  const queries = attributeQueries(entries, sessionId);
  let totalSkipped = skipped;

  // subagent transcripts live in <dir>/<sessionId>/subagents/*.jsonl (newer Claude Code)
  const subDir = join(dirname(filePath), sessionId, 'subagents');
  const subFiles = (await readdir(subDir).catch(() => [] as string[]))
    .filter((f) => f.endsWith('.jsonl'))
    .map((f) => join(subDir, f));
  for (const sf of subFiles) {
    const sub = await readEntries(sf);
    totalSkipped += sub.skipped;
    const events: UsageEvent[] = sub.entries
      .filter((e) => e.type === 'assistant' && e.message?.usage)
      .map((e) => ({
        model: e.message?.model ?? null,
        usage: e.message!.usage!,
        sidechain: true,
        ts: e.timestamp || null,
      }));
    if (!events.length) continue;
    // attribute to the query active when the subagent started (latest query.ts <= first event ts)
    const startTs = sub.entries.find((e) => e.timestamp)?.timestamp || events[0].ts;
    let target: Query | undefined = queries[queries.length - 1];
    if (startTs) {
      for (const q of queries) if (q.ts && q.ts <= startTs) target = q;
    }
    if (!target) continue;
    for (const ev of events) {
      target.usageEvents.push(ev);
      addUsage(target.tokens, ev.usage);
      addUsage(target.subagentTokens, ev.usage);
    }
  }

  return { sessionId, startedAt: queries[0]?.ts || null, queries, skipped: totalSkipped };
}

export async function discoverProjects(rootDir: string): Promise<DiscoveredProject[]> {
  const projects: DiscoveredProject[] = [];
  let dirs;
  try {
    dirs = await readdir(rootDir, { withFileTypes: true });
  } catch {
    return projects;
  }
  for (const d of dirs) {
    if (!d.isDirectory()) continue;
    const path = join(rootDir, d.name);
    const files = (await readdir(path).catch(() => [] as string[]))
      .filter((f) => f.endsWith('.jsonl'))
      .map((f) => join(path, f));
    if (files.length) projects.push({ slug: d.name, path, files });
  }
  return projects;
}
