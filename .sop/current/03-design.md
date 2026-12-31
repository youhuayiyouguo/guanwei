# 观微（Guanwei）M1 Ground Truth 客观验收 — 详细设计与 V-Model 测试矩阵（S3 · YOU-6）

- **需求契约**：`.sop/current/01-req.md`（REQ-001 ~ REQ-005，AC-001.1 ~ AC-005.1 共 9 条）
- **架构决策**：`.sop/current/02-arch.md`（ADR-001 ~ ADR-006）
- **分支**：`feat/m1-ground-truth-eval`（worktree `.worktrees/m1-ground-truth-eval`，基于 `origin/main` `5ab7a3c`）

## Task Slices

- **TASK-001** [REQ-001] [ADR-001] [ADR-002]: 公开 CC BY 4.0 样本轻量 Range 抓取助手、脱敏导入器（白名单 + 匿名文件/动作指纹 + 泄漏断言）、25 条公开派生 fixture、30 条合成对照 fixture、fixture README 与隐私单测。
  - Files: `scripts/fetch-public-gt-sample.py`, `scripts/import-public-gt.mjs`, `scripts/build-synthetic-gt.mjs`, `src/eval/synthetic-samples.mjs`, `fixtures/ground-truth/`, `tests/m1-ground-truth.test.mjs`
- **TASK-002** [REQ-002] [ADR-003] [ADR-004]: 离线评测引擎（精确 95% Wilson、分来源分规则指标、失败明细、predictor 注入）、修复前 v1 预测器、评测报告 CLI、规则 Red-to-Green 修复（连续失败语义 + 重复相同匿名动作 + 推断截断分级）与回归测试、报告生成。
  - Files: `src/eval/ground-truth.mjs`, `src/eval/legacy-v1.mjs`, `scripts/eval-ground-truth.mjs`, `src/diagnostics/diagnostics.mjs`, `scripts/import-public-gt.mjs`, `tests/m1-eval.test.mjs`, `tests/m1-diagnostics.test.mjs`, `docs/m1-ground-truth-report.md`
- **TASK-003** [REQ-003] [ADR-005]: 定位效率自动化基准（原始日志检索 vs 工作台证据跳转，步骤与耗时中位/P90，非真人盲测声明）与盲测协议/分组/计分脚本及单测。
  - Files: `src/eval/locate-bench.mjs`, `scripts/bench-locate.mjs`, `src/eval/blind-study.mjs`, `scripts/score-blind-study.mjs`, `docs/m1-locate-benchmark.json`, `docs/m1-blind-study-protocol.md`, `tests/m1-locate-bench.test.mjs`, `tests/m1-blind-study.test.mjs`
- **TASK-004** [REQ-004] [ADR-006]: 本机 API 畸形百分号编码 `URIError → 400 INVALID_PATH_ENCODING` Red-to-Green 修复与单测；真实 PostgreSQL 16 一键集成脚本（`GUANWEI_TEST_PG_URL` 门控、干净跳过）与契约测试。
  - Files: `src/api/local-api.mjs`, `scripts/test-pg-live.mjs`, `package.json`, `tests/m1-api.test.mjs`, `tests/m1-pg-live.test.mjs`
- **TASK-005** [REQ-005] [ADR-006]: SoloSOP T2 工件落盘、`.sop/config.json` L1 补齐 scripts 语法检查、README 更新、全量验证（单测/构建/E2E/eval/verify/diff-audit/L4 签核）与单 PR 提测。
  - Files: `.sop/current/`, `.sop/config.json`, `README.md`, `tests/m1-ground-truth.test.mjs`

## V-Model AC ↔ Verification Matrix

| AC ID | Verification Layer | Target Test File / Command | Mandatory Check |
| :--- | :--- | :--- | :--- |
| AC-001.1 | L2 | `tests/m1-ground-truth.test.mjs`（公开样本数量/许可/字段白名单/匿名哈希/隐私扫描）+ `scripts/import-public-gt.mjs` | L2:sanitization_and_redaction_tests |
| AC-001.2 | L2 | `tests/m1-ground-truth.test.mjs`（合成 ≥21、N≥36、边界近失、导入器泄漏断言、docs 隐私扫描） | L2:sanitization_and_redaction_tests |
| AC-002.1 | L2 | `tests/m1-eval.test.mjs`（Wilson 参考值、混淆矩阵、分来源、真实 fixture 计数、不改入参） | L2:unit_tests |
| AC-002.2 | L2 | `tests/m1-eval.test.mjs`（报告 CLI 退出码/内容标记/确定性/前后对比）+ `tests/m1-diagnostics.test.mjs`（规则 Red-to-Green 回归） | L2:unit_tests |
| AC-003.1 | L2 | `tests/m1-locate-bench.test.mjs`（任务构建、中位/P90、步骤对比与回退、非真人盲测声明、CLI） | L2:unit_tests |
| AC-003.2 | L2 | `tests/m1-blind-study.test.mjs`（均衡随机分组/确定性/交叉计分/符号检验/bootstrap/模板零数据/CLI） | L2:unit_tests |
| AC-004.1 | L2 | `tests/m1-api.test.mjs`（畸形百分号编码 400 JSON + CSP + 服务存活） | L2:unit_tests |
| AC-004.2 | L2 | `tests/m1-pg-live.test.mjs`（门控干净跳过 + 脚本覆盖标记）+ `npm run test:pg-live` | L2:cli_subprocess_blackbox_tests |
| AC-005.1 | L2 + Gate | `tests/m1-ground-truth.test.mjs`（交付契约）+ `solo-sop gate S1..S5` + `verify --strict` + `diff-audit` + `npm run eval:ground-truth` + 构建 + E2E | S5:anti_cheat_diff_audit |

## Scope Guard — Allowed Files

- Files: `fixtures/ground-truth/`, `src/eval/`, `src/diagnostics/`, `src/api/`, `scripts/`, `tests/`, `docs/`, `package.json`, `README.md`, `.sop/current/`, `.sop/config.json`

## Implementation Notes

- **UAT 修复**：L4 首轮 REJECTED 发现 `scripts/test-pg-live.mjs` 两处阻断缺陷（down 后误断言保留的 `gw_schema_migrations` 被删；跳过提示误写 `GUANWEI_PG_URL`），已按 Red-to-Green 修复（red proof `BUG-UAT-001`）并补测试；同时清理诊断死三元、盲测 CLI `--bootstrap` 校验并扩展 `/spans` 畸形编码测试。
- **Red-to-Green 记录**：`BUG-GT-001`（`solo-sop record-red --cmd "node --test tests/m1-diagnostics.test.mjs" --id BUG-GT-001` exitCode=1）；`BUG-GT-002`（`solo-sop record-red --cmd "node --test tests/m1-api.test.mjs" --id BUG-GT-002` exitCode=1）。均先失败后修复转绿。
- **公开样本**：25 条（`public_derived`，revision `35455389ab51bf5e2306bfd436ef72d0f98bf882`）；**合成样本**：30 条（`synthetic`）；合计 N=55。
- **实测结果（修复后 v2）**：overall `REPEAT_FAILURE_LOOP` TP13/FP1/FN6/TN35（Recall 68.4% [46.0%,84.6%]，Precision 92.9% [68.5%,98.7%]，FPR 2.8% [0.5%,14.2%]）；`FINISH_REASON_LENGTH` 14/14（Recall/Precision 100%，FPR 0.0% [0.0%,8.6%]）；`REPEATED_FILE_OR_FANOUT` 29/29（Recall/Precision 100%，FPR 0.0% [0.0%,12.9%]）。修复前 v1 overall R1 TP15/FP7/FN4/TN29（Precision 68.2%，FPR 19.4%，Recall 78.9%）。全部失败项与权衡在报告第 5/6 节如实披露。
- **自动化定位基准**：62 任务；原始日志检索中位 24 步 / P90 199 步；工作台证据跳转中位 1 步 / P90 12 步，诊断首点命中率 88.7%，回退 7 任务（自动化基准，非真人盲测）。
- **未测项**：真实 PostgreSQL 16 容器集成（无 Docker / `GUANWEI_TEST_PG_URL` 未设置，`npm run test:pg-live` 干净跳过并明示未执行）；真人 ≥8 人随机盲测（协议与计分脚本就绪，未执行，零伪造数据）。
