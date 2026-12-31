/**
 * 观微（Guanwei）M1 — 单 Trace 五类 Token 分档计价（ADR-005 / 架构 §6.2）。
 *
 * 公式：
 *   C_span = (T_input×P_input + T_output×P_output + T_cache_read×P_cache_read
 *             + T_cache_write×P_cache_write + T_reasoning×P_reasoning_effective) / unit_tokens
 *
 * 契约：
 * - 五类 Token 独立单价；输出带 pricing_version 与币种；
 * - 缺价模型或缺用量返回 partial 或 null（UI 标「未定价」），绝不以 0 替代；
 * - 去重规则：当价目表声明 `reasoning_included_in_output: true` 时，reasoning Token 已包含在 output 中，
 *   reasoning 单价按 0 计费（breakdown 中显式标 `reasoning_dedup: true`），防止双计；否则按 reasoning 单价独立计费；
 * - 纯函数、不修改入参。
 */

export const M1_PRICING_TABLE = Object.freeze({
  version: 'm1-2026-12-synthetic',
  currency: 'CNY',
  unit_tokens: 1000000,
  reasoning_included_in_output: true,
  rates: Object.freeze([
    Object.freeze({ model: 'claude-sonnet-4', inputPerM: 21, outputPerM: 105, cacheReadPerM: 2.1, cacheWritePerM: 26.25, reasoningPerM: 105, source: 'm1-sample-rates' }),
    Object.freeze({ model: 'claude-haiku', inputPerM: 5.6, outputPerM: 28, cacheReadPerM: 0.56, cacheWritePerM: 7, reasoningPerM: 28, source: 'm1-sample-rates' }),
    Object.freeze({ model: 'codex-5.2', inputPerM: 14, outputPerM: 56, cacheReadPerM: 3.5, cacheWritePerM: 14, reasoningPerM: 56, source: 'm1-sample-rates' }),
    Object.freeze({ model: 'gpt-5-mini', inputPerM: 1.8, outputPerM: 7.2, cacheReadPerM: 0.18, cacheWritePerM: 1.8, reasoningPerM: 7.2, source: 'm1-sample-rates' })
  ])
});

export const FX_TO_CNY = Object.freeze({ CNY: 1, USD: 7.2 });

const TOKEN_KEYS = ['input', 'output', 'cache_read', 'cache_write', 'reasoning'];

function round6(value) {
  return Math.round((value + Number.EPSILON) * 1000000) / 1000000;
}

function nonNegNumber(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value;
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value)) && Number(value) >= 0) return Number(value);
  return null;
}

function emptyTokens() {
  return { input: 0, output: 0, cache_read: 0, cache_write: 0, reasoning: 0 };
}

/**
 * 计算单 Trace 五类 Token 分档计价。
 * @param {{ trace_id?: string, spans?: object[] }} trace 归一化 Span 列表（含 model 与 tokens{input,output,cache_read,cache_write,reasoning}）
 * @param {{ pricingTable?: object, currency?: string }} [options]
 */
export function computeTraceCost(trace = {}, { pricingTable = M1_PRICING_TABLE, currency } = {}) {
  const table = pricingTable || M1_PRICING_TABLE;
  const targetCurrency = String(currency || table.currency || 'CNY').toUpperCase();
  if (!(targetCurrency in FX_TO_CNY)) {
    throw new RangeError(`不支持的币种 ${targetCurrency}（仅支持 ${Object.keys(FX_TO_CNY).join('/')}）`);
  }
  const tableCurrency = String(table.currency || 'CNY').toUpperCase();
  const tableUnit = Number(table.unit_tokens) || 1000000;
  const rateByModel = new Map((table.rates || []).map((rate) => [rate.model, rate]));
  const reasoningIncluded = table.reasoning_included_in_output === true;
  const spans = Array.isArray(trace?.spans) ? trace.spans : [];
  const breakdownMap = new Map();
  const missing = [];
  let amountTable = 0;
  let pricedSpans = 0;
  let pricedUsage = 0;

  for (const span of spans) {
    const tokens = span?.tokens;
    const usage = {};
    let hasUsage = false;
    for (const key of TOKEN_KEYS) {
      const value = tokens ? nonNegNumber(tokens[key]) : null;
      usage[key] = value ?? 0;
      if (value !== null && value > 0) hasUsage = true;
    }
    if (!hasUsage) continue;
    pricedUsage += 1;
    const model = span.model || trace?.model || 'unknown';
    const rate = rateByModel.get(model);
    if (!rate) {
      missing.push({ kind: 'unpriced_model', model, span_id: span.span_id || null });
      continue;
    }
    const billed = {
      input: (usage.input * (Number(rate.inputPerM) || 0)) / tableUnit,
      output: (usage.output * (Number(rate.outputPerM) || 0)) / tableUnit,
      cache_read: (usage.cache_read * (Number(rate.cacheReadPerM) || 0)) / tableUnit,
      cache_write: (usage.cache_write * (Number(rate.cacheWritePerM) || 0)) / tableUnit,
      reasoning: reasoningIncluded ? 0 : (usage.reasoning * (Number(rate.reasoningPerM) || 0)) / tableUnit
    };
    const spanAmount = billed.input + billed.output + billed.cache_read + billed.cache_write + billed.reasoning;
    amountTable += spanAmount;
    pricedSpans += 1;
    if (!breakdownMap.has(model)) {
      breakdownMap.set(model, {
        model,
        span_count: 0,
        tokens: emptyTokens(),
        billed: { input: 0, output: 0, cache_read: 0, cache_write: 0, reasoning: 0 },
        reasoning_dedup: reasoningIncluded,
        amount: 0
      });
    }
    const entry = breakdownMap.get(model);
    entry.span_count += 1;
    for (const key of TOKEN_KEYS) {
      entry.tokens[key] += usage[key];
      entry.billed[key] += billed[key];
    }
    entry.amount += spanAmount;
  }

  let completeness = null;
  if (pricedSpans > 0) {
    completeness = missing.length ? 'partial' : 'complete';
  } else if (pricedUsage === 0 || !missing.some((m) => m.kind === 'unpriced_model')) {
    completeness = null;
    missing.push({ kind: 'missing_tokens', model: null, span_id: null });
  }

  const fx = FX_TO_CNY[tableCurrency] / FX_TO_CNY[targetCurrency] || 1;
  const amount = pricedSpans > 0 ? round6(amountTable * fx) : null;
  const breakdown = Array.from(breakdownMap.values()).map((entry) => ({
    ...entry,
    tokens: { ...entry.tokens },
    billed: Object.fromEntries(TOKEN_KEYS.map((key) => [key, round6(entry.billed[key] * fx)])),
    amount: round6(entry.amount * fx)
  }));

  return {
    trace_id: trace?.trace_id || trace?.traceId || null,
    currency: targetCurrency,
    pricing_version: table.version || 'unknown',
    amount,
    completeness,
    missing,
    breakdown,
    rules: {
      reasoning_dedup: reasoningIncluded ? 'reasoning_included_in_output' : 'separate_reasoning_price',
      unit_tokens: tableUnit,
      formula: 'C = (T_input*P_in + T_output*P_out + T_cache_read*P_cr + T_cache_write*P_cw + T_reasoning*P_rs) / unit_tokens',
      fx_to_cny: { ...FX_TO_CNY }
    }
  };
}
