const fs = require('fs');
const path = require('path');
const os = require('os');
const readline = require('readline');
const { spawnSync } = require('child_process');

const MODEL_PRICING = {
  // Codex Primary Models
  'gpt-5.5': { input: 5.00 / 1e6, cacheRead: 0.50 / 1e6, output: 30.00 / 1e6, reasoningResult: 30.00 / 1e6 },
  'gpt-5.4': { input: 2.50 / 1e6, cacheRead: 0.25 / 1e6, output: 15.00 / 1e6, reasoningResult: 15.00 / 1e6 },
  'gpt-5.3-codex': { input: 1.75 / 1e6, cacheRead: 0.175 / 1e6, output: 14.00 / 1e6, reasoningResult: 14.00 / 1e6 },
  'gpt-5.2-codex': { input: 1.75 / 1e6, cacheRead: 0.175 / 1e6, output: 14.00 / 1e6, reasoningResult: 14.00 / 1e6 },
  'gpt-5.1-codex-max': { input: 1.25 / 1e6, cacheRead: 0.125 / 1e6, output: 10.00 / 1e6, reasoningResult: 10.00 / 1e6 },
  'gpt-5.2': { input: 1.75 / 1e6, cacheRead: 0.175 / 1e6, output: 14.00 / 1e6, reasoningResult: 14.00 / 1e6 },

  // Codex Mini Models
  'gpt-5.4-mini': { input: 0.75 / 1e6, cacheRead: 0.075 / 1e6, output: 4.50 / 1e6, reasoningResult: 4.50 / 1e6 },
  'gpt-5.1-codex-mini': { input: 0.25 / 1e6, cacheRead: 0.025 / 1e6, output: 2.00 / 1e6, reasoningResult: 2.00 / 1e6 },
};

// Fallback pricing for unknown codex models. Indicates pricing is unavailable.
const DEFAULT_PRICING = { input: 0, cacheRead: 0, output: 0, reasoningResult: 0, unknown: true };
const DEFAULT_CONTEXT_LIMITS = {
  'gpt-5.5': 1050000,
  'gpt-5.4': 128000,
  'gpt-5.3-codex': 128000,
  'gpt-5.2-codex': 128000,
  'gpt-5.1-codex-max': 128000,
  'gpt-5.4-mini': 128000,
  'gpt-5.1-codex-mini': 128000,
  'gpt-5.2': 128000,
};

let cachedContextLimits = null;

function getPricing(model) {
  if (!model) return DEFAULT_PRICING;
  const m = model.toLowerCase();
  
  if (m.includes('5.5')) return MODEL_PRICING['gpt-5.5'];
  if (m.includes('5.4-mini') || (m.includes('5.4') && m.includes('mini'))) return MODEL_PRICING['gpt-5.4-mini'];
  if (m.includes('5.4')) return MODEL_PRICING['gpt-5.4'];
  if (m.includes('5.3')) return MODEL_PRICING['gpt-5.3-codex'];
  if (m.includes('codex-mini')) return MODEL_PRICING['gpt-5.1-codex-mini'];
  if (m.includes('codex-max')) return MODEL_PRICING['gpt-5.1-codex-max'];
  if (m.includes('5.2-codex')) return MODEL_PRICING['gpt-5.2-codex'];
  if (m.includes('5.2')) return MODEL_PRICING['gpt-5.2'];
  
  return DEFAULT_PRICING;
}

function getCodexDir() {
  return path.join(os.homedir(), '.codex');
}

function getLatestStateDb(overridePath = null) {
  if (overridePath) return overridePath;
  const codexDir = getCodexDir();
  let latest = -1;
  try {
    if (fs.existsSync(codexDir)) {
      const files = fs.readdirSync(codexDir);
      for (const f of files) {
        const match = f.match(/^state_(\d+)\.sqlite$/);
        if (match) {
          const num = parseInt(match[1], 10);
          if (num > latest) latest = num;
        }
      }
      
      // Fallback for newer/different structures (e.g. sqlite/codex-dev.db)
      if (latest === -1) {
        const altPath = path.join(codexDir, 'sqlite', 'codex-dev.db');
        if (fs.existsSync(altPath)) return altPath;
      }
    }
  } catch(e) {}
  return path.join(codexDir, `state_${latest === -1 ? 0 : latest}.sqlite`);
}

function q(sql, dbPath) {
  try {
    const r = spawnSync("sqlite3", ["-json", dbPath, sql], { encoding: "utf8" });
    if (r.error) {
      if (r.error.code === 'ENOENT') {
        throw new Error(
          'Missing required dependency: sqlite3 CLI was not found on your system. Install sqlite3 and retry. macOS: brew install sqlite; Ubuntu/Debian: sudo apt-get install sqlite3; Windows: choco install sqlite'
        );
      }
      throw r.error;
    }
    if (r.status !== 0) {
      const stderr = (r.stderr || '').trim();
      throw new Error(`Failed to read Codex state DB with sqlite3. ${stderr || 'Unknown sqlite3 error.'}`);
    }
    const out = r.stdout ? r.stdout.trim() : "";
    return out ? JSON.parse(out) : [];
  } catch (e) {
    throw e;
  }
}

function getStateDbOverride() {
  return process.env.CODEX_SPEND_STATE_DB || null;
}

function getModelContextLimits() {
  if (cachedContextLimits) return cachedContextLimits;

  const limits = { ...DEFAULT_CONTEXT_LIMITS };
  try {
    const cachePath = path.join(getCodexDir(), 'models_cache.json');
    if (fs.existsSync(cachePath)) {
      const parsed = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
      const models = Array.isArray(parsed?.models) ? parsed.models : [];
      for (const model of models) {
        const slug = String(model?.slug || '').toLowerCase().trim();
        const contextWindow = Number(model?.context_window || 0);
        if (slug && Number.isFinite(contextWindow) && contextWindow > 0) {
          limits[slug] = contextWindow;
        }
      }
    }
  } catch {
    // Ignore model cache parsing issues and keep defaults
  }

  cachedContextLimits = limits;
  return limits;
}

function resolveContextLimit(model, limits) {
  if (!model) return null;
  const m = String(model).toLowerCase();
  if (limits[m]) return limits[m];
  if (m.includes('5.3') && limits['gpt-5.3-codex']) return limits['gpt-5.3-codex'];
  if (m.includes('codex-mini') && limits['gpt-5.1-codex-mini']) return limits['gpt-5.1-codex-mini'];
  if (m.includes('codex-max') && limits['gpt-5.1-codex-max']) return limits['gpt-5.1-codex-max'];
  if (m.includes('5.2-codex') && limits['gpt-5.2-codex']) return limits['gpt-5.2-codex'];
  if (m.includes('5.2') && limits['gpt-5.2']) return limits['gpt-5.2'];
  return null;
}

// Codex IDEs often inject massive context blocks before the actual user prompt
// e.g. "# Context from my IDE setup: ... ## My request for Codex: [Actual Prompt]"
// This function strips that out for a much cleaner dashboard UI
function cleanPrompt(text) {
  if (!text) return "(No Prompt)";
  
  // Look for the standard Codex IDE request delimiter
  const splitIdx = text.lastIndexOf("## My request for Codex:");
  if (splitIdx !== -1) {
    const extracted = text.substring(splitIdx + "## My request for Codex:".length).trim();
    if (extracted) return extracted;
  }
  
  const trimmed = text.trim();
  
  // Skip AGENTS.md instruction preambles (not real user prompts)
  if (trimmed.startsWith("# AGENTS.md")) return "(No Prompt)";
  
  // Skip environment_context XML blocks
  if (trimmed.startsWith("<environment_context>")) return "(No Prompt)";
  
  // Skip raw INSTRUCTIONS blocks
  if (trimmed.startsWith("<INSTRUCTIONS>")) return "(No Prompt)";
  
  return trimmed;
}

function normalizeReasoningLevel(level) {
  if (level === null || level === undefined) return null;

  if (typeof level === 'number') {
    if (level <= 1) return 'low';
    if (level === 2) return 'medium';
    if (level === 3) return 'high';
    return 'very_high';
  }

  const raw = String(level).trim().toLowerCase();
  if (!raw) return null;

  if (raw === 'low' || raw === '1') return 'low';
  if (raw === 'med' || raw === 'medium' || raw === '2') return 'medium';
  if (raw === 'high' || raw === '3') return 'high';
  if (raw === 'very high' || raw === 'very_high' || raw === 'veryhigh' || raw === '4') return 'very_high';

  return null;
}

function wordCount(text) {
  if (!text || typeof text !== 'string') return 0;
  const words = text.trim().split(/\s+/).filter(Boolean);
  return words.length;
}

async function parseSessionStream(filePath) {
  const queries = [];
  const stream = fs.createReadStream(filePath, { encoding: 'utf-8' });
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });

  let pendingPrompt = null;
  let continuations = 0;
  let maxRequestInputForPrompt = 0;
  
  let baselineTotalInput = 0;
  let baselineTotalOutput = 0;
  let baselineTotalCached = 0;
  let baselineReasoningOutput = 0;

  let currentTotalInput = 0;
  let currentTotalOutput = 0;
  let currentTotalCached = 0;
  let currentReasoningOutput = 0;

  let currentModel = null;
  let currentReasoningLevel = null;

  let lastSeenInput = 0;
  let lastSeenOutput = 0;

  // Metadata extracted from session_meta and first user message
  let sessionCwd = null;
  let firstUserPrompt = null;

  for await (const line of rl) {
    if (!line.trim()) continue;
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }

    // Extract cwd from session_meta (available in all Codex CLI versions)
    if (row.type === "session_meta" && row.payload) {
      sessionCwd = row.payload.cwd || null;
    }

    if (row.type === "turn_context" && row.payload?.model) {
      currentModel = row.payload.model;
    }
    
    // Also extract cwd from turn_context as fallback (in case session_meta is missing)
    if (row.type === "turn_context" && row.payload?.cwd && !sessionCwd) {
      sessionCwd = row.payload.cwd;
    }

    if (row.type === "turn_context" && row.payload?.collaboration_mode?.settings?.reasoning_effort) {
      currentReasoningLevel = normalizeReasoningLevel(row.payload.collaboration_mode.settings.reasoning_effort);
    }

    if (row.type === "event_msg" && row.payload?.type === "token_count" && row.payload?.info?.total_token_usage) {
      const u = row.payload.info.total_token_usage;
      currentTotalInput = u.input_tokens || 0;
      currentTotalOutput = u.output_tokens || 0;
      currentTotalCached = u.cached_input_tokens || 0;
      currentReasoningOutput = u.reasoning_output_tokens || 0;
    }

    if (row.type === "response_item" && row.payload?.type === "message" && row.payload?.role === "user") {
      if (pendingPrompt !== null) {
        const diffInput = currentTotalInput - baselineTotalInput;
        const diffOutput = currentTotalOutput - baselineTotalOutput;
        const diffCached = currentTotalCached - baselineTotalCached;
        const diffReasoning = currentReasoningOutput - baselineReasoningOutput;

        if (diffInput > 0 || diffOutput > 0) {
          queries.push({
            userPrompt: pendingPrompt,
            model: currentModel,
            reasoningLevel: currentReasoningLevel,
            inputTokens: diffInput,
            outputTokens: Math.max(0, diffOutput - diffReasoning), // don't double count
            cachedTokens: diffCached,
            reasoningTokens: diffReasoning,
            totalTokens: diffInput + diffOutput,
            requestInputTokens: maxRequestInputForPrompt,
            continuations: Math.max(0, continuations - 1)
          });
        }
      }

      const texts = (row.payload.content || []).filter(c => c.type === 'input_text' || c.type === 'text');
      const rawPrompt = texts.length > 0 ? texts.map(c => c.text).join('\n') : "";
      pendingPrompt = cleanPrompt(rawPrompt);
      
      // Capture first user prompt as potential title
      if (firstUserPrompt === null && pendingPrompt && pendingPrompt !== '(No Prompt)') {
        firstUserPrompt = pendingPrompt;
      }

      continuations = 0;
      maxRequestInputForPrompt = 0;
      baselineTotalInput = currentTotalInput;
      baselineTotalOutput = currentTotalOutput;
      baselineTotalCached = currentTotalCached;
      baselineReasoningOutput = currentReasoningOutput;
      
      lastSeenInput = 0;
      lastSeenOutput = 0;
    }
    
    // We still track last_token_usage deduplication just to count how many API calls were made ("continuations")
    if (row.type === "event_msg" && row.payload?.type === "token_count" && row.payload?.info?.last_token_usage) {
      const usage = row.payload.info.last_token_usage;
      const inTok = usage.input_tokens || 0;
      const outTok = usage.output_tokens || 0;
      if (inTok > maxRequestInputForPrompt) {
        maxRequestInputForPrompt = inTok;
      }
      
      if (inTok !== lastSeenInput || outTok !== lastSeenOutput) {
         lastSeenInput = inTok;
         lastSeenOutput = outTok;
         continuations++;
      }
    }
  }

  if (pendingPrompt !== null) {
    const diffInput = currentTotalInput - baselineTotalInput;
    const diffOutput = currentTotalOutput - baselineTotalOutput;
    const diffCached = currentTotalCached - baselineTotalCached;
    const diffReasoning = currentReasoningOutput - baselineReasoningOutput;

    if (diffInput > 0 || diffOutput > 0) {
      queries.push({
        userPrompt: pendingPrompt,
        model: currentModel,
        reasoningLevel: currentReasoningLevel,
        inputTokens: diffInput,
        outputTokens: Math.max(0, diffOutput - diffReasoning), // don't double count
        cachedTokens: diffCached,
        reasoningTokens: diffReasoning,
        totalTokens: diffInput + diffOutput,
        requestInputTokens: maxRequestInputForPrompt,
        continuations: Math.max(0, continuations - 1)
      });
    }
  }

  return { queries, sessionCwd, firstUserPrompt };
}

function calculateCost(model, inputTokens, cachedTokens, outputTokens, reasoningTokens) {
  const pricing = getPricing(model);
  if (pricing.unknown) return 0;
  const uncached = Math.max(0, inputTokens - cachedTokens);
  return (uncached * pricing.input) + (cachedTokens * pricing.cacheRead) + (outputTokens * pricing.output) + ((reasoningTokens || 0) * pricing.reasoningResult);
}

function getSessionsFromDirectory() {
  const sessionsDir = path.join(getCodexDir(), 'sessions');
  const threads = [];
  if (!fs.existsSync(sessionsDir)) return threads;
  function scanDir(dir) {
    try {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          scanDir(fullPath);
        } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
          // Extract timestamp + UUID from filename: rollout-2026-02-11T22-46-24-UUID.jsonl
          const match = entry.name.match(/^rollout-(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2})-(.+)\.jsonl$/);
          let createdAt = null;
          let id = entry.name;
          if (match) {
            const tsStr = match[1].replace(/T(\d{2})-(\d{2})-(\d{2})$/, 'T$1:$2:$3');
            createdAt = Math.floor(new Date(tsStr).getTime() / 1000);
            id = match[2];
          } else {
            createdAt = Math.floor(fs.statSync(fullPath).mtimeMs / 1000);
          }
          threads.push({ id, rollout_path: fullPath, created_at: createdAt, updated_at: createdAt, model_provider: null, title: null, tokens_used: 0, cwd: null });
        }
      }
    } catch(e) {}
  }
  scanDir(sessionsDir);
  return threads;
}

function dbHasTable(dbPath, tableName) {
  try {
    const tables = q("SELECT name FROM sqlite_master WHERE type='table'", dbPath);
    return tables.some(t => t.name === tableName);
  } catch(e) {
    return false;
  }
}

async function parseAllSessions(options = {}) {
  const dbPath = getLatestStateDb(options.stateDbPath || getStateDbOverride());
  let detectionSource = 'none';

  let threads = [];
  if (fs.existsSync(dbPath) && dbHasTable(dbPath, 'threads')) {
    // Primary path: DB with threads table (standard Codex CLI)
    threads = q(`
      SELECT id, rollout_path, created_at, updated_at, model_provider, title, tokens_used, cwd
      FROM threads
      WHERE archived = 0
      ORDER BY tokens_used DESC
    `, dbPath);
    detectionSource = 'sqlite';
  } else {
    // Fallback: scan ~/.codex/sessions/**/*.jsonl directly
    threads = getSessionsFromDirectory();
    detectionSource = threads.length > 0 ? 'directory' : 'none';
  }

  const sessions = [];
  
  const dailyMap = {};
  const modelMap = {};
  const allPrompts = [];

  const validThreads = threads.filter(t => t.rollout_path && fs.existsSync(t.rollout_path));
  
  // Process in concurrent chunks of 10 to avoid EMFILE and sequential chokepoint
  for (let i = 0; i < validThreads.length; i += 10) {
    const chunk = validThreads.slice(i, i + 10);
    await Promise.all(chunk.map(async (t) => {
      const result = await parseSessionStream(t.rollout_path);
      const queries = result.queries;

      // Enrich directory-scanned threads with metadata extracted from JSONL
      if (!t.cwd && result.sessionCwd) t.cwd = result.sessionCwd;
      if (!t.title && result.firstUserPrompt) t.title = result.firstUserPrompt;

    const totalCacheRead = queries.reduce((sum, q) => sum + (q.cachedTokens || 0), 0);
    const totalInput = queries.reduce((sum, q) => sum + (q.inputTokens || 0), 0);
    const totalOutput = queries.reduce((sum, q) => sum + (q.outputTokens || 0), 0);
    const totalReasoning = queries.reduce((sum, q) => sum + (q.reasoningTokens || 0), 0);
    
    // Formatting local timezone date
    const localDate = new Date(t.created_at * 1000);
    const date = `${localDate.getFullYear()}-${String(localDate.getMonth() + 1).padStart(2, '0')}-${String(localDate.getDate()).padStart(2, '0')}`;
    
    const durationOffset = (t.updated_at || t.created_at) - t.created_at;
    const durationStr = durationOffset > 0 ? `${(durationOffset / 60).toFixed(1)} mins` : "N/A";

    // Label sessions by majority model usage for display.
    let model = t.model_provider || "unknown";
    if (queries.length > 0) {
      const modelCounts = {};
      for (const q of queries) {
        if (!q.model) continue;
        modelCounts[q.model] = (modelCounts[q.model] || 0) + 1;
      }
      const ranked = Object.entries(modelCounts).sort((a, b) => b[1] - a[1]);
      if (ranked.length > 0) {
        model = ranked[0][0];
      } else if (queries[queries.length - 1].model) {
        model = queries[queries.length - 1].model;
      }
    }
    // Determine the predominant reasoning level for the session
    let reasoningLevel = "none";
    if (queries.length > 0) {
      const counts = {};
      let maxCount = 0;
      let maxPriority = -1;
      const priority = { low: 1, medium: 2, high: 3, very_high: 4 };
      for (const q of queries) {
        const normalized = normalizeReasoningLevel(q.reasoningLevel);
        if (!normalized) continue;
        counts[normalized] = (counts[normalized] || 0) + 1;
        const curCount = counts[normalized];
        const curPriority = priority[normalized] || 0;
        if (curCount > maxCount || (curCount === maxCount && curPriority > maxPriority)) {
          maxCount = curCount;
          maxPriority = curPriority;
          reasoningLevel = normalized;
        }
      }
    }
    const totalTokens = totalInput + totalOutput + totalReasoning;
    const sessionCost = queries.reduce((sum, q) => {
      const pricedModel = q.model || model;
      return sum + calculateCost(pricedModel, q.inputTokens || 0, q.cachedTokens || 0, q.outputTokens || 0, q.reasoningTokens || 0);
    }, 0);

    sessions.push({
      sessionId: t.id,
      firstPrompt: t.title || "Untitled",
      project: t.cwd,
      createdAt: t.created_at ? (t.created_at * 1000) : null,
      updatedAt: t.updated_at ? (t.updated_at * 1000) : null,
      date: date,
      duration: durationStr,
      model: model,
      reasoningLevel: reasoningLevel,
      queryCount: queries.length,
      queries: queries,
      totalTokens: totalTokens,
      inputTokens: totalInput,
      outputTokens: totalOutput,
      cachedTokens: totalCacheRead,
      reasoningTokens: totalReasoning,
      cost: sessionCost
    });
    
    // Process Daily Usage
    if (!dailyMap[date]) {
        dailyMap[date] = { date, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, reasoningTokens: 0, totalTokens: 0, cost: 0, sessions: 0, queries: 0 };
    }
    dailyMap[date].inputTokens += totalInput;
    dailyMap[date].outputTokens += totalOutput;
    dailyMap[date].cacheReadTokens += totalCacheRead;
    dailyMap[date].reasoningTokens += totalReasoning;
    dailyMap[date].totalTokens += totalTokens;
    dailyMap[date].cost += sessionCost;
    dailyMap[date].sessions += 1;
    dailyMap[date].queries += queries.length;

    // Process Model Stats and Top Prompts per-query accurately
    for (const q of queries) {
        const qModel = q.model || model; // fall back to session model
        if (!modelMap[qModel]) {
            modelMap[qModel] = { model: qModel, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, reasoningTokens: 0, totalTokens: 0, cost: 0, queryCount: 0, unknownPricing: false };
        }
        
        const qPricing = getPricing(qModel);
        if (qPricing.unknown) modelMap[qModel].unknownPricing = true;
        const qUncached = Math.max(0, q.inputTokens - q.cachedTokens);
        const qCost = qPricing.unknown ? 0 : (qUncached * qPricing.input) + (q.cachedTokens * qPricing.cacheRead) + (q.outputTokens * qPricing.output) + ((q.reasoningTokens || 0) * qPricing.reasoningResult);
        
        modelMap[qModel].inputTokens += q.inputTokens;
        modelMap[qModel].outputTokens += q.outputTokens;
        modelMap[qModel].cacheReadTokens += q.cachedTokens;
        modelMap[qModel].reasoningTokens += (q.reasoningTokens || 0);
        modelMap[qModel].totalTokens += q.totalTokens;
        modelMap[qModel].cost += qCost;
        modelMap[qModel].queryCount += 1;

        if (q.totalTokens > 0) {
            allPrompts.push({
                prompt: q.userPrompt || "(No Prompt)",
                inputTokens: q.inputTokens,
                outputTokens: q.outputTokens,
                cacheReadTokens: q.cachedTokens,
                reasoningTokens: q.reasoningTokens || 0,
                totalTokens: q.totalTokens,
                cost: qCost,
                date: date,
                sessionId: t.id,
                model: qModel,
            });
        }
    }
    }));
  }

  let dailyUsage = Object.values(dailyMap).sort((a, b) => a.date.localeCompare(b.date));
  
  // Filter to last 30 days of usage maximum for the chart
  if (dailyUsage.length > 30) {
    dailyUsage = dailyUsage.slice(-30);
  }

  const modelBreakdown = Object.values(modelMap);
  
  allPrompts.sort((a, b) => b.totalTokens - a.totalTokens);
  const topPrompts = allPrompts.slice(0, 20);
  const topPromptsByTokens = [...allPrompts].sort((a, b) => b.totalTokens - a.totalTokens).slice(0, 20);
  const topPromptsByCost = [...allPrompts].sort((a, b) => b.cost - a.cost).slice(0, 20);

  // Build per-project aggregation
  const projectMap = {};
  for (const session of sessions) {
    const proj = session.project || 'unknown';
    if (!projectMap[proj]) {
      projectMap[proj] = {
        project: proj,
        inputTokens: 0, outputTokens: 0, totalTokens: 0, cost: 0,
        sessionCount: 0, queryCount: 0,
        modelMap: {},
        allPrompts: [],
      };
    }
    const p = projectMap[proj];
    p.inputTokens += session.inputTokens;
    p.outputTokens += session.outputTokens;
    p.totalTokens += session.totalTokens;
    p.cost += session.cost;
    p.sessionCount += 1;
    p.queryCount += session.queryCount;

    for (const q of session.queries) {
      if (q.model === '<synthetic>' || q.model === 'unknown') continue;
      if (!p.modelMap[q.model]) {
        p.modelMap[q.model] = { model: q.model, inputTokens: 0, outputTokens: 0, totalTokens: 0, cost: 0, queryCount: 0 };
      }
      const m = p.modelMap[q.model];
      m.inputTokens += q.inputTokens;
      m.outputTokens += q.outputTokens;
      m.totalTokens += q.totalTokens;
      m.queryCount += 1;
    }

    let curPrompt = null, curInput = 0, curOutput = 0, curReasoning = 0, curConts = 0;
    let curModels = {};
    const flushProjectPrompt = () => {
      if (curPrompt && (curInput + curOutput + curReasoning) > 0) {
        const topModel = Object.entries(curModels).sort((a, b) => b[1] - a[1])[0]?.[0] || session.model;
        p.allPrompts.push({
          prompt: curPrompt.substring(0, 300),
          inputTokens: curInput,
          outputTokens: curOutput,
          totalTokens: curInput + curOutput + curReasoning,
          continuations: curConts,
          model: topModel,
          date: session.date,
          sessionId: session.sessionId,
        });
      }
    };
    for (const q of session.queries) {
      if (q.userPrompt && q.userPrompt !== curPrompt) {
        flushProjectPrompt();
        curPrompt = q.userPrompt;
        curInput = 0; curOutput = 0; curReasoning = 0; curConts = 0;
        curModels = {};
      } else if (!q.userPrompt) {
        curConts++;
      }
      curInput += q.inputTokens;
      curOutput += q.outputTokens;
      curReasoning += (q.reasoningTokens || 0);
      const m = q.model || session.model;
      curModels[m] = (curModels[m] || 0) + 1;
    }
    flushProjectPrompt();
  }

  const projectBreakdown = Object.values(projectMap).map(p => ({
    project: p.project,
    inputTokens: p.inputTokens,
    outputTokens: p.outputTokens,
    totalTokens: p.totalTokens,
    cost: p.cost,
    sessionCount: p.sessionCount,
    queryCount: p.queryCount,
    modelBreakdown: Object.values(p.modelMap).sort((a, b) => b.totalTokens - a.totalTokens),
    topPrompts: (p.allPrompts || []).sort((a, b) => b.totalTokens - a.totalTokens).slice(0, 10),
  })).sort((a, b) => b.totalTokens - a.totalTokens);

  const totals = {
    totalSessions: sessions.length,
    totalTokens: sessions.reduce((s, c) => s + c.totalTokens, 0),
    totalQueries: sessions.reduce((s, c) => s + c.queryCount, 0),
    totalCacheReadTokens: sessions.reduce((s, c) => s + c.cachedTokens, 0),
    totalInputTokens: sessions.reduce((s, c) => s + c.inputTokens, 0),
    totalOutputTokens: sessions.reduce((s, c) => s + c.outputTokens, 0),
    totalReasoningTokens: sessions.reduce((s, c) => s + (c.reasoningTokens || 0), 0),
    dateRange: dailyUsage.length > 0
      ? { from: dailyUsage[0].date, to: dailyUsage[dailyUsage.length - 1].date }
      : null,
  };
  
  const totalUncachedInput = Math.max(0, totals.totalInputTokens - totals.totalCacheReadTokens);
  totals.totalCost = sessions.reduce((sum, s) => sum + s.cost, 0);
  totals.hasUnknownPricing = sessions.some(s => (s.queries || []).some(q => getPricing(q.model || s.model).unknown));
  totals.cacheHitRate = totals.totalInputTokens > 0 ? (totals.totalCacheReadTokens / totals.totalInputTokens) : 0;
  
  if (totals.dateRange && totals.dateRange.from && totals.dateRange.to) {
      const start = new Date(totals.dateRange.from).getTime();
      const end = new Date(totals.dateRange.to).getTime();
      const days = Math.max(1, (end - start) / (1000 * 60 * 60 * 24));
      
      const maxTime = Math.max(...sessions.map(s => s.createdAt || 0));
      // Anchor to current calendar month
      const refDate = new Date();
      
      const startOfCurrentMonth = new Date(refDate);
      startOfCurrentMonth.setDate(1);
      startOfCurrentMonth.setHours(0,0,0,0);
      
      const thisMonthSessions = sessions.filter(s => s.createdAt && new Date(s.createdAt) >= startOfCurrentMonth);
      totals.costThisMonth = thisMonthSessions.reduce((sum, s) => sum + s.cost, 0);
      
      const maxDaysInMonth = new Date(startOfCurrentMonth.getFullYear(), startOfCurrentMonth.getMonth() + 1, 0).getDate();
      const currentDayOfMonth = Math.max(1, refDate.getDate());
      totals.projectedMonthlyCost = (totals.costThisMonth / currentDayOfMonth) * maxDaysInMonth;

      // Calculate Week-over-week cost
      const weekMs = 7 * 24 * 60 * 60 * 1000;
      const lastWeekStart = maxTime - weekMs;
      const prevWeekStart = lastWeekStart - weekMs;

      const lastWeekCost = sessions.filter(s => s.createdAt > lastWeekStart).reduce((sum, s) => sum + s.cost, 0);
      const prevWeekCost = sessions.filter(s => {
        return s.createdAt > prevWeekStart && s.createdAt <= lastWeekStart;
      }).reduce((sum, s) => sum + s.cost, 0);

      if (prevWeekCost > 0) {
        const growth = ((lastWeekCost - prevWeekCost) / prevWeekCost) * 100;
        totals.weekOverWeek = (growth > 0 ? '+' : '') + growth.toFixed(0) + '%';
      } else if (lastWeekCost > 0) {
        totals.weekOverWeek = 'N/A';
      } else {
        totals.weekOverWeek = '0%';
      }
  } else {
      totals.costThisMonth = 0;
      totals.projectedMonthlyCost = 0;
      totals.weekOverWeek = 'N/A';
  }

  totals.avgTokensPerSession = totals.totalSessions > 0 ? Math.round(totals.totalTokens / totals.totalSessions) : 0;

  // Calculate average tokens per query across all queries
  let allQueriesCount = 0;
  sessions.forEach(s => {
    if (s.queries) allQueriesCount += s.queries.length;
  });
  totals.avgTokensPerQuery = allQueriesCount > 0 ? Math.round(totals.totalTokens / allQueriesCount) : 20000;

  // Rolling window token usage (for subscription plan users)
  const nowMs = Date.now();
  const fiveHoursMs = 5 * 60 * 60 * 1000;
  const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
  
  // Use updatedAt to calculate when tokens were actually consumed, convert sqlite seconds to ms if needed
  const getTs = (ts) => ts ? (ts < 1e11 ? ts * 1000 : ts) : 0;

  totals.tokensLast5Hours = sessions
    .filter(s => getTs(s.updatedAt || s.createdAt) > 0 && (nowMs - getTs(s.updatedAt || s.createdAt)) <= fiveHoursMs)
    .reduce((sum, s) => sum + s.totalTokens, 0);
  totals.tokensLast7Days = sessions
    .filter(s => getTs(s.updatedAt || s.createdAt) > 0 && (nowMs - getTs(s.updatedAt || s.createdAt)) <= sevenDaysMs)
    .reduce((sum, s) => sum + s.totalTokens, 0);

  // Message estimate based on the real average per turn
  totals.estimatedMessagesLast5Hours = Math.round(totals.tokensLast5Hours / totals.avgTokensPerQuery);
  totals.estimatedMessagesLast7Days = Math.round(totals.tokensLast7Days / totals.avgTokensPerQuery);

  // Expose cache savings estimation for the UI
  totals.cacheSavings = sessions.reduce((sum, s) => {
    return sum + (s.queries || []).reduce((qSum, q) => {
      const p = getPricing(q.model || s.model);
      if (p.unknown) return qSum;
      return qSum + (q.cachedTokens || 0) * Math.max(0, p.input - p.cacheRead);
    }, 0);
  }, 0);

  const insights = generateInsights(sessions, allPrompts, totals);

  return {
    sessions,
    dailyUsage,
    modelBreakdown,
    topPrompts,
    topPromptsByTokens,
    topPromptsByCost,
    totals,
    projectBreakdown,
    insights: insights
  };
}

function generateInsights(sessions, allPrompts, totals) {
  const insights = [];

  function fmt(n) {
    if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + 'M';
    if (n >= 10_000) return (n / 1_000).toFixed(0) + 'K';
    if (n >= 1_000) return (n / 1_000).toFixed(1) + 'K';
    return n.toLocaleString();
  }

  function modelShort(m) {
    if (!m) return 'Unknown';
    // Format: gpt-5.3-codex -> GPT 5.3 Codex
    let match = m.match(/^gpt-([\d\.]+)-codex(?:-(mini|max))?/i);
    if (match) {
      if (match[2]) {
        // gpt-5.1-codex-mini -> GPT 5.1 Mini
        const modifier = match[2].charAt(0).toUpperCase() + match[2].slice(1);
        return `GPT ${match[1]} ${modifier}`;
      }
      return `GPT ${match[1]} Codex`;
    }
    // Format: gpt-5.2 -> GPT 5.2
    match = m.match(/^gpt-([\d\.]+)/i);
    if (match) {
      return `GPT ${match[1]}`;
    }
    return m;
  }

  function validateInsightCost(insightId, value) {
    if (!Number.isFinite(value)) {
      console.warn(`[codex-spend] Suppressing insight "${insightId}" due to invalid cost value: ${value}`);
      return null;
    }
    return value;
  }

  // 1. Long conversations getting more expensive over time
  const longSessions = sessions.filter(s => s.queries.length > 50);
  if (longSessions.length > 0) {
    const growthData = longSessions.map(s => {
      const first5 = s.queries.slice(0, 5).reduce((sum, q) => sum + q.totalTokens, 0) / Math.min(5, s.queries.length);
      const last5 = s.queries.slice(-5).reduce((sum, q) => sum + q.totalTokens, 0) / Math.min(5, s.queries.length);
      return { session: s, first5, last5, ratio: last5 / Math.max(first5, 1) };
    }).filter(g => g.ratio > 2);

    if (growthData.length > 0) {
      const avgGrowth = (growthData.reduce((s, g) => s + g.ratio, 0) / growthData.length).toFixed(1);
      const worstSession = growthData.sort((a, b) => b.ratio - a.ratio)[0];
      
      const first5Cost = worstSession.session.queries.slice(0, 5).reduce((sum, q) => sum + calculateCost(q.model, q.inputTokens, q.cachedTokens, q.outputTokens, q.reasoningTokens), 0) / Math.min(5, worstSession.session.queries.length);
      const last5Cost = worstSession.session.queries.slice(-5).reduce((sum, q) => sum + calculateCost(q.model, q.inputTokens, q.cachedTokens, q.outputTokens, q.reasoningTokens), 0) / Math.min(5, worstSession.session.queries.length);

      insights.push({
        id: 'context-growth',
        type: 'warning',
        title: `The longer you chat, the more each message costs ($${first5Cost.toFixed(2)} grew to $${last5Cost.toFixed(2)}/msg)`,
        description: `In ${growthData.length} of your conversations, the messages near the end cost ${avgGrowth}x more than the ones at the start. Why? Every time you send a message, Codex re-reads the entire conversation from the beginning. So message #5 is cheap, but message #80 is expensive because Codex is re-reading 79 previous messages plus all the code it wrote. Your longest conversation ("${worstSession.session.firstPrompt.substring(0, 50)}...") grew to $${last5Cost.toFixed(2)} per message by the end, compared to $${first5Cost.toFixed(2)} at the start.`,
        action: 'Start a fresh conversation when you move to a new task. If you need context from before, paste a short summary in your first message. This gives Codex a clean slate instead of re-reading hundreds of old messages.',
      });
    }
  }

  // 2. Output Optimization (The Stop Yapping Rule)
  // Replaces the old 'marathon session' to focus on high-output rewrites.
  if (sessions.length > 0) {
    // Only count queries that actually produced output tokens (exclude planning/reasoning-only turns)
    const heavyWriters = sessions.filter(s => {
      const outputQueries = (s.queries || []).filter(q => (q.outputTokens || 0) > 0);
      return outputQueries.length > 0 && (s.outputTokens / outputQueries.length) > 2500;
    });
    if (heavyWriters.length > 0) {
      const worst = heavyWriters.sort((a, b) => {
        const aOut = (a.queries || []).filter(q => q.outputTokens > 0);
        const bOut = (b.queries || []).filter(q => q.outputTokens > 0);
        const aAvg = aOut.length > 0 ? a.outputTokens / aOut.length : 0;
        const bAvg = bOut.length > 0 ? b.outputTokens / bOut.length : 0;
        return bAvg - aAvg;
      })[0];
      const outputQueries = (worst.queries || []).filter(q => (q.outputTokens || 0) > 0);
      const avgOutput = outputQueries.length > 0 ? Math.round(worst.outputTokens / outputQueries.length) : 0;
      // Compute cost only from queries that actually have known pricing and output tokens
      const pricedOutputCosts = outputQueries.map(q => calculateCost(q.model || worst.model, 0, 0, q.outputTokens || 0, 0)).filter(c => c > 0);
      const estCostPerTurn = pricedOutputCosts.length > 0
        ? pricedOutputCosts.reduce((a, b) => a + b, 0) / pricedOutputCosts.length
        : null;
      const costStr = estCostPerTurn !== null ? `~$${estCostPerTurn.toFixed(3)}` : 'unknown cost';
      insights.push({
        id: 'output-optimization',
        type: 'warning',
        title: `Codex is rewriting entire files (avg ${fmt(avgOutput)} output tokens/reply, ${costStr} per reply)`,
        description: `In the session "${worst.firstPrompt.substring(0, 50)}...", every AI reply that produced output averaged ${fmt(avgOutput)} output tokens. This usually means Codex is rewriting massive files from scratch just to change a few lines, which drains your budget quickly.`,
        action: `Add a system rule like: "Only return the functions you changed, do not rewrite the entire file." This keeps output strictly focused on edits.`,
      });
    }
  }

  // 3. Token Burn Rate Insight
  const sessionsWithDuration = sessions.filter(s => s.duration !== "N/A" && parseFloat(s.duration) > 0);
  if (sessionsWithDuration.length > 0) {
    let topBurners = sessionsWithDuration.map(s => {
      const mins = parseFloat(s.duration);
      return { session: s, burnRate: Math.round(s.totalTokens / mins), costRate: s.cost / mins };
    }).sort((a, b) => b.burnRate - a.burnRate);
    
    // Only show if the burn rate is actually somewhat high (>10k per minute)
    topBurners = topBurners.filter(b => b.burnRate > 10000);

    if (topBurners.length > 0) {
      const top = topBurners[0];
      insights.push({
        id: 'token-burn-rate',
        type: 'warning',
        title: `Fastest Token Burn: ${fmt(top.burnRate)} tokens/min (~$${top.costRate.toFixed(2)}/min)`,
        description: `Your highest token burn rate was during the conversation "${top.session.firstPrompt.substring(0, 50)}...". Over roughly ${top.session.duration}, you consumed ${fmt(top.session.totalTokens)} tokens, which is ${fmt(top.burnRate)} tokens (or ~$${top.costRate.toFixed(2)}) per minute. High burn rates usually happen when you rapidly fire off messages in a conversation that already has a massive context history.`,
        action: 'When you are iteratively debugging (sending rapid short messages back and forth), consider starting a fresh conversation with just the relevant context. This resets the "baggage" that gets re-read every time you hit enter.',
      });
    }
  }

  // 4. Context Window Utilisation
  const modelContextLimits = getModelContextLimits();
  
  const nearLimitSessions = sessions.filter(s => {
    const limit = resolveContextLimit(s.model, modelContextLimits);
    // We check the peak single-request input tokens to see if it was near the limit
    if (!s.queries || s.queries.length === 0) return false;
    if (!limit) return false;
    const peakInput = Math.max(...s.queries.map(q => q.requestInputTokens || 0));
    return peakInput > (limit * 0.8); // 80% utilisation
  });

  if (nearLimitSessions.length > 0) {
    const s = nearLimitSessions[0];
    const peakInput = Math.max(...s.queries.map(q => q.requestInputTokens || 0));
    const limit = resolveContextLimit(s.model, modelContextLimits) || 128000;
    insights.push({
      id: 'context-window-limit',
      type: 'warning',
      title: `Approaching context window limits (${((peakInput/limit)*100).toFixed(0)}% full)`,
      description: `In ${nearLimitSessions.length === 1 ? 'one conversation' : nearLimitSessions.length + ' conversations'} (like "${s.firstPrompt.substring(0, 50)}..."), your context reached ${fmt(peakInput)} tokens in a single request. The absolute limit for ${modelShort(s.model)} is ${fmt(limit)}. As you approach the limit, the model may forget earlier instructions or begin ignoring files.`,
      action: 'Close unused files in your IDE and aggressively start new conversations when tackling distinct sub-tasks. Codex works best when its context window is focused only on what is strictly necessary.',
    });
  } else {
    const highContextUnknownLimit = sessions
      .filter(s => s.queries && s.queries.length > 0 && !resolveContextLimit(s.model, modelContextLimits))
      .map(s => ({
        session: s,
        peakInput: Math.max(...s.queries.map(q => q.requestInputTokens || 0)),
      }))
      .filter(entry => entry.peakInput > 100000)
      .sort((a, b) => b.peakInput - a.peakInput);

    if (highContextUnknownLimit.length > 0) {
      const top = highContextUnknownLimit[0];
      insights.push({
        id: 'context-window-limit',
        type: 'warning',
        title: `High context usage detected (${fmt(top.peakInput)} tokens in one request)`,
        description: `In ${highContextUnknownLimit.length === 1 ? 'one conversation' : highContextUnknownLimit.length + ' conversations'} (like "${top.session.firstPrompt.substring(0, 50)}..."), single requests reached very high input token volume. We could not determine an exact context limit for this model, so this is an estimate rather than a precise saturation percentage.`,
        action: 'If responses become inconsistent, split work into smaller sessions and keep only the most relevant files in context.',
      });
    }
  }

  // 4. Reasoning ROI Analyzer (High Effort on Short Prompts)
  const allQueries = sessions.flatMap(s => s.queries || []);
  const highReasoningQueries = allQueries.filter(q => {
    const level = normalizeReasoningLevel(q.reasoningLevel);
    return level === 'high' || level === 'very_high';
  });
  
  if (highReasoningQueries.length > 0) {
    // Find queries where prompt is very short but reasoning is very high
    const lowROIPrompts = highReasoningQueries.filter(q => 
      q.userPrompt && !q.userPrompt.includes('<image>') && wordCount(q.userPrompt) < 20 && q.reasoningTokens > 2000
    );
    
    if (lowROIPrompts.length > 5) {
      const wastedTokens = lowROIPrompts.reduce((sum, q) => sum + q.reasoningTokens, 0);
      const wastedCost = lowROIPrompts.reduce((sum, q) => sum + calculateCost(q.model, 0, 0, 0, q.reasoningTokens), 0);
      insights.push({
        id: 'reasoning-roi',
        type: 'warning',
        title: `Low ROI on "High" Reasoning Effort (${fmt(wastedTokens)} tokens / wasted $${wastedCost.toFixed(2)})`,
        description: `You have ${lowROIPrompts.length} recent prompts that were very short (under 20 words) but generated over 2,000 hidden reasoning tokens each. For example, asking "${lowROIPrompts[0].userPrompt.substring(0, 30)}..." burned massive reasoning tokens. While it only cost $${wastedCost.toFixed(2)} here, this habit will scale up to drain your wallet over hundreds of queries. High reasoning effort is charged as expensive output tokens.`,
        action: `Switch Codex to "Low" reasoning effort for quick formatting requests, simple questions, or small targeted edits. Only use "High" effort for complex architectural design or tough bug fixing.`,
      });
    }
  }

  // 5. The Tab Hoarder Warning (Massive baselines)
  const massiveBaselines = sessions.filter(s => s.queries && s.queries.length > 0 && s.queries[0].inputTokens > 50000);
  if (massiveBaselines.length > 3) {
    const avgStart = Math.round(massiveBaselines.reduce((sum, s) => sum + s.queries[0].inputTokens, 0) / massiveBaselines.length);
    const avgCost = massiveBaselines.reduce((sum, s) => sum + calculateCost(s.queries[0].model, s.queries[0].inputTokens, 0, 0, 0), 0) / massiveBaselines.length;
    const totalWasted = avgCost * massiveBaselines.length;
    insights.push({
      id: 'tab-hoarder',
      type: 'warning',
      title: `You might be a Tab Hoarder (Cost you ~$${totalWasted.toFixed(2)} across ${massiveBaselines.length} sessions)`,
      description: `In ${massiveBaselines.length} recent conversations, your very first message sent over ${fmt(avgStart)} input tokens to Codex. This usually happens when you have dozens of unrelated files open in your IDE. Codex is forced to read all of them every time you ask a question. Charging ~$${avgCost.toFixed(2)} per session just to say hello quietly adds up ($${totalWasted.toFixed(2)} total here).`,
      action: `Close unused files and tabs before starting a new conversation. This dramatically reduces your base input token cost and speeds up Codex's response time by giving it less noise to sift through.`,
    });
  }

  // 6. Maximize Cache Hits
  if (totals.totalInputTokens > 0) {
    const cachePct = (totals.totalCacheReadTokens / totals.totalInputTokens) * 100;
    if (cachePct < 50) {
      insights.push({
        id: 'cache-optimization',
        type: 'info',
        title: `Your cache hit rate is only ${cachePct.toFixed(0)}%`,
        description: `Codex offers a massive 90% discount on "cached" input tokens. Currently, out of ${fmt(totals.totalInputTokens)} total input tokens, only ${fmt(totals.totalCacheReadTokens)} were served from cache. This means you are paying full price for heavily repetitive context.`,
        action: 'To maximize cache hits, keep your system prompts and large files at the beginning of the context, and only add new messages to the end. Modifying files that were included early in the conversation will invalidate the cache.',
      });
    }
  }

  // 7. Night Owl / Time-of-Day Habits
  if (totals.totalTokens > 0 && sessions.length > 5) {
    let lateNightTokens = 0;
    let lateNightCost = 0;
    let totalTimeTokens = 0;
    sessions.forEach(s => {
      const ts = s.createdAt || s.updatedAt;
      if (ts) {
        const dt = new Date(ts);
        const hour = dt.getHours();
        totalTimeTokens += s.totalTokens;
        if (hour >= 22 || hour < 4) { // 10 PM to 4 AM
          lateNightTokens += s.totalTokens;
          lateNightCost += s.cost;
        }
      }
    });
    
    if (totalTimeTokens > 0) {
      const nightPct = (lateNightTokens / totalTimeTokens) * 100;
      if (nightPct > 40) {
        insights.push({
          id: 'night-owl',
          type: 'info',
          title: `You are a Night Owl! (${nightPct.toFixed(0)}% late-night usage / $${lateNightCost.toFixed(2)})`,
          description: `Most of your heavy lifting happens when the sun goes down. Exactly ${nightPct.toFixed(0)}% of your total Codex token usage (${fmt(lateNightTokens)} tokens, costing $${lateNightCost.toFixed(2)}) happens between 10:00 PM and 4:00 AM.`,
          action: `Late night coding sessions can lead to marathon context windows. Remember to start fresh conversations if you switch topics deep into the night to avoid dragging huge memory payloads.`,
        });
      }
    }
  }

  // 8. The "One-Word Reply" Trap
  const tinyPrompts = allQueries.filter(q => q.userPrompt && !q.userPrompt.includes('<image>') && wordCount(q.userPrompt) < 3 && q.inputTokens > 100000);
  if (tinyPrompts.length > 3) {
    const wastedCost = tinyPrompts.reduce((sum, q) => sum + calculateCost(q.model, q.inputTokens, 0, 0, 0), 0);
    insights.push({
      id: 'one-word-reply',
      type: 'warning',
      title: `The "One-Word Reply" Trap (wasted ~$${wastedCost.toFixed(2)})`,
      description: `In ${tinyPrompts.length} recent queries, you replied with less than 3 words (like "${tinyPrompts[0].userPrompt}"), which forced Codex to re-read a massive context history of over 100k tokens each time.`,
      action: `Try to batch your feedback into a single descriptive message instead of rapid-fire short replies.`,
    });
  }

  // 9. Model Downgrade Opportunity
  const overpaidSessions = sessions.filter(s => s.model.includes('gpt-5.3-codex') && s.queryCount <= 2 && s.outputTokens < 300);
  if (overpaidSessions.length > 5) {
    let savings = 0;
    overpaidSessions.forEach(s => {
      const gpt53Cost = s.cost;
      const gpt51Cost = s.queries.reduce((sum, q) => sum + calculateCost('gpt-5.1-codex-mini', q.inputTokens, q.cachedTokens, q.outputTokens, q.reasoningTokens), 0);
      savings += (gpt53Cost - gpt51Cost);
    });
    if (savings > 1) {
      insights.push({
        id: 'model-downgrade',
        type: 'info',
        title: `Model Downgrade Opportunity (save ~$${savings.toFixed(2)})`,
        description: `We noticed ${overpaidSessions.length} very short sessions using the premium \`gpt-5.3-codex\` model where you only generated a few lines of output.`,
        action: `For simple questions or quick formatting tasks, explicitly select \`gpt-5.1-codex-mini\`. It usually delivers similar performance at a lower cost.`,
      });
    }
  }

  // 10. The Tool Loop Warning (Infinite Loops)
  const heavyToolQueries = allQueries.filter(q => q.continuations > 10);
  if (heavyToolQueries.length > 0) {
    const worstToolQuery = heavyToolQueries.sort((a,b) => b.continuations - a.continuations)[0];
    const toolCost = calculateCost(worstToolQuery.model, worstToolQuery.inputTokens, worstToolQuery.cachedTokens, worstToolQuery.outputTokens, worstToolQuery.reasoningTokens);
    insights.push({
      id: 'tool-loop-warning',
      type: 'warning',
      title: `Extended tool interactions detected (estimated ~$${toolCost.toFixed(2)})`,
      description: `In a recent prompt ("${worstToolQuery.userPrompt.substring(0, 30)}..."), we estimated about ${worstToolQuery.continuations} continuation cycles before the response completed.`,
      action: `This can happen when requests are broad or workspace context is large. Try pointing the AI directly to relevant file paths and narrowing scope.`,
    });
  }

  // 11. Micro-Tasking with Heavy Baggage
  const microSessions = sessions.filter(s => s.queryCount === 1 && s.queries[0].inputTokens > 50000 && parseFloat(s.duration) < 2);
  if (microSessions.length > 5) {
    const microCostRaw = microSessions.reduce((sum, s) => sum + s.cost, 0);
    const microCost = validateInsightCost('micro-tasking', microCostRaw);
    if (microCost !== null) {
      insights.push({
        id: 'micro-tasking',
        type: 'warning',
        title: `You are carrying heavy luggage for short trips (wasted ~$${microCost.toFixed(2)})`,
        description: `You started ${microSessions.length} new conversations recently for a single quick question, but your IDE sent over massive background context payloads each time.`,
        action: `Close unused tabs before asking quick, one-off questions to drastically reduce your baseline token cost.`,
      });
    }
  }

  // 12. Weekend Warrior
  if (totals.totalTokens > 0 && sessions.length > 5) {
    let weekendTokens = 0;
    let weekendCost = 0;
    sessions.forEach(s => {
      const ts = s.createdAt || s.updatedAt;
      if (ts) {
        const dt = new Date(ts);
        const day = dt.getDay(); // 0 is Sunday, 6 is Saturday
        if (day === 0 || day === 6) {
          weekendTokens += s.totalTokens;
          weekendCost += s.cost;
        }
      }
    });
    const weekendPct = (weekendTokens / totals.totalTokens) * 100;
    if (weekendPct > 30) {
      const safeWeekendCost = validateInsightCost('weekend-warrior', weekendCost);
      if (safeWeekendCost !== null) {
        insights.push({
          id: 'weekend-warrior',
          type: 'info',
          title: `You’re a Weekend Warrior! (${weekendPct.toFixed(0)}% weekend usage / $${safeWeekendCost.toFixed(2)})`,
          description: `Over ${weekendPct.toFixed(0)}% of your token spend ($${safeWeekendCost.toFixed(2)}) happened on Saturday or Sunday.`,
          action: `Make sure to take breaks! Continuous coding without rest can lead to burnout and less efficient prompting.`,
        });
      }
    }
  }

  // 13. The "Abandoned Context" Waste
  const abandonedSessions = sessions.filter(s => s.queryCount === 1 && s.queries[0].inputTokens > 80000 && (!s.queries[0].outputTokens || s.queries[0].outputTokens < 50));
  if (abandonedSessions.length > 3) {
    const abndnCostRaw = abandonedSessions.reduce((sum, s) => sum + s.cost, 0);
    const abndnCost = validateInsightCost('abandoned-context', abndnCostRaw);
    if (abndnCost !== null) {
      insights.push({
        id: 'abandoned-context',
        type: 'warning',
        title: `You loaded the entire codebase but never followed up (wasted ~$${abndnCost.toFixed(2)})`,
        description: `You have ${abandonedSessions.length} recent sessions where you initialized a massive context window but abandoned the chat almost immediately after the first reply.`,
        action: `Be mindful of starting heavy sessions you don't intend to finish. It costs money just to initialize the context window!`,
      });
    }
  }

  return insights;
}
module.exports = {
  parseAllSessions,
  getPricing,
  calculateCost,
  cleanPrompt,
  normalizeReasoningLevel,
  resolveContextLimit,
  wordCount,
};
