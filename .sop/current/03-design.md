# 观微（Guanwei）M1 — 详细设计、任务切片与 V-Model 测试矩阵（S3）

- **需求契约**：`.sop/current/01-req.md`（REQ-001 ~ REQ-007，AC-001.1 ~ AC-007.3 共 20 条）
- **架构决策**：`.sop/current/02-arch.md`（ADR-001 ~ ADR-010）
- **分支**：`feat/m1-local-relay-and-ci`（worktree `.worktrees/m1-local-relay-and-ci`，单分支单 PR；R1 底座 → R2 上层）

## Task Slices

- **TASK-001** [REQ-001] [ADR-001]: 阶段 0 环境先验 + Claude Code 只读工具 Span 脱敏补测（7 Span、工具父子链、reasoning Token 实测、新增敏感键 `user_prompt`/`user.id`），更新矩阵文档与文档契约测试。
  - Files: `docs/stage0-host-otel-matrix.md`, `tests/stage0-matrix.test.mjs`
- **TASK-002** [REQ-002] [ADR-002] [ADR-005]: `compose.local.yml`、前向/回滚 SQL 迁移与迁移执行器、`TraceStore` 契约、`MemoryTraceStore`、`PgTraceStore`（参数化 + 幂等 + 游标分页 + 事务 + 10,000 Span 截断）、批量/截断单测与假客户端单测。
  - Files: `compose.local.yml`, `src/storage/`, `tests/trace-store.test.mjs`, `tests/pg-store.test.mjs`
- **TASK-003** [REQ-003] [ADR-003] [ADR-004]: OTLP Protobuf 最小编解码、入口白名单裁切（六字段 `unparsed_meta`）、Claude Code 适配器与 `field_sources`、Relay HTTP 服务（仅 127.0.0.1、405/404/415/400/413、`/v1/logs` 与 `/v1/metrics` 安全剥离）、富化注入。
  - Files: `src/relay/`, `tests/relay-otlp-proto.test.mjs`, `tests/relay-allowlist.test.mjs`, `tests/relay-adapter.test.mjs`, `tests/relay-server.test.mjs`
- **TASK-004** [REQ-004] [ADR-006]: `.guanwei.yaml` 解析与路径安全、确定性指纹（四集合分离 + `git_dirty`）、设备 HMAC `actor_hash` 与 CI 标识、Dry-Run 报告与 `bin/guanwei.mjs collector preview/serve`、`store migrate`。
  - Files: `src/config/`, `bin/guanwei.mjs`, `.guanwei.example.yaml`, `.gitignore`, `package.json`, `tests/guanwei-config.test.mjs`
- **TASK-005** [REQ-005] [ADR-007]: R2 — 内置诊断规则（2–3 条高价值 Agent 规则）与稳定签名、边界/缺失证据/幂等测试。
  - Files: `src/diagnostics/`, `tests/m1-diagnostics.test.mjs`
- **TASK-006** [REQ-006] [ADR-008]: R2 — 五类 Token 分档计价（缺价返回 null/partial、reasoning 去重）与 `time_inconsistency_ms` 时间倒挂检测。
  - Files: `src/pricing/`, `tests/m1-pricing.test.mjs`
- **TASK-007** [REQ-007] [ADR-009] [ADR-010]: R2 — 多响应 Synthetic Stub 纯本地回归运行器（退出码 0/1/2）、AES-256-GCM 随机 IV Cassette（指纹不命中硬失败）、本地只读 API 与工作台真数据直连、R2 集成与 E2E 测试。
  - Files: `src/ci/`, `src/api/`, `web/src/`, `tests/m1-ci.test.mjs`, `tests/m1-cassette.test.mjs`, `tests/m1-workbench-direct.test.mjs`, `tests/browser/e2e-m1.mjs`, `docs/workflows/ci.yml`, `README.md`, `package.json`

## V-Model AC ↔ Verification Matrix

| AC ID | Verification Layer | Target Test File / Command | Mandatory Check |
| :--- | :--- | :--- | :--- |
| AC-001.1 | L2 | `tests/stage0-matrix.test.mjs`（补测结论与零属性值口径） | L2:sanitization_and_redaction_tests |
| AC-001.2 | L2 | `tests/stage0-matrix.test.mjs` + `tests/pg-store.test.mjs`（PG 门控与驱动缺失错误码） | L2:cli_subprocess_blackbox_tests |
| AC-002.1 | L2 | `tests/trace-store.test.mjs`（compose/SQL 契约）+ `tests/pg-store.test.mjs`（迁移 up/down/回滚） | L2:migration_up_and_rollback_tests |
| AC-002.2 | L2 | `tests/trace-store.test.mjs`（MemoryTraceStore 幂等/深拷贝/游标分页） | L2:idempotency_and_replay_tests |
| AC-002.3 | L2 | `tests/pg-store.test.mjs`（参数化 SQL、ON CONFLICT、事务、行映射、游标分页） | L2:migration_up_and_rollback_tests |
| AC-002.4 | L2 | `tests/trace-store.test.mjs`（1000 Span/5 MiB 上限、10,000 截断）+ `tests/pg-store.test.mjs` | L2:unit_tests |
| AC-003.1 | L2 | `tests/relay-otlp-proto.test.mjs` + `tests/relay-server.test.mjs`（127.0.0.1 守卫与 405/404/415/400/413） | L2:auth_negative_tests |
| AC-003.2 | L2 | `tests/relay-allowlist.test.mjs` + `tests/relay-server.test.mjs`（原值 0 落盘/落库） | L2:sanitization_and_redaction_tests |
| AC-003.3 | L2 | `tests/relay-adapter.test.mjs`（Claude Code 归一化 + field_sources） | L2:unit_tests |
| AC-003.4 | L2 | `tests/relay-server.test.mjs`（logs/metrics 剥离、富化注入、幂等重放） | L2:idempotency_and_replay_tests |
| AC-004.1 | L2 | `tests/guanwei-config.test.mjs`（YAML 校验、路径穿越/symlink 逃逸、跳过报告） | L2:sanitization_and_redaction_tests |
| AC-004.2 | L2 | `tests/guanwei-config.test.mjs`（BOM/CRLF/尾随空白/JSON 键序、模板与渲染分离、git_dirty） | L2:unit_tests |
| AC-004.3 | L2 | `tests/guanwei-config.test.mjs`（HMAC actor_hash、CI 标识、密钥权限、Dry-Run 与 CLI 黑盒） | L2:cli_subprocess_blackbox_tests |
| AC-005.1 | L2 | `tests/m1-diagnostics.test.mjs`（R2 新增：内置规则结构化输出） | L2:unit_tests |
| AC-005.2 | L2 | `tests/m1-diagnostics.test.mjs`（R2 新增：边界/缺失证据/幂等） | L2:unit_tests |
| AC-006.1 | L2 | `tests/m1-pricing.test.mjs`（R2 新增：五类计价、缺价 null、去重） | L2:unit_tests |
| AC-006.2 | L2 | `tests/m1-pricing.test.mjs`（R2 新增：time_inconsistency_ms >100ms） | L2:unit_tests |
| AC-007.1 | L2 + L3 | `tests/m1-ci.test.mjs`（R2 新增：多响应 Stub、退出码 0/1/2、纯本地不等待） | L3:sandbox_or_contract_smoke |
| AC-007.2 | L2 | `tests/m1-cassette.test.mjs`（R2 新增：AES-256-GCM 随机 IV、指纹不命中硬失败、ci_runner 标识） | L2:unit_tests |
| AC-007.3 | L2 + L3 | `tests/m1-api.test.mjs` + `tests/m1-workbench-direct.test.mjs` + `tests/browser/e2e-m1.mjs`（真数据直连、空态、分页、静态离线降级） | L3:e2e_critical_user_flow |

## Scope Guard — Allowed Files

- Files: `src/`, `bin/`, `compose.local.yml`, `.guanwei.example.yaml`, `.gitignore`, `package.json`, `README.md`
- Files: `docs/stage0-host-otel-matrix.md`, `docs/architecture-v1.5.md`, `docs/workflows/`, `docs/m1-`
- Files: `tests/`, `web/src/`, `scripts/`, `.sop/current/`, `.sop/config.json`

## Implementation Notes

- **R1 已落地**：`src/relay/{otlp-proto,allowlist,claude-adapter,server}.mjs`、`src/config/{guanwei-config,fingerprint,actor,dry-run}.mjs`、`src/storage/{trace-store,memory-store,pg-store,migrations,pg-client}.mjs` + `src/storage/migrations/0001_init.{up,down}.sql`、`bin/guanwei.mjs`、`compose.local.yml`、`.guanwei.example.yaml`、8 个新增单测文件（`relay-otlp-proto`、`relay-allowlist`、`relay-adapter`、`relay-server`、`guanwei-config`、`trace-store`、`pg-store`、`stage0-matrix`）。
- **R2 已落地**：
  - `src/diagnostics/diagnostics.mjs`：3 条内置规则（规则① `REPEAT_FAILURE_LOOP` 覆盖工具参数异常 + 重复失败循环；规则② `FINISH_REASON_LENGTH`；规则③ `REPEATED_FILE_OR_FANOUT` 覆盖短时间反复读同一匿名文件标识 + 子调用扇出异常），稳定签名 `detectRepeatFailureLoop / detectFinishReasonLength / detectRepeatedFileOrFanout / runM1Diagnostics`，输出 Span 证据与 `evidence_kind: 观测事实`/`confidence: fact`；`computeTimeInconsistency / annotateTimeInconsistency` 计算 `time_inconsistency_ms`（>100ms 告警，不改原始时间戳）。
  - `src/pricing/pricing.mjs`：`computeTraceCost` 五类 Token 分档计价、`reasoning_included_in_output` 去重规则、缺价/缺用量 `null` 或 `partial`、币种换算与 `pricing_version`。
  - `src/ci/{request-fingerprint,cassette,stub-runner}.mjs` + `bin/guanwei.mjs ci check`：多响应 Synthetic Stub（按请求指纹匹配、子匹配字段、断言类型 equals/contains/not_contains/tool_call_count/status）、诚实能力声明；AES-256-GCM 随机 96-bit IV + 128-bit 标签 + 显式人工授权与 TTL；退出码 0/1/2；`ci_runner:<pipeline_hash>`；`src/api/local-api.mjs` + `bin/guanwei.mjs api serve`：127.0.0.1 只读 API + 静态托管（注入 `guanwei-local-api=available`；严格 CSP 复用 `scripts/preview-server.mjs`；405/404/403/400 结构化错误；`/api/traces` 游标分页与指标富化、`/api/traces/:id` 时间倒挂/诊断/五类成本/unparsed_meta/指纹/设备口径、`/api/traces/:id/spans`、`/api/regressions`、`/api/health`、`/api/project`）。
  - `web/src/local-source.mjs` + `app.mjs/index.html/styles.css`：数据源切换（内置示例 ↔ 真实本机）、meta=available 门控（静态预览/gh-pages 零 `/api` 请求优雅降级）、时间倒挂徽标、git_dirty 警示、本机诊断证据卡（证据跳转）、按设备统计标注、未定价展示；修复 `.info-card-body p.info-card-note` 选择器优先级；`preview-server.mjs` 未改动。
  - 新增测试：`tests/m1-diagnostics.test.mjs`、`tests/m1-pricing.test.mjs`、`tests/m1-ci.test.mjs`、`tests/m1-cassette.test.mjs`、`tests/m1-api.test.mjs`、`tests/m1-workbench-direct.test.mjs`、`tests/browser/e2e-m1.mjs`（Relay→Store→诊断/计价→API→Chrome 全链路 + 离线降级）；`.sop/config.json` L1 覆盖 `src/ bin tests`，L3 同时运行 `e2e.mjs` 与 `e2e-m1.mjs`。
