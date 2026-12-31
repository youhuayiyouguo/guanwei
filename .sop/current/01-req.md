# 观微（Guanwei）M1 Ground Truth 客观验收 + API/PG 脚本补齐（YOU-6 · T2）

- **项目**：观微（Guanwei）— 开源企业自托管 Agent 调试、监测与评测工作台（个人开源项目 `youhuayiyouguo/guanwei`）
- **迭代主题**：落地 M1 Ground Truth 客观验收套件与报告（公开 CC BY 4.0 脱敏样本 ≥15 + 合成正负对照 ≥21，合计 N ≥ 36；分来源/分规则 Recall/Precision/FPR 与 95% Wilson 区间；无头定位效率自动化基准；盲测协议与计分脚本）；修复本机 API 畸形百分号编码 `URIError → 400`；完善 `npm run test:pg-live` 真实 PostgreSQL 一键集成脚本（环境门控），按 SoloSOP T2 门禁提交指向 `main` 的单 PR。
- **Linear 工单**：YOU-6（https://linear.app/youhuayiyouguo/issue/YOU-6/观微-m1-ground-truth-客观验收公开-cc-by-40-脱敏样本-95percent-wilson-报告与-apipg）
- **基线**：`origin/main` @ `5ab7a3c`（M1 已发布基线）；规范参考 `docs/architecture-v1.5.md`（ADR-011）与 `docs/stage0-host-otel-matrix.md`
- **分支**：`feat/m1-ground-truth-eval`（独立 worktree `.worktrees/m1-ground-truth-eval`，单分支单 PR）
- **外部数据源先验**：HuggingFace 可达（数据集 info/parquet 元数据 HTTP 200）；Datasets Server rows/first-rows 因单 Row Group 超 300 MB 扫描上限返回 422/501，改用 HTTP Range 仅读取最后一个 Row Group（约 45 MB 压缩列）抽样 25 行，绝不下载全量 2.08 GB 数据集。

## Requirements & Verifiable Acceptance Criteria

### REQ-001: 公开 CC BY 4.0 脱敏样本 + 合成正负对照（零原始内容入仓）

- **AC-001.1**: 从公开 CC BY 4.0 数据集 `nebius/SWE-rebench-openhands-trajectories`（固定 revision `35455389ab51bf5e2306bfd436ef72d0f98bf882`）抽取 ≥15 条真实轨迹（实际 25 条），经可复现脱敏转换脚本 `scripts/import-public-gt.mjs` 仅输出结构化脱敏 Guanwei 事件 + 透明标签 + 来源记录（数据集名、CC BY 4.0 许可、row_group/row_index/row_hash）至 `fixtures/ground-truth/public-derived.json`；零原始消息正文/源码/工具参数/路径/repo/instance/trajectory 标识/身份字段；逐条执行 raw→sanitized 泄漏断言。
- **AC-001.2**: 补齐 ≥21 条合成正/负对照样本（实际 30 条）至 `fixtures/ground-truth/synthetic.json`，合计 N ≥ 36（实际 55），覆盖 3 条内置规则正例、阈值/窗口/等值边界近失负例与健康负例，标记 `source_group: "public_derived" | "synthetic"`；隐私断言测试验证 `fixtures/ground-truth/`、`docs/m1-ground-truth-report.md` 与协议文档零源码片段、零原始 prompt/response、零绝对路径、零邮箱、零密钥。

### REQ-002: 离线可复现评测引擎与 95% Wilson 报告（诚实暴露漏报误报）

- **AC-002.1**: 落地 `src/eval/ground-truth.mjs` 与 `scripts/eval-ground-truth.mjs`（`npm run eval:ground-truth`），离线重跑全部入仓样本，计算精确 95% Wilson 置信区间与分来源（public_derived / synthetic / overall）× 分规则的 TP/FP/FN/TN、Recall、Precision、FPR，结果可重复（同输入同输出，不修改样本）。
- **AC-002.2**: 生成 `docs/m1-ground-truth-report.md`，如实暴露任何漏报/误报（含失败样本清单）；针对首轮评测暴露的 `REPEAT_FAILURE_LOOP` 算法缺陷按 Red-to-Green 修复（`solo-sop record-red` 记录 `BUG-GT-001`，新增回归测试先行失败后转绿），报告中如实呈现修复前后对比与权衡（不删难例、不改标签）；报告明确标注自动化基准非真人盲测与真人盲测未执行。

### REQ-003: 定位效率自动化基准与随机盲测协议/计分脚本

- **AC-003.1**: 落地无头自动化基准 `scripts/bench-locate.mjs`（`npm run bench:locate`，核心 `src/eval/locate-bench.mjs`），对 Ground Truth 正例定位任务对比「原始日志检索 A」vs「工作台诊断证据跳转 B」的点击/步骤数、本机处理耗时中位数与 P90、成功率与诊断首点命中率，输出 `docs/m1-locate-benchmark.json` 并在报告写入，明确标注「自动化基准，非真人盲测」。
- **AC-003.2**: 落地 `docs/m1-blind-study-protocol.md`（≥8 名真实参与者 × 3 题随机分组 AB/BA 均衡交叉、任务顺序随机、盲评、统计口径、知情同意与隐私）与 `scripts/score-blind-study.mjs`（`--template` 仅输出空白表头零伪造数据；`--input` 计分：分臂/分任务指标、配对差值、符号检验双侧精确 p 值、bootstrap 95% CI），并有完整单测覆盖分组均衡/确定性/交叉计分/非法输入；明确标示真人盲测尚未执行。

### REQ-004: 本机 API URIError→400 修复 + PG 一键真库集成脚本

- **AC-004.1**: Failure-First Red-to-Green 修复 `src/api/local-api.mjs` 路由 `decodeURIComponent` 的 `URIError`：`/api/traces/%E0%A4%A`、`/api/traces/%E0%A4%A/spans`、`%ZZ`、`%C0%AF` 等畸形百分号编码返回 `400` JSON `{ok:false,error:{code:'INVALID_PATH_ENCODING'}}`（带严格 CSP 安全头），不产生 500 或进程异常（Red proof `BUG-GT-002`），服务保持可用。
- **AC-004.2**: 完善 `npm run test:pg-live`（`scripts/test-pg-live.mjs`，`GUANWEI_TEST_PG_URL` 门控）：设置时真实连接 PostgreSQL 覆盖 `0001_init` up 幂等、表结构存在、真库 CRUD/幂等去重/getTrace、listTraces 与 listSpans 游标分页、单 Trace 截断与 `truncation_count`、down 回滚删表；未设置时干净跳过（exit 0）并 JSON 明示 `executed=false` 与「未执行（非通过）」及启动命令，绝不伪造通过。

### REQ-005: SoloSOP T2 门禁与单 PR 提测

- **AC-005.1**: 落盘 `.sop/current/`（profile.json、01-req.md、02-arch.md、03-design.md），`node scripts/build.mjs --check` 安全扫描 0 命中，全量 `node --test tests/*.test.mjs`、`tests/browser/e2e.mjs`、`tests/browser/e2e-m1.mjs`、`npm run eval:ground-truth` 通过，`solo-sop gate --stage S1..S5`、`solo-sop verify --strict`、`solo-sop diff-audit` 全绿并完成独立 fresh-context L4 签核；推送 `feat/m1-ground-truth-eval` 并创建指向 `main` 的单 PR（附 Linear YOU-6、评测核心数字、隐私核验与真库 PG 待环境说明）。

## Out of Scope（本轮非目标）

- 本轮不下载/安装便携 PostgreSQL 二进制、不修改系统环境、不执行真实 PostgreSQL 容器集成（无 Docker/连接串时由 `GUANWEI_TEST_PG_URL` 门控，PR 明示待老板环境就绪后一键执行）。
- 本轮不将任何公开轨迹原始源码/issue/prompt/response/路径/邮箱/身份标识入仓；不下载全量 2.08 GB 数据集（仅 HTTP Range 读取单个 Row Group 的少量样本）。
- 本轮不为刷指标篡改标签或删除难例；不伪造真人盲测数据（真人 ≥8 人盲测待招募执行）。
- 本轮不修改 `main`、不合并 PR、不发布 `gh-pages`、不转派或套娃 `worker-start`；不引入任何第三方运行时依赖。
