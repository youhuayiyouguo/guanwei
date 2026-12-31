# 观微（Guanwei）M1 — 架构与契约设计（S2）

- **需求契约**：`.sop/current/01-req.md`（REQ-001 ~ REQ-007）
- **架构基线**：`docs/architecture-v1.5.md`（ADR-001/003/004/005/006/007/009/011）、`docs/stage0-host-otel-matrix.md`（含 2026-12-31 只读工具 Span 补测）
- **分支**：`feat/m1-local-relay-and-ci`（基准 `origin/main` `e2d38ec`；R1 底座 → R2 上层，单分支单 PR）

## Architecture Decisions

### ADR-001: 零依赖模块化分层与运行时依赖策略 [REQ-001] [REQ-002] [REQ-003] [REQ-004]

- **Context**：M1 需在本机以最小部署面运行 Relay、指纹计算、存储与 CLI；前端与既有 `web/src/core` 保持零第三方依赖；PostgreSQL 实际连接需要驱动。
- **Decision**：
  1. 后端代码置于 `src/{relay,config,storage}`（原生 ESM，Node 18+），CLI 入口 `bin/guanwei.mjs`；OTLP Protobuf 编解码、`.guanwei.yaml` 子集解析、确定性哈希、HMAC、AES-256-GCM 全部用 Node 内置能力（`node:crypto` 等）实现，**运行时核心零第三方依赖**；
  2. `pg` 仅声明在 `optionalDependencies`，由 `src/storage/pg-client.mjs` 懒加载；未安装时单测不受影响，启用 PG 时给出 `PG_DRIVER_MISSING`/`PG_URL_MISSING` 结构化错误；
  3. `TraceStore` 以注入式 `client`（`query(text, params)`）解耦驱动，单测使用假客户端验证 SQL 参数化与事务边界；真实 PG 集成由 `GUANWEI_TEST_PG_URL` 门控，本机无 Docker 时明确不误报通过。
- **Consequences**：不新增构建链；前端构建 `dist/` 仍只打包 `web/src`；CLI 可在无 `npm install` 环境完成 Dry-Run/内存 Relay。

### ADR-002: 部署形态与本地回环硬隔离（DEPLOY_MODE=local） [REQ-002] [REQ-003]

- **Context**：ADR-001 要求 `DEPLOY_MODE=local` 代码级强制仅绑 `127.0.0.1`，禁止作为企业共享服务暴露。
- **Decision**：
  1. `src/relay/server.mjs#assertLocalBindHost` 为唯一绑定守卫：仅接受字面量 `127.0.0.1`，`0.0.0.0`/`::`/`localhost`/主机名/空值一律抛 `LOCAL_BIND_HOST_FORBIDDEN`；若 `DEPLOY_MODE` 非 `local` 抛 `DEPLOY_MODE_UNSUPPORTED`；`createRelayServer` 与 CLI `collector serve` 均先过该守卫（CLI 违规退出码 2）；
  2. `compose.local.yml` 使用 `postgres:16-alpine`，端口映射固定 `127.0.0.1:${GUANWEI_PG_PORT:-5433}:5432`（不出现 `0.0.0.0` 或无 host 绑定映射），含 `pg_isready` healthcheck、命名卷 `guanwei_pgdata`、`no-new-privileges`；
  3. 迁移脚本不挂载到 docker-entrypoint-initdb.d，统一由 `guanwei store migrate --up/--down` 在事务内执行。
- **Consequences**：Relay 与 PG 端口只在本机可达；E2E/单测通过 `address.address === '127.0.0.1'` 与静态扫描双向守护。

### ADR-003: OTLP/HTTP Protobuf 零依赖编解码与入口硬白名单裁切 [REQ-003]

- **Context**：Claude Code 2.1.352 原生输出 `application/x-protobuf` 的 `/v1/traces`、`/v1/logs`、`/v1/metrics`；补测发现 `claude_code.interaction` Span 属性中也含 `user_prompt` 与 `user.id`，日志含 `user_prompt`/`response`/`prompt`/`prompt_text`/`user.id`，必须在入口剥离。
- **Decision**：
  1. `src/relay/otlp-proto.mjs` 以最小 protobuf wire 编解码实现 ExportTraceServiceRequest / ExportLogsServiceRequest / ExportMetricsServiceRequest 与对应 Response（PartialSuccess）；未知 wire type/截断/非法字段抛 `INVALID_PROTOBUF`；`AnyValue` 仅标量（string/bool/int/double）与标量字符串数组读取值，`kvlist`/`bytes` 仅保留类型与字节长度不展开；
  2. `src/relay/allowlist.mjs` 在入口执行白名单裁切：`ALLOWED_SPAN_ATTRIBUTE_KEYS` / `ALLOWED_RESOURCE_ATTRIBUTE_KEYS` 之外一律剥离；`SENSITIVE_CONTENT_KEYS`（`user_prompt`、`response`、`prompt`、`prompt_text`、`gen_ai.prompt`、`gen_ai.completion` 等）记 `SENSITIVE_KEY_STRIPPED`，`IDENTITY_KEYS`（`user.email`、`user.account_id`、`user.id` 等）记 `IDENTITY_KEY_STRIPPED`，未知键记 `UNKNOWN_FIELD_DROPPED`，超量记 `TRUNCATED`；只写 `unparsed_meta.entries` 六字段（与 `web/src/core/redaction.mjs#UNPARSED_META_FIELDS` 一致），原值 0 落盘；
  3. `Status.message` 与 Span events 属性不展开（仅事件名与属性计数，记 `EVENT_ATTRIBUTES_DROPPED`）；
  4. `/v1/logs`、`/v1/metrics` 仅校验协议合法后整体丢弃，不写入任何存储，返回 200 Protobuf；非 POST 405、未知路径 404、非 `application/x-protobuf` 415、非法 Protobuf 400、请求体 >5 MiB 或单批 >1000 Span 413。
- **Consequences**：原值在任何下游（store/日志/报告）0 出现；新增宿主键只需扩充白名单/剥离清单并补单测。

### ADR-004: Claude Code 适配器归一化与 `field_sources` 来源标注 [REQ-003]

- **Context**：Claude Code 判为「部分达标 + Relay 补全」，需逐字段标注来源与置信度。
- **Decision**：
  1. `src/relay/claude-adapter.mjs` 映射：`claude_code.interaction`→`subagent`，`claude_code.llm_request`→`llm`，`claude_code.tool`/`tool.execution`/`tool.blocked_on_user`→`tool`（`field_sources.kind = relay_enriched`）；未知名称按 `gen_ai.request.model`/`tool_name` 启发式判定并标 `heuristic_inferred`，无法判定归 `unparsed_meta`；
  2. 五类 Token 优先取 `gen_ai.usage.{input_tokens,output_tokens,cache_read.input_tokens,cache_write.input_tokens,reasoning.output_tokens}`，回退短名 `input_tokens`/`output_tokens`/`cache_read_tokens`/`cache_creation_tokens`/`reasoning_tokens`；缺失显式为 `null` 且 `field_sources.tokens.* = missing`；
  3. `session_id` 优先 `gen_ai.conversation.id`、回退 `session.id`；`started_at` 由 `start_time_unix_nano` 转 ISO，`duration_ms` 由同 Span `end-start` 纳秒差计算，缺失时回退 `duration_ms` 属性（`relay_enriched`）；
  4. `status`：OTLP `STATUS_CODE`（native_otel），UNSET 时由 `success:false` 归 error（relay_enriched）；`error_category`、`tool_name`、`payload_bytes`（`tool_result_size_bytes`/`tool_input_size_bytes`）逐字段标来源；
  5. `applyEnrichment` 注入 `project_id`、`collector_id`、`actor_hash`、`fingerprints`、`ingested_at` 与 `idempotency_key = sha256(project|trace|span)[0..32]`。
- **Consequences**：M1 宿主接入单适配器即可闭环；后续 Codex 等适配器复用同一 `unparsed_meta`/`field_sources`/`TraceStore` 契约。

### ADR-005: TraceStore 抽象、PostgreSQL 参数化落盘与批量/截断限制 [REQ-002]

- **Context**：ADR-005 要求业务仅经 `TraceStore` 读写、单批 ≤1000 Span/5 MiB、单 Trace 10,000 上限、幂等去重与游标分页。
- **Decision**：
  1. `src/storage/trace-store.mjs` 定义常量、`TraceStoreError`（`INVALID_BATCH`/`BATCH_TOO_LARGE`/`INVALID_CURSOR`/`INVALID_PROJECT_ID`/`TRACE_NOT_FOUND`/`INVALID_ARGUMENT`）、`validateBatch`、`encodeCursor/decodeCursor`（base64url JSON `{v:1,s,i}`）、`selectSpansWithinLimit`、`summarizeTrace`、`assertTraceStore`；
  2. `MemoryTraceStore`（`kind=memory`）与 `PgTraceStore`（`kind=postgres`）实现 `upsertSpans/getTrace/listTraces/listSpans`；`PgTraceStore` 全部 SQL 为静态常量 + `$n` 参数绑定（37 列 `INSERT ... ON CONFLICT (project_id, trace_id, span_id) DO NOTHING`），不拼接任何事件字段；
  3. 每批每 Trace 的写入、超限检测（`COUNT(*)`）、`DELETE ... span_id = ANY($3::text[])`、`gw_traces` 摘要 UPSERT（`truncation_count = gw_traces.truncation_count + $3`）在同一事务内，异常 ROLLBACK；
  4. 截断策略：必留根 Span（无 parent）、错误 Span 及其祖先闭包（迭代父链），其余槽位按 `(started_at, span_id)` 排序后交替保留最早/最晚窗口；重复 span_id 以已有记录优先（幂等）；
  5. 游标分页：Trace 按 `COALESCE(started_at, epoch) DESC, trace_id DESC`，Span 按 `(started_at, span_id) ASC`，均取 `limit+1` 判断 `nextCursor`；
  6. 表结构：`gw_spans`（主键 `project_id, trace_id, span_id`，`CHECK` 校验 hex ID、status 枚举、`duration_ms >= 0`，索引 `(project_id, trace_id, started_at, span_id)`、`(project_id, started_at DESC, trace_id DESC)`、错误 Span 部分索引）与 `gw_traces`（摘要、`truncation_count`、`actor_hash`、指纹列、`git_dirty`）。
- **Consequences**：可平滑扩 ClickHouse；M2 可在同表上叠加 RLS 与分区；无 Docker 时假客户端单测覆盖参数化、冲突、事务与截断分支，真实 PG 集成待环境就绪由门控补跑。

### ADR-006: `.guanwei.yaml` 路径安全、确定性指纹与设备 `actor_hash` [REQ-004]

- **Context**：ADR-003 要求相对路径排序、模板与渲染指纹分离、`git_dirty`、不跟随仓外 symlink、路径/源码/提示词永不上传。
- **Decision**：
  1. `src/config/guanwei-config.mjs`：零依赖 YAML 子集解析；`assertSafeRelativePath` 拒绝绝对路径/反斜杠/`..`；`resolveInsideRoot` 与 `collectMatchedFiles` 对匹配文件做 `realpath` 校验，逃逸的 symlink 记 `SYMLINK_ESCAPE`、断链记 `BROKEN_SYMLINK` 并跳过（不阻塞转发）；报告仅含配置 glob 的 `{pattern, reason}`，不含文件名/绝对路径；
  2. `src/config/fingerprint.mjs`：文件按相对 POSIX 路径 UTF-8 字典序排序；`normalizeText` 去 BOM、CRLF/CR→LF、去每行尾随空白；`.json` 经 `stableStringify` 按键字典序规范化；聚合哈希为 `sha256('file:'+rel+'\n'+sha256(normalized)+'\n' | sorted)` 前缀 `sha256:`；`prompt_template_hash`/`rendered_prompt_hash`/`agent_config_hash`/`tool_schema_hash` 四集分离，`prompt_version = 'pt-' + templateHash[0..12]`；`getGitInfo` 注入 `code_commit`（短 SHA）与 `git_dirty`（`git status --porcelain --untracked-files=no` 非空即 true；非 git 仓 `code_commit=null, git_dirty=true, reason=NOT_GIT_REPO`）；
  3. `src/config/actor.mjs`：密钥优先环境变量 `actor.key_env`，其次 `actor.key_file`（`realpath` 校验、权限必须 `0600` 否则 `ACTOR_KEY_PERMISSIONS`、至少 16 字节否则 `ACTOR_KEY_TOO_SHORT`、缺失 `ACTOR_KEY_MISSING`）；`actor_hash = 'actor_' + HMAC-SHA-256(secret, 'guanwei-actor-v1:' + project_id)[0..32]`；`computeCiActorHash(pipelineHash) = 'ci_runner:' + pipelineHash`；
  4. `src/config/dry-run.mjs` + `bin/guanwei.mjs collector preview` 输出 `{dry_run, config_found, project_id, collector_id, actor_hash, actor_key, fingerprints, details, redaction}`，只含哈希、计数、原因码与脱敏策略概要。
- **Consequences**：跨机器/跨操作系统换行差异不导致指纹漂移；UI 可区分模板变更与渲染变量变化；Dry-Run 可在接入前验证零泄漏。

### ADR-007: 内置诊断规则与稳定签名（R2 设计） [REQ-005]

- **Decision**：`src/diagnostics/rules.mjs` 提供稳定函数签名 `runM1Diagnostics({ trace, spans }) -> diagnostics[]` 与单规则纯函数（`detectRepeatFailureLoop` / `detectLargePayload` / `detectSlowBottleneck` / `detectTraceIncomplete` 中选 2–3 条内置），输出 `{ rule_id, severity, span_ids, evidence_kind, observed, threshold, summary, missing_evidence_reason? }`；输入为 Relay 归一化事件（含 `field_sources`/`unparsed_meta`），缺失证据不误判；纯函数、确定性、不改入参。
- **Consequences**：规则集与 `web/src/core/diagnostics.mjs` 既有契约保持语义一致，供 CLI/CI 阻断与工作台展示复用。

### ADR-008: 五类 Token 分档计价与时间一致性（R2 设计） [REQ-006]

- **Decision**：`src/pricing/cost.mjs` 提供 `computeTraceCost(trace, pricingTable, currency)`，按 `input/output/cache_read/cache_write/reasoning` 独立单价求和，返回 `{ amount, currency, pricing_version, completeness: 'complete'|'partial'|null, missing }`；`reasoning_included_in_output` 去重规则防止双计；缺价/缺用量不以 0 替代；`time_inconsistency_ms` 在 `src/diagnostics/timing.mjs` 中按子早于父超过 100ms 计算且不改原始时间戳。
- **Consequences**：M1 单 Trace 成本在 UI 与 CLI 统一口径，后续 M2 跨 Trace `task_id` 成本复用同模块。

### ADR-009: 纯本地 CLI/CI 回归卡点与 AES-256-GCM Cassette（R2 设计） [REQ-007]

- **Decision**：
  1. `src/ci/stub-runner.mjs` 实现多响应 Synthetic Stub：按请求指纹（模型/参数/`prompt_template_hash`/`rendered_prompt_hash`/`tool_schema_hash`/规范化请求结构/适配器版本）匹配响应脚本，纯本地、不等 45s 静默窗；退出码 0 通过 / 1 断言失败或命中阻断级规则 / 2 配置或指纹/夹具校验失败；
  2. `src/ci/cassette.mjs` 使用 `node:crypto` 的 **AES-256-GCM**（每文件随机 12 字节 IV、认证标签、AAD 绑定指纹），不提供任何弱算法/无认证加密选项；指纹不命中一律硬失败（exit 2），绝不回退真实模型；
  3. CI 身份固定 `ci_runner:<pipeline_hash>`，不读取/上报 commit author 姓名或邮箱；可选异步补传仅携带汇总指标。
- **Consequences**：与 `docs/architecture-v1.5.md` ADR-007/ADR-009 一致；加密原语有 Node 原生支持，无额外依赖。

### ADR-010: 工作台真数据直连与只读本地 API（R2 设计） [REQ-007]

- **Decision**：新增只读本地 API（`src/api/local-api.mjs`，仅绑定 127.0.0.1，经 `TraceStore` 读取 `listTraces/getTrace/listSpans` 与诊断/成本结果），`web/src` 增加数据源切换（合成样例 / `local-http` 真数据），分页加载、空态与错误态完整；响应仅含归一化元数据，不含正文。`src/sources/source-contract.mjs` 的 `local-http` 契约与 CORS 回环白名单沿用。
- **Consequences**：工作台不直接访问数据库；M2 企业模式可替换同一 API 的鉴权层。

## Domain Architecture

### security_and_permission_model

- `DEPLOY_MODE=local` 为 M1 唯一模式：Relay/本地 API 均只绑定 `127.0.0.1`；非 local 部署模式在启动期抛 `DEPLOY_MODE_UNSUPPORTED`，不提供绕过开关；`compose.local.yml` 仅回环端口映射。
- 入口白名单裁切与 `TraceStore` 分层隔离：Relay 是唯一写入入口；本地 API 只读；CLI 仅本地执行。
- 密钥权限：`actor.key` 必须 0600；密钥仅本地读取、永不上传、不进日志、不进 Dry-Run 输出；CI 不用 OS Keychain，使用独立 `ci_runner` 标识。

### idempotency_and_audit_trail

- Relay 写入幂等键 `idempotency_key = sha256(project|trace|span)[0..32]`，`TraceStore` 以 `(project_id, trace_id, span_id)` 主键 + `ON CONFLICT DO NOTHING` 去重，返回 `inserted/duplicates/truncated` 统计；MemoryTraceStore 语义一致。
- 截断可审计：`truncation_count` 在 `gw_traces` 累加并随 `getTrace/listSpans` 返回；`unparsed_meta` 条目逐键记录剥离原因码。
- 迁移通过 `gw_schema_migrations` 记录已应用版本与时间；指纹与 `actor_hash` 注入每条 Span/摘要，支持回溯。

### schema_definition

- 事件契约字段（`schema_version/trace_id/span_id/parent_span_id/source_type/adapter_name/adapter_version/started_at/ingested_at/duration_ms/status/kind/model/tool_name/finish_reason/session_id/tokens{input,output,cache_read,cache_write,reasoning}/payload_bytes/error_category/correlation_confidence/field_sources/unparsed_meta/idempotency_key/project_id/collector_id/actor_hash/fingerprints{...}`）由 `claude-adapter.mjs` 产出。
- `unparsed_meta` 六字段与 `web/src/core/redaction.mjs` 一致；`gw_spans`/`gw_traces` 列类型与 CHECK 约束见 ADR-005；JSONB 列保存 `tokens/field_sources/attributes/resource/events/unparsed_meta`。

### migration_and_rollback_plan

- 前向：`0001_init.up.sql`（`CREATE TABLE IF NOT EXISTS gw_spans/gw_traces` + 索引，幂等）；回滚：`0001_init.down.sql`（先删 `gw_traces` 再删 `gw_spans`，`IF EXISTS` 幂等）。
- `runMigrations(client, {direction})` 在单事务内按版本顺序执行并写/删 `gw_schema_migrations`；失败 ROLLBACK 并抛原始异常；重复 up/down 幂等无操作。
- 数据兼容：不修改 `web/src/data.mjs`/`data-legacy.mjs` 与既有 `web/src/core` 契约；前端 0.3.0 构建资产不变。

### api_contract_and_error_handling

- Relay HTTP：`POST /v1/traces|/v1/logs|/v1/metrics`；200 返回 `application/x-protobuf`（Trace 响应可带 PartialSuccess）；405 `Allow: POST`、404、415、400（`INVALID_PROTOBUF`）、413（`PAYLOAD_TOO_LARGE` / `BATCH_TOO_LARGE`）、500 `RELAY_INTERNAL_ERROR`（不泄漏内部细节）。
- `TraceStoreError` 错误码：`INVALID_PROJECT_ID`/`INVALID_BATCH`/`BATCH_TOO_LARGE`/`INVALID_CURSOR`/`INVALID_ARGUMENT`/`TRACE_NOT_FOUND`；Relay 映射 413/400/500。
- CLI 退出码：0 成功；2 配置/参数/环境/驱动错误（`ConfigError`/`ActorKeyError`/`RelayError`/`PgClientError`/`MigrationError` 输出 `CODE: message` 到 stderr）；1 未预期错误。`collector preview` 输出稳定 JSON 结构。

### timeout_and_fallback_strategy

- Relay 请求体超限即拒绝并停止累积（`PAYLOAD_TOO_LARGE` 413）；protobuf 解码有长度与 varint 上限防畸形载荷。
- PG 驱动缺失/连接串缺失以结构化错误码降级为可读提示，不静默回退到内存存储（`--store pg` 显式选择）；内存存储用于本地零配置与单测。
- `.guanwei.yaml` 异常文件跳过而非阻塞转发；非 git 目录保守标 `git_dirty=true` 并记原因；actor 密钥缺失时 Dry-Run 返回 `actor_key.error_code` 而非崩溃，Relay 启动期强制要求。
- R2 CLI/CI 失败硬阻断（exit 1/2），不做静默回退真模型。

### concurrency_and_locking_strategy

- `PgTraceStore` 批次事务：优先使用 `pg.Pool#connect()` 取独占连接执行 `BEGIN ... COMMIT/ROLLBACK`，无 `connect()` 时使用注入的已检出客户端；异常必 ROLLBACK。
- 幂等依赖数据库唯一主键 + `ON CONFLICT DO NOTHING`，并发重复写入由 PostgreSQL 保证仅一条成功（影响行数区分 inserted/duplicate）；截断在同一事务内完成，避免并发超限。
- `MemoryTraceStore` 以串行 `async` 方法维护 Map 状态；`allocate` 深拷贝隔离调用方修改。
- Relay 单进程事件循环处理请求，不共享可变请求状态；截断统计在存储内合并。

### pii_redaction_and_encryption

- 入口剥离清单：正文键 `user_prompt`、`response`、`prompt`、`prompt_text`、`completion`、`gen_ai.prompt`、`gen_ai.completion`、`system_instructions`、`source_code`、`tool_input`、`tool_output`、`tool_result`、`tool_arguments` 等；身份键 `user.email`、`user.account_id`、`user.id`、`user.name`、`user.phone`、`user.ip`、`enduser.id` 等；原值 0 落盘，仅 `unparsed_meta` 六字段；日志/指标整体不落盘。
- `.guanwei.yaml` 路径、文件名、源码、提示词永不进入事件、存储、Dry-Run 输出或日志；指纹仅含哈希与计数。
- Cassette（R2）采用 AES-256-GCM 随机 IV + AAD 认证，密钥本地保护；无弱算法可选。

## Rollback Strategy（回滚策略）

- 代码层：单分支 `feat/m1-local-relay-and-ci` 按 TASK 提交，可按 commit `git revert`；整体回退基准 `origin/main` `e2d38ec`，不触碰已发布 `gh-pages`（`fc65815`）。R1 为纯增量新增 `src/`、`bin/`、`compose.local.yml`、测试与文档，不改既有前端/核心运行路径。
- 数据层：数据库迁移提供 `0001_init.down.sql`（`store migrate --down`）可逆；`MemoryTraceStore` 无持久化；新表使用独立 `gw_` 前缀，不影响既有结构。
- 配置层：`.guanwei.yaml` 为可选本地文件（不存在时使用默认配置）；`.guanwei/` 已加入 `.gitignore`，回滚不涉及密钥迁移。
