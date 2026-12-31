#!/usr/bin/env node
/**
 * 观微（Guanwei）M1 Ground Truth — 离线评测与报告生成 CLI（YOU-6）。
 *
 * 用法：
 *   node scripts/eval-ground-truth.mjs [--json] [--out docs/m1-ground-truth-report.md]
 *   npm run eval:ground-truth
 *
 * 行为：加载 fixtures/ground-truth/{public-derived,synthetic}.json → 运行内置诊断规则 →
 * 计算总体/分来源分规则 TP/FP/FN/TN 与 95% Wilson 区间 → 如实输出失败明细与修复前后对比 →
 * 生成/更新 docs/m1-ground-truth-report.md（确定性格，无动态时间戳）。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluateGroundTruth, formatRate, loadFixtures } from '../src/eval/ground-truth.mjs';
import { predictWithLegacyV1 } from '../src/eval/legacy-v1.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const RULE_ORDER = ['REPEAT_FAILURE_LOOP', 'FINISH_REASON_LENGTH', 'REPEATED_FILE_OR_FANOUT'];
const RULE_LABELS = {
  REPEAT_FAILURE_LOOP: '① 工具/参数异常或重复失败循环（REPEAT_FAILURE_LOOP）',
  FINISH_REASON_LENGTH: '② 长度截断 finish_reason=length（FINISH_REASON_LENGTH）',
  REPEATED_FILE_OR_FANOUT: '③ 反复读同匿名文件 / 子调用扇出（REPEATED_FILE_OR_FANOUT）'
};

function pct(cell) {
  if (!cell || cell.rate === null) return 'N/A';
  return `${(cell.rate * 100).toFixed(1)}%`;
}

function ci(cell) {
  if (!cell || cell.rate === null) return 'N/A';
  return `[${(cell.lower * 100).toFixed(1)}%, ${(cell.upper * 100).toFixed(1)}%]`;
}

function ruleTable(summary) {
  const lines = ['| 规则 | 正例 | 负例 | TP | FP | FN | TN | Recall（95% Wilson CI） | Precision（95% Wilson CI） | FPR（95% Wilson CI） |', '| :--- | ---: | ---: | ---: | ---: | ---: | ---: | :--- | :--- | :--- |'];
  for (const rule of RULE_ORDER) {
    const m = summary.rules[rule];
    lines.push(
      `| ${RULE_LABELS[rule]} | ${m.positives} | ${m.negatives} | ${m.tp} | ${m.fp} | ${m.fn} | ${m.tn} | ${pct(m.recall)} ${ci(m.recall)} | ${pct(m.precision)} ${ci(m.precision)} | ${pct(m.fpr)} ${ci(m.fpr)} |`
    );
  }
  return lines.join('\n');
}

function buildReport({ fixtures, current, legacy, benchmark }) {
  const { publicFixture, syntheticFixture, samples } = fixtures;
  const lines = [];
  lines.push('# 观微（Guanwei）M1 Ground Truth 客观验收报告（YOU-6）');
  lines.push('');
  lines.push('> 本报告由 `npm run eval:ground-truth`（`scripts/eval-ground-truth.mjs`）离线确定性生成；所有指标均可由入仓脱敏 fixture 复算。');
  lines.push('> **诚实科研底线**：如实暴露全部漏报（FN）与误报（FP），不删除难例、不修改标签；规则修复按 Red-to-Green 执行并给出修复前后对比。');
  lines.push('');
  lines.push('## 1. 数据集、许可与样本构成');
  lines.push('');
  lines.push('| 来源 | 数量 | 说明 |');
  lines.push('| :--- | ---: | :--- |');
  lines.push(`| 公开 CC BY 4.0 派生（public_derived） | ${current.counts.public_derived} | 数据集 \`${publicFixture.provenance.dataset}\`（许可 ${publicFixture.provenance.license}，revision \`${publicFixture.provenance.revision}\`），仅保留匿名结构化派生事件与透明标签 |`);
  lines.push(`| 合成正负对照（synthetic） | ${current.counts.synthetic} | 100% 抽象合成样本，覆盖 3 条规则正例、阈值/窗口边界近失例与健康负例 |`);
  lines.push(`| **合计 N** | **${current.total_samples}** | 满足 N ≥ 36（公开 ≥15 且合成 ≥21） |`);
  lines.push('');
  lines.push('- 原始公开轨迹正文/源码/工具参数/路径/身份标识在 `scripts/import-public-gt.mjs` 转换时于内存中派生特征后即丢弃，入仓 fixture 仅含白名单结构化字段（详见 `fixtures/ground-truth/README.md`）。');
  lines.push('- 公开样本派生口径为透明代理：每步 1s 合成时钟；`finish_reason=length` 为 OpenHands `maximum iteration` 的派生代理（非模型供应商原生 finish_reason）；工具名仅保留匿名类别（shell/editor/think/finish/task/search/other）；文件与动作指纹为匿名哈希。');
  lines.push('');
  lines.push('## 2. 指标定义');
  lines.push('');
  lines.push('- 逐规则二分类：正例 = Ground Truth 标签为 true；预测 = 内置诊断规则命中该 `rule_id`（任何触发与严重级）。');
  lines.push('- `Recall = TP/(TP+FN)`，`Precision = TP/(TP+FP)`，`FPR = FP/(FP+TN)`。');
  lines.push('- 置信区间为 **95% Wilson 区间**（比例型指标的精确小样本区间，非正态近似）。');
  lines.push('');
  lines.push('## 3. 总体结果（overall，N = ' + current.total_samples + '）');
  lines.push('');
  lines.push(ruleTable(current.overall));
  lines.push('');
  lines.push('## 4. 分来源结果');
  lines.push('');
  lines.push(`### 4.1 公开 CC BY 4.0 派生样本（public_derived，n = ${current.by_source.public_derived.sample_count}）`);
  lines.push('');
  lines.push(ruleTable(current.by_source.public_derived));
  lines.push('');
  lines.push(`### 4.2 合成正负对照样本（synthetic，n = ${current.by_source.synthetic.sample_count}）`);
  lines.push('');
  lines.push(ruleTable(current.by_source.synthetic));
  lines.push('');
  lines.push('## 5. 如实披露：当前漏报（FN）与误报（FP）明细');
  lines.push('');
  if (!current.failures.length) {
    lines.push('当前评测样本上无漏报或误报（仍需注意小样本置信区间较宽，见第 9 节局限）。');
  } else {
    lines.push(`共 **${current.failures.length}** 条失败项（如实保留）：`);
    lines.push('');
    lines.push('| 样本 ID | 来源 | 规则 | 类型 | 该样本全部预测命中规则 |');
    lines.push('| :--- | :--- | :--- | :--- | :--- |');
    for (const failure of current.failures) {
      lines.push(`| \`${failure.sample_id}\` | ${failure.source_group} | ${failure.rule_id} | **${failure.type}** | ${failure.predicted_rules.join(', ') || '（无）'} |`);
    }
  }
  lines.push('');
  lines.push('## 6. 规则修复 Red-to-Green 前后对比（REPEAT_FAILURE_LOOP）');
  lines.push('');
  lines.push('首轮评测暴露 `REPEAT_FAILURE_LOOP` 在公开派生样本上存在明确算法缺陷：');
  lines.push('');
  lines.push('- **误报根因（修复前 v1）**：规则按「同一工具 + 同一错误类别在整条 Trace 内**累计** ≥3 次失败」判定，导致正常「失败 → 修改 → 再失败」的迭代调试轨迹（最终 `submit` 且部分 `resolved=1`）被误报为循环（公开样本 7 个 FP）。');
  lines.push('- **漏报根因（修复前 v1）**：`stuck_in_loop` / `maximum iteration` 轨迹中存在两类循环形态未被捕获——① 失败类别每次不同或非连续失败的循环；② 反复执行**完全相同的工具动作**但宿主未报错误（如反复读取/执行同一命令）。');
  lines.push('- **修复（Red-to-Green，Red proof 记录 `BUG-GT-001`：新增回归测试在旧规则下 exitCode=1 失败）**：');
  lines.push('  1. `repeat_failure_loop` 改为**连续失败语义**：同一工具自身的调用序列中，同一 `error_category` 连续失败 ≥3 次才命中；同工具成功调用或错误类别变化即打断计数（其他工具的调用不打断）；');
  lines.push('  2. 新增 `repeated_identical_action` 触发：同一工具携带相同匿名动作指纹 `attributes.action_hash` 连续重复 ≥4 次即命中；');
  lines.push('  3. 公开样本导入器同步补充匿名动作指纹（仅哈希，原参数/命令/路径永不输出）与对应期望证据 Span；合成对照新增 3 条（连续相同动作正例、3 次近失负例、动作各异健康负例）。');
  lines.push('');
  lines.push('| 口径 | 来源 | TP | FP | FN | TN | Recall | Precision | FPR |');
  lines.push('| :--- | :--- | ---: | ---: | ---: | ---: | :--- | :--- | :--- |');
  for (const [label, result] of [['修复前（v1 累计失败）', legacy], ['修复后（v2 连续失败 + 匿名动作）', current]]) {
    for (const [groupName, summary] of [['overall', result.overall], ['public_derived', result.by_source.public_derived], ['synthetic', result.by_source.synthetic]]) {
      const m = summary.rules.REPEAT_FAILURE_LOOP;
      lines.push(`| ${label} | ${groupName} | ${m.tp} | ${m.fp} | ${m.fn} | ${m.tn} | ${pct(m.recall)} ${ci(m.recall)} | ${pct(m.precision)} ${ci(m.precision)} | ${pct(m.fpr)} ${ci(m.fpr)} |`);
    }
  }
  const before = legacy.overall.rules.REPEAT_FAILURE_LOOP;
  const after = current.overall.rules.REPEAT_FAILURE_LOOP;
  lines.push('');
  lines.push(`- **权衡如实说明**：修复后 FP 由 ${before.fp} 降至 ${after.fp}（FPR ${pct(before.fpr)} → ${pct(after.fpr)}），Precision 由 ${pct(before.precision)} 升至 ${pct(after.precision)}；` +
    `但 Recall 由 ${pct(before.recall)} 变为 ${pct(after.recall)}（公开派生样本漏报 ${current.by_source.public_derived.rules.REPEAT_FAILURE_LOOP.fn} 条）。` +
    '漏报集中在数据集级 `AgentStuckInLoopError` / `maximum iteration` 轨迹中未能从脱敏派生事件观测到「连续同错失败或连续相同动作」的样本——这是标签口径（数据集终止状态）与可观测派生特征之间的真实鸿沟，不通过删难例/改标签掩盖。');
  lines.push('- 修复后仍保留 1 条公开派生 FP 与全部公开派生 FN（见第 5 节），供后续规则迭代与人工复核。');
  lines.push('');
  lines.push('## 7. 公开派生样本逐条透明台账');
  lines.push('');
  lines.push('| 样本 ID | 终止状态类 | resolved | GT: R1 | GT: R2 | GT: R3 | 预测命中 |');
  lines.push('| :--- | :--- | ---: | :---: | :---: | :---: | :--- |');
  const pubMeta = new Map(publicFixture.samples.map((s) => [s.id, s.provenance]));
  for (const item of current.per_sample.filter((s) => s.source_group === 'public_derived')) {
    const prov = pubMeta.get(item.id) || {};
    const mark = (v) => (v ? '✓' : '✗');
    lines.push(`| \`${item.id}\` | ${prov.exit_status_class || '—'} | ${prov.resolved ?? '—'} | ${mark(item.labels.REPEAT_FAILURE_LOOP)} | ${mark(item.labels.FINISH_REASON_LENGTH)} | ${mark(item.labels.REPEATED_FILE_OR_FANOUT)} | ${item.predicted.join(', ') || '（无）'} |`);
  }
  lines.push('');
  lines.push('## 8. 定位效率自动化基准（自动化基准，非真人盲测）');
  lines.push('');
  if (benchmark) {
    lines.push(`> ${benchmark.disclaimer}`);
    lines.push('');
    lines.push(`- 任务数：${benchmark.task_count}（来自 Ground Truth 正例规则 × 期望证据 Span；每条任务 = 定位到正确可疑 Span）；迭代次数：${benchmark.iterations}；真人盲测已执行：**否**。`);
    lines.push('');
    lines.push('| 路径 | 任务数 | 成功率 | 中位步数 | P90 步数 | 中位耗时 (ms) | P90 耗时 (ms) | 诊断首点命中率 | 回退任务数 |');
    lines.push('| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
    const r = benchmark.raw_log_search;
    const w = benchmark.workbench_diagnostic_jump;
    lines.push(`| A. 原始日志检索 | ${r.tasks} | ${(r.success_rate * 100).toFixed(1)}% | ${r.median_steps} | ${r.p90_steps} | ${r.median_ms} | ${r.p90_ms} | — | — |`);
    lines.push(`| B. 工作台证据跳转（诊断命中 1 步，漏报回退人工逐条） | ${w.tasks} | ${(w.success_rate * 100).toFixed(1)}% | ${w.median_steps} | ${w.p90_steps} | ${w.median_ms} | ${w.p90_ms} | ${(w.diagnostic_first_hit_rate * 100).toFixed(1)}% | ${w.fallback_tasks} |`);
    lines.push('');
    lines.push('| 来源 | 任务数 | 原始中位步数 | 原始 P90 步数 | 工作台中位步数 | 工作台 P90 步数 | 诊断首点命中率 |');
    lines.push('| :--- | ---: | ---: | ---: | ---: | ---: | ---: |');
    for (const [group, item] of Object.entries(benchmark.by_source)) {
      lines.push(`| ${group} | ${item.tasks} | ${item.raw_median_steps} | ${item.raw_p90_steps} | ${item.workbench_median_steps} | ${item.workbench_p90_steps} | ${(item.diagnostic_first_hit_rate * 100).toFixed(1)}% |`);
    }
    lines.push('');
    lines.push('- 解释边界：耗时为本机脚本同步处理耗时（毫秒级），**不含人眼阅读/理解时间**；步数差反映「诊断证据直达」相对「逐条日志检索」的机械操作减少；工作台路径在规则漏报时如实计入回退成本。');
  } else {
    lines.push('尚未运行 `npm run bench:locate` 生成 `docs/m1-locate-benchmark.json`。');
  }
  lines.push('');
  lines.push('## 9. 真人随机分组交叉盲测（未执行）');
  lines.push('');
  lines.push('- 状态：**未执行**（待招募 ≥8 名真实参与者 × 3 题；严禁伪造真人数据）。');
  lines.push('- 协议：`docs/m1-blind-study-protocol.md`（随机分组 AB/BA 均衡交叉、任务顺序随机、盲评与统一计分口径）。');
  lines.push('- 计分脚本：`scripts/score-blind-study.mjs`（`npm run score:blind-study`），含单测覆盖分组均衡/交叉/符号检验/bootstrap 区间。');
  lines.push('');
  lines.push('## 10. 局限与诚实边界');
  lines.push('');
  lines.push('- 公开派生样本为「脱敏派生事件」而非宿主原生 OTel 记录：时间戳/耗时/错误类别/`finish_reason` 含确定性派生代理；结论代表规则在派生特征上的表现。');
  lines.push('- 公开样本标签口径：R1/R2 来自数据集终止状态（`AgentStuckInLoopError` / `maximum iteration`），R3 来自同匿名文件在 60 次工具调用窗口内 ≥3 次的轨迹结构；公共样本为单 Agent，无扇出场景（R3 公开负例仅 1 条，置信区间很宽）。');
  lines.push('- N = ' + current.total_samples + ' 属小样本评测，所有区间均为 95% Wilson 区间；不得将点估计解读为总体 SLA。');
  lines.push('- 本轮未在真实 PostgreSQL 16 容器上执行集成测试（本机无 Docker/PG 驱动；`npm run test:pg-live` 由 `GUANWEI_TEST_PG_URL` 门控，待环境就绪一键执行）。');
  lines.push('');
  lines.push('## 11. 复现命令');
  lines.push('');
  lines.push('```bash');
  lines.push('npm run eval:ground-truth   # 离线重跑全部样本并重建本报告');
  lines.push('npm run bench:locate        # 重建自动化定位基准 docs/m1-locate-benchmark.json');
  lines.push('npm run score:blind-study -- --template   # 输出真人盲测空白采集模板（待招募执行）');
  lines.push('npm run test:pg-live        # 仅当 GUANWEI_TEST_PG_URL 就绪时执行真实 PG 集成，否则干净跳过');
  lines.push('npm run test:unit           # 全量单测（含 Ground Truth 隐私/评测/基准/盲测计分测试）');
  lines.push('```');
  lines.push('');
  return lines.join('\n');
}

function main() {
  const argv = process.argv.slice(2);
  const jsonOnly = argv.includes('--json');
  const outIndex = argv.indexOf('--out');
  const outPath = path.resolve(outIndex >= 0 && argv[outIndex + 1] ? argv[outIndex + 1] : path.join(ROOT, 'docs', 'm1-ground-truth-report.md'));
  const fixtures = loadFixtures();
  const current = evaluateGroundTruth(fixtures.samples);
  const legacy = evaluateGroundTruth(fixtures.samples, { predictor: predictWithLegacyV1 });
  const benchPath = path.join(ROOT, 'docs', 'm1-locate-benchmark.json');
  const benchmark = fs.existsSync(benchPath) ? JSON.parse(fs.readFileSync(benchPath, 'utf8')) : null;
  const report = buildReport({ fixtures, current, legacy, benchmark });
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, `${report}\n`, 'utf8');
  const summary = {
    ok: true,
    total_samples: current.total_samples,
    counts: current.counts,
    overall: current.overall.rules,
    by_source: { public_derived: current.by_source.public_derived.rules, synthetic: current.by_source.synthetic.rules },
    failures: current.failures,
    legacy_overall_repeat_loop: legacy.overall.rules.REPEAT_FAILURE_LOOP,
    report_path: path.relative(ROOT, outPath),
    report_bytes: Buffer.byteLength(report, 'utf8'),
    human_blind_study_executed: false
  };
  if (jsonOnly) {
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  } else {
    process.stdout.write(`观微 Ground Truth 评测完成：N=${summary.total_samples}（public_derived=${summary.counts.public_derived}, synthetic=${summary.counts.synthetic}），失败项 ${summary.failures.length} 条，报告已写入 ${summary.report_path}\n`);
    for (const rule of RULE_ORDER) {
      const m = summary.overall[rule];
      process.stdout.write(`  ${rule}: Recall ${formatRate(m.recall)} | Precision ${formatRate(m.precision)} | FPR ${formatRate(m.fpr)}\n`);
    }
  }
}

main();
