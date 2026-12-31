import test from 'node:test';
import assert from 'node:assert/strict';

import { FX_TO_CNY, M1_PRICING_TABLE, computeTraceCost } from '../src/pricing/pricing.mjs';
import { TIME_INCONSISTENCY_THRESHOLD_MS, annotateTimeInconsistency, computeTimeInconsistency } from '../src/diagnostics/diagnostics.mjs';

test('[AC-006.1] 五类 Token 分档计价：独立单价、pricing_version、币种与 reasoning 去重规则', () => {
  const trace = {
    trace_id: 'a'.repeat(32),
    spans: [
      {
        span_id: '1'.repeat(16),
        model: 'claude-sonnet-4',
        tokens: { input: 1000000, output: 100000, cache_read: 500000, cache_write: 10000, reasoning: 50000 }
      }
    ]
  };
  const snapshot = JSON.stringify(trace);
  const result = computeTraceCost(trace);
  assert.equal(result.currency, 'CNY');
  assert.equal(result.pricing_version, M1_PRICING_TABLE.version);
  assert.equal(result.completeness, 'complete');
  assert.deepEqual(result.missing, []);
  // reasoning_included_in_output=true → reasoning 按 0 计费，防双计
  const expected = 21 + 10.5 + 1.05 + 0.2625;
  assert.equal(result.amount, Math.round(expected * 1000000) / 1000000);
  assert.equal(result.rules.reasoning_dedup, 'reasoning_included_in_output');
  assert.equal(result.breakdown.length, 1);
  const entry = result.breakdown[0];
  assert.equal(entry.model, 'claude-sonnet-4');
  assert.equal(entry.reasoning_dedup, true);
  assert.deepEqual(entry.tokens, { input: 1000000, output: 100000, cache_read: 500000, cache_write: 10000, reasoning: 50000 });
  assert.equal(entry.billed.reasoning, 0, 'reasoning 已含于 output 时不得重复计费');
  assert.equal(entry.billed.input, 21);
  assert.equal(entry.billed.output, 10.5);
  assert.equal(entry.amount, result.amount);
  assert.equal(JSON.stringify(trace), snapshot, '不得修改入参');

  const separateTable = { ...M1_PRICING_TABLE, version: 'test-sep', reasoning_included_in_output: false };
  const separate = computeTraceCost(trace, { pricingTable: separateTable });
  const expectedSeparate = expected + (50000 * 105) / 1000000;
  assert.equal(separate.amount, Math.round(expectedSeparate * 1000000) / 1000000, '分离计价时 reasoning 独立计费');
  assert.equal(separate.rules.reasoning_dedup, 'separate_reasoning_price');
  assert.equal(separate.breakdown[0].billed.reasoning, 5.25);
  assert.equal(separate.pricing_version, 'test-sep');

  const usd = computeTraceCost(trace, { currency: 'USD' });
  assert.equal(usd.currency, 'USD');
  assert.equal(usd.amount, Math.round((expected / FX_TO_CNY.USD) * 1000000) / 1000000);
  assert.throws(() => computeTraceCost(trace, { currency: 'EUR' }), RangeError);
});

test('[AC-006.1] 缺价模型与缺用量不以 0 替代：未定价返回 null，部分定价返回 partial，多模型分档累计', () => {
  const unpriced = computeTraceCost({ spans: [{ span_id: '1'.repeat(16), model: 'mystery-model-x', tokens: { input: 1000, output: 100 } }] });
  assert.equal(unpriced.amount, null);
  assert.equal(unpriced.completeness, null);
  assert.deepEqual(unpriced.missing, [{ kind: 'unpriced_model', model: 'mystery-model-x', span_id: '1'.repeat(16) }]);

  const partial = computeTraceCost({
    spans: [
      { span_id: '1'.repeat(16), model: 'claude-haiku', tokens: { input: 1000000, output: 0, cache_read: null, cache_write: null, reasoning: null } },
      { span_id: '2'.repeat(16), model: 'mystery-model-y', tokens: { input: 500, output: 50 } }
    ]
  });
  assert.equal(partial.completeness, 'partial');
  assert.equal(partial.amount, 5.6);
  assert.equal(partial.missing.some((m) => m.kind === 'unpriced_model' && m.model === 'mystery-model-y'), true);

  const noTokens = computeTraceCost({ spans: [{ span_id: '1'.repeat(16), model: 'claude-sonnet-4', tokens: { input: null, output: null, cache_read: null, cache_write: null, reasoning: null } }] });
  assert.equal(noTokens.amount, null);
  assert.equal(noTokens.completeness, null);
  assert.equal(noTokens.missing.some((m) => m.kind === 'missing_tokens'), true);

  const empty = computeTraceCost({ spans: [] });
  assert.equal(empty.amount, null);
  assert.deepEqual(empty.breakdown, []);

  const multi = computeTraceCost({
    spans: [
      { span_id: '1'.repeat(16), model: 'claude-sonnet-4', tokens: { input: 100000, output: 10000 } },
      { span_id: '2'.repeat(16), model: 'gpt-5-mini', tokens: { input: 200000, output: 0 } }
    ]
  });
  assert.equal(multi.completeness, 'complete');
  assert.equal(multi.breakdown.length, 2);
  // sonnet: 2.1 + 1.05 = 3.15 ; gpt-5-mini: 0.36 → 3.51
  assert.equal(multi.amount, 3.51);
  const gpt = multi.breakdown.find((b) => b.model === 'gpt-5-mini');
  assert.equal(gpt.span_count, 1);
  assert.equal(gpt.tokens.input, 200000);
});

test('[AC-006.2] 时间倒挂：子 Span 早于父 Span 严格超过 100ms 记录 time_inconsistency_ms 且不改原始时间戳', () => {
  const base = Date.UTC(2026, 11, 31, 10, 0, 0);
  const parent = { span_id: '1'.repeat(16), parent_span_id: null, name: 'root', started_at: new Date(base).toISOString(), duration_ms: 1000 };
  const inverted = { span_id: '2'.repeat(16), parent_span_id: '1'.repeat(16), name: 'tool', started_at: new Date(base - 250).toISOString(), duration_ms: 100 };
  const exact = { span_id: '3'.repeat(16), parent_span_id: '1'.repeat(16), name: 'exact', started_at: new Date(base - 100).toISOString(), duration_ms: 100 };
  const over = { span_id: '4'.repeat(16), parent_span_id: '1'.repeat(16), name: 'over', started_at: new Date(base - 101).toISOString(), duration_ms: 100 };
  const normal = { span_id: '5'.repeat(16), parent_span_id: '1'.repeat(16), name: 'normal', started_at: new Date(base + 20).toISOString(), duration_ms: 100 };
  const orphan = { span_id: '6'.repeat(16), parent_span_id: 'f'.repeat(16), name: 'orphan', started_at: new Date(base).toISOString(), duration_ms: 100 };
  const spans = [parent, inverted, exact, over, normal, orphan];
  const snapshot = JSON.stringify(spans);
  const result = computeTimeInconsistency(spans);
  assert.equal(TIME_INCONSISTENCY_THRESHOLD_MS, 100);
  assert.equal(result.threshold_ms, 100);
  assert.equal(result.max_ms, 250);
  assert.equal(result.warnings.length, 2);
  assert.deepEqual(result.warnings.map((w) => [w.span_id, w.time_inconsistency_ms]), [[inverted.span_id, 250], [over.span_id, 101]]);
  const byId = Object.fromEntries(result.items.map((item) => [item.span_id, item]));
  assert.equal(byId[parent.span_id].time_inconsistency_ms, null);
  assert.equal(byId[inverted.span_id].time_inconsistency_ms, 250);
  assert.equal(byId[inverted.span_id].warning, true);
  assert.equal(byId[exact.span_id].warning, false, '恰好 100ms 不告警（严格大于）');
  assert.equal(byId[exact.span_id].time_inconsistency_ms, 0);
  assert.equal(byId[over.span_id].warning, true);
  assert.equal(byId[normal.span_id].time_inconsistency_ms, 0);
  assert.equal(byId[orphan.span_id].time_inconsistency_ms, null);
  assert.equal(byId[orphan.span_id].warning, false);
  assert.equal(JSON.stringify(spans), snapshot, '不得修改原始 Span 时间戳');

  const annotated = annotateTimeInconsistency(spans);
  assert.notEqual(annotated, spans);
  assert.equal(annotated.find((s) => s.span_id === inverted.span_id).started_at, inverted.started_at, '原始开始时间保持不变');
  assert.equal(annotated.find((s) => s.span_id === inverted.span_id).time_inconsistency_ms, 250);
  assert.equal(annotated.find((s) => s.span_id === inverted.span_id).time_inconsistency_warning, true);
  assert.equal(annotated.find((s) => s.span_id === exact.span_id).time_inconsistency_warning, false);
  assert.equal(annotated.find((s) => s.span_id === normal.span_id).time_inconsistency_ms, 0);

  const noWarn = computeTimeInconsistency([parent, normal]);
  assert.equal(noWarn.warnings.length, 0);
  assert.equal(noWarn.max_ms, 0);
  assert.equal(computeTimeInconsistency([]).max_ms, 0);
});
