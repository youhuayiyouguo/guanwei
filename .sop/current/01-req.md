# 观微（Guanwei）M1 — 本机 OTLP Relay + PostgreSQL 存储 + 诊断计价 + 工作台真数据直连 + 纯本地 CLI/CI 回归卡点（T2）

- **项目**：观微（Guanwei）— 开源企业自托管 Agent 调试、监测与评测工作台（个人开源项目 `youhuayiyouguo/guanwei`）
- **迭代主题**：M1（V0.1 本地调试与 Stub/Cassette 闭环）完整交付：阶段 0 工具 Span 补测、Docker Compose + PostgreSQL + TraceStore 底座、本机 OTLP/HTTP Protobuf Relay & Enricher、`.guanwei.yaml` 确定性指纹与 Dry-Run、内置诊断规则、五类 Token 计价、纯本地 CLI/CI 回归卡点（多响应 Stub + AES-256-GCM Cassette）、工作台真数据直连。
- **Linear 工单**：YOU-5（https://linear.app/youhuayiyouguo/issue/YOU-5/观微-m1本机-otlp-relay-postgresql-存储-诊断计价-工作台真数据直连-纯本地-clici-回归卡点t2）
- **基线**：`origin/main` @ `e2d38ec`（Phase 1 已发布基线，构建 0.3.0）；架构契约 `docs/architecture-v1.5.md` 与 `docs/stage0-host-otel-matrix.md`
- **分支**：`feat/m1-local-relay-and-ci`（独立 worktree `.worktrees/m1-local-relay-and-ci`，单分支单 PR）
- **分轮接力**：R1（阶段 0 补测 + S0–S3 设计 + 采集与存储底座）→ R2（诊断规则 + 五类计价 + CLI/CI 回归卡点 + 工作台直连 + 测试与提测）

## Requirements & Verifiable Acceptance Criteria

### REQ-001: 阶段 0 环境先验与 Claude Code 只读工具 Span 补测

- **AC-001.1**: 在临时空目录 + `127.0.0.1` 随机端口完成 1 次 Claude Code 只读工具调用（`pwd`）的 OTLP/HTTP Protobuf 抓包；仅记录协议、`Content-Type`、Span 名、父子链、属性键名与类型、事件名与计数，**零属性值/正文/身份值落盘**，测后删除临时目录；补测结论写入 `docs/stage0-host-otel-matrix.md`（含工具 Span 父子链、7 Span、`gen_ai.usage.reasoning.output_tokens` 实测与新增敏感键 `user_prompt`/`user.id`）。
- **AC-001.2**: 记录本机环境先验（Node 22.x、Claude Code 2.1.352、Docker/Compose 不可用）；无 Docker 的回退策略：`compose.local.yml`、SQL 迁移、`PgTraceStore` 以注入式客户端 + 假客户端单测验证，`pg` 作为 optionalDependencies 懒加载，真实 PG 集成测试由 `GUANWEI_TEST_PG_URL` 门控并在交接报告注明未执行。

### REQ-002: Docker Compose + PostgreSQL 16 与 TraceStore 抽象（R1）

- **AC-002.1**: `compose.local.yml` 使用 `postgres:16`（16+），仅将端口映射至 `127.0.0.1`（绝不出现 `0.0.0.0` 或无绑定端口映射），配置 `pg_isready` healthcheck 与持久卷；`src/storage/migrations/0001_init.up.sql` 与 `0001_init.down.sql` 成对可前向/回滚（`IF NOT EXISTS` / `IF EXISTS` 幂等），覆盖 `gw_spans`、`gw_traces` 与关键索引；迁移执行器单事务按版本执行并写 `gw_schema_migrations`，失败整批 ROLLBACK。
- **AC-002.2**: `TraceStore` 契约校验与 `MemoryTraceStore` 完整实现：`upsertSpans` 幂等去重（同 project/trace/span 重复写入不新增且计数为 duplicates）、`getTrace`、`listTraces`（started_at 降序 + trace_id 降序复合游标）、`listSpans`（升序复合游标）分页稳定，非法游标返回 `INVALID_CURSOR`，返回值为深拷贝。
- **AC-002.3**: `PgTraceStore` 100% 参数化 SQL（所有事件字段经 `$n` 绑定，事件值绝不拼接进 SQL 文本）；幂等写入使用 `ON CONFLICT (project_id, trace_id, span_id) DO NOTHING` 并按影响行数统计 inserted/duplicates；列表与 Span 明细使用参数化复合游标；批次写入与 `gw_traces` 摘要更新位于同一事务；无 Docker 环境下以假客户端单测验证 SQL 参数化、冲突子句、事务边界与行映射。
- **AC-002.4**: 批量与截断硬限制：单批 >1000 Span 或序列化 >5 MiB 抛出 `BATCH_TOO_LARGE`；单 Trace 超过 10,000 Span 时按「根 Span + 错误 Span + 祖先闭包 + 最早/最晚前后窗」确定性截断并累计 `truncation_count`，丢弃数量可审计。

### REQ-003: 本机 OTLP/HTTP Protobuf Relay & Enricher（R1）

- **AC-003.1**: Relay 代码级强制 `DEPLOY_MODE=local` 且仅允许绑定 `127.0.0.1`（传入 `0.0.0.0`、`::`、`localhost` 或其他地址启动即抛 `LOCAL_BIND_HOST_FORBIDDEN`，非 local 部署模式抛 `DEPLOY_MODE_UNSUPPORTED`）；`POST /v1/traces` 接收 `application/x-protobuf` 并解码 OTLP Span、返回合法 `ExportTraceServiceResponse`（PartialSuccess）；非 POST 405、未知路径 404、非 Protobuf 媒体类型 415、非法 Protobuf 400、超出体积/Span 上限 413。
- **AC-003.2**: 入口硬白名单裁切：`user_prompt`、`response`、`user.email`、`user.account_id`、`user.id`、`prompt`/`prompt_text`/`gen_ai.prompt`/`gen_ai.completion` 等正文与身份键及所有未知键原值在入口丢弃，0 值落盘/落库，仅保留 `unparsed_meta` 六字段元信息（`key_path`/`value_type`/`byte_size`/`location`/`parse_error_code`/`adapter_version`，与核心引擎 `UNPARSED_META_FIELDS` 一致）；白名单属性仅接受标量或标量数组；事件属性不展开。
- **AC-003.3**: Claude Code 适配器归一化：`claude_code.interaction`→`subagent`、`claude_code.llm_request`→`llm`、`claude_code.tool`/`tool.execution`/`tool.blocked_on_user`→`tool`；归一化 `trace_id`/`span_id`/`parent_span_id`/`kind`/`status`/模型/`finish_reason`/五类 `tokens`/`session_id`/`tool_name`/`payload_bytes`/`duration_ms`；逐字段标注 `field_sources`（`native_otel` | `relay_enriched` | `heuristic_inferred` | `missing`）；缺失 reasoning 显式标 `missing`；未知 Span 名按属性启发式识别并标 `heuristic_inferred`。
- **AC-003.4**: `/v1/logs` 与 `/v1/metrics` 仅做协议合法性校验后安全剥离全部内容（不落盘任何属性值/正文/身份值）并返回 200 Protobuf 响应；Relay 富化注入 `project_id`、`collector_id`、`actor_hash`、版本指纹与 `ingested_at`，生成稳定 `idempotency_key`，经 `TraceStore` 幂等落库（重复批次 duplicates 且总量不增）。

### REQ-004: `.guanwei.yaml` 规范化指纹、actor_hash 与 Dry-Run（R1）

- **AC-004.1**: `.guanwei.yaml` 本地解析与路径安全：拒绝绝对路径、反斜杠、`..` 穿越与仓外 symlink 逃逸（realpath 校验）；异常文件（SYMLINK_ESCAPE / BROKEN_SYMLINK）跳过并仅在 Dry-Run 报告 `{pattern, reason}`，不阻塞 Trace 转发；任何输出不包含本机绝对路径、文件名、源码或提示词内容。
- **AC-004.2**: 确定性哈希规范化：按仓库相对 POSIX 路径 UTF-8 字典序排序；UTF-8 去 BOM、CRLF/CR 归一 LF、去除每行尾随空白；`.json` 按逻辑键字典序稳定序列化；`prompt_template_hash` 与 `rendered_prompt_hash` 分离（改动渲染文件只影响渲染指纹）；注入 `code_commit`（git 短 SHA）与 `git_dirty`（跟踪文件存在未提交改动即 true；非 git 仓库保守为 true 并带原因码）。
- **AC-004.3**: 设备级 `actor_hash = actor_ + HMAC-SHA-256(secret, 'guanwei-actor-v1:<project_id>')[0..32]`，密钥来自环境变量或 0600 权限本地密钥文件（权限过宽/缺失/过短给出结构化错误码），相同密钥与项目确定性一致、跨项目域分隔、跨密钥不同；CI 标识固定 `ci_runner:<pipeline_hash>`；`guanwei collector preview`（`node bin/guanwei.mjs collector preview`）Dry-Run 输出结构化指纹/跳过报告且退出码 0，`collector serve --host 0.0.0.0` 等非法地址退出码 2。

### REQ-005: 内置诊断规则与稳定签名（R2）

- **AC-005.1**: 提供 2–3 条内置高价值 Agent 规则（重复失败循环、异常大返回体、长耗时瓶颈 / 不完整 Trace 等）与稳定函数签名，输出结构化诊断（`rule_id`/`severity`/`span_ids`/`evidence_kind`/`observed`/`threshold`/`summary`），直接消费 Relay 归一化事件。
- **AC-005.2**: 诊断确定性与边界：空输入、等值边界、缺失证据不误判并输出 `missingEvidenceReason`，重复调用结果深度相等，输入不被修改。

### REQ-006: 五类 Token 分档计价与时间一致性（R2）

- **AC-006.1**: `computeTraceCost` 按 `input`/`output`/`cache_read`/`cache_write`/`reasoning` 五类 Token 独立单价计算，带 `pricing_version` 与币种；缺价或缺用量返回部分估算或 `null`（UI 标未定价，禁止以 0 替代）；显式去重规则防止 reasoning 与 output 双计。
- **AC-006.2**: 时间一致性：跨 Span 时间倒挂检测当子 Span 早于父 Span 超过 100ms 时记录 `time_inconsistency_ms` 且不改原始时间戳；`duration_ms` 依同进程单调时钟/OTLP 纳秒差口径计算。

### REQ-007: 纯本地 CLI/CI 回归卡点与工作台真数据直连（R2）

- **AC-007.1**: 多响应 Synthetic Stub 按请求指纹匹配的纯本地回归运行器（不依赖服务端与 45s 静默窗），退出码约定 0 通过 / 1 断言失败或命中阻断级规则 / 2 配置错误或指纹/夹具校验失败。
- **AC-007.2**: 本地授权 Cassette 使用 AES-256-GCM 随机 IV 加密存储与校验（无弱算法可选）；指纹不命中一律硬失败（退出码 2）绝不回退真实模型；CI `actor_hash` 固定 `ci_runner:<pipeline_hash>`。
- **AC-007.3**: 工作台真数据直连本地 `TraceStore`/只读 API（`DEPLOY_MODE=local` 仅 127.0.0.1），展示真实 Trace 列表/详情、五类 Token 成本与诊断结果，含空态与分页；不展示任何正文原值。

## Out of Scope（本轮非目标）

- 本轮不做 M2/M3：OIDC/RBAC/RLS、OTLP/HTTP JSON 与 gRPC（`:4317`）、45s 静默窗口与 `pending` 尾采样、受控导出、受限 Worker/Egress Proxy、真实企业数据接入。
- 本轮不引入第三方前端框架或打包器；前端保持零第三方依赖原生 ESM；后端运行时核心零第三方依赖，`pg` 仅作为启用 PostgreSQL 存储时的 optionalDependency。
- 本轮不把任何提示词、响应、源码、工具入参/出参正文、用户身份值写入日志、文件、数据库或报告；不落盘抓包属性值。
- 本机当前无 Docker，故本轮不执行真实 PostgreSQL 容器集成测试（由 `GUANWEI_TEST_PG_URL` 门控，待环境具备后补跑）；不因此降低 SQL 迁移与 `PgTraceStore` 参数化单测要求。
- R1 不合并 PR、不推送 `gh-pages`、不改动 `main` 与已发布分支历史；不转派 `worker-start`。
