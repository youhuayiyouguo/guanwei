#!/usr/bin/env node
/**
 * 观微（Guanwei）M1 Ground Truth — 定位效率自动化基准 CLI（YOU-6 / AC-003.1）。
 * 用法：node scripts/bench-locate.mjs [--iterations 30] [--out docs/m1-locate-benchmark.json] [--json]
 * 诚实声明：这是自动化基准，非真人盲测（耗时为本机脚本处理耗时，不含人眼阅读时间）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadFixtures } from '../src/eval/ground-truth.mjs';
import { runLocateBenchmark } from '../src/eval/locate-bench.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const argv = process.argv.slice(2);
const argValue = (name, fallback) => {
  const idx = argv.indexOf(`--${name}`);
  return idx >= 0 && argv[idx + 1] ? argv[idx + 1] : fallback;
};
const iterations = Number(argValue('iterations', '30'));
const outPath = path.resolve(argValue('out', path.join(ROOT, 'docs', 'm1-locate-benchmark.json')));
const jsonOnly = argv.includes('--json');

try {
  if (!Number.isInteger(iterations) || iterations < 1 || iterations > 500) throw new Error('iterations 需为 1-500 的整数');
  const { samples } = loadFixtures();
  const result = runLocateBenchmark(samples, { iterations });
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, `${JSON.stringify(result, null, 1)}\n`, 'utf8');
  if (jsonOnly) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    const r = result.raw_log_search;
    const w = result.workbench_diagnostic_jump;
    process.stdout.write(`观微定位效率自动化基准完成（任务 ${result.task_count}，迭代 ${result.iterations}）\n`);
    process.stdout.write(`  ${result.disclaimer}\n`);
    process.stdout.write(`  A. 原始日志检索：中位步数 ${r.median_steps}，P90 步数 ${r.p90_steps}，中位耗时 ${r.median_ms}ms，P90 ${r.p90_ms}ms\n`);
    process.stdout.write(`  B. 工作台证据跳转：中位步数 ${w.median_steps}，P90 步数 ${w.p90_steps}，中位耗时 ${w.median_ms}ms，P90 ${w.p90_ms}ms，诊断首点命中率 ${(w.diagnostic_first_hit_rate * 100).toFixed(1)}%，回退任务 ${w.fallback_tasks}\n`);
    process.stdout.write(`  结果已写入 ${path.relative(ROOT, outPath)}\n`);
  }
} catch (error) {
  process.stderr.write(`BENCH_FAILED: ${error && error.message ? error.message : String(error)}\n`);
  process.exit(2);
}
