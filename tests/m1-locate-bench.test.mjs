import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { loadFixtures } from '../src/eval/ground-truth.mjs';
import { BENCHMARK_DISCLAIMER, buildLocateTasks, median, percentile, runLocateBenchmark } from '../src/eval/locate-bench.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CLI = path.join(ROOT, 'scripts', 'bench-locate.mjs');

test('[AC-003.1] 定位基准统计工具与任务构建：中位/P90 计算、正例任务与目标 Span 定位正确', () => {
  assert.equal(median([1, 2, 3]), 2);
  assert.equal(median([1, 2, 3, 4]), 2.5);
  assert.equal(median([]), null);
  assert.equal(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.9), 9);
  assert.equal(percentile([5], 0.9), 5);
  assert.equal(percentile([], 0.9), null);
  const { samples } = loadFixtures();
  const tasks = buildLocateTasks(samples);
  assert.equal(tasks.length, 62, '公开 45 + 合成 17 正例任务');
  assert.equal(tasks.filter((t) => t.source_group === 'public_derived').length, 45);
  assert.equal(tasks.filter((t) => t.source_group === 'synthetic').length, 17);
  for (const task of tasks) {
    assert.ok(task.culprit_span_id && task.raw_index >= 0 && task.raw_index < task.span_count);
    assert.equal(task.task_id, `${task.sample_id}::${task.rule_id}`);
  }
});

test('[AC-003.1] 自动化定位基准：工作台证据跳转中位步数显著低于原始日志检索，漏报如实计入回退且声明非真人盲测', () => {
  const { samples } = loadFixtures();
  const result = runLocateBenchmark(samples, { iterations: 2 });
  assert.equal(result.task_count, 62);
  assert.equal(result.human_blind_study_executed, false);
  assert.equal(result.disclaimer, BENCHMARK_DISCLAIMER);
  assert.ok(result.disclaimer.includes('非真人盲测'));
  const raw = result.raw_log_search;
  const wb = result.workbench_diagnostic_jump;
  assert.equal(raw.tasks, 62);
  assert.equal(wb.tasks, 62);
  assert.equal(raw.success_rate, 1);
  assert.equal(wb.success_rate, 1);
  assert.equal(typeof raw.median_ms, 'number');
  assert.ok(raw.median_ms > 0);
  assert.ok(wb.median_ms > 0);
  assert.ok(wb.median_steps < raw.median_steps, `工作台中位步数 ${wb.median_steps} 应小于原始检索 ${raw.median_steps}`);
  assert.equal(wb.median_steps, 1);
  assert.ok(raw.median_steps > 1);
  assert.ok(wb.diagnostic_first_hit_rate > 0.8 && wb.diagnostic_first_hit_rate < 1, `诊断首点命中率应如实介于 0 与 1 之间: ${wb.diagnostic_first_hit_rate}`);
  assert.equal(wb.diagnostic_first_hits + wb.fallback_tasks, 62);
  for (const item of result.per_task) {
    if (item.diagnostic_first_hit) {
      assert.equal(item.workbench_steps, 1, '诊断命中且证据包含目标 Span 时为 1 步点击');
      assert.ok(item.workbench_steps <= item.raw_steps);
    } else {
      assert.equal(item.workbench_steps, 1 + item.raw_steps, '漏报/证据不符必须如实计入回退成本');
    }
    assert.ok(item.raw_steps >= 1);
  }
  for (const group of ['public_derived', 'synthetic']) {
    assert.ok(result.by_source[group], `缺少来源分组 ${group}`);
    assert.ok(result.by_source[group].tasks > 0);
  }
  const again = runLocateBenchmark(samples, { iterations: 1 });
  assert.deepEqual(again.per_task.map((t) => [t.task_id, t.raw_steps, t.workbench_steps, t.diagnostic_first_hit]), result.per_task.map((t) => [t.task_id, t.raw_steps, t.workbench_steps, t.diagnostic_first_hit]), '步数与命中判定必须确定性一致');
});

test('[AC-003.1] 基准 CLI 与入仓基准 JSON：退出码 0、字段齐全并包含非真人盲测声明', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gw-bench-'));
  try {
    const out = path.join(tmp, 'bench.json');
    const run = spawnSync(process.execPath, [CLI, '--iterations', '1', '--out', out], { encoding: 'utf8', timeout: 30000 });
    assert.equal(run.status, 0, run.stderr);
    assert.ok(run.stdout.includes('自动化基准（非真人盲测）'));
    const generated = JSON.parse(fs.readFileSync(out, 'utf8'));
    assert.equal(generated.task_count, 62);
    assert.equal(generated.human_blind_study_executed, false);
    const committed = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs', 'm1-locate-benchmark.json'), 'utf8'));
    assert.equal(committed.disclaimer, BENCHMARK_DISCLAIMER);
    assert.equal(committed.task_count, 62);
    assert.equal(committed.human_blind_study_executed, false);
    assert.equal(committed.raw_log_search.tasks, 62);
    assert.equal(committed.workbench_diagnostic_jump.tasks, 62);
    assert.equal(committed.workbench_diagnostic_jump.median_steps, 1);
    assert.ok(committed.by_source.public_derived && committed.by_source.synthetic);
    assert.equal(committed.per_task.length, 62);
    const bad = spawnSync(process.execPath, [CLI, '--iterations', 'abc'], { encoding: 'utf8', timeout: 15000 });
    assert.equal(bad.status, 2);
    assert.ok(bad.stderr.includes('BENCH_FAILED'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
