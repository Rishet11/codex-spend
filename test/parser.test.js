const test = require('node:test');
const assert = require('node:assert/strict');

const {
  calculateCost,
  cleanPrompt,
  getPricing,
  normalizeReasoningLevel,
  resolveContextLimit,
  wordCount,
} = require('../src/parser');

test('getPricing recognizes versioned model names', () => {
  const pricing = getPricing('openai/gpt-5.4-mini-2026-08-01');

  assert.equal(pricing.input, 0.75 / 1e6);
  assert.equal(pricing.cacheRead, 0.075 / 1e6);
  assert.equal(pricing.unknown, undefined);
});

test('getPricing marks unknown models instead of inventing a price', () => {
  assert.equal(getPricing('future-model').unknown, true);
});

test('calculateCost separates cached input from uncached input', () => {
  const cost = calculateCost('gpt-5.4', 1_000_000, 200_000, 100_000, 50_000);

  assert.equal(cost, 4.3);
  assert.equal(calculateCost('future-model', 1_000_000, 0, 0, 0), 0);
});

test('cleanPrompt extracts the user request from an IDE preamble', () => {
  const prompt = '# Context from my IDE setup:\nfiles...\n## My request for Codex:\nFix the parser.';

  assert.equal(cleanPrompt(prompt), 'Fix the parser.');
});

test('cleanPrompt ignores injected instruction blocks', () => {
  assert.equal(cleanPrompt('# AGENTS.md instructions\nDo work'), '(No Prompt)');
  assert.equal(cleanPrompt('<environment_context>local</environment_context>'), '(No Prompt)');
  assert.equal(cleanPrompt('<INSTRUCTIONS>rules</INSTRUCTIONS>'), '(No Prompt)');
  assert.equal(cleanPrompt(''), '(No Prompt)');
});

test('normalizeReasoningLevel accepts numeric and textual forms', () => {
  assert.equal(normalizeReasoningLevel(1), 'low');
  assert.equal(normalizeReasoningLevel('med'), 'medium');
  assert.equal(normalizeReasoningLevel('VERY HIGH'), 'very_high');
  assert.equal(normalizeReasoningLevel('unsupported'), null);
});

test('resolveContextLimit handles exact and compatible model names', () => {
  const limits = {
    'gpt-5.3-codex': 128_000,
    'gpt-5.1-codex-max': 256_000,
  };

  assert.equal(resolveContextLimit('gpt-5.3-codex', limits), 128_000);
  assert.equal(resolveContextLimit('custom-codex-max', limits), 256_000);
  assert.equal(resolveContextLimit('unknown', limits), null);
});

test('wordCount handles whitespace and non-string values', () => {
  assert.equal(wordCount(' one\n two   three '), 3);
  assert.equal(wordCount(null), 0);
});
