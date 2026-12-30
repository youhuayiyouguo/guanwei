/**
 * 观微（Guanwei）指标聚合、费用定价与评测样本统计（ADR-003）。
 * 纯函数、零依赖：不改源数据、无 NaN / Infinity 泄漏。
 */

export const USD_CNY_RATE = 7.2;

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function num(value, fallback = 0) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function nonNeg(value) {
  const n = num(value, 0);
  return n < 0 ? 0 : n;
}

function round2(value) {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 100) / 100;
}

function round4(value) {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 10000) / 10000;
}

function round6(value) {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 1000000) / 1000000;
}

export function runTokens(run) {
  if (!run || typeof run !== 'object') return 0;
  const raw = run.tokens;
  if (typeof raw === 'number') return nonNeg(raw);
  if (isPlainObject(raw)) {
    return nonNeg(raw.in) + nonNeg(raw.out) + nonNeg(raw.cache_read) + nonNeg(raw.cache_write) + nonNeg(raw.reasoning);
  }
  return 0;
}

export function runStartMs(run) {
  if (!run || typeof run !== 'object') return null;
  if (typeof run.startedAtMs === 'number' && Number.isFinite(run.startedAtMs)) return run.startedAtMs;
  if (typeof run.started_at === 'string') {
    const parsed = Date.parse(run.started_at);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function runCostAmount(run) {
  if (!run || typeof run !== 'object') return null;
  const direct = run.cost && typeof run.cost === 'object' ? run.cost.amount : run.costAmount ?? run.costCny;
  return typeof direct === 'number' && Number.isFinite(direct) && direct >= 0 ? direct : null;
}

function runSearchText(run) {
  const parts = [run.id, run.title, run.host, run.model];
  if (Array.isArray(run.spans)) {
    for (const span of run.spans) {
      if (!span || typeof span !== 'object') continue;
      parts.push(span.toolName, span.tool_name, span.name, span.errorCode, span.errorCategory);
    }
  }
  return parts.filter((p) => typeof p === 'string' && p).join(' ').toLowerCase();
}

/**
 * 多维组合筛选运行记录；返回新数组，不修改源数据。
 */
export function filterRuns(runs = [], filters = {}) {
  const list = Array.isArray(runs) ? runs : [];
  const f = isPlainObject(filters) ? filters : {};
  const query = typeof f.query === 'string' ? f.query.trim().toLowerCase() : '';
  const hasMinCost = typeof f.minCost === 'number' && Number.isFinite(f.minCost);
  const hasMaxCost = typeof f.maxCost === 'number' && Number.isFinite(f.maxCost);
  const hasFrom = typeof f.from === 'number' && Number.isFinite(f.from);
  const hasTo = typeof f.to === 'number' && Number.isFinite(f.to);

  return list.filter((run) => {
    if (!run || typeof run !== 'object') return false;
    if (f.projectId && run.projectId !== f.projectId) return false;
    if (f.host && run.host !== f.host) return false;
    if (f.status && run.status !== f.status) return false;
    if (f.model && run.model !== f.model) return false;
    if (hasFrom || hasTo) {
      const start = runStartMs(run);
      if (start === null) return false;
      if (hasFrom && start < f.from) return false;
      if (hasTo && start > f.to) return false;
    }
    if (hasMinCost || hasMaxCost) {
      const cost = runCostAmount(run);
      if (cost === null) return false;
      if (hasMinCost && cost < f.minCost) return false;
      if (hasMaxCost && cost > f.maxCost) return false;
    }
    if (query && !runSearchText(run).includes(query)) return false;
    return true;
  });
}

/**
 * 汇总运行指标；空数组与极值输入均不产生 NaN / Infinity。
 */
export function summarizeMetrics(runs = []) {
  const list = Array.isArray(runs) ? runs.filter((r) => r && typeof r === 'object') : [];
  let okCount = 0;
  let warnCount = 0;
  let errorCount = 0;
  let durationSum = 0;
  let durationCount = 0;
  let totalTokens = 0;
  let costSum = 0;
  let pricedCount = 0;
  const durations = [];

  for (const run of list) {
    if (run.status === 'ok') okCount += 1;
    else if (run.status === 'warn') warnCount += 1;
    else if (run.status === 'error') errorCount += 1;

    const duration = run.durationMs ?? run.duration_ms;
    if (typeof duration === 'number' && Number.isFinite(duration) && duration >= 0) {
      durationSum += duration;
      durationCount += 1;
      durations.push(duration);
    }
    totalTokens += runTokens(run);
    const cost = runCostAmount(run);
    if (cost !== null) {
      costSum += cost;
      pricedCount += 1;
    }
  }

  const total = list.length;
  durations.sort((a, b) => a - b);
  const p95Index = durations.length > 0 ? Math.min(durations.length - 1, Math.max(0, Math.ceil(0.95 * durations.length) - 1)) : -1;

  return {
    total,
    okCount,
    warnCount,
    errorCount,
    successRate: total > 0 ? round2(((total - errorCount) / total) * 100) : 0,
    avgDurationMs: durationCount > 0 ? round2(durationSum / durationCount) : 0,
    p95DurationMs: p95Index >= 0 ? round2(durations[p95Index]) : 0,
    totalTokens: Math.round(totalTokens),
    totalCost: pricedCount > 0 ? round2(costSum) : null,
    unpricedCount: total - pricedCount
  };
}

/**
 * 计算单次事件费用。
 * pricingTable: { version, currency: 'CNY'|'USD', rates: [{ model, inputPerM, outputPerM, cacheReadPerM?, cacheWritePerM?, source }] }
 * 缺价模型返回 null（UI 展示“未定价”），绝不以 0 替代。
 */
export function computeCost(event = {}, pricingTable = {}, currency = 'CNY') {
  if (!isPlainObject(event) || !isPlainObject(pricingTable)) return null;
  if (currency !== 'CNY' && currency !== 'USD') return null;
  const rates = Array.isArray(pricingTable.rates) ? pricingTable.rates : [];
  const rate = rates.find((r) => r && r.model === event.model);
  if (!rate) return null;

  const inputPerM = rate.inputPerM;
  const outputPerM = rate.outputPerM;
  if (typeof inputPerM !== 'number' || !Number.isFinite(inputPerM) || inputPerM < 0) return null;
  if (typeof outputPerM !== 'number' || !Number.isFinite(outputPerM) || outputPerM < 0) return null;
  const cacheReadPerM = nonNeg(rate.cacheReadPerM);
  const cacheWritePerM = nonNeg(rate.cacheWritePerM);

  const rawTokens = event.tokens;
  let tokens;
  if (typeof rawTokens === 'number') {
    tokens = { in: 0, out: nonNeg(rawTokens), cache_read: 0, cache_write: 0 };
  } else if (isPlainObject(rawTokens)) {
    tokens = {
      in: nonNeg(rawTokens.in),
      out: nonNeg(rawTokens.out),
      cache_read: nonNeg(rawTokens.cache_read),
      cache_write: nonNeg(rawTokens.cache_write)
    };
  } else {
    return null;
  }

  const baseCurrency = pricingTable.currency === 'USD' ? 'USD' : 'CNY';
  const baseAmount =
    (tokens.in * inputPerM +
      tokens.out * outputPerM +
      tokens.cache_read * cacheReadPerM +
      tokens.cache_write * cacheWritePerM) /
    1000000;

  let amount = baseAmount;
  if (baseCurrency !== currency) {
    amount = baseCurrency === 'USD' ? baseAmount * USD_CNY_RATE : baseAmount / USD_CNY_RATE;
  }
  if (!Number.isFinite(amount) || amount < 0) return null;

  return {
    amount: round6(amount),
    currency,
    pricingVersion: typeof pricingTable.version === 'string' && pricingTable.version ? pricingTable.version : 'unknown',
    source: typeof rate.source === 'string' && rate.source ? rate.source : 'pricing-table'
  };
}

/**
 * 多次重复采样统计：均值、中位数、总体标准差与波动区间（mean ± σ）。
 */
export function summarizeEvalSamples(samples = []) {
  const values = Array.isArray(samples) ? samples.filter((v) => typeof v === 'number' && Number.isFinite(v)) : [];
  const n = values.length;
  if (n === 0) {
    return { n: 0, mean: null, median: null, stdDev: null, min: null, max: null, lower: null, upper: null };
  }
  const sorted = [...values].sort((a, b) => a - b);
  const sum = values.reduce((acc, v) => acc + v, 0);
  const mean = sum / n;
  const median = n % 2 === 1 ? sorted[(n - 1) / 2] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2;
  const variance = values.reduce((acc, v) => acc + (v - mean) * (v - mean), 0) / n;
  const stdDev = Math.sqrt(variance);
  return {
    n,
    mean: round4(mean),
    median: round4(median),
    stdDev: round4(stdDev),
    min: round4(sorted[0]),
    max: round4(sorted[n - 1]),
    lower: round4(mean - stdDev),
    upper: round4(mean + stdDev)
  };
}
