#!/usr/bin/env node
/**
 * 观微（Guanwei）M1 Ground Truth — 真人随机分组交叉盲测计分 CLI（YOU-6 / AC-003.2）。
 *
 * 用法：
 *   node scripts/score-blind-study.mjs --template                  # 输出空白 CSV 采集模板（无任何伪造数据）
 *   node scripts/score-blind-study.mjs --input records.csv|json    # 对真实招募数据计分（--json 输出 JSON）
 *   npm run score:blind-study -- --template
 *
 * 注意：真人 ≥8 人盲测尚未执行；本脚本不内置/不生成任何参与者数据。
 */
import fs from 'node:fs';
import path from 'node:path';
import { BLIND_STUDY_DISCLAIMER, BlindStudyError, scoreBlindStudy } from '../src/eval/blind-study.mjs';

export const TEMPLATE_CSV_HEADER = 'participant_id,task_id,arm,position,success,time_seconds,clicks,first_click_correct';

function parseCsv(text) {
  const lines = String(text || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length < 2) throw new BlindStudyError('INVALID_INPUT', 'CSV 至少需要表头与一行数据');
  const header = lines[0].split(',').map((cell) => cell.trim());
  const required = ['participant_id', 'task_id', 'arm', 'success', 'time_seconds', 'clicks'];
  for (const column of required) {
    if (!header.includes(column)) throw new BlindStudyError('INVALID_INPUT', `CSV 表头缺少列 ${column}`);
  }
  const records = [];
  for (let i = 1; i < lines.length; i += 1) {
    const cells = lines[i].split(',').map((cell) => cell.trim());
    const row = {};
    header.forEach((column, idx) => {
      row[column] = cells[idx];
    });
    const record = {
      participant_id: row.participant_id,
      task_id: row.task_id,
      arm: row.arm,
      success: row.success === 'true' || row.success === '1',
      time_seconds: Number(row.time_seconds),
      clicks: Number(row.clicks)
    };
    if (row.first_click_correct !== undefined && row.first_click_correct !== '') {
      record.first_click_correct = row.first_click_correct === 'true' || row.first_click_correct === '1';
    }
    records.push(record);
  }
  return records;
}

function main() {
  const argv = process.argv.slice(2);
  if (argv.includes('--template')) {
    process.stdout.write(`${TEMPLATE_CSV_HEADER}\n`);
    return;
  }
  const value = (name) => {
    const idx = argv.indexOf(`--${name}`);
    return idx >= 0 && argv[idx + 1] ? argv[idx + 1] : null;
  };
  const inputPath = value('input');
  if (!inputPath) {
    process.stderr.write(`用法：node scripts/score-blind-study.mjs --template | --input <records.csv|json> [--json]\n${BLIND_STUDY_DISCLAIMER}\n`);
    process.exit(2);
  }
  try {
    const raw = fs.readFileSync(path.resolve(inputPath), 'utf8');
    let records;
    if (inputPath.toLowerCase().endsWith('.json')) {
      const parsed = JSON.parse(raw);
      records = Array.isArray(parsed) ? parsed : parsed.records;
    } else {
      records = parseCsv(raw);
    }
    const bootstrapRaw = value('bootstrap');
    const bootstrapIterations = bootstrapRaw === null ? 1000 : Number(bootstrapRaw);
    if (!Number.isInteger(bootstrapIterations) || bootstrapIterations < 1 || bootstrapIterations > 100000) {
      throw new BlindStudyError('INVALID_INPUT', '--bootstrap 需为 1-100000 的整数');
    }
    const result = scoreBlindStudy(records, {
      seed: value('seed') || 'guanwei-blind-v1',
      bootstrapIterations
    });
    if (argv.includes('--json')) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      return;
    }
    const a = result.arms.A;
    const b = result.arms.B;
    process.stdout.write(`真人盲测计分结果（参与者 ${result.participants} 人，任务 ${result.tasks} 个，记录 ${result.record_count} 条）\n`);
    process.stdout.write(`  ${BLIND_STUDY_DISCLAIMER}\n`);
    process.stdout.write(`  A. 原始日志检索：成功率 ${(a.success_rate * 100).toFixed(1)}%，中位耗时 ${a.median_time_seconds}s，中位点击 ${a.median_clicks}\n`);
    process.stdout.write(`  B. 工作台证据跳转：成功率 ${(b.success_rate * 100).toFixed(1)}%，中位耗时 ${b.median_time_seconds}s，中位点击 ${b.median_clicks}\n`);
    process.stdout.write(`  配对差值（A−B）中位耗时：${result.paired.median_diff_time_seconds_a_minus_b}s，B 更快 ${result.paired.b_faster} 对 / A 更快 ${result.paired.a_faster} 对 / 持平 ${result.paired.ties} 对，符号检验双侧 p=${result.paired.sign_test_two_sided_p}\n`);
  } catch (error) {
    const code = error instanceof BlindStudyError ? error.code : 'SCORE_FAILED';
    process.stderr.write(`${code}: ${error && error.message ? error.message : String(error)}\n`);
    process.exit(2);
  }
}

main();
