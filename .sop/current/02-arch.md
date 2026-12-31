# 观微（Guanwei）M1 Ground Truth 客观验收 — 架构与契约设计（S2 · YOU-6）

- **需求契约**：`.sop/current/01-req.md`（REQ-001 ~ REQ-005）
- **架构基线**：`docs/architecture-v1.5.md`（ADR-011 三项 M1 客观验收指标）、`docs/stage0-host-otel-matrix.md`（公开 CC BY 4.0 样本定位）
- **分支**：`feat/m1-ground-truth-eval`（基准 `origin/main` `5ab7a3c`）

## Architecture Decisions

### ADR-001: 公开 CC BY 4.0 样本的轻量 Range 抽样与零原文脱敏转换 [REQ-001]

- **Context**：`nebius/SWE-rebench-openhands-trajectories`（CC BY 4.0，revision `35455389ab51bf5e2306bfd436ef72d0f98bf882`）为单个约 2.08 GB Parquet、17 个 Row Group（每个约 127 MB 压缩 / 约 1 GB 未压缩）；Datasets Server `rows`/`first-rows` 因 row group 扫描超 300 MB 上限返回 422/501。禁止下载全量数据集与将原文入仓。
- **Decision**：
  1. `scripts/fetch-public-gt-sample.py`（可选复现助手）通过 HTTP Range 随机读取最后一个 Row Group（`row_group=16`，1538 行）的 Parquet footer 与列块，仅抽取 25 行（全部 `AgentStuckInLoopError` 5、`maximum iteration` 8、`submit & resolved=1` 8、`submit & resolved=0` 2、`Timeout` 2）写入本地临时文件（严禁入仓，转换后立即删除）；
  2. `scripts/import-public-gt.mjs` 为唯一脱敏转换入口：在内存中读取原始行，按**白名单**派生结构化事件（`spans` 仅含 `span_id/parent_span_id/kind/name/tool_name/status/error_category/started_at/duration_ms/finish_reason/tokens/attributes/field_sources`），只写 `attributes.anonymous_file_id`（`f_` + sha256('guanwei-gt-anon-v1:'+path)[:12]）与 `attributes.action_hash`（`a_` + sha256('guanwei-gt-action-v1:'+tool+':'+canonicalArgs)[:12]）；
  3. 逐样本执行 `assertNoRawLeakage`：原始 trajectory/instance/repo 标识、每条消息正文与工具参数的 ≥24 字符切片、绝对路径/邮箱/密钥样式模式在输出中出现即失败；
  4. `provenance` 仅记录数据集、许可（CC BY 4.0 + URL）、revision、row_group、row_index、row_hash（`sha256(dataset|revision|rg|idx|trajectory_id)`）、终止状态类与 resolved。
- **Consequences**：原文只存在于本地临时文件与内存中，仓库零原文；转换可复现（脚本版本 `import-public-gt@1.1.0`）；`fixtures/ground-truth/public-derived.json` 约 2.2 MB。

### ADR-002: 透明 Ground Truth 标签口径与派生代理局限 [REQ-001] [REQ-002]

- **Context**：公开数据集不提供宿主原生 OTel Span，需要透明派生的结构化事件与独立于规则算法的标签。
- **Decision**：
  1. 派生事件使用每步 1s 合成时钟（`started_at` 由助手轮次/工具调用序号决定）；工具观测文本仅在内存中正则分类为粗粒度 `status`/`error_category`（`TIMEOUT`/`TRUNCATED`/`COMMAND_FAILED`/`PERMISSION_DENIED`/`FILE_NOT_FOUND`/`COMMAND_NOT_FOUND`/`TOOL_ERROR`），不保留原文；
  2. 标签定义（不依赖规则内部阈值实现）：`REPEAT_FAILURE_LOOP` = 数据集终止状态 `AgentStuckInLoopError` 或 `maximum iteration`；`FINISH_REASON_LENGTH` = `maximum iteration`（并将最终 llm Span 的 `finish_reason` 置为派生代理 `'length'`）；`REPEATED_FILE_OR_FANOUT` = 同一匿名文件标识在连续 60 次工具调用窗口内出现 ≥3 次；
  3. 所有派生代理（合成时钟、finish_reason 代理、工具类别匿名化）在 `fixtures/ground-truth/README.md` 与报告「局限与诚实边界」显式披露。
- **Consequences**：公开样本标签代表「数据集级终止状态/轨迹结构」，与可观测派生特征存在真实鸿沟；该鸿沟在报告中如实暴露，不以改标签或删难例掩盖。

### ADR-003: 离线评测引擎与 95% Wilson 区间 [REQ-002]

- **Decision**：
  1. `src/eval/ground-truth.mjs`：`loadFixtures` 校验 schema；`predictSample` 运行 `runM1Diagnostics`；`wilsonInterval(k, n, z=1.959964)` 实现标准 Wilson 公式（`denom=1+z²/n`，`center=(p+z²/2n)/denom`，`half=z*sqrt(p(1-p)/n + z²/4n²)/denom`），`n=0` 返回空区间；`evaluateGroundTruth` 按 `overall / public_derived / synthetic` 输出分规则 TP/FP/FN/TN、Recall/Precision/FPR 及各自 Wilson 区间、`failures`（FN/FP 明细）与 `per_sample`，并支持注入 `predictor`（用于修复前基线对比）；
  2. `src/eval/legacy-v1.mjs`：保留修复前 v1 累计失败预测器，仅用于报告中「修复前 vs 修复后」严格同集合对比；
  3. `scripts/eval-ground-truth.mjs`：确定性格生成 `docs/m1-ground-truth-report.md`（无动态时间戳），含数据集/许可/样本构成、指标定义、总体/分来源表、全部失败项明细、修复前后对比、公开样本逐条台账、定位基准、真人盲测未执行声明、局限与复现命令。
- **Consequences**：同输入两次生成 byte 级一致；`npm run eval:ground-truth` 可随时复算；未通过/漏报不会被隐藏。

### ADR-004: REPEAT_FAILURE_LOOP Red-to-Green 算法修复（连续语义 + 匿名动作指纹） [REQ-002]

- **Context**：首轮评测在公开派生样本上暴露 R1 缺陷——v1 以「整条 Trace 内同工具同错误类别累计 ≥3 次失败」判定，正常「失败→修改→再失败」的迭代调试轨迹（`submit`、部分 `resolved=1`）被误报（7 FP，公开 Precision 58.8% / FPR 58.3%）；同时 `stuck_in_loop`/`maximum iteration` 轨迹中反复执行相同动作但无错误分类的循环未被捕获。
- **Decision**：
  1. `repeat_failure_loop` 改为**连续失败语义**：按工具分别维护连续失败游程，同一 `error_category` 连续失败 ≥3 次命中；同工具成功调用或错误类别变化即重置，其他工具调用不打断；
  2. 新增 `repeated_identical_action` 触发：同一工具 + 相同匿名 `attributes.action_hash` 在工具调用序列中连续重复 ≥4 次命中（变化即重置）；
  3. 保留 `tool_argument_anomaly`；公开样本导入器补充匿名动作指纹与对应期望证据 Span；合成对照新增 3 条（连续相同动作正例、3 次近失负例、动作各异健康负例）；
  4. 回归测试先行（Red proof `BUG-GT-001`：`node --test tests/m1-diagnostics.test.mjs` 在旧规则下 exit 1）→ 实现修复转绿。
- **Consequences**：如实披露权衡——overall Precision 68.2%→92.9%、FPR 19.4%→2.8%，但 Recall 78.9%→68.4%（公开 53.8%），剩余 6 FN + 1 FP 保留在报告第 5 节；不降低阈值去拟合标签。

### ADR-005: 定位效率自动化基准与真人盲测协议/计分 [REQ-003]

- **Decision**：
  1. `src/eval/locate-bench.mjs`：任务 = 正例规则 × 期望证据首个 Span；A 路径逐行扫描序列化日志直到命中（步数 = 时间序位置、实测本机扫描耗时）；B 路径运行诊断并点击 1 次证据按钮（命中且证据含目标 = 1 步；漏报/证据不符如实回退为 `1 + A 步数`）；统计中位/P90 步数与毫秒、成功率、诊断首点命中率与回退数；输出 `BENCHMARK_DISCLAIMER` 明示「自动化基准，非真人盲测」且 `human_blind_study_executed:false`；
  2. `src/eval/blind-study.mjs`：`assignCrossover` 用 mulberry32 种子化 PRNG 生成 AB/BA 均衡随机臂序与随机任务序（每人全任务×双臂）；`scoreBlindStudy` 计算分臂/分任务指标、配对差值中位数、符号检验双侧精确 p、bootstrap 中位数差值 95% CI；`scripts/score-blind-study.mjs` 的 `--template` 仅输出空白 CSV 表头（零伪造数据），`--input` 支持 CSV/JSON 并对非法输入返回退出码 2；`docs/m1-blind-study-protocol.md` 预注册协议并标注未执行。
- **Consequences**：自动化基准提供机械步骤/耗时可复现证据；真人证据缺口以「未执行」明示，待招募 ≥8 人后按协议补录。

### ADR-006: 本机 API 畸形编码修复 + PG 真库门控脚本 + 隐私与回滚 [REQ-004] [REQ-005]

- **Decision**：
  1. `src/api/local-api.mjs` 新增 `decodePathSegment(raw)`：`decodeURIComponent` 抛出 `URIError` 时转为 `LocalApiError('INVALID_PATH_ENCODING', 400)`；`/api/traces/:id` 与 `/api/traces/:id/spans` 统一使用；异步路由 `.catch` 识别 `LocalApiError` 输出 `400` JSON 且携带严格 CSP 安全头；Red proof `BUG-GT-002` 先行失败后转绿；
  2. `scripts/test-pg-live.mjs`：`GUANWEI_TEST_PG_URL` 未设置 → 输出 `{executed:false, skipped:true, ok:true, reason:'GUANWEI_TEST_PG_URL_NOT_SET'}` 并 exit 0（明示非通过）；设置 → `loadPgPool` 动态加载 `pg`，依次断言 `migrate_up_idempotent`、`tables_exist`、`insert_fresh`、`insert_idempotent`、`get_trace`、`get_missing_trace_null`、`list_traces_cursor`、`list_spans_cursor`、`trace_truncation`、`migrate_down`（按迁移契约 down 仅删除业务表 `gw_spans`/`gw_traces`，`gw_schema_migrations` 作为迁移记录表保留且版本行清空），任一失败 exit 1；跳过提示与脚本头部统一使用门控变量 `GUANWEI_TEST_PG_URL`；`npm run test:pg-live` 注册；
  3. 不下载/安装任何 PostgreSQL 二进制，不修改系统环境；
  4. 回滚：本轮仅新增/修改源码、脚本、测试、文档与 fixture；整体回退基准 `origin/main` `5ab7a3c`；`public-derived.json` 可由导入脚本重建；`docs/m1-ground-truth-report.md` 可由 `npm run eval:ground-truth` 重建；无数据库结构变更（PG 迁移脚本沿用 r1 `0001_init` 并新增真库脚本验证）。
- **Consequences**：畸形路径不再 500；真实 PG 测试门控诚实且一键可用；无外部依赖与系统改动。

## Domain Architecture

### security_and_permission_model

- 本机 API 保持 `DEPLOY_MODE=local` 仅绑 `127.0.0.1`、只读 GET/HEAD、严格 CSP 与安全响应头；畸形编码返回 400 而非 500/崩溃。
- 公开样本抓取仅读取公共数据集（CC BY 4.0）指定 Row Group 的匿名化必要列；原始样本与临时 venv 使用后立即删除，不入仓、不入日志、不进 PR。
- 盲测数据仅存匿名参与者编号（P01…），不收集姓名/邮箱等可识别信息；无任何伪造参与者数据。

### schema_definition

- Ground Truth 样本 schema：`{ id, source_group, provenance, labels{REPEAT_FAILURE_LOOP, FINISH_REASON_LENGTH, REPEATED_FILE_OR_FANOUT}, expected_evidence, spans[] }`；公开样本 `provenance` 含 `dataset/license/license_url/revision/row_group/row_index/row_hash/exit_status_class/resolved/transform_version`；合成样本由 `src/eval/synthetic-samples.mjs` 确定性生成（span_id 固定 16 位 hex）。
- 派生 Span 白名单字段：`span_id, parent_span_id, kind(llm|tool), name, tool_name(shell|editor|think|finish|task|search|other), status(ok|warn|error), error_category, started_at, duration_ms, finish_reason, tokens, attributes{anonymous_file_id?, action_hash?}, field_sources`。
- 定位基准 JSON：`{ disclaimer, human_blind_study_executed:false, iterations, task_count, raw_log_search, workbench_diagnostic_jump, by_source, per_task[] }`；盲测记录 schema：`participant_id, task_id, arm(A|B), success, time_seconds, clicks, first_click_correct?`。

### migration_and_rollback_plan

- 无数据库 schema 变更；PG 迁移沿用 `src/storage/migrations/0001_init.{up,down}.sql`，`npm run test:pg-live` 在实库上验证 up 幂等与 down 回滚。
- fixture 可重建：`public-derived.json` 由 `scripts/import-public-gt.mjs`（配合可选抓取脚本）重建；`synthetic.json` 由 `scripts/build-synthetic-gt.mjs` 重建；报告由 `scripts/eval-ground-truth.mjs` 确定性重建；基准 JSON 由 `scripts/bench-locate.mjs` 重建。
- 回滚策略：单分支单 PR，可按提交 `git revert`；整体回退 `main` `5ab7a3c`；不触碰 `gh-pages`（`51f1a8d`）。

### api_contract_and_error_handling

- `GET /api/traces/:id` 与 `/api/traces/:id/spans`：路径段百分号编码非法（残缺转义、非法 UTF-8 续字节）→ `400` JSON `{ok:false,error:{code:'INVALID_PATH_ENCODING',message}}`，响应头含 `content-security-policy`/`x-content-type-options: nosniff`/`referrer-policy: no-referrer`/`x-frame-options: DENY`/`cache-control: no-store`；合法但不存在 Trace 仍 `404 TRACE_NOT_FOUND`；服务不崩溃。
- 评测/基准/盲测 CLI 退出码：0 成功；2 配置/输入/夹具非法（`BENCH_FAILED`、`INVALID_INPUT`、`FIXTURE_*`）；真实 PG 脚本失败 exit 1。
- `scripts/score-blind-study.mjs --input` 对缺失列、重复记录、非法 arm、非布尔 success、负耗时/点击数抛 `INVALID_INPUT`（exit 2）。

### timeout_and_fallback_strategy

- `scripts/fetch-public-gt-sample.py` 使用 HTTP Range 与超时保护（180s/60s），失败即报错不静默回退其他数据源；HF rows API 422/501 时明确改用 Range 方案并记录原因。
- 公开数据集不可达时按 PM 停止条件停手回报（本轮 HF 可达）；`test:pg-live` 环境缺失时干净跳过并明示非通过，不伪造、不下载便携 PG。
- 评测与基准全部本地离线执行，无网络依赖；盲测未执行时报告明确标注而非占位猜测。

### concurrency_and_locking_strategy

- 所有评测/基准/计分均为单进程同步确定性计算，不共享可变全局状态；`evaluateGroundTruth` / `predictSample` 不修改输入样本；盲测 bootstrap 与分组使用种子化 PRNG（mulberry32）保证可复现。
- `test-pg-live.mjs` 使用唯一项目前缀 `pglive-<pid>-<timestamp36>` 隔离并发/重复运行数据，结束 `pool.end()`；down 迁移清理全部表。

### idempotency_and_audit_trail

- 评测可重复：同 fixture 两次生成报告 byte 级一致（单测断言）；标签与 fixture 变更需同步更新报告与偏差说明。
- 算法修复全程留痕：Red proofs `BUG-GT-001`（规则连续语义 + 动作指纹）、`BUG-GT-002`（URIError→400）；报告保留修复前 v1 与修复后 v2 同集合对比及剩余失败明细；公开样本逐条台账（exit 类/resolved/标签/预测）可审计。
- 公开样本来源可追溯：dataset + revision + row_group + row_index + `row_hash`；转换版本 `import-public-gt@1.1.0`；原始样本哈希由 `row_hash` 绑定匿名化身份。

### pii_redaction_and_encryption

- 入仓 fixture 与报告零原始正文/源码/路径/邮箱/密钥/身份标识；导入器逐条泄漏断言 + 单测隐私扫描（fixtures、README、协议、报告）。
- 文件与动作标识仅为匿名加盐哈希（`f_` / `a_` 前缀）；`public-derived.json` 无 `content/arguments/repo/instance_id/trajectory_id/tool_call_id/model_patch` 键。
- 真实 PG 集成不使用任何生产/企业数据，仅使用合成 Span 并在测试后通过 down 迁移清理；`pg` 仍为 optionalDependencies，无密钥入仓。

## Rollback Strategy（回滚策略）

- 代码/脚本层：分支 `feat/m1-ground-truth-eval` 按 TASK 提交，可按 commit 逐一 `git revert`；整体回退基准 `origin/main` `5ab7a3c`；不合并 PR、不发布 `gh-pages`（`51f1a8d` 保持不动）。
- 数据/fixture 层：`fixtures/ground-truth/*` 与 `docs/m1-ground-truth-report.md`、`docs/m1-locate-benchmark.json` 均为可重建派生产物；如修复引入回归，回退对应规则提交后重跑 `npm run eval:ground-truth` 即可恢复上一版报告。
- 环境层：无系统环境或数据库 schema 变更；`npm run test:pg-live` 仅在显式设置 `GUANWEI_TEST_PG_URL` 时连接测试库，未设置时无副作用。
