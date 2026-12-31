import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  ARMS,
  BLIND_STUDY_DISCLAIMER,
  BlindStudyError,
  assignCrossover,
  createRng,
  scoreBlindStudy,
  signTestTwoSided
} from '../src/eval/blind-study.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CLI = path.join(ROOT, 'scripts', 'score-blind-study.mjs');
const HEADER = 'participant_id,task_id,arm,position,success,time_seconds,clicks,first_click_correct';

test('[AC-003.2] 随机分组交叉协议：AB/BA 均衡随机、任务顺序随机、每人对全任务×双臂、确定性种子与非法输入拒绝', () => {
  const participants = Array.from({ length: 8 }, (_, i) => `P${String(i + 1).padStart(2, '0')}`);
  const tasks = ['T1', 'T2', 'T3'];
  const plan = assignCrossover(participants, tasks, { seed: 'unit-seed' });
  assert.equal(plan.participants, 8);
  assert.equal(plan.tasks, 3);
  assert.equal(plan.design, 'crossover');
  assert.equal(plan.arm_order_balance.AB, 4, '8 人时 AB 应为 4');
  assert.equal(plan.arm_order_balance.BA, 4, '8 人时 BA 应为 4');
  assert.equal(plan.assignments.length, 8);
  for (const assignment of plan.assignments) {
    assert.equal(assignment.trials.length, 6, '每人 3 题 × 2 臂');
    assert.equal(assignment.arm_order.length, 2);
    assert.deepEqual([...assignment.arm_order].sort(), ['A', 'B']);
    assert.deepEqual([...assignment.trials.map((t) => t.position)].sort((a, b) => a - b), [1, 2, 3, 4, 5, 6]);
    for (const arm of ARMS) {
      const armTrials = assignment.trials.filter((t) => t.arm === arm);
      assert.deepEqual(armTrials.map((t) => t.task_id).sort(), [...tasks].sort(), `参与者 ${assignment.participant_id} 臂 ${arm} 应覆盖全部任务`);
    }
    const firstArm = assignment.trials.slice(0, 3).map((t) => t.arm);
    assert.equal(new Set(firstArm).size, 1);
    assert.equal(firstArm[0], assignment.arm_order[0]);
    for (const trial of assignment.trials) assert.equal(trial.participant_id, assignment.participant_id);
  }
  const same = assignCrossover(participants, tasks, { seed: 'unit-seed' });
  assert.deepEqual(same, plan, '相同种子必须产生完全一致的分组');
  const other = assignCrossover(participants, tasks, { seed: 'another-seed' });
  assert.notDeepEqual(other.assignments.map((a) => a.trials), plan.assignments.map((a) => a.trials));
  assert.equal(other.arm_order_balance.AB, 4);
  const odd = assignCrossover(['P01', 'P02', 'P03'], tasks, { seed: 's' });
  assert.equal(odd.arm_order_balance.AB + odd.arm_order_balance.BA, 3);
  assert.ok(Math.abs(odd.arm_order_balance.AB - odd.arm_order_balance.BA) <= 1, '奇数参与者时两序列差不超过 1');
  assert.throws(() => assignCrossover([], tasks), (error) => error instanceof BlindStudyError && error.code === 'INVALID_INPUT');
  assert.throws(() => assignCrossover(['P1', 'P1'], tasks), (error) => error.code === 'INVALID_INPUT');
  assert.throws(() => assignCrossover(['P1'], []), (error) => error.code === 'INVALID_INPUT');
  const rng = createRng('x');
  const a = rng();
  const b = rng();
  assert.ok(a >= 0 && a < 1 && b >= 0 && b < 1 && a !== b);
});

test('[AC-003.2] 盲测计分：分臂指标、配对差值（A−B）、符号检验双侧精确 p、bootstrap 区间与非法输入校验', () => {
  const records = [];
  const participants = Array.from({ length: 8 }, (_, i) => `P${String(i + 1).padStart(2, '0')}`);
  for (const [pIdx, pid] of participants.entries()) {
    for (const taskId of ['T1', 'T2']) {
      records.push({ participant_id: pid, task_id: taskId, arm: 'A', success: true, time_seconds: 20 + pIdx * 0.5, clicks: 6, first_click_correct: pIdx < 4 });
      records.push({ participant_id: pid, task_id: taskId, arm: 'B', success: true, time_seconds: 10 + pIdx * 0.5, clicks: 1, first_click_correct: true });
    }
  }
  const result = scoreBlindStudy(records, { seed: 'unit-score', bootstrapIterations: 200 });
  assert.equal(result.disclaimer, BLIND_STUDY_DISCLAIMER);
  assert.equal(result.participants, 8);
  assert.equal(result.tasks, 2);
  assert.equal(result.record_count, 32);
  assert.equal(result.arms.A.n, 16);
  assert.equal(result.arms.B.n, 16);
  assert.equal(result.arms.A.success_rate, 1);
  assert.equal(result.arms.A.median_time_seconds, 21.75);
  assert.equal(result.arms.A.median_clicks, 6);
  assert.equal(result.arms.A.first_click_accuracy, 0.5);
  assert.equal(result.arms.B.median_time_seconds, 11.75);
  assert.equal(result.arms.B.median_clicks, 1);
  assert.equal(result.arms.B.first_click_accuracy, 1);
  assert.equal(result.by_task.T1.A.n, 8);
  assert.equal(result.by_task.T2.B.median_clicks, 1);
  assert.equal(result.paired.pairs, 16);
  assert.equal(result.paired.median_diff_time_seconds_a_minus_b, 10);
  assert.deepEqual(result.paired.median_diff_time_ci95, { lower: 10, upper: 10 }, '差值恒定时候选区间收敛为常数');
  assert.equal(result.paired.a_faster, 0);
  assert.equal(result.paired.b_faster, 16);
  assert.equal(result.paired.ties, 0);
  assert.ok(Math.abs(result.paired.sign_test_two_sided_p - 2 / 2 ** 16) < 1e-12);
  assert.equal(result.paired.details.length, 16);
  assert.ok(result.paired.details.every((pair) => pair.faster_arm === 'B'));

  assert.equal(signTestTwoSided(0, 0), 1);
  assert.equal(signTestTwoSided(5, 0), 0.0625);
  assert.equal(signTestTwoSided(3, 3), 1);
  assert.equal(signTestTwoSided(0, 1), 1);

  const onlyA = scoreBlindStudy([{ participant_id: 'P01', task_id: 'T1', arm: 'A', success: true, time_seconds: 12, clicks: 4 }]);
  assert.equal(onlyA.paired.pairs, 0);
  assert.equal(onlyA.paired.median_diff_time_seconds_a_minus_b, null);
  assert.equal(onlyA.paired.median_diff_time_ci95, null);
  assert.equal(onlyA.arms.B.n, 0);
  assert.equal(onlyA.arms.B.success_rate, null);

  assert.throws(() => scoreBlindStudy([]), (error) => error.code === 'INVALID_INPUT');
  assert.throws(() => scoreBlindStudy([{ participant_id: 'P', task_id: 'T', arm: 'C', success: true, time_seconds: 1, clicks: 1 }]), (error) => error.code === 'INVALID_INPUT');
  assert.throws(() => scoreBlindStudy([{ participant_id: 'P', task_id: 'T', arm: 'A', success: 'yes', time_seconds: 1, clicks: 1 }]), (error) => error.code === 'INVALID_INPUT');
  assert.throws(() => scoreBlindStudy([{ participant_id: 'P', task_id: 'T', arm: 'A', success: true, time_seconds: -1, clicks: 1 }]), (error) => error.code === 'INVALID_INPUT');
  assert.throws(
    () => scoreBlindStudy([
      { participant_id: 'P', task_id: 'T', arm: 'A', success: true, time_seconds: 1, clicks: 1 },
      { participant_id: 'P', task_id: 'T', arm: 'A', success: true, time_seconds: 2, clicks: 2 }
    ]),
    (error) => error.code === 'INVALID_INPUT'
  );
});

test('[AC-003.2] 盲测计分 CLI：--template 仅输出空白表头（零伪造数据），--input 计分与错误退出码', () => {
  const template = spawnSync(process.execPath, [CLI, '--template'], { encoding: 'utf8', timeout: 15000 });
  assert.equal(template.status, 0);
  assert.equal(template.stdout, `${HEADER}\n`, '模板只应包含表头，不得内置任何伪造参与者数据');
  assert.equal(template.stdout.trim().split('\n').length, 1);
  const missing = spawnSync(process.execPath, [CLI], { encoding: 'utf8', timeout: 15000 });
  assert.equal(missing.status, 2);
  assert.ok(missing.stderr.includes('score-blind-study.mjs'));

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gw-blind-'));
  try {
    const csvPath = path.join(tmp, 'records.csv');
    fs.writeFileSync(
      csvPath,
      `${HEADER}\nP01,T1,A,1,true,20,5,true\nP01,T1,B,2,true,10,1,true\nP02,T1,B,1,true,9,1,true\nP02,T1,A,2,false,35,7,false\n`,
      'utf8'
    );
    const scored = spawnSync(process.execPath, [CLI, '--input', csvPath, '--json'], { encoding: 'utf8', timeout: 15000 });
    assert.equal(scored.status, 0, scored.stderr);
    const json = JSON.parse(scored.stdout);
    assert.equal(json.participants, 2);
    assert.equal(json.record_count, 4);
    assert.equal(json.arms.A.n, 2);
    assert.equal(json.arms.A.success_rate, 0.5);
    assert.equal(json.arms.B.success_rate, 1);
    assert.equal(json.paired.pairs, 2);
    assert.equal(json.paired.success_discordant_pairs, 1, 'P02 两侧成功状态不同应记入 discordant');
    assert.equal(json.paired.b_faster, 1, '仅双侧均成功的配对（P01）计入耗时符号比较');
    assert.equal(json.paired.a_faster, 0);

    const jsonPath = path.join(tmp, 'records.json');
    fs.writeFileSync(jsonPath, JSON.stringify([{ participant_id: 'P01', task_id: 'T1', arm: 'A', success: true, time_seconds: 5, clicks: 2 }]), 'utf8');
    const fromJson = spawnSync(process.execPath, [CLI, '--input', jsonPath, '--json'], { encoding: 'utf8', timeout: 15000 });
    assert.equal(fromJson.status, 0, fromJson.stderr);
    assert.equal(JSON.parse(fromJson.stdout).participants, 1);

    const badPath = path.join(tmp, 'bad.csv');
    fs.writeFileSync(badPath, 'foo,bar\n1,2\n', 'utf8');
    const bad = spawnSync(process.execPath, [CLI, '--input', badPath, '--json'], { encoding: 'utf8', timeout: 15000 });
    assert.equal(bad.status, 2);
    assert.ok(bad.stderr.includes('INVALID_INPUT'));
    const badBootstrap = spawnSync(process.execPath, [CLI, '--input', jsonPath, '--bootstrap', 'abc'], { encoding: 'utf8', timeout: 15000 });
    assert.equal(badBootstrap.status, 2);
    assert.ok(badBootstrap.stderr.includes('INVALID_INPUT'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
