/**
 * 观微（Guanwei）M1 Ground Truth 离线评测引擎（YOU-6 / ADR-011）。
 *
 * - 读取 fixtures/ground-truth/{public-derived,synthetic}.json（100% 脱敏结构化事件 + 透明标签）；
 * - 对每条样本运行内置诊断规则（runM1Diagnostics），按规则统计 TP/FP/FN/TN；
 * - 按来源（public_derived / synthetic / overall）分别计算 Recall、Precision、FPR 及 95% Wilson 置信区间；
 * - 如实输出全部漏报（FN）与误报（FP）明细，禁止为了指标删除难例或修改标签。
 *
 * 纯函数：不读写网络、不修改输入样本。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runM1Diagnostics } from '../diagnostics/diagnostics.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_FIXTURES_DIR = path.resolve(__dirname, '../../fixtures/ground-truth');

export const GROUND_TRUTH_RULES = Object.freeze(['REPEAT_FAILURE_LOOP', 'FINISH_REASON_LENGTH', 'REPEATED_FILE_OR_FANOUT']);
export const SOURCE_GROUPS = Object.freeze(['public_derived', 'synthetic']);
const Z_95 = 1.959963984540054;

function round4(value) {
  if (value === null || value === undefined || Number.isNaN(value)) return null;
  return Math.round((value + Number.EPSILON) * 10000) / 10000;
}

/**
 * 95% Wilson 置信区间。k=命中数，n=试验数；n=0 时返回 null 区间。
 */
export function wilsonInterval(k, n, z = Z_95) {
  const hits = Number(k) || 0;
  const total = Number(n) || 0;
  if (total <= 0) {
    return { k: hits, n: total, rate: null, lower: null, upper: null };
  }
  const p = hits / total;
  const z2 = z * z;
  const denom = 1 + z2 / total;
  const center = (p + z2 / (2 * total)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / total + z2 / (4 * total * total))) / denom;
  return {
    k: hits,
    n: total,
    rate: round4(p),
    lower: round4(Math.max(0, center - half)),
    upper: round4(Math.min(1, center + half))
  };
}

export function contingency(actualPositive, predictedPositive) {
  if (actualPositive && predictedPositive) return 'tp';
  if (!actualPositive && predictedPositive) return 'fp';
  if (actualPositive && !predictedPositive) return 'fn';
  return 'tn';
}

export function validateSample(sample, { expectedGroup = null } = {}) {
  const errors = [];
  if (!sample || typeof sample !== 'object') return ['样本不是对象'];
  if (typeof sample.id !== 'string' || !sample.id) errors.push('缺少 id');
  if (!SOURCE_GROUPS.includes(sample.source_group)) errors.push(`source_group 非法: ${sample.source_group}`);
  if (expectedGroup && sample.source_group !== expectedGroup) errors.push(`source_group 应为 ${expectedGroup}`);
  if (!Array.isArray(sample.spans) || sample.spans.length === 0) errors.push('缺少 spans');
  if (!sample.labels || typeof sample.labels !== 'object') errors.push('缺少 labels');
  else {
    for (const rule of GROUND_TRUTH_RULES) {
      if (typeof sample.labels[rule] !== 'boolean') errors.push(`labels 缺少布尔规则 ${rule}`);
    }
  }
  for (const span of Array.isArray(sample.spans) ? sample.spans : []) {
    if (!span || typeof span.span_id !== 'string' || !span.span_id) errors.push('Span 缺少 span_id');
    if (!span || typeof span.kind !== 'string') errors.push('Span 缺少 kind');
  }
  return errors;
}

export function loadFixtures(dir = DEFAULT_FIXTURES_DIR) {
  const pubPath = path.join(dir, 'public-derived.json');
  const synPath = path.join(dir, 'synthetic.json');
  const publicFixture = JSON.parse(fs.readFileSync(pubPath, 'utf8'));
  const syntheticFixture = JSON.parse(fs.readFileSync(synPath, 'utf8'));
  if (publicFixture.source_group !== 'public_derived') throw new Error('public-derived.json source_group 非法');
  if (syntheticFixture.source_group !== 'synthetic') throw new Error('synthetic.json source_group 非法');
  const samples = [];
  const errors = [];
  for (const sample of publicFixture.samples || []) {
    for (const error of validateSample(sample, { expectedGroup: 'public_derived' })) errors.push(`${sample?.id || '?'}: ${error}`);
    samples.push(sample);
  }
  for (const sample of syntheticFixture.samples || []) {
    for (const error of validateSample(sample, { expectedGroup: 'synthetic' })) errors.push(`${sample?.id || '?'}: ${error}`);
    samples.push(sample);
  }
  if (errors.length) throw new Error(`Ground Truth fixture 校验失败：${errors.slice(0, 5).join('; ')}`);
  return { publicFixture, syntheticFixture, samples };
}

/**
 * 预测：返回 { ruleIds: Set, diagnostics: [] }。不修改样本。
 */
export function predictSample(sample, options = {}) {
  const result = runM1Diagnostics({ trace_id: sample.id, spans: sample.spans }, options);
  return {
    diagnostics: result.diagnostics,
    ruleIds: new Set(result.diagnostics.map((diag) => diag.rule_id)),
    missing_evidence: result.missing_evidence
  };
}

function emptyCounts() {
  return { positives: 0, negatives: 0, tp: 0, fp: 0, fn: 0, tn: 0 };
}

function buildRuleMetrics(counts) {
  const recall = wilsonInterval(counts.tp, counts.tp + counts.fn);
  const precision = wilsonInterval(counts.tp, counts.tp + counts.fp);
  const fpr = wilsonInterval(counts.fp, counts.fp + counts.tn);
  return {
    positives: counts.positives,
    negatives: counts.negatives,
    tp: counts.tp,
    fp: counts.fp,
    fn: counts.fn,
    tn: counts.tn,
    recall,
    precision,
    fpr
  };
}

/**
 * 汇总某组样本的分规则指标。
 */
export function summarizeSamples(samples, predictions) {
  const byRule = {};
  for (const rule of GROUND_TRUTH_RULES) byRule[rule] = emptyCounts();
  for (const sample of samples) {
    const predicted = predictions.get(sample.id);
    for (const rule of GROUND_TRUTH_RULES) {
      const actual = sample.labels[rule] === true;
      const hit = predicted.ruleIds.has(rule);
      const counts = byRule[rule];
      if (actual) counts.positives += 1;
      else counts.negatives += 1;
      counts[contingency(actual, hit)] += 1;
    }
  }
  const rules = {};
  for (const rule of GROUND_TRUTH_RULES) rules[rule] = buildRuleMetrics(byRule[rule]);
  return { sample_count: samples.length, rules };
}

/**
 * 运行完整评测：返回 overall / public_derived / synthetic 分规则指标 + failures + per_sample。
 */
export function evaluateGroundTruth(samples, options = {}) {
  const predictor = typeof options.predictor === 'function' ? options.predictor : (sample) => predictSample(sample, options);
  const predictions = new Map();
  const failures = [];
  const perSample = [];
  for (const sample of samples) {
    const prediction = predictor(sample);
    predictions.set(sample.id, prediction);
    for (const rule of GROUND_TRUTH_RULES) {
      const actual = sample.labels[rule] === true;
      const hit = prediction.ruleIds.has(rule);
      if (actual && !hit) {
        failures.push({ sample_id: sample.id, source_group: sample.source_group, rule_id: rule, type: 'FN', predicted_rules: Array.from(prediction.ruleIds).sort() });
      } else if (!actual && hit) {
        failures.push({ sample_id: sample.id, source_group: sample.source_group, rule_id: rule, type: 'FP', predicted_rules: Array.from(prediction.ruleIds).sort() });
      }
    }
    perSample.push({
      id: sample.id,
      source_group: sample.source_group,
      labels: { ...sample.labels },
      predicted: Array.from(prediction.ruleIds).sort(),
      diagnostics: prediction.diagnostics.map((diag) => ({ rule_id: diag.rule_id, severity: diag.severity, confidence: diag.confidence, span_ids: diag.span_ids }))
    });
  }
  const overall = summarizeSamples(samples, predictions);
  const groups = {};
  for (const group of SOURCE_GROUPS) {
    groups[group] = summarizeSamples(
      samples.filter((sample) => sample.source_group === group),
      predictions
    );
  }
  return {
    total_samples: samples.length,
    counts: {
      public_derived: groups.public_derived.sample_count,
      synthetic: groups.synthetic.sample_count
    },
    overall,
    by_source: groups,
    failures,
    per_sample: perSample
  };
}

export function formatRate(cell) {
  if (!cell || cell.rate === null) return 'N/A';
  const pct = `${(cell.rate * 100).toFixed(1)}%`;
  return `${pct}（${cell.k}/${cell.n}，95% CI ${(cell.lower * 100).toFixed(1)}%–${(cell.upper * 100).toFixed(1)}%）`;
}

export { round4 };
