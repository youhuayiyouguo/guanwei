import test from 'node:test';
import assert from 'node:assert/strict';
import {
  filterRuns,
  summarizeMetrics,
  computeCost,
  summarizeEvalSamples,
  USD_CNY_RATE
} from '../web/src/core/metrics.mjs';

const PRICING = {
  version: '2026.12',
  currency: 'CNY',
  rates: [
    { model: 'gw-a', inputPerM: 20, outputPerM: 100, cacheReadPerM: 2, source: '内置基准' }
  ]
};

const RUNS = [
  {
    id: 'r1',
    projectId: 'p1',
    title: '支付锁修复',
    host: 'Claude Code',
    model: 'gw-a',
    status: 'ok',
    startedAtMs: 1000,
    durationMs: 1000,
    tokens: { in: 100, out: 50 },
    cost: { amount: 0.5, currency: 'CNY' },
    spans: [{ name: 'edit_file', toolName: 'edit_file' }]
  },
  {
    id: 'r2',
    projectId: 'p1',
    title: '积分对账',
    host: 'Codex',
    model: 'gw-a',
    status: 'warn',
    startedAtMs: 2000,
    durationMs: 3000,
    tokens: 400,
    cost: { amount: 1.5, currency: 'CNY' },
    spans: [{ name: 'query_schema_explain', toolName: 'query_schema_explain' }]
  },
  {
    id: 'r3',
    projectId: 'p2',
    title: '退款超时',
    host: 'Python OTLP',
    model: 'gw-unpriced',
    status: 'error',
    startedAtMs: 3000,
    durationMs: 5000,
    tokens: { in: 10, out: 0 },
    cost: null,
    spans: []
  }
];

test('[AC-005.1] filterRuns 支持多维组合筛选且不修改源数据', () => {
  const snapshot = JSON.stringify(RUNS);
  const byProject = filterRuns(RUNS, { projectId: 'p1' });
  assert.deepEqual(byProject.map((r) => r.id), ['r1', 'r2']);
  assert.notEqual(byProject, RUNS);

  assert.deepEqual(filterRuns(RUNS, { host: 'Codex' }).map((r) => r.id), ['r2']);
  assert.deepEqual(filterRuns(RUNS, { status: 'error' }).map((r) => r.id), ['r3']);
  assert.deepEqual(filterRuns(RUNS, { model: 'gw-a', status: 'ok' }).map((r) => r.id), ['r1']);
  assert.deepEqual(filterRuns(RUNS, { from: 2000, to: 2500 }).map((r) => r.id), ['r2']);
  assert.deepEqual(filterRuns(RUNS, { minCost: 1, maxCost: 2 }).map((r) => r.id), ['r2']);
  assert.deepEqual(filterRuns(RUNS, { query: 'EDIT_FILE' }).map((r) => r.id), ['r1']);
  assert.deepEqual(filterRuns(RUNS, { query: '退款' }).map((r) => r.id), ['r3']);
  assert.equal(filterRuns(RUNS, {}).length, 3);
  assert.equal(filterRuns(RUNS, { minCost: 0 }).length, 2, '未定价运行不应被费用筛选误计为 0');
  assert.equal(JSON.stringify(RUNS), snapshot);
});

test('[AC-005.2] summarizeMetrics 空/单条/极值均无 NaN 与 Infinity', () => {
  const empty = summarizeMetrics([]);
  assert.equal(empty.total, 0);
  assert.equal(empty.successRate, 0);
  assert.equal(empty.avgDurationMs, 0);
  assert.equal(empty.p95DurationMs, 0);
  assert.equal(empty.totalTokens, 0);
  assert.equal(empty.totalCost, null);
  assert.equal(empty.unpricedCount, 0);

  const single = summarizeMetrics([RUNS[0]]);
  assert.equal(single.total, 1);
  assert.equal(single.okCount, 1);
  assert.equal(single.successRate, 100);
  assert.equal(single.avgDurationMs, 1000);
  assert.equal(single.totalTokens, 150);
  assert.equal(single.totalCost, 0.5);

  const extreme = summarizeMetrics([
    { status: 'warn', durationMs: Number.MAX_SAFE_INTEGER, tokens: { in: 1e12, out: 0 }, cost: null },
    { status: 'ok', durationMs: 0, tokens: 0, cost: { amount: 0, currency: 'CNY' } }
  ]);
  const serialized = JSON.stringify(extreme);
  assert.equal(serialized.includes('null') && extreme.totalCost === null, false);
  assert.equal(Number.isFinite(extreme.avgDurationMs), true);
  assert.equal(Number.isFinite(extreme.p95DurationMs), true);
  assert.equal(Number.isFinite(extreme.successRate), true);
  assert.equal(extreme.unpricedCount, 1);
  for (const value of [extreme.successRate, extreme.avgDurationMs, extreme.p95DurationMs, extreme.totalTokens, extreme.totalCost]) {
    assert.equal(Number.isFinite(value), true);
  }

  const mixed = summarizeMetrics(RUNS);
  assert.equal(mixed.total, 3);
  assert.equal(mixed.okCount, 1);
  assert.equal(mixed.warnCount, 1);
  assert.equal(mixed.errorCount, 1);
  assert.equal(mixed.successRate, 66.67);
  assert.equal(mixed.avgDurationMs, 3000);
  assert.equal(mixed.totalCost, 2);
  assert.equal(mixed.unpricedCount, 1);
});

test('[AC-005.3] computeCost 支持 CNY/USD 换算与价目表版本来源，缺价返回 null', () => {
  const event = { model: 'gw-a', tokens: { in: 1000, out: 500, cache_read: 2000 } };
  const cny = computeCost(event, PRICING, 'CNY');
  assert.deepEqual(cny, { amount: 0.074, currency: 'CNY', pricingVersion: '2026.12', source: '内置基准' });

  const usd = computeCost(event, PRICING, 'USD');
  assert.equal(usd.currency, 'USD');
  assert.equal(usd.amount, Math.round((0.074 / USD_CNY_RATE) * 1e6) / 1e6);
  assert.equal(usd.pricingVersion, '2026.12');

  const usdTable = { version: 'usd-1', currency: 'USD', rates: [{ model: 'gw-u', inputPerM: 2, outputPerM: 8, source: '自定义' }] };
  const converted = computeCost({ model: 'gw-u', tokens: { in: 1000000, out: 0 } }, usdTable, 'CNY');
  assert.equal(converted.amount, 2 * USD_CNY_RATE);
  assert.equal(converted.source, '自定义');
  assert.equal(converted.pricingVersion, 'usd-1');

  assert.equal(computeCost({ model: 'missing-model', tokens: { in: 100, out: 100 } }, PRICING, 'CNY'), null);
  assert.equal(computeCost({ model: 'gw-a', tokens: { in: 100, out: 100 } }, PRICING, 'EUR'), null);
  assert.equal(computeCost({ model: 'gw-a' }, PRICING, 'CNY'), null);
  assert.equal(computeCost(null, PRICING, 'CNY'), null);
});

test('[AC-005.4] summarizeEvalSamples 计算均值/中位数/标准差/波动区间且空样本无 NaN', () => {
  const empty = summarizeEvalSamples([]);
  assert.equal(empty.n, 0);
  assert.equal(empty.mean, null);
  assert.equal(JSON.stringify(empty).includes('null'), true);
  assert.equal(empty.stdDev, null);

  const single = summarizeEvalSamples([5200]);
  assert.equal(single.n, 1);
  assert.equal(single.mean, 5200);
  assert.equal(single.median, 5200);
  assert.equal(single.stdDev, 0);
  assert.equal(single.lower, 5200);
  assert.equal(single.upper, 5200);

  const three = summarizeEvalSamples([1000, 2000, 3000]);
  assert.equal(three.n, 3);
  assert.equal(three.mean, 2000);
  assert.equal(three.median, 2000);
  assert.equal(three.min, 1000);
  assert.equal(three.max, 3000);
  const expectedStd = Math.sqrt(((1000 - 2000) ** 2 + 0 + (3000 - 2000) ** 2) / 3);
  assert.ok(Math.abs(three.stdDev - expectedStd) < 0.0002);
  assert.ok(Math.abs(three.lower - (2000 - expectedStd)) < 0.0002);
  assert.ok(Math.abs(three.upper - (2000 + expectedStd)) < 0.0002);

  const even = summarizeEvalSamples([10, 20, 30, 40]);
  assert.equal(even.median, 25);
  const filtered = summarizeEvalSamples([1, Number.NaN, Infinity, 'x', 3]);
  assert.equal(filtered.n, 2);
  assert.equal(filtered.mean, 2);
});
