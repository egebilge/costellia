import { test } from 'node:test';
import assert from 'node:assert/strict';
import { costOf, repriceTokens, PRICES_AS_OF } from './model-costs.js';

test('opus-5 exact figure with cache TTL breakdown', () => {
  const usage = {
    input_tokens: 1000,
    output_tokens: 2000,
    cache_read_input_tokens: 10000,
    cache_creation_input_tokens: 5000,
    cache_creation: { ephemeral_5m_input_tokens: 1000, ephemeral_1h_input_tokens: 4000 },
  };
  // in: 1000*5 + out: 2000*25 + read: 10000*0.5 + w5m: 1000*6.25 + w1h: 4000*10, all /1e6
  const expected = (1000 * 5 + 2000 * 25 + 10000 * 0.5 + 1000 * 6.25 + 4000 * 10) / 1e6;
  assert.equal(costOf(usage, 'claude-opus-5'), expected);
});

test('missing cache_creation breakdown treated as 5m', () => {
  const usage = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 1000 };
  assert.equal(costOf(usage, 'claude-opus-5'), (1000 * 6.25) / 1e6);
});

test('prefix match tolerates suffixes', () => {
  const usage = { input_tokens: 1e6, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
  assert.equal(costOf(usage, 'claude-opus-5-20990101'), 5);
  assert.equal(costOf(usage, 'claude-haiku-4-5-20251001'), 1);
});

test('unknown model returns null', () => {
  const usage = { input_tokens: 100, output_tokens: 100, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
  assert.equal(costOf(usage, 'gpt-9'), null);
  assert.equal(costOf(usage, '<synthetic>'), null);
  assert.equal(costOf(usage, undefined), null);
});

test('exports pricesAsOf date', () => {
  assert.match(PRICES_AS_OF, /^\d{4}-\d{2}-\d{2}$/);
});

test('fast mode bills the premium rate, not the model row', () => {
  const usage = { input_tokens: 1e6, output_tokens: 1e6, speed: 'fast' };
  assert.equal(costOf(usage, 'claude-opus-5'), 10 + 50);
  assert.equal(costOf(usage, 'claude-opus-4-8'), 10 + 50);
  // standard, and anything that is not the string 'fast', keeps the model row
  assert.equal(costOf({ ...usage, speed: 'standard' }, 'claude-opus-5'), 5 + 25);
  assert.equal(costOf({ input_tokens: 1e6, output_tokens: 1e6 }, 'claude-opus-5'), 5 + 25);
});

test('fast mode on a tier that has none falls back to the model row', () => {
  const usage = { input_tokens: 1e6, output_tokens: 0, speed: 'fast' };
  assert.equal(costOf(usage, 'claude-sonnet-5'), 2);
});

test('reprice splits cache writes by TTL', () => {
  const tokens = { in: 0, out: 0, cacheRead: 0, cacheWrite: 1e6, cacheWrite1h: 1e6 };
  // all-1h at opus-5: 1e6 * 5 * 2 / 1e6 = 10, not the 6.25 a flat 1.25x would give
  assert.equal(repriceTokens(tokens, 'claude-opus-5'), 10);
  assert.equal(repriceTokens({ ...tokens, cacheWrite1h: 0 }, 'claude-opus-5'), 6.25);
  // half and half
  assert.equal(repriceTokens({ ...tokens, cacheWrite1h: 5e5 }, 'claude-opus-5'), 5e5 * 1.25 * 5 / 1e6 + 5e5 * 2 * 5 / 1e6);
});

test('reprice tolerates a 1h slice larger than the total without going negative', () => {
  const tokens = { in: 0, out: 0, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 1e6 };
  assert.equal(repriceTokens(tokens, 'claude-opus-5'), 10);
});

test('older Claude 3 models have prices on file', () => {
  const usage = { input_tokens: 1e6, output_tokens: 0 };
  assert.equal(costOf(usage, 'claude-3-7-sonnet-20250219'), 3);
  assert.equal(costOf(usage, 'claude-3-haiku-20240307'), 0.25);
  assert.equal(costOf(usage, 'claude-3-sonnet-20240229'), 3);
  assert.equal(costOf(usage, 'claude-3-opus-20240229'), 15);
});
