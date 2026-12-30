# S2: 观微（Guanwei）T2 升级 — 系统架构与契约设计

> 基线：`docs/architecture-v1.2.md`（ADR-001 ~ ADR-007 企业自托管架构基线）与 `AGENTS.md` 安全红线。
> 本轮实现范围：零依赖原生 ESM 核心引擎 + 高审美前端工作台 + 本地预览服务加固 + 构建/测试/CI 体系；真实数据库、OIDC、容器执行器与采集器服务端不在本轮落地。

## Architecture Decisions

### ADR-001: 零依赖原生 ESM 分层与白名单事件归一化 [REQ-001] [REQ-002]
- **Context**：核心数据契约必须在 Node 18+ 测试环境与浏览器工作台共用同一份实现，且未知宿主字段不得夹带正文或凭据透传。
- **Decision**：
  - 目录分层：`web/src/core/*`（纯函数、无 DOM/网络/时钟依赖）、`web/src/sources/*`（数据源契约与适配器）、`web/src/ui/*`（视图与受控 DOM 构建）、`web/src/app.mjs`（状态与事件委派）、`scripts/*`（预览服务与构建脚本）。
  - `parseEvent(input, { source })` 返回判别联合 `{ ok: true, value: NormalizedEvent } | { ok: false, error: ValidationError }`，其中 `ValidationError = { code, field, message }`；所有输入先做类型守卫，永不抛出未捕获错误。
  - 白名单字段常量 `EVENT_FIELDS` 与 `KIND_ENUM` / `STATUS_ENUM` 在 `schema.mjs` 单点声明；未知输入字段不进入 `value`，仅统计其数量并在 `value.parse_error_code` 记录 `UNKNOWN_FIELDS_DROPPED`。
  - `redactUnknown(input, allowlist, limits)` 返回 `{ safe, unparsedMeta }`；`safe` 仅复制 allowlist 中声明的字段（深拷贝并截断至限值），未知字段只生成 `{ key_path, value_type, byte_size, location, parse_error_code, adapter_version }` 六字段元信息，绝不复制任何原值；`limits = { maxDepth: 4, maxBytes: 4096, maxEntries: 32 }` 可覆盖，超过即剥离并标注 `DEPTH_EXCEEDED` / `SIZE_EXCEEDED` / `TRUNCATED`。
- **Consequences**：核心模块可在 `node:test` 中直接导入验证；任何宿主升级产生的新字段默认只留元信息，Dry-Run 预览与真实上送共用同一函数，保证“所见即所送”。

### ADR-002: 确定性诊断规则与调用树（不伪造父节点） [REQ-003] [REQ-004]
- **Context**：工程师需要可解释、可复现、可定位证据的故障归因；外部 LLM Judge 不可作为必需依赖，不完整 Trace 不得被“脑补”修复。
- **Decision**：
  - `runDiagnostics({ spans, rules, thresholds })` 为纯函数，默认规则表 `DEFAULT_RULES` 声明 `ruleId / ruleVersion / severity / evidenceKind`；默认阈值 `{ repeatFailureCount: 3, slowSpanMs: 8000, largePayloadBytes: 20000 }`。
  - 4 类规则实现：
    1. `REPEAT_FAILURE_LOOP`（观测事实，danger）：按工具名扫描连续失败序列，长度 `>= repeatFailureCount` 命中，`observed = { tool, consecutiveFailures }`。
    2. `SLOW_BOTTLENECK`（观测事实，warn）：`durationMs >= slowSpanMs` 命中，含等值边界。
    3. `LARGE_PAYLOAD`（观测事实，warn）：`payloadBytes >= largePayloadBytes` 命中；缺值不命中并写入 `missingEvidenceReason: 'MISSING_PAYLOAD_BYTES'`（用于缺值 Span 证据提示）。
    4. `TRACE_INCOMPLETE`（启发推断，warn）：分别检测缺失父节点 `MISSING_PARENT_SPAN`、迟到乱序 `LATE_CHILD_SPAN`、循环引用 `CYCLE_REFERENCE`，每条输出独立诊断，不修改 `parent_span_id`。
  - 输出稳定排序键：`severityRank`（danger=0, warn=1, info=2）→ `impact` 降序（耗时/字节或失败次数）→ `ruleId` 字典序 → `spanIds.join(',')`。
  - `buildTraceTree(spans)` 使用 `Map<spanId, node>` 建索引，按 `parent_span_id` 挂载；缺失父节点创建 `kind: 'gap'`, `isGap: true`, `reason: 'MISSING_PARENT_SPAN:<id>'` 的占位根节点并进入 `missingParents`；时间重叠的兄弟节点组成 `lanes` 泳道；DFS 使用 `visiting` 集合检测环并写入 `cycles`，确保有限时间返回且不丢 Span。
- **Consequences**：诊断与调用树完全确定性，可在 Node 单测覆盖阈值上下边界、缺值、断链与环。

### ADR-003: 指标聚合、费用定价与数据源契约 [REQ-005] [REQ-006]
- **Context**：前端需要在不依赖后端服务的前提下演示筛选、汇总、费用与评测统计；下轮阶段 1 将接入本机 `local-http` 采集器适配器。
- **Decision**：
  - `filterRuns(runs, filters)` 纯函数，支持 `projectId / host / status / from / to / model / minCost / maxCost / query` 组合过滤；时间比较基于 `startedAtMs`（数值时间戳，避免时区歧义），关键词匹配标题/宿主/模型/工具名，返回浅拷贝数组。
  - `summarizeMetrics(runs)` 输出 `{ total, okCount, warnCount, errorCount, successRate, avgDurationMs, p95DurationMs, totalTokens, totalCost, unpricedCount }`，所有除法做零分母保护，输出经 `Number.isFinite` 校验。
  - `computeCost({ model, tokens }, pricingTable, currency)` 以“每百万 Token 单价”计算：`(in * inputPerM + out * outputPerM + cacheRead * cacheReadPerM) / 1_000_000`；`pricingTable = { version, currency, rates: [{ model, inputPerM, outputPerM, cacheReadPerM?, source }] }`；缺价或输入非法返回 `null`，由 UI 渲染“未定价”。
  - `summarizeEvalSamples(samples)` 输出 `{ n, mean, median, stdDev, min, max, lower, upper }`（总体标准差 `sqrt(Σ(x-mean)²/n)`），空样本全部 `null`/`0` 且无 `NaN`。
  - `DataSource` 契约：`{ kind, version, listProjects(), listRuns(projectId), getTrace(runId), listEvals(projectId) }`；`createStaticSource(seed)` 返回 `kind: 'static-demo'`, `version: '1.0.0'`，每次返回深拷贝；`createLocalHttpSource({ baseUrl, timeoutMs })` 仅接受 `http://127.0.0.1:<port>` 或 `http://localhost:<port>`，否则抛出 `{ code: 'NON_LOOPBACK_HOST' }`，预留 `GET /api/projects|runs|traces|evals` 与错误信封 `{ ok: false, error: { code, message } }`，`CORS` 白名单固定 `http://127.0.0.1` 同源。
- **Consequences**：核心统计可单测；未来 `local-http` 适配器只需实现同一契约替换 `static-demo`，前端状态层无需改动。

### ADR-004: 100% 合成脱敏数据集规范 [REQ-006]
- **Context**：阶段 0–3 严禁真实企业数据进入仓库；前端演示需要覆盖全部诊断类别与边界。
- **Decision**：
  - `web/src/data.mjs` 定义 `DATASET_VERSION` 与 `DATASET = { projects: [...] }`，包含 3 个合成项目：`code-copilot`（代码研发助手）、`order-agent`（订单客服智能体）、`sql-analyst`（SQL 数据分析智能体）。
  - 每个项目包含：`id/name/owner/hosts`、`runs[]`（含 `spans[]`、`baseline`、`evalSamples`）、`evals`（baseline/candidate 与逐条断言及 `spanId` 关联）、`pricing`（内置基准 + 企业自定义价目表，至少一个缺价模型用于展示“未定价”）、`assets`（只读 Skills / MCP Schema 清点）、`policies`（保留期与 Egress 白名单只读样例）。
  - Span 字段严格对齐 `parseEvent` 契约；`unparsed_meta` 样例仅含 `key_path / value_type / byte_size / location / parse_error_code / adapter_version`；路径一律使用 `synthetic://` 或 `/synthetic/` 占位；模型名使用合成标识（如 `gw-synth-sonnet`、`gw-synth-qwen`、`unpriced-internal-model`）。
- **Consequences**：`tests/source-contract.test.mjs` 可对数据集执行合规扫描与四类规则覆盖断言；仓库零真实企业信息。

### ADR-005: 前端架构、视觉系统与 XSS/CSP 安全边界 [REQ-007] [REQ-008]
- **Context**：老板明确要求“前端一定得好看”，且必须兼容严格 CSP：`script-src 'self'; style-src 'self'`。
- **Decision**：
  - **视觉方向**：Light-first「温润瓷白」+ 暗夜「Obsidian」双主题；瓷白底 `#F6F5F2`（暖灰白）、纸面 `#FFFFFF`、墨色 `#14161A`、强调色「观微青」`#0F6B5C`（克制墨绿青，配暖铜色 `#B4713A` 辅助）；暗夜底 `#0F1115`、面 `#161920`、强调 `#52C7B3`。所有颜色抽为 CSS 自定义属性，`[data-theme="dark"]` 覆盖，对比度校验 ≥ 4.5:1。
  - **排版**：`-apple-system / "PingFang SC" / "Noto Sans SC"` 作为界面字；等宽数字使用 `ui-monospace, "SF Mono", "JetBrains Mono", monospace` + `font-variant-numeric: tabular-nums`；标题层级 28/20/15/13/12px，字距克制。
  - **布局**：左侧 232px 导航（移动端抽屉）+ 顶栏上下文条（项目切换、DEPLOY_MODE 标识、4 宿主心跳、零正文锁、币种、主题、⌘K、演示空态）+ 主内容区；总览首屏为“主指标（左 2/3 宽，含大数字 + 折线） + 2 个辅助指标”的非等权指标条，下方采用主次双栏：左 2/3「诊断收件箱」为视觉第一主角，右 1/3「最近运行」；≤1024px 双栏折为单栏；≤640px 全宽堆叠并保证触控热区 ≥ 44px。
  - **交互设计**：全局 `document` 事件委托（`data-action` 属性），不使用任何内联 `onclick`；搜索输入框与筛选控件驻留在未重建的静态容器中，仅更新 `#runsTbody` 与结果计数，input 处理函数检查 `e.isComposing` 并在 IME 合成结束后再更新；静音集合写入 `localStorage['gw:mutedDiagnostics']`；主题写入 `localStorage['gw:theme']`；演示空态切换通过状态标记渲染空态视图。
  - **安全构建**：`web/src/ui/dom.mjs` 提供 `el(tag, attrs, children)` 受控 DOM 构建（仅 `textContent` 写入文本，禁止 `innerHTML` 拼接不可信内容）；字符串模板仅用于本模块内受控静态结构，全部数据经 `escapeHtml()`（`& < > " '`）；`showModal` 只接受 DOM 节点或受控构建函数，不接受任意 HTML 字符串；SVG 颜色只接受 `currentColor` 或白名单 token；全站无 `eval`、`new Function`、内联脚本与内联样式属性（`style=` 仅由受控数值白名单生成）。
  - **无障碍与动效**：`:focus-visible` 2px 外轮廓；`@media (prefers-reduced-motion: reduce)` 关闭过渡与动画；轨迹列表 role/aria-selected 与键盘 ↑/↓/Enter 支持；ARIA live 提示（toast）。
- **Consequences**：严格 CSP 下无内联脚本/样式报错；XSS 注入面收敛为受控文本节点与转义模板；视觉精细度达到 Linear × Stripe × Vercel × Apple HIG 工作台标准。

### ADR-006: 本地预览服务安全边界 [REQ-009]
- **Context**：`preview-server.mjs` 需要在本机与 CI 中安全托管 `web/src`，阻断路径穿越与敏感文件读取。
- **Decision**：
  - `createPreviewServer({ rootDir, port })` 仅绑定 `127.0.0.1`；解析 `--port` 与 `process.env.PORT`，范围 1–65535 校验。
  - 请求处理顺序：方法白名单（GET/HEAD）→ URL 解析（`new URL` 失败返回 400）→ 拒绝 `\0`、反斜杠、非法百分号编码（`decodeURIComponent` try/catch 返回 400）→ 路径规范化 → `path.resolve(rootDir, '.' + pathname)` → `path.relative(rootDir, target)` 必须以非 `..` 且不以 `..` 开头且非绝对路径，否则 403 → 目录或不存在返回 404。
  - 统一响应头：`Content-Type`（按扩展名白名单）、`Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`、`X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`、`X-Frame-Options: DENY`、`Cache-Control: no-store`。
  - 流读取错误通过 `stream.on('error')` 销毁连接，不抛出未捕获错误；错误页只返回通用文本，不包含任何绝对路径或堆栈。
- **Consequences**：`tests/preview-server.test.mjs` 可启动随机端口服务并发送原始 HTTP 请求（`http.request`）验证穿越、方法、响应头与 HEAD。

### ADR-007: 构建产物清单、安全扫描与 CI/SOP 门禁 [REQ-010]
- **Context**：GitHub Pages 发布需要可验证的静态产物，且开源仓库必须防止本机路径、凭据与真实提示词混入产物。
- **Decision**：
  - `scripts/build.mjs` 以 `web/src` 为唯一源目录复制到 `dist/`（清空旧 `dist/`），遍历生成 `dist/manifest.json`：`{ buildVersion, sourceDir: 'web/src', generatedAt, files: [{ path, bytes, sha256 }], totalBytes }`（`generatedAt` 来自 `SOURCE_DATE_EPOCH` 或运行时 ISO）。
  - 产物安全扫描 `scanArtifacts(distDir)`：阻断规则包括本机绝对路径（`/Users/`、`/home/`、`C:\Users\`）、凭据模式（`AKIA...`、`ghp_...`、`sk-live-...`、`BEGIN PRIVATE KEY`）、提示词/源码泄露标记（`RAW_PROMPT_BODY`、`SOURCE_CODE_DUMP` 等测试敏感词）、外链 CDN（`cdn.jsdelivr.net`、`unpkg.com`、`cdnjs.cloudflare.com`、`fonts.googleapis.com`、`googleapis.com`）；命中即打印文件与行号并退出 1。
  - `package.json` 脚本：`test`（`npm run test:unit && npm run test:e2e`）、`test:unit`（`node --test tests/*.test.mjs`）、`test:e2e`（`node tests/browser/e2e.mjs`）、`build`（`node scripts/build.mjs`）、`build:check`（`node scripts/build.mjs --check`，构建并重新校验 manifest 与安全扫描）、`preview`。
  - `.sop/config.json`：L1 运行 `node --check` 全源文件语法检查与 `node scripts/build.mjs --check`；L2 运行 `node --test tests/*.test.mjs`；L3 运行 `node tests/browser/e2e.mjs`。
  - CI：工作流模板归档于 `docs/workflows/ci.yml`（push/PR：setup-node 22、`solo-sop` 不可用则直接运行 npm 脚本，执行 L1/L2/L3 与 build:check）；`docs/workflows/deploy-pages.yml`（main push 或手动触发：build → 校验 manifest SHA-256 → upload-pages-artifact → deploy-pages）；仓库内不保留 `.github/workflows/`，拥有 `workflow` 权限的仓库/Fork 复制到 `.github/workflows/` 即可启用。
- **Consequences**：本地与 CI 使用同一套脚本；`dist/` 是可校验、可回滚的发布单元。

## 安全与权限设计（security_and_permission_model）
- 本轮为静态前端 + 本地预览服务，无服务端会话；企业治理区为**只读展示**：`DEPLOY_MODE=local`（仅 `127.0.0.1` + 合成样例）与 `DEPLOY_MODE=enterprise`（启动期锁定 OIDC + 受控 Break-glass）以只读卡片呈现，**不渲染任何关闭/降级 OIDC 或切换部署模式的按钮/开关**。
- 角色标注（`Org Admin` / `Project Maintainer` / `Engineer` / `Viewer`）仅用于治理区权限说明；人工保留清理入口在 UI 上标注仅 `Org Admin` 可用，并以“确认勾选 + 输入确认短语”双重确认，模拟写入审计日志列表。
- 预览服务仅监听 `127.0.0.1` 且只提供 `web/src` 静态文件；构建扫描阻断本机路径与凭据；前端不读取任何真实凭据。

## 幂等与审计轨迹（idempotency_and_audit_trail）
- 核心纯函数幂等：`parseEvent`、`redactUnknown`、`runDiagnostics`、`buildTraceTree`、`filterRuns`、`summarizeMetrics`、`computeCost`、`summarizeEvalSamples` 对相同输入返回深度相等结果且不修改入参（`tests/*.test.mjs` 以 `Object.freeze`/深比较验证）。
- 静音状态以去重 Set 持久化到 `localStorage`，重复静音同一诊断条目不产生重复记录；「一键恢复」整体清空。
- 治理区人工清理、Egress 白名单变更、评测 `simulated` 运行均在页面内追加只读审计条目（含时间、操作者角色、动作、影响范围），不伪造真实后端审计 id。

## 数据契约 Schema 定义（schema_definition）
- `NormalizedEvent` 白名单字段：`schema_version`（`'1.0'`）、`trace_id`（32 位 hex）、`span_id`（16 位 hex）、`parent_span_id`（16 位 hex 或 `null`）、`source_type`（`host|otlp|collector`）、`adapter_name`、`adapter_version`、`started_at`（ISO-8601）、`duration_ms`（`>= 0` 数值）、`status`（`ok|warn|error`）、`kind`（`llm|tool|subagent|skill_load|error|unparsed_meta`）、`tool_name`、`model`、`tokens{in,out,cache_read,cache_write,reasoning}`、`payload_bytes`（`>= 0` 或 `null`）、`error_category`、`parse_error_code`、`unparsed_meta`、`cost_estimate`。
- `unparsed_meta` 元信息条目仅允许六字段：`key_path / value_type / byte_size / location / parse_error_code / adapter_version`。
- 数据集 Schema：`Dataset -> Project -> Run -> Span`，`Project` 附带 `pricing / assets / policies / evals`；所有字段在 `web/src/data.mjs` 中静态声明并由测试校验。

## 迁移与前向兼容及回滚计划（migration_and_rollback_plan）
- 本轮无真实数据库迁移（migration）；`DATASET_VERSION` 与 `manifest.json.buildVersion` 提供数据/产物版本号，旧版 `web/src/data.mjs` 结构与 `NormalizedEvent` v1.0 契约保持兼容，新增字段均为可选并带默认值。
- 若需要回退：在隔离分支 `feat/t2-guanwei-upgrade` 上 `git revert` 本轮提交或直接放弃分支；GitHub Pages 发布前先校验 `manifest.json`，回滚时重新构建上一版本 `dist/` 并发布即可，不影响 `main` 现有基线（commit `2981077`）。
- `scripts/preview-server.mjs` 与 `scripts/build.mjs` 保留原有命令入口（`npm run preview`、`node scripts/preview-server.mjs --port`）向后兼容。

## 接口契约与错误处理（api_contract_and_error_handling）
- 浏览器侧数据源接口：`DataSource` 统一返回 Promise；查询失败时抛出/返回 `{ ok: false, error: { code, message } }` 信封，UI 捕获后渲染可读错误态而非白屏。
- 核心函数统一返回判别联合或明确 `null`（缺价）；所有校验错误均携带 `code / field / message`，便于测试断言。
- 本地预览服务：`GET|HEAD /` 返回 `index.html`；`GET|HEAD /<path>` 返回 `web/src` 下静态资源；`404` / `403` / `405` / `400` 返回纯文本错误，无堆栈、无绝对路径。
- 构建脚本：错误输出到 stderr 并以非 0 退出；成功输出 JSON 摘要（文件数、总字节、manifest 路径）。

## 超时与降级策略（timeout_and_fallback_strategy）
- `createLocalHttpSource({ timeoutMs: 3000 })` 使用 `AbortController` 超时并在超时后返回 `{ code: 'TIMEOUT', message }` 错误信封；无依赖降级为内置只读样例提示。
- 评测运行在静态演示模式固定展示 `simulated` 状态（约 900ms 过程反馈），不宣称真实执行通过；安全边界确认窗明确“零 DB 凭证受限容器 / 纯断网 vs 独立出口代理白名单 / CPU/内存/超时配额”。
- 空态与缺失数据：空数据集展示“演示空态 / 首次上手”；缺失价目模型展示“未定价”；缺失关联 Span 的断言展示“无关联 Span 证据”。

## 并发与锁定策略（concurrency_and_locking_strategy）
- 前端状态为单线程事件循环，所有写操作（静音、主题、评测模拟运行）通过单一 `dispatch`/状态对象变更并同步持久化；评测模拟运行期间按钮置为 `aria-busy` 禁用，避免重复触发。
- 构建/预览服务：`preview-server` 每个请求独立处理，流错误局部捕获；`build.mjs` 单进程同步写 `dist/`，先用临时目录生成再原子替换，避免半成品产物。
- 核心纯函数无共享可变状态，可安全并行导入于 Node 测试与浏览器。

## 隐私脱敏与加密边界（pii_redaction_and_encryption）
- 所有进入 `safe` 的数据经过 allowlist 白名单裁剪；未知字段仅保留六字段元信息，原值 0 出现；Dry-Run 实时调用 `redactUnknown()` 展示对照。
- 合成数据与测试夹具不含真实 PII、真实手机号、真实凭据；构建安全扫描阻断凭据模式与本机绝对路径。
- 加密落盘、密钥管理与正文采集开关不在本轮范围（Out of Scope）；浏览器仅使用 `localStorage` 存储非敏感 UI 偏好（主题、静音诊断 ID、演示空态标记）。

## XSS / CSP 安全设计
- 所有动态文本经 `escapeHtml()` 或 `textContent` 写入；属性值经 `escapeAttr()`；URL 仅允许相对路径或 `#`，不渲染 `javascript:` 协议。
- 移除 `showModal(html)` 原始 HTML 拼接：弹窗通过受控 DOM 构建器 `openModal(node)` 渲染，按钮绑定通过 `addEventListener`。
- 严格 CSP：`default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`，由 `preview-server.mjs` 响应头下发；HTML 无内联 `<script>`/`<style>`/`on*` 属性；`tests/trace-ui.test.mjs` 与 E2E 校验 0 违规。
- SVG 数值只接受受控范围（0–100 百分比）与白名单颜色 token；图表数据经数值校验。

## Rollback Strategy（回滚策略）
- 代码回滚：本轮全部改动位于独立 Worktree 分支 `feat/t2-guanwei-upgrade`；如需回退，可 `git revert` 对应 TASK 提交或删除分支，`main` 基线 `2981077` 保持不动。
- 产物回滚：`dist/manifest.json` 记录每个文件 SHA-256 与 `buildVersion`；GitHub Pages 发布工作流在部署前重新校验 manifest，异常时终止发布；回滚即用上一版本源码重新构建发布。
- 配置回滚：`.sop/config.json`、`package.json`、`docs/workflows/*` 均可随提交整体回退；不影响现有 `main` 上的仓库协议与架构文档。
- 数据回滚：合成数据集为静态文件，无持久化迁移；浏览器 `localStorage` 仅存 UI 偏好，可在设置中清除或忽略。
