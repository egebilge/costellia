import type { PriceTier, Rate, TokenTotals, Usage } from '../types.js';

export const PRICES_AS_OF = '2026-08-17';

// USD per MTok, from platform.claude.com/docs/en/about-claude/pricing.
// Cache reads bill at 0.1x input, 5m writes at 1.25x, 1h writes at 2x.
// Longest prefix wins, so claude-opus-4-5 is matched before claude-opus-4.
type PriceRow = [prefix: string, input: number, output: number];

const PRICES: PriceRow[] = ([
  ['claude-fable-5', 10, 50],
  ['claude-mythos-5', 10, 50],
  ['claude-opus-5', 5, 25],
  ['claude-opus-4-8', 5, 25],
  ['claude-opus-4-7', 5, 25],
  ['claude-opus-4-6', 5, 25],
  ['claude-opus-4-5', 5, 25],
  ['claude-opus-4-1', 15, 75], // Opus 4.1 and Opus 4 kept the original, higher rates
  ['claude-opus-4', 15, 75],
  ['claude-sonnet-5', 2, 10], // launch price; the planned rise to $3/$15 was cancelled
  ['claude-sonnet-4', 3, 15], // covers 4, 4.5 and 4.6
  ['claude-haiku-4-5', 1, 5],
  ['claude-3-7-sonnet', 3, 15],
  ['claude-3-5-sonnet', 3, 15],
  ['claude-3-5-haiku', 0.8, 4],
  ['claude-3-opus', 15, 75],
  ['claude-3-sonnet', 3, 15],
  ['claude-3-haiku', 0.25, 1.25],
] as PriceRow[]).sort((a, b) => b[0].length - a[0].length);

/// The shortlist the "what if" comparison re-prices against — one live model per tier.
export const TIERS: PriceTier[] = [
  { id: 'claude-fable-5', label: 'Fable 5' },
  { id: 'claude-opus-5', label: 'Opus 5' },
  { id: 'claude-sonnet-5', label: 'Sonnet 5' },
  { id: 'claude-haiku-4-5', label: 'Haiku 4.5' },
];

/// Fast mode runs the same model at premium rates rather than at the model's own row,
/// so a `/fast` session priced off the standard table reads at half its real cost.
/// Only the tiers that offer fast mode appear here; anything else ignores `speed`.
const FAST_PRICES: Record<string, Rate> = {
  'claude-opus-5': { input: 10, output: 50 },
  'claude-opus-4-8': { input: 10, output: 50 },
};

export function rateOf(model: string | null | undefined, speed?: string | null): Rate | null {
  if (!model) return null;
  if (speed === 'fast') {
    const fast = Object.entries(FAST_PRICES)
      .sort((a, b) => b[0].length - a[0].length)
      .find(([prefix]) => model.startsWith(prefix));
    if (fast) return fast[1];
  }
  const row = PRICES.find(([prefix]) => model.startsWith(prefix));
  return row ? { input: row[1], output: row[2] } : null;
}

/// Prices the four tiers plus the raw table, so the browser can re-price without a round trip.
export function priceTable(): PriceTier[] {
  return TIERS.map((t) => ({ ...t, ...rateOf(t.id) }));
}

export function costOf(usage: Usage, model: string | null | undefined): number | null {
  const rate = rateOf(model, usage.speed);
  if (!rate) return null;
  const cc = usage.cache_creation;
  const w5m = cc ? cc.ephemeral_5m_input_tokens || 0 : usage.cache_creation_input_tokens || 0;
  const w1h = cc ? cc.ephemeral_1h_input_tokens || 0 : 0;
  return (
    ((usage.input_tokens || 0) * rate.input +
      (usage.output_tokens || 0) * rate.output +
      (usage.cache_read_input_tokens || 0) * 0.1 * rate.input +
      w5m * 1.25 * rate.input +
      w1h * 2 * rate.input) /
    1e6
  );
}

/// Same token counts, another model's rates. Cache writes are split by TTL: the 1-hour
/// slice bills at 2x input, the rest at 1.25x. Collapsing both into 1.25x understates
/// every option on a session that used 1-hour caching, which is most agent sessions.
export function repriceTokens(tokens: TokenTotals, model: string): number | null {
  const rate = rateOf(model);
  if (!rate) return null;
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
