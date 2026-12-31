import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  GROUND_TRUTH_RULES,
  contingency,
  evaluateGroundTruth,
  formatRate,
  loadFixtures,
  predictSample,
  validateSample,
  wilsonInterval
} from '../src/eval/ground-truth.mjs';
import { predictWithLegacyV1 } from '../src/eval/legacy-v1.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CLI = path.join(ROOT, 'scripts', 'eval-ground-truth.mjs');

function toolSpan(id, overrides = {}) {
  return {
    span_id: id.repeat(16),
    parent_span_id: null,
    kind: 'tool',
    name: 'synth.tool',
    tool_name: 'edit_file',
    status: 'ok',
    error_category: null,
    started_at: new Date(Date.UTC(2026, 0, 1, 0, 0, 0) + (overrides.offsetMs || 0)).toISOString(),
    duration_ms: 10,
    finish_reason: null,
    tokens: { input: null, output: null, cache_read: null, cache_write: null, reasoning: null },
    attributes: {},
    ...overrides
  };
}

function llmSpan(id, overrides = {}) {
  return {
    span_id: id.repeat(16),
    parent_span_id: null,
    kind: 'llm',
    name: 'synth.llm',
    tool_name: null,
    status: 'ok',
    error_category: null,
    started_at: '2026-01-01T00:00:00.000Z',
    duration_ms: 100,
    finish_reason: null,
    tokens: { input: null, output: null, cache_read: null, cache_write: null, reasoning: null },
    attributes: {},
    ...overrides
  };
}

test('[AC-002.1] 95% Wilson 区间与混淆矩阵：已知参考值、边界（0/0、0/n、n/n）与数值精度', () => {
  const half = wilsonInterval(5, 10);
  assert.equal(half.rate, 0.5);
  assert.ok(Math.abs(half.lower - 0.2366) < 0.002, `wilson(5,10).lower=${half.lower}`);
  assert.ok(Math.abs(half.upper - 0.7634) < 0.002, `wilson(5,10).upper=${half.upper}`);
  const zero = wilsonInterval(0, 10);
  assert.equal(zero.lower, 0);
  assert.ok(Math.abs(zero.upper - 0.2775) < 0.002, `wilson(0,10).upper=${zero.upper}`);
  const full = wilsonInterval(10, 10);
  assert.equal(full.upper, 1);
  assert.ok(Math.abs(full.lower - 0.7225) < 0.002, `wilson(10,10).lower=${full.lower}`);
  const two = wilsonInterval(1, 2);
  assert.ok(Math.abs(two.lower - 0.0945) < 0.002);
  assert.ok(Math.abs(two.upper - 0.9055) < 0.002);
  const empty = wilsonInterval(0, 0);
  assert.deepEqual(empty, { k: 0, n: 0, rate: null, lower: null, upper: null });
  assert.equal(wilsonInterval(0, 0, 1.96).upper, null);

  assert.equal(contingency(true, true), 'tp');
  assert.equal(contingency(false, true), 'fp');
  assert.equal(contingency(true, false), 'fn');
  assert.equal(contingency(false, false), 'tn');
  assert.equal(formatRate(half).includes('95% CI'), true);
  assert.equal(formatRate(empty), 'N/A');

  const errors = validateSample({ id: 'x', source_group: 'bad', spans: [], labels: {} });
  assert.ok(errors.length >= 3);
  const ok = validateSample({ id: 'ok', source_group: 'synthetic', spans: [toolSpan('1')], labels: { REPEAT_FAILURE_LOOP: false, FINISH_REASON_LENGTH: false, REPEATED_FILE_OR_FANOUT: false } });
  assert.deepEqual(ok, []);
});

test('[AC-002.1] 评测引擎混淆矩阵：手写样本精确统计 TP/FP/FN/TN、分来源汇总并如实记录 FN/FP', () => {
  const labels = (overrides = {}) => ({ REPEAT_FAILURE_LOOP: false, FINISH_REASON_LENGTH: false, REPEATED_FILE_OR_FANOUT: false, ...overrides });
  const samples = [
    {
      id: 'h-pub-pos',
      source_group: 'public_derived',
      labels: labels({ REPEAT_FAILURE_LOOP: true }),
      spans: [toolSpan('1', { status: 'error', error_category: 'TS2345', offsetMs: 0 }), toolSpan('2', { status: 'error', error_category: 'TS2345', offsetMs: 1000 }), toolSpan('3', { status: 'error', error_category: 'TS2345', offsetMs: 2000 })]
    },
    {
      id: 'h-pub-neg',
      source_group: 'public_derived',
      labels: labels(),
      spans: [toolSpan('4', { status: 'error', error_category: 'TS2345', offsetMs: 0 }), toolSpan('5', { status: 'error', error_category: 'TS2345', offsetMs: 1000 })]
    },
    {
      id: 'h-syn-pos',
      source_group: 'synthetic',
      labels: labels({ FINISH_REASON_LENGTH: true }),
      spans: [llmSpan('6', { finish_reason: 'length' })]
    },
    {
      id: 'h-syn-neg',
      source_group: 'synthetic',
      labels: labels(),
      spans: [llmSpan('7', { finish_reason: 'stop' })]
    }
  ];
  const ev = evaluateGroundTruth(samples);
  assert.equal(ev.total_samples, 4);
  assert.equal(ev.overall.sample_count, 4);
  const r1 = ev.overall.rules.REPEAT_FAILURE_LOOP;
  assert.deepEqual({ positives: r1.positives, negatives: r1.negatives, tp: r1.tp, fp: r1.fp, fn: r1.fn, tn: r1.tn }, { positives: 1, negatives: 3, tp: 1, fp: 0, fn: 0, tn: 3 });
  assert.equal(r1.recall.rate, 1);
  assert.equal(r1.precision.rate, 1);
  assert.equal(r1.fpr.rate, 0);
  const r2 = ev.overall.rules.FINISH_REASON_LENGTH;
  assert.deepEqual({ tp: r2.tp, fp: r2.fp, fn: r2.fn, tn: r2.tn }, { tp: 1, fp: 0, fn: 0, tn: 3 });
  const r3 = ev.overall.rules.REPEATED_FILE_OR_FANOUT;
  assert.deepEqual({ positives: r3.positives, tp: r3.tp, fn: r3.fn, tn: r3.tn }, { positives: 0, tp: 0, fn: 0, tn: 4 });
  assert.equal(r3.recall.rate, null);
  assert.equal(r3.fpr.rate, 0);
  assert.equal(ev.by_source.public_derived.sample_count, 2);
  assert.equal(ev.by_source.synthetic.sample_count, 2);
  assert.deepEqual(ev.failures, []);

  const failing = [
    { id: 'f-fn', source_group: 'synthetic', labels: labels({ REPEAT_FAILURE_LOOP: true }), spans: [toolSpan('8')] },
    { id: 'f-fp', source_group: 'public_derived', labels: labels(), spans: [toolSpan('9', { status: 'error', error_category: 'INVALID_ARGUMENT', offsetMs: 0 })] }
  ];
  const evFail = evaluateGroundTruth(failing);
  assert.equal(evFail.failures.length, 2);
  assert.equal(evFail.failures.find((f) => f.sample_id === 'f-fn').type, 'FN');
  assert.equal(evFail.failures.find((f) => f.sample_id === 'f-fp').type, 'FP');
  assert.equal(evFail.overall.rules.REPEAT_FAILURE_LOOP.recall.rate, 0);
  assert.equal(evFail.overall.rules.REPEAT_FAILURE_LOOP.precision.rate, 0);
  assert.equal(evFail.overall.rules.REPEAT_FAILURE_LOOP.fpr.rate, 1);
  const inputSnapshot = JSON.stringify(samples);
  predictSample(samples[0]);
  assert.equal(JSON.stringify(samples), inputSnapshot, '评测不得修改输入样本');
});

test('[AC-002.1] 真实入仓 fixture 评测结果可复现：N=55、分来源计数、失败项如实暴露且修复前基线可对比', () => {
  const { samples } = loadFixtures();
  assert.equal(samples.length, 55);
  assert.equal(samples.filter((s) => s.source_group === 'public_derived').length, 25);
  assert.equal(samples.filter((s) => s.source_group === 'synthetic').length, 30);
  const current = evaluateGroundTruth(samples);
  const overallR1 = current.overall.rules.REPEAT_FAILURE_LOOP;
  assert.deepEqual({ tp: overallR1.tp, fp: overallR1.fp, fn: overallR1.fn, tn: overallR1.tn }, { tp: 13, fp: 1, fn: 6, tn: 35 });
  assert.equal(overallR1.recall.rate, 0.6842);
  assert.equal(overallR1.precision.rate, 0.9286);
  assert.equal(overallR1.fpr.rate, 0.0278);
  const pubR1 = current.by_source.public_derived.rules.REPEAT_FAILURE_LOOP;
  assert.deepEqual({ tp: pubR1.tp, fp: pubR1.fp, fn: pubR1.fn, tn: pubR1.tn }, { tp: 7, fp: 1, fn: 6, tn: 11 });
  assert.equal(pubR1.recall.rate, 0.5385);
  assert.equal(pubR1.precision.rate, 0.875);
  assert.equal(pubR1.fpr.rate, 0.0833);
  const synR1 = current.by_source.synthetic.rules.REPEAT_FAILURE_LOOP;
  assert.deepEqual({ tp: synR1.tp, fp: synR1.fp, fn: synR1.fn, tn: synR1.tn }, { tp: 6, fp: 0, fn: 0, tn: 24 });
  for (const rule of ['FINISH_REASON_LENGTH', 'REPEATED_FILE_OR_FANOUT']) {
    const m = current.overall.rules[rule];
    assert.equal(m.fn, 0);
    assert.equal(m.fp, 0);
    assert.equal(m.recall.rate, 1);
    assert.equal(m.precision.rate, 1);
    assert.equal(m.fpr.rate, 0);
  }
  assert.equal(current.failures.length, 7, '应如实保留 6 FN + 1 FP');
  assert.equal(current.failures.filter((f) => f.type === 'FN').length, 6);
  assert.equal(current.failures.filter((f) => f.type === 'FP').length, 1);
  assert.equal(current.failures.find((f) => f.type === 'FP').sample_id, 'pub-de65de743d');
  assert.equal(current.per_sample.length, 55);
  for (const rule of GROUND_TRUTH_RULES) assert.ok(rule in current.overall.rules);

  const legacy = evaluateGroundTruth(samples, { predictor: predictWithLegacyV1 });
  const before = legacy.overall.rules.REPEAT_FAILURE_LOOP;
  assert.deepEqual({ tp: before.tp, fp: before.fp, fn: before.fn, tn: before.tn }, { tp: 15, fp: 7, fn: 4, tn: 29 });
  assert.equal(before.precision.rate, 0.6818);
  assert.equal(before.fpr.rate, 0.1944);
  assert.equal(legacy.by_source.public_derived.rules.REPEAT_FAILURE_LOOP.fp, 7);
  assert.equal(predictWithLegacyV1(samples[0]).ruleIds instanceof Set, true);
});

test('[AC-002.2] 报告 CLI：退出码 0、JSON 摘要、报告含 Wilson 区间/修复前后对比/失败明细/非真人盲测声明且确定性可复现', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gw-gt-report-'));
  try {
    const outA = path.join(tmp, 'a.md');
    const outB = path.join(tmp, 'b.md');
    const runA = spawnSync(process.execPath, [CLI, '--json', '--out', outA], { encoding: 'utf8', timeout: 30000 });
    assert.equal(runA.status, 0, runA.stderr);
    const json = JSON.parse(runA.stdout);
    assert.equal(json.ok, true);
    assert.equal(json.total_samples, 55);
    assert.deepEqual(json.counts, { public_derived: 25, synthetic: 30 });
    assert.equal(json.failures.length, 7);
    assert.equal(json.human_blind_study_executed, false);
    assert.equal(json.overall.REPEAT_FAILURE_LOOP.fp, 1);
    assert.equal(json.legacy_overall_repeat_loop.fp, 7);
    const runB = spawnSync(process.execPath, [CLI, '--json', '--out', outB], { encoding: 'utf8', timeout: 30000 });
    assert.equal(runB.status, 0, runB.stderr);
    const reportA = fs.readFileSync(outA, 'utf8');
    const reportB = fs.readFileSync(outB, 'utf8');
    assert.equal(reportA, reportB, '报告生成必须确定性可复现');
    for (const marker of [
      '# 观微（Guanwei）M1 Ground Truth 客观验收报告（YOU-6）',
      'CC BY 4.0',
      '35455389ab51bf5e2306bfd436ef72d0f98bf882',
      '95% Wilson',
      'public_derived',
      'synthetic',
      '68.4% [46.0%, 84.6%]',
      '92.9% [68.5%, 98.7%]',
      '2.8% [0.5%, 14.2%]',
      '修复前（v1 累计失败）',
      '修复后（v2 连续失败 + 匿名动作）',
      'BUG-GT-001',
      'pub-de65de743d',
      '自动化基准，非真人盲测',
      '未执行',
      'score-blind-study.mjs',
      'GUANWEI_TEST_PG_URL'
    ]) {
      assert.ok(reportA.includes(marker), `报告缺少关键内容标记: ${marker}`);
    }
    assert.equal(reportA.includes('修复前（v1 累计失败） | overall | 15 | 7 | 4 | 29'), true);
    assert.equal(reportA.includes('修复后（v2 连续失败 + 匿名动作） | overall | 13 | 1 | 6 | 35'), true);
    const committed = fs.readFileSync(path.join(ROOT, 'docs', 'm1-ground-truth-report.md'), 'utf8');
    assert.equal(committed, reportA, '入仓报告应与 npm run eval:ground-truth 生成结果一致');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
