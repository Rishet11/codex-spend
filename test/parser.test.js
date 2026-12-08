const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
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

function setupRollouts(t) {
  const home = fs.mkdtempSync(path.join(__dirname, '.parser-test-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  t.mock.method(os, 'homedir', () => home);
  const sessionsDir = path.join(home, '.codex', 'sessions');
  fs.mkdirSync(sessionsDir, { recursive: true });
  return { sessionsDir, options: { stateDbPath: path.join(home, 'state.sqlite') } };
}

function writeRollout(sessionsDir, id, events) {
  const file = path.join(sessionsDir, `rollout-2026-08-01T12-00-00-${id}.jsonl`);
  fs.writeFileSync(file, events.map(event => JSON.stringify(event)).join('\n'));
  return file;
}

function turnContext(model) {
  return { type: 'turn_context', payload: { model } };
}

function userMessage(text) {
  return { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } };
}

function tokenCount(input, output = 0, cached = 0, reasoning = 0) {
  const usage = { input_tokens: input, output_tokens: output, cached_input_tokens: cached, reasoning_output_tokens: reasoning };
  return { type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: usage } } };
}

test('parseAllSessions keeps all rollout usage and reports missing prices', async t => {
  const { sessionsDir, options } = setupRollouts(t);
  const filename = 'rollout-2026-08-01T12-00-00-pricing-fixture.jsonl';
  const rollout = path.join(sessionsDir, filename);
  fs.copyFileSync(path.join(__dirname, 'fixtures', filename), rollout);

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

test('parseAllSessions prices each model used within a prompt', async t => {
  const { sessionsDir, options } = setupRollouts(t);
  writeRollout(sessionsDir, 'mixed-models', [
    turnContext('future-model'), userMessage('Mixed pricing.'), tokenCount(100, 8, 10, 2),
    turnContext('gpt-5.4'), tokenCount(100, 8, 10, 2), tokenCount(300, 20, 30, 5),
    userMessage('Two priced models.'), tokenCount(400, 27, 40, 7),
    turnContext('gpt-5.5'), tokenCount(700, 49, 90, 14),
    turnContext('gpt-5.4'), tokenCount(750, 52, 95, 15),
  ]);

  const data = await parseAllSessions(options);
  const secondPromptCost = calculateCost('gpt-5.4', 150, 15, 7, 3) + calculateCost('gpt-5.5', 300, 50, 15, 7);
  assert.deepEqual(data.sessions[0].queries.map(q => [q.totalTokens, q.cost]), [[320, null], [482, secondPromptCost]]);
  assert.deepEqual(data.totals.unpricedModels, ['future-model']);
  assert.equal(data.totals.totalCost, null);
  assert.equal(data.totals.cacheSavings, null);
  assert.deepEqual(data.topPromptsByCost.map(p => p.cost), [secondPromptCost]);

  const expected = [
    ['future-model', 100, null, 1],
    ['gpt-5.4', 350, calculateCost('gpt-5.4', 200, 20, 9, 3) + calculateCost('gpt-5.4', 150, 15, 7, 3), 2],
    ['gpt-5.5', 300, calculateCost('gpt-5.5', 300, 50, 15, 7), 1],
  ];
  for (const breakdown of [data.modelBreakdown, data.projectBreakdown[0].modelBreakdown]) {
    assert.deepEqual(breakdown.map(m => [m.model, m.inputTokens, m.cost, m.queryCount]).sort(), expected);
  }
});

test('cost leaderboard labels prompts with multiple contributing models', async t => {
  const { sessionsDir, options } = setupRollouts(t);
  writeRollout(sessionsDir, 'leaderboard-models', [
    turnContext('gpt-5.5'), userMessage('Mixed prompt.'), tokenCount(100_000),
    turnContext('gpt-5.3-codex'), tokenCount(100_010),
    userMessage('Single-model prompt.'), tokenCount(100_020),
    turnContext('gpt-5.5'), tokenCount(100_020),
  ]);

  const { topPromptsByCost } = await parseAllSessions(options);
  assert.deepEqual(topPromptsByCost.map(p => [p.model, p.cost]), [
    ['Mixed models', 0.5000175],
    ['gpt-5.3-codex', 0.0000175],
  ]);
});

test('output and reasoning insights price the models that generated those tokens', async t => {
  const { sessionsDir, options } = setupRollouts(t);
  const highEffort = turnContext('gpt-5.5');
  highEffort.payload.collaboration_mode = { settings: { reasoning_effort: 'high' } };
  for (let i = 0; i < 6; i++) {
    writeRollout(sessionsDir, `mixed-output-${i}`, [
      turnContext('future-model'), userMessage('Check.'), tokenCount(1),
      highEffort, tokenCount(2, 7_000, 0, 3_000),
      turnContext('gpt-5.4'), tokenCount(3, 7_000, 0, 3_000),
    ]);
  }

  const { insights } = await parseAllSessions(options);
  assert.match(insights.find(insight => insight.id === 'output-optimization')?.title || '', /~\$0\.120 per reply/);
  assert.match(insights.find(insight => insight.id === 'reasoning-roi')?.title || '', /\$0\.54 estimated cost/);
});

test('model downgrade savings count only GPT-5.3 Codex usage', async t => {
  const { sessionsDir, options } = setupRollouts(t);
  for (let i = 0; i < 6; i++) {
    writeRollout(sessionsDir, `downgrade-${i}`, [
      turnContext('gpt-5.5'), userMessage('Quick check.'), tokenCount(100_000),
      turnContext('gpt-5.3-codex'), tokenCount(100_010),
    ]);
  }

  const downgrade = data => data.insights.find(insight => insight.id === 'model-downgrade');
  assert.equal(downgrade(await parseAllSessions(options)), undefined);

  for (let i = 0; i < 6; i++) {
    writeRollout(sessionsDir, `downgrade-${i}`, [
      turnContext('openai/gpt-5.3-codex-2026-08-01'), userMessage('Quick check.'), tokenCount(200_000, 100, 50_000, 40),
      turnContext(i === 0 ? 'future-model' : 'gpt-5.5'), tokenCount(300_000, 100, 50_000, 40),
    ]);
  }

  assert.equal(downgrade(await parseAllSessions(options))?.title, 'Model Downgrade Opportunity (save ~$1.40)');
});

test('first-message and short-reply insights use the cached input rate', async t => {
  const { sessionsDir, options } = setupRollouts(t);
  for (let i = 0; i < 4; i++) {
    writeRollout(sessionsDir, `cached-${i}`, [turnContext('gpt-5.4'), userMessage('Yes'), tokenCount(100_001, 0, 100_001)]);
  }

  const { totals, insights } = await parseAllSessions(options);
  assert.equal(totals.totalCost.toFixed(2), '0.10');
  assert.deepEqual(['tab-hoarder', 'one-word-reply'].map(id => insights.find(insight => insight.id === id)?.title), [
    'High input on first messages (~$0.10 estimated cost)',
    'The "One-Word Reply" Trap (~$0.10 estimated cost)',
  ]);
});

test('session insights remain visible with unknown costs', async t => {
  const { sessionsDir, options } = setupRollouts(t);
  const saturday = new Date(2026, 7, 1, 12).getTime() / 1000;
  const rows = [];
  for (let i = 0; i < 6; i++) {
    const rollout = writeRollout(sessionsDir, `weekend-${i}`, [
      turnContext(i === 0 ? 'future-model' : 'gpt-5.4'), userMessage('Quick check.'), tokenCount(100_000, 1),
    ]);
    rows.push(`('${i}', '${rollout.replaceAll("'", "''")}', ${saturday}, ${saturday + 60}, NULL, NULL, 100001, NULL, 0)`);
  }
  execFileSync('sqlite3', [options.stateDbPath, `
    CREATE TABLE threads (id, rollout_path, created_at, updated_at, model_provider, title, tokens_used, cwd, archived);
    INSERT INTO threads VALUES ${rows.join(', ')};
  `]);

  const ids = ['micro-tasking', 'weekend-warrior', 'abandoned-context'];
  const { insights } = await parseAllSessions(options);
  assert.deepEqual(ids.map(id => insights.find(insight => insight.id === id)?.title.includes('Unknown')), [true, true, true]);

  writeRollout(sessionsDir, 'weekend-0', [turnContext('gpt-5.4'), userMessage('Quick check.'), tokenCount(100_000, 1)]);
  const priced = await parseAllSessions(options);
  assert.deepEqual(ids.map(id => priced.insights.find(insight => insight.id === id)?.title.includes('$1.50')), [true, true, true]);
});

test('npm includes the screenshot linked from the README', () => {
  const screenshot = 'docs/preview_hero.png';
  assert.ok(require('../package.json').files.includes(screenshot));
  assert.ok(fs.existsSync(path.join(__dirname, '..', screenshot)));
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
