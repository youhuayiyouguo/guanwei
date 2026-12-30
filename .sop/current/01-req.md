# 观微（Guanwei）T2 满配升级 — 需求与验收契约（S1）

- **项目**：观微（Guanwei）— 开源企业自托管 Agent 调试、监测与评测工作台
- **迭代主题**：核心引擎模块化、高审美前端全线精修、预览服务加固、自动化测试与发布体系升级
- **基线文档**：`docs/architecture-v1.2.md`（ADR-001 ~ ADR-007 企业架构基线）、`AGENTS.md`
- **交付形态**：零第三方依赖原生 ESM（Node 18+ 与浏览器共用核心模块），静态部署到 `dist/`，可在 `127.0.0.1` 本机预览或发布 GitHub Pages。

## Requirements & Verifiable Acceptance Criteria

### REQ-001: 白名单事件契约与归一化引擎
`web/src/core/schema.mjs` 提供纯函数 `parseEvent(input, { source })`，把所有宿主原始事件归一化为白名单结构化事件，返回 `{ ok: true, value }` 或 `{ ok: false, error }`，绝不原样透传未知字段。
- **AC-001.1**: 合法原始事件返回 `{ ok: true, value }`，`value` 仅包含契约白名单字段（`schema_version/trace_id/span_id/parent_span_id/source_type/adapter_name/adapter_version/started_at/duration_ms/status/kind/tool_name/model/tokens/payload_bytes/error_category/unparsed_meta/cost_estimate`），输入中任何未声明白名单字段均不出现在输出中。
- **AC-001.2**: 输入为 `null`、数组、字符串、数字或 `undefined` 时返回结构化错误 `{ ok: false, error: { code: 'INVALID_INPUT', field, message } }`，函数不抛出未捕获错误。
- **AC-001.3**: 非法 ID（`trace_id` 非 32 位十六进制或 `span_id` 非 16 位十六进制）、非法时间（非 ISO-8601 或 `NaN`）、负耗时（`duration_ms < 0`）分别返回字段级结构化错误码 `INVALID_ID` / `INVALID_TIME` / `INVALID_DURATION`。
- **AC-001.4**: 枚举与类型归一化：`kind` 仅允许 `llm|tool|subagent|skill_load|error|unparsed_meta`，非法值归一为 `error` 并记录 `parse_error_code`；`status` 仅允许 `ok|warn|error`；`tokens` 子字段（`in/out/cache_read/cache_write/reasoning`）均为非负整数；缺失可选字段补稳定默认值。

### REQ-002: 未知字段严格脱敏（原值零出现）
`web/src/core/redaction.mjs` 提供纯函数 `redactUnknown(input, allowlist, limits)`，返回 `{ safe, unparsedMeta }`；未知嵌套/超深/超大字段原值全部剥离丢弃，仅保留限量元信息。
- **AC-002.1**: `safe` 仅包含 allowlist 声明的字段；任何未声明字段的原始值在 `safe`、`unparsedMeta` 与结果 JSON 序列化中计数为 0。
- **AC-002.2**: `unparsedMeta` 条目仅允许六类字段：`key_path`、`value_type`、`byte_size`、`location`、`parse_error_code`、`adapter_version`；超过 `limits.maxDepth` 的嵌套字段与超过 `limits.maxBytes` 的超大字段被直接剥离并写入对应 `parse_error_code`。
- **AC-002.3**: 嵌套对象/数组内未知字段生成点分 `key_path`（如 `host_ext.experimental_blob`）；`unparsedMeta` 条目数受 `limits.maxEntries` 截断，截断时追加 `TRUNCATED` 记录且不保留任何片段文本。
- **AC-002.4**: 对包含提示词、凭据样式、本机绝对路径与未知宿主扩展字段的合成恶意输入，输出中这些原值子串出现次数为 0；重复调用结果深度相等（纯函数幂等），输入对象不被修改。

### REQ-003: 四类确定性诊断规则引擎
`web/src/core/diagnostics.mjs` 提供纯函数 `runDiagnostics({ spans, rules, thresholds })`，零外部模型依赖，输出稳定排序的结构化诊断条目。
- **AC-003.1**: 重复失败循环规则 `REPEAT_FAILURE_LOOP`：同一工具名在连续失败窗口中失败次数 `>= threshold` 时命中（等值边界命中，少 1 次不命中），`severity: 'danger'`、`evidenceKind: '观测事实'`、`ruleVersion` 为语义版本号。
- **AC-003.2**: 长耗时瓶颈规则 `SLOW_BOTTLENECK`：Span 耗时 `>= thresholdMs` 时命中（等值边界命中，少 1ms 不命中），`observed` 与 `threshold` 数值完整且可比较。
- **AC-003.3**: 返回体超限规则 `LARGE_PAYLOAD`：`payloadBytes >= thresholdBytes` 时命中；`payloadBytes` 缺失时不得误判为命中，并输出非空 `missingEvidenceReason`；命中条目 `evidenceKind: '观测事实'`。
- **AC-003.4**: 不完整 Trace 规则 `TRACE_INCOMPLETE`：分别报告父节点缺失（`parent_span_id` 指向不存在 Span）、迟到乱序（子 Span 开始时间早于父 Span）、循环引用（父子成环）三类情况，每条输出专属 `missingEvidenceReason` 且不伪造父节点。
- **AC-003.5**: 输出按稳定排序（严重级别权重 → 影响耗时/大小降序 → `ruleId` → `spanIds` 字典序）排列；每条包含 `ruleId/ruleVersion/severity/evidenceKind/spanIds/observed/threshold/missingEvidenceReason`；函数不修改入参。

### REQ-004: 调用树、并行泳道与断链缺口
`web/src/core/trace-tree.mjs` 提供纯函数 `buildTraceTree(spans)`，还原嵌套父子调用与并行子任务。
- **AC-004.1**: 返回 `{ roots, lanes, missingParents, cycles }`；合法父子关系构建为嵌套 `children` 树，顶层节点进入 `roots`，每个节点保留原始 `span` 数据。
- **AC-004.2**: 同一父节点下时间重叠的兄弟 Span 归入 `lanes` 并行泳道，每个泳道含 `laneId` 与按开始时间排序的 `spanIds`，并标记 `parallel: true`。
- **AC-004.3**: 父节点缺失时生成显式「断链缺口」占位节点（`kind: 'gap'`、`isGap: true`、`reason` 包含缺失的 `parentSpanId`），加入 `missingParents`，节点可被选中查看原因；不伪造父 Span。
- **AC-004.4**: 存在循环引用（自引用或 A→B→A）时记录到 `cycles` 并中断递归，函数在有限时间内返回且所有 Span 都有归属（不丢失、不无限循环）。

### REQ-005: 多维筛选、指标聚合、费用与评测样例统计
`web/src/core/metrics.mjs` 提供纯函数：`filterRuns`、`summarizeMetrics`、`computeCost`、`summarizeEvalSamples`。
- **AC-005.1**: `filterRuns(runs, filters)` 支持项目、宿主、状态、时间范围（`from/to`）、模型、费用区间（`minCost/maxCost`）与关键词组合筛选，返回新数组且不修改原数组与元素。
- **AC-005.2**: `summarizeMetrics(runs)` 对空数组返回 `total: 0`、`successRate: 0`、`avgDurationMs: 0` 等零值且结果中无 `NaN`/`Infinity`；对单条与极值（超大耗时/0 Token）输入同样无 `NaN`/`Infinity`。
- **AC-005.3**: `computeCost({ model, tokens }, pricingTable, currency)` 返回 `{ amount, currency, pricingVersion, source }`，支持 `CNY/USD` 换算并保留价目表版本与来源；模型缺价时返回 `null`（界面展示“未定价”），不以 0 替代。
- **AC-005.4**: `summarizeEvalSamples(samples)` 返回 `{ n, mean, median, stdDev, min, max, lower, upper }`，`lower = mean - stdDev`、`upper = mean + stdDev`；空样本返回 `n: 0`、`mean: null`、无 `NaN`；单样本 `stdDev: 0`。

### REQ-006: 数据源契约、静态适配器与 100% 合成脱敏数据
`web/src/sources/source-contract.mjs`、`web/src/sources/static-source.mjs` 与 `web/src/data.mjs` 组成数据访问层。
- **AC-006.1**: `source-contract.mjs` 定义 `DataSource` 契约（`kind/version/listProjects/listRuns/getTrace/listEvals`）与 `validateSource`，并预留 `createLocalHttpSource` 契约：仅允许 `127.0.0.1` 回环地址、明确超时毫秒数、统一错误信封 `{ ok: false, error: { code, message } }`、CORS 白名单 `http://127.0.0.1`；非回环地址立即抛出结构化错误。
- **AC-006.2**: `static-source.mjs` 导出 `createStaticSource(dataset)`，返回 `kind: 'static-demo'` 与语义化版本，所有数据方法返回 Promise 且结果可 `JSON.stringify` 序列化、与源数据隔离。
- **AC-006.3**: `web/src/data.mjs` 至少包含 3 个合成项目（代码研发助手 / 订单客服智能体 / SQL 数据分析智能体），每个项目含 `runs/evals/pricing/assets`，且全量数据覆盖全部 4 类诊断规则（含断链缺口样例与仅含元信息的 `unparsed_meta` 样例）。
- **AC-006.4**: 数据集合规扫描：零真实企业日志、零真实凭据/Token、零内网域名或真实用户路径；所有占位路径为 `synthetic://` 或 `/synthetic/` 前缀；`unparsed_meta` 仅含六类元信息字段。

### REQ-007: 工作台壳层、总览页与高审美视觉体验
`web/src/index.html`、`web/src/styles.css`、`web/src/app.mjs` 与 `web/src/ui/*` 实现 Light-first 温润瓷白 + 精致暗夜 Obsidian 双主题工作台。
- **AC-007.1**: 全局壳层包含项目切换器、`DEPLOY_MODE=local（仅 127.0.0.1 · 合成样例）` 运行模式标识、4 宿主心跳（Claude Code / Codex / Orca / Python OTLP，并明确标注 Demo 模拟态）、`默认零正文` 保护锁、`¥ / $` 币种切换、Light/Dark 双主题切换、`⌘K` 全局命令面板与「演示空态」切换开关。
- **AC-007.2**: 总览首屏采用非等权精炼指标条（主指标与辅助指标不同权重 + 精致 SVG sparkline，数字/耗时/Token/金额使用等宽字体与 `tabular-nums`）；首屏视觉第一主角为「高频问题归因 / 诊断收件箱」，动态展示诊断规则结果、严重级别、观测事实/启发推断徽章、规则 ID 与版本、影响次数与费用、以及「直达现场」「转为回归」「静音」动作；静音仅隐藏不删除证据，顶部展示「已静音 N 条」与一键恢复并持久化至 localStorage。
- **AC-007.3**: 最近运行列表支持状态、宿主、模型与关键词组合筛选；搜索输入时仅局部更新表格 tbody 与结果计数，不替换 `<main>`、不重建输入框，保持输入焦点、选区与滚动位置，中文输入法合成期间不触发重建。
- **AC-007.4**: 提供 3 类独立空态并可触发验证：「演示空态 / 首次上手」（无数据时提供一键加载脱敏合成样例与 SDK 接入向导入口）、「无待处理诊断」（全部静音或清零时展示已静音列表与一键恢复）、「筛选结果为空」（展示一键清空筛选按钮）。
- **AC-007.5**: 1440×900 / 1024×768 / 390×844 三视口横向溢出均为 0px；Light 与 Dark 双主题正文与关键标签对比度 ≥ 4.5:1；移动端核心交互触控热区 ≥ 44×44px 且评测断言卡片带「基线 / 候选」前缀；支持 `@media (prefers-reduced-motion: reduce)`；页面与生成 HTML 中无内联 `on*` 事件处理器、无内联 `<script>`、无内联 `<style>`。

### REQ-008: 轨迹调试器、回归验证中心与接入治理工作区
四个核心工作区（总览 / 轨迹调试 / 回归验证 / 接入与治理）构成完整工程师闭环。
- **AC-008.1**: 轨迹调试器渲染嵌套父子调用树、并行子任务泳道连线、断链缺口可选中节点（展示缺失父 Span 原因）与 `unparsed_meta` 降级节点标识（仅展示字段路径、类型、字节与位置，明确原值已丢弃）。
- **AC-008.2**: 轨迹列表支持完整键盘导航（`↑/↓` 切换 Span、`Enter` 聚焦详情、`:focus-visible` 清晰可见），并支持从诊断「直达现场」跳转后高亮定位证据 Span。
- **AC-008.3**: 右侧详情抽屉可在「步骤摘要（人话）」「基线对比（含样本数 n 与波动区间）」「协议元数据（OTLP 结构化字段）」三视图间一键切换。
- **AC-008.4**: 回归验证中心并排展示基线（Baseline）与候选（Candidate）、重复采样圆点点阵与 `mean / σ` 统计；断言证据可点击直达源 Span，无关联 Span 时明确提示“无关联 Span 证据”；点击运行弹出安全边界确认窗（零 DB 凭证受限容器、纯断网 vs 独立出口代理白名单、CPU/内存/超时配额），静态演示模式下运行结果明确展示 `simulated`（模拟演示态）及过程反馈，不伪造生产通过。
- **AC-008.5**: 接入与治理页提供 6 宿主接入向导（Claude Code / Codex / Orca / Python OTLP/HTTP / Go OTLP/HTTP / TypeScript OTLP/HTTP，标注首版 `:4318` OTLP/HTTP 与 Go/Python 非 `:4317` gRPC 限制），支持一键复制且 `.cmd-block` 样式不截断 `http://`；实时 Dry-Run 直接调用 `redactUnknown()` 对可编辑合成原始事件渲染脱敏对照；本机采集器面板明确标注 Demo 模拟状态并支持模拟暂停/恢复；只读资产清点展示 Skills / MCP Schema 体积与漂移。
- **AC-008.6**: 独立折叠的企业治理区：认证与部署模式严格只读（清晰区分 `DEPLOY_MODE=local` 与 `DEPLOY_MODE=enterprise`，无任何关闭/降级 OIDC 的控件）；存储保留策略与受控清理（无直接 DROP 分区按钮、不承诺零锁表，人工清理入口标注 Org Admin 权限、影响预览、二次确认勾选与短语输入、自动写入审计日志）；独立 Egress Proxy 出口白名单与企业自定义价目表（缺价模型显示“未定价”）。

### REQ-009: 本地预览服务安全加固
`scripts/preview-server.mjs` 作为本机与 CI 的静态预览服务。
- **AC-009.1**: 服务仅监听 `127.0.0.1`，支持 `--port <n>` 与 `PORT` 环境变量；非法端口返回清晰错误并退出非 0。
- **AC-009.2**: 使用 `path.resolve` + `path.relative` 严格限定根目录 `web/src`，阻断 `../` 路径穿越、sibling-prefix 目录、非法 URI 编码、NUL 字节、反斜杠与目录访问，分别返回 403 或 404，响应体不包含本机绝对路径。
- **AC-009.3**: 仅允许 `GET` 与 `HEAD`，其他方法返回 `405` 并带 `Allow: GET, HEAD`；所有响应设置正确 MIME 与安全响应头：严格 CSP（`default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`）、`X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`、`X-Frame-Options: DENY`。
- **AC-009.4**: 文件读取/流错误优雅处理且服务保持运行（不触发未捕获错误），404/500 文本响应不泄漏绝对路径；`HEAD` 返回与 GET 一致的状态与响应头且响应体为空。

### REQ-010: 自动化测试、构建安全扫描与 CI/SOP 门禁
- **AC-010.1**: `tests/*.test.mjs` 使用 Node 18+ 原生 `node:test` 与 `node:assert/strict`，覆盖 schema、redaction、diagnostics、trace-tree、metrics、source-contract、trace-ui、preview-server 的正常路径、恶意输入与边界条件；每条用例注释或标题绑定 `[AC-xxx.y]`，禁止 `.skip`/`.only`/空断言/弱化断言。
- **AC-010.2**: `package.json` 提供 `test`、`test:unit`、`test:e2e`、`build`、`build:check` 脚本；`tests/browser/e2e.mjs` 启动本地 `preview-server.mjs` 并驱动本机无头 Chrome 实测 1440×900 / 1024×768 / 390×844 三视口、Light/Dark 双主题、0 console error / 0 pageerror / 0 外链请求、搜索焦点与选区保持、静音与撤销、Dry-Run 实时脱敏、评测 `simulated` 流转、键盘导航与 0 横向溢出，输出结构化结果并以退出码反映成败。
- **AC-010.3**: `scripts/build.mjs` 以 `web/src/` 为唯一构建源输出 `dist/`，复制全部静态资源并生成 `dist/manifest.json`（列出每个文件的相对路径、字节数与 SHA-256 及构建版本）；内嵌产物安全扫描：零本机绝对路径、零凭据/Token、零原始提示词/源码泄露标记、零外链 CDN 引用，命中即构建失败退出非 0。
- **AC-010.4**: `.sop/config.json` 的 `L1`、`L2`、`L3` 全部填入真实可执行命令（非空数组）；新增工作流模板 `docs/workflows/ci.yml`（运行门禁、单测、构建检查）与 `docs/workflows/deploy-pages.yml`（基于 `dist/` + `manifest.json` 校验后发布 GitHub Pages），仓库内不保留 `.github/workflows/` 目录，拥有 `workflow` 权限的仓库/Fork 复制到 `.github/workflows/` 即可启用；`solo-sop gate --stage S1|S2|S3`、`solo-sop verify`、`solo-sop diff-audit` 全部退出码 0。

## Out of Scope（本轮非目标）
- 本轮不落地真实 PostgreSQL / 真实数据库持久化、真实 OIDC 登录、真实受限容器执行器、真实 Egress Proxy 服务端与真实本机采集器后台服务进程；前端仅以 Demo 模拟态与只读治理视图表达。
- 本轮不接入任何真实企业日志、源码、内网域名、手机号、账号密钥或生产环境数据；`web/src/data.mjs` 与 Dry-Run 样例全部为合成脱敏内容。
- 本轮不引入任何第三方前端框架（React/Vue/Svelte）、构建打包器或运行时依赖，保持零第三方依赖原生 ESM。
- 本轮不实现 OTLP/gRPC（`:4317`）传输、不实现 MCP 中间人抓包、不实现自动改代码或自动部署。
- 本轮不修改 `main` 分支、不合并 PR、不推送 `gh-pages`；仅在隔离 Worktree 分支 `feat/t2-guanwei-upgrade` 完成开发与自测，等待测试质检独立盲审后再统一合并与发布。
