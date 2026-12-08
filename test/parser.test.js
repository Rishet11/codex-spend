const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  calculateCost,
  cleanPrompt,
  getPricing,
  normalizeReasoningLevel,
  parseAllSessions,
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
  assert.equal(getPricing('gpt-5.4-next').unknown, true);
  assert.equal(getPricing('constructor').unknown, true);
});

test('calculateCost separates cached input from uncached input', () => {
  const cost = calculateCost('gpt-5.4', 1_000_000, 200_000, 100_000, 50_000);

  assert.equal(cost, 4.3);
  assert.equal(calculateCost('gpt-5.4', 0, 0, 0, 0), 0);
  assert.equal(calculateCost('future-model', 1_000_000, 0, 0, 0), null);
});

test('parseAllSessions keeps all rollout usage and reports missing prices', async t => {
  const home = fs.mkdtempSync(path.join(__dirname, '.parser-test-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  t.mock.method(os, 'homedir', () => home);
  const sessionsDir = path.join(home, '.codex', 'sessions');
  const filename = 'rollout-2026-08-01T12-00-00-pricing-fixture.jsonl';
  const rollout = path.join(sessionsDir, filename);
  fs.mkdirSync(sessionsDir, { recursive: true });
  fs.copyFileSync(path.join(__dirname, 'fixtures', filename), rollout);
  const options = { stateDbPath: path.join(home, 'missing.sqlite') };

  const data = await parseAllSessions(options);
  assert.equal(data.sessions.length, 1);
  const [session] = data.sessions;
  assert.equal(session.firstPrompt, 'Check the parser.');
  assert.equal(session.project, '/example/project');
  assert.deepEqual(session.queries.map(q => [q.model, q.cost]), [
    ['gpt-5.4', 4.3],
    ['gpt-5.4-next', null],
    ['future-model', null],
    ['future-model', null],
  ]);
  assert.equal(data.totals.totalTokens, 1_150_100);
  assert.equal(data.totals.totalCacheReadTokens, 200_000);
  assert.equal(data.totals.totalOutputTokens, 100_006);
  assert.equal(data.totals.totalReasoningTokens, 50_004);
  assert.equal(data.totals.cacheSavings, 0.45);
  assert.equal(session.cost, null);
  assert.equal(data.totals.totalCost, null);
  assert.equal(data.totals.weekOverWeek, 'Unknown');
  assert.equal(data.dailyUsage[0].cost, null);
  assert.equal(data.projectBreakdown[0].cost, null);
  assert.deepEqual(data.totals.unpricedModels, ['future-model', 'gpt-5.4-next']);
  assert.deepEqual(data.modelBreakdown.map(m => m.cost), [4.3, null, null]);
  assert.deepEqual(data.topPromptsByCost.map(p => p.cost), [4.3]);
  assert.equal(data.topPromptsByTokens.length, 4);

  // Keep the priced turn and check that a full estimate is available again.
  const pricedTurn = fs.readFileSync(rollout, 'utf8').split('\n').slice(0, 4).join('\n');
  fs.writeFileSync(rollout, pricedTurn);
  const pricedData = await parseAllSessions(options);
  assert.deepEqual(pricedData.totals.unpricedModels, []);
  assert.equal(pricedData.totals.totalCost, 4.3);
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
