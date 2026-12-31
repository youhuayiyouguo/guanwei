/**
 * 观微（Guanwei）M1 Ground Truth — 定位效率自动化基准（YOU-6 / AC-003.1）。
 *
 * 任务来源：Ground Truth 正例（每条正例规则 × 期望证据 Span = 一个「定位到正确可疑 Span」任务）。
 * 对比两条路径（均由无头脚本在本机同步执行、可重复）：
 *   A. 原始日志检索（raw_log_search）：按时间顺序逐条扫描序列化日志行，直到命中目标 Span；
 *      步数 = 目标 Span 在时间序中的位置序号；耗时 = 逐行序列化比对的本机处理耗时。
 *   B. 工作台证据跳转（workbench_diagnostic_jump）：运行内置诊断规则并点击 1 次证据按钮；
 *      步数 = 1（诊断命中且证据列表包含目标 Span）；若漏报/证据不符则回退人工在日志中逐条定位（1 + 原始步数）。
 *
 * 诚实声明：这是「自动化基准，非真人盲测」——耗时仅为本机脚本处理耗时，不包含人眼阅读/理解时间；
 * 真人盲测协议与计分脚本见 docs/m1-blind-study-protocol.md 与 scripts/score-blind-study.mjs（待招募 ≥8 人执行）。
 */

import { runM1Diagnostics } from '../diagnostics/diagnostics.mjs';
import { GROUND_TRUTH_RULES, predictSample } from './ground-truth.mjs';

export const BENCHMARK_DISCLAIMER = '自动化基准（非真人盲测）：步骤数与本机处理耗时由无头脚本测量，不含人眼阅读时间；真人盲测待招募 ≥8 人执行（见 docs/m1-blind-study-protocol.md）。';

function round3(value) {
  return Math.round((value + Number.EPSILON) * 1000) / 1000;
}

export function percentile(sorted, p) {
  if (!sorted.length) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[idx];
}

export function median(sorted) {
  if (!sorted.length) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function summarizeArm(values) {
  const sortedSteps = [...values.steps].sort((a, b) => a - b);
  const sortedTimes = [...values.times].sort((a, b) => a - b);
  const total = values.steps.length;
  const success = values.success.filter(Boolean).length;
  return {
    tasks: total,
    success_rate: total ? round3(success / total) : null,
    median_steps: median(sortedSteps),
    p90_steps: percentile(sortedSteps, 0.9),
    median_ms: sortedTimes.length ? round3(median(sortedTimes)) : null,
    p90_ms: sortedTimes.length ? round3(percentile(sortedTimes, 0.9)) : null
  };
}

export function buildLocateTasks(samples) {
  const tasks = [];
  for (const sample of samples) {
    const chronological = [...(sample.spans || [])].sort((a, b) => {
      const ta = String(a.started_at || '');
      const tb = String(b.started_at || '');
      if (ta !== tb) return ta < tb ? -1 : 1;
      return String(a.span_id).localeCompare(String(b.span_id));
    });
    for (const rule of GROUND_TRUTH_RULES) {
      if (sample.labels[rule] !== true) continue;
      const expected = Array.isArray(sample.expected_evidence?.[rule]) ? sample.expected_evidence[rule] : [];
      if (!expected.length) continue;
      const culprit = expected[0];
      const rawIndex = chronological.findIndex((span) => span.span_id === culprit);
      if (rawIndex < 0) continue;
      tasks.push({
        task_id: `${sample.id}::${rule}`,
        sample_id: sample.id,
        source_group: sample.source_group,
        rule_id: rule,
        culprit_span_id: culprit,
        expected_span_ids: expected,
        raw_index: rawIndex,
        span_count: chronological.length
      });
    }
  }
  return tasks;
}

function measureRawScan(logLines, culprit, iterations) {
  let steps = null;
  const times = [];
  for (let i = 0; i < iterations; i += 1) {
    const start = process.hrtime.bigint();
    let found = 0;
    for (let idx = 0; idx < logLines.length; idx += 1) {
      if (logLines[idx].includes(culprit)) {
        found = idx + 1;
        break;
      }
    }
    const elapsedMs = Number(process.hrtime.bigint() - start) / 1e6;
    if (steps === null) steps = found;
    times.push(elapsedMs);
  }
  return { steps, times };
}

function measureDiagnostics(sample, iterations) {
  const times = [];
  let result = null;
  for (let i = 0; i < iterations; i += 1) {
    const start = process.hrtime.bigint();
    const diagnostics = runM1Diagnostics({ trace_id: sample.id, spans: sample.spans });
    const elapsedMs = Number(process.hrtime.bigint() - start) / 1e6;
    if (result === null) result = diagnostics;
    times.push(elapsedMs);
  }
  return { diagnostics: result.diagnostics, times };
}

/**
 * 运行定位效率自动化基准。
 */
export function runLocateBenchmark(samples, { iterations = 30 } = {}) {
  const byId = new Map(samples.map((sample) => [sample.id, sample]));
  const tasks = buildLocateTasks(samples);
  const raw = { steps: [], times: [], success: [] };
  const workbench = { steps: [], times: [], success: [], diagnosticFirst: [], fallback: 0 };
  const perTask = [];

  for (const task of tasks) {
    const sample = byId.get(task.sample_id);
    const chronological = [...sample.spans].sort((a, b) => {
      const ta = String(a.started_at || '');
      const tb = String(b.started_at || '');
      if (ta !== tb) return ta < tb ? -1 : 1;
      return String(a.span_id).localeCompare(String(b.span_id));
    });
    const logLines = chronological.map((span) => JSON.stringify(span));
    const rawRun = measureRawScan(logLines, task.culprit_span_id, iterations);
    const rawSteps = rawRun.steps;
    raw.steps.push(rawSteps);
    raw.times.push(...rawRun.times);
    raw.success.push(rawSteps !== 0);

    const wbRun = measureDiagnostics(sample, iterations);
    const matching = wbRun.diagnostics.filter((diag) => diag.rule_id === task.rule_id);
    const diagnosticHit = matching.length > 0;
    const evidenceContainsCulprit = diagnosticHit && matching.some((diag) => (diag.span_ids || []).includes(task.culprit_span_id));
    const wbSteps = evidenceContainsCulprit ? 1 : 1 + (rawSteps || chronological.length);
    if (!evidenceContainsCulprit) workbench.fallback += 1;
    workbench.steps.push(wbSteps);
    workbench.times.push(...wbRun.times);
    workbench.success.push(true);
    workbench.diagnosticFirst.push(evidenceContainsCulprit);
    perTask.push({
      task_id: task.task_id,
      source_group: task.source_group,
      rule_id: task.rule_id,
      span_count: task.span_count,
      raw_steps: rawSteps,
      workbench_steps: wbSteps,
      diagnostic_first_hit: evidenceContainsCulprit
    });
  }

  const rawSummary = summarizeArm(raw);
  const wbSummary = summarizeArm(workbench);
  const diagnosticFirstHits = workbench.diagnosticFirst.filter(Boolean).length;
  const workbenchSummary = {
    ...wbSummary,
    diagnostic_first_hit_rate: tasks.length ? round3(diagnosticFirstHits / tasks.length) : null,
    diagnostic_first_hits: diagnosticFirstHits,
    fallback_tasks: workbench.fallback
  };
  const bySource = {};
  for (const group of ['public_derived', 'synthetic']) {
    const groupTasks = perTask.filter((item) => item.source_group === group);
    if (!groupTasks.length) continue;
    const rawSteps = groupTasks.map((item) => item.raw_steps).sort((a, b) => a - b);
    const wbSteps = groupTasks.map((item) => item.workbench_steps).sort((a, b) => a - b);
    bySource[group] = {
      tasks: groupTasks.length,
      raw_median_steps: median(rawSteps),
      raw_p90_steps: percentile(rawSteps, 0.9),
      workbench_median_steps: median(wbSteps),
      workbench_p90_steps: percentile(wbSteps, 0.9),
      diagnostic_first_hit_rate: round3(groupTasks.filter((item) => item.diagnostic_first_hit).length / groupTasks.length)
    };
  }

  return {
    disclaimer: BENCHMARK_DISCLAIMER,
    human_blind_study_executed: false,
    iterations,
    task_count: tasks.length,
    raw_log_search: rawSummary,
    workbench_diagnostic_jump: workbenchSummary,
    by_source: bySource,
    per_task: perTask
  };
}

export { predictSample };
