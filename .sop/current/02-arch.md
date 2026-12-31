# 观微（Guanwei）新版前端融合 main 基线 — 架构与契约设计（S2）

- **基线**：`origin/main`（`7c205bc`，T2 满配工程基线）
- **移植来源**：`origin/feat/workbench-ui-v2`（`b4ec7fa`，老板新版前端）
- **工作分支**：`feat/merge-workbench-ui-v2`（独立 worktree `.worktrees/merge-workbench-ui-v2`）
- **关联需求**：`.sop/current/01-req.md`（REQ-001 ~ REQ-004）

## Architecture Decisions

### ADR-001: 以 main 模块化基线为唯一主干承载新版单体前端，并以 data-legacy 兼容层保持 static-demo 契约 [REQ-001]

- **Context**：`b4ec7fa` 直接基于初始原型 `2981077` 开发，与 `main` 谱系分叉；其 `web/src/app.mjs` 为单体交互控制器（约 1340 行），`data.mjs` 提供 `PROJECTS / ASSET_INVENTORY / SDK_SNIPPETS / REDACTION_PRESETS`，而 `main` 的 `sources/static-source.mjs` 与既有单测依赖 `DATASET / PRICING_TABLE / DATASET_VERSION`。
- **Decision**：
  1. 以 `main` 为基线，仅移植 `web/src/{app.mjs,data.mjs,index.html,styles.css}` 四个文件，保留 `core/`、`sources/`、`scripts/build.mjs`、加固版 `scripts/preview-server.mjs`、`docs/` 全部资产；
  2. 旧版 `web/src/ui/*` 与对应 `tests/trace-ui.test.mjs` 随新版单体前端移除，构建清单只包含实际被 `index.html` 与 `app.mjs` 使用的资源；
  3. 将 `main` 原 `web/src/data.mjs` 冻结为 `web/src/data-legacy.mjs`，新版 `data.mjs` 末尾以 `export { DATASET, PRICING_TABLE, DATASET_VERSION, SDK_GUIDES } from './data-legacy.mjs'` 兼容导出，`static-source.mjs` 与既有核心测试零修改继续通过；
  4. `app.mjs` 保持唯一依赖 `./data.mjs`，并导出纯函数（`filterRuns / pickDefaultSpan / fmtMs / fmtTokens / escapeHtml / computeEvalDeltas / buildTraceRawMeta / redactPayloadObject`），DOM 引导逻辑收敛至 `initApp()` 并仅在浏览器环境执行，使 Node 单测可直接导入。
- **Consequences**：`main` 的全部 T2 资产与测试原样保留；构建产物新增 `data-legacy.mjs`（合成脱敏，无敏感内容）；后续 M1 可将 `PROJECTS` 适配到新的 DataSource 实现而不破坏兼容层。

### ADR-002: 严格 CSP 下的样式分层：静态样式类名 + CSSOM 动态几何 + favicon.svg 显式声明 [REQ-002]

- **Context**：加固版 `preview-server.mjs` 下发 `content-security-policy: default-src 'self'; script-src 'self'; style-src 'self'; ...`，不包含 `'unsafe-inline'`；`b4ec7fa` 的 `app.mjs` 在 `innerHTML` 模板中包含 15 处内联 `style="..."` 属性，会被浏览器 CSP 拦截并产生控制台违规；同时 `index.html` 未声明图标，导致浏览器请求 `/favicon.ico` 返回 404。
- **Decision**：
  1. 静态内联样式全部下沉为 `styles.css` 末尾的 CSP 兼容样式钩子类（`.s-val-protocol`、`.kv-grid-spaced`、`.info-card-note`、`.insp-sandbox-btn`、`.protocol-inline`、`.m-main-sm`、`.eval-case-title`、`.eval-case-delta`、`.eval-insp-head`、`.mono-sm`、`.kv-v-sm`、`.code-sm`），样式声明与原内联值逐项等价；
  2. 动态几何量（执行树缩进、瀑布流条形 `left/width`、评测进度条宽度）在模板中改为 `data-indent` / `data-wf-left` / `data-wf-width` / `data-eval-width`，挂载后由 `applyDynamicGeometry(root)` 经 CSSOM `style.setProperty('--indent' | '--wf-left' | '--wf-width' | '--eval-width', ...)` 写入，样式表通过 `var(--...)` 消费；CSSOM 写入不受 `style-src` 拦截；
  3. `index.html` 头部新增 `<link rel="icon" href="./favicon.svg" type="image/svg+xml" />`，复用主干 `web/src/favicon.svg`，不再发起 `/favicon.ico` 请求；
  4. 不修改 CSP 响应头、不放宽 `preview-server.mjs` 安全策略、不引入 `'unsafe-inline'`。
- **Consequences**：新版视觉与交互不变，严格 CSP 下 0 违规；`app.mjs` / `index.html` 不含任何内联 `style` 属性与内联事件，由单测静态扫描与 E2E `securitypolicyviolation` 监听双重守护。

### ADR-003: 测试分层：纯函数单测 + 静态契约扫描 + 零依赖 CDP 多视口 E2E [REQ-003]

- **Context**：新版前端为单体控制器，需在不引入测试框架与 DOM 模拟库的前提下建立可追溯的真实测试。
- **Decision**：
  1. `tests/workbench-ui.test.mjs` 直接导入 `app.mjs` 纯函数与 `data.mjs` 数据集，断言筛选、默认证据步骤、格式化与转义、评测差值、元数据投影、Dry-Run 脱敏零泄漏、CSP 静态契约、数据集合规、SoloSOP 工件与交付契约；
  2. `tests/build.test.mjs` 更新资源清单断言（含 `favicon.svg`、禁止 `ui/` 残留、构建版本 `0.3.0`）；`tests/preview-server.test.mjs` 新增针对真实 `web/src` 的加固验证（严格 CSP、`POST 405`、穿越 `403`、`/favicon.svg 200`）；
  3. `tests/browser/cdp.mjs` 的 `goto/reload` 就绪条件改为新版工作台壳层，并新增 `Network.responseReceived` 响应状态采集；`tests/browser/e2e.mjs` 重写为覆盖三视图、主题、项目切换、筛选、抽屉键盘导航、执行树/瀑布流回放、检视器、评测运行、脱敏沙盒、Live Tail 及 375/390/768/1440 视口的端到端断言，启动时注入 `securitypolicyviolation` 监听并断言 0 违规、0 404。
- **Consequences**：每个 AC 在测试文件中有 `[AC-xxx.y]` 标签与真实断言，可被 `solo-sop trace` 与 `diff-audit` 校验。

### ADR-004: SoloSOP T2 门禁与分支隔离交付 [REQ-004]

- **Context**：本轮为 T2 迭代，需保留可追溯的需求、架构、设计、验证与审计证据。
- **Decision**：在独立 worktree 分支开发，按 TASK 切分提交并在提交信息中携带 `TASK-xxx` / `REQ-xxx`；`.sop/current/` 落盘 `profile.json`、`01-req.md`、`02-arch.md`、`03-design.md`、`05-verify-report.json`；`03-design.md` 的 `Files:` 列表作为 Scope Guard 白名单覆盖全部变更文件；L4 独立 UAT 签核留待测试质检盲审后写入 `05-uat-signoff.md`。
- **Consequences**：分支提交历史与 PR 描述可逐条回溯到 AC；不污染 `main` 与 `feat/workbench-ui-v2` 原分支。

## Domain Architecture

### schema_definition

- 事件与协议元数据白名单契约由 `web/src/core/schema.mjs` 与 `web/src/core/redaction.mjs` 定义，保持原样；新版工作台 `buildTraceRawMeta(run, span)` 仅投影 `trace_id / span_id / parent_span_id / host / protocol / kind / name / start_offset_ms / duration_ms / status / error_code / model / tokens_in / tokens_out / output_bytes / content_policy / unparsed_meta` 共 17 个元数据字段，`content_policy` 固定为 `metadata-only`。
- `web/src/data.mjs` 新版数据集（`PROJECTS / ASSET_INVENTORY / SDK_SNIPPETS / REDACTION_PRESETS`）与 `web/src/data-legacy.mjs` 兼容数据集（`DATASET / PRICING_TABLE / DATASET_VERSION / SDK_GUIDES`）结构各自稳定，同一模块内并存且无字段名冲突；`scripts/build.mjs` 以 `web/src` 为唯一构建源递归复制并生成 SHA-256 manifest。

### migration_and_rollback_plan

- **数据迁移**：无数据库与持久化数据迁移；`data-legacy.mjs` 由 `main:web/src/data.mjs` 原样复制，保证 `static-source.mjs` 与 `source-contract.test.mjs` 零改动兼容。
- **资源迁移**：`web/src/ui/*` 与 `tests/trace-ui.test.mjs` 删除；新增 `web/src/data-legacy.mjs`、`tests/workbench-ui.test.mjs`；`.sop/current/` 的 S1–S3 工件按新迭代重写。
- **回滚路径**：特性分支为单一提交链，任一步骤异常可按提交粒度 `git revert`；整体回滚基准为 `main` `7c205bc`，或直接关闭 PR 并删除分支 `feat/merge-workbench-ui-v2`，不影响 `main` 与 `feat/workbench-ui-v2`。

### api_contract_and_error_handling

- `preview-server.mjs` 契约保持：仅 `GET/HEAD`，其余方法返回 `405` 并带 `Allow: GET, HEAD` 与安全头；非法路径 `400`、穿越 `403`、不存在 `404`，错误响应不回显本机绝对路径；`/favicon.svg` 以 `image/svg+xml` 返回并携带 `nosniff`。
- `src/sources/source-contract.mjs` 的 `DataSource` 契约、`local-http` 回环/超时/错误信封规则不变；`app.mjs` 内部事件绑定对缺失节点保持幂等，`updateRedactionSandbox()` 对非法 JSON 捕获后输出 `JSON 语法错误` 徽标并回退提示文本，`navigator.clipboard` 不可用时回退为 toast 提示。
- `build.mjs --check` 对 manifest 缺失、SHA-256 不一致、字节数不一致、未入清单文件与缺少必需产物均以非 0 退出并输出结构化 JSON 摘要。

### timeout_and_fallback_strategy

- 预览服务沿用 `clientError` 400 处理与流错误降级（响应头已发送时销毁连接，未发送时返回 500），服务进程不因单请求异常退出。
- `app.mjs` 瀑布流回放使用 `requestAnimationFrame`，`stopReplay()` 在切换视图、切换项目、收起抽屉与拖拽进度时取消动画帧并复位进度；`evalRunning` 防止重复启动受限容器回归演示；脱敏沙盒输入解析失败时回退为错误徽标而非抛错中断页面。
- 测试与门禁全部本地离线执行，不依赖任何外部网络服务；本机 Chrome 不可用时 E2E 以明确错误信息失败退出。

### pii_redaction_and_encryption

- 新版工作台数据全部为 100% 合成脱敏样例，无真实日志、源码、凭据、内网域名或本机路径；`REDACTION_PRESETS` 中的提示词/源码/未知字段值仅用于演示本机拦截，不进入任何网络请求。
- `redactPayloadObject(obj)` 仅保留白名单元数据键（`span_id / trace_id / host / model / tool_name / duration_ms / tokens_in / tokens_out / status / error_code`）并附加 `content_policy: 'metadata-only'`；敏感正文键（`prompt / source_code / tool_output / gen_ai.prompt / gen_ai.completion / system_instructions / completion`）仅记录键名与字节数；未知字段降级为 `unparsed_meta`（仅 `key_path / value_type / byte_size`）。
- 构建产物安全扫描（`SECURITY_SCAN_RULES`）与差分审计（`solo-sop diff-audit`）对绝对路径、凭据样式、原始提示词泄露标记、外链 CDN、内联跳过标记进行拦截；仓库禁用真实密钥与患者/企业数据。

## Rollback Strategy（回滚策略）

- 代码层：分支 `feat/merge-workbench-ui-v2` 按 TASK 提交，可按 commit 逐个 `git revert`；如需整体回退，直接放弃该分支并以 `main` `7c205bc` 为准，原工作树 `feat/workbench-ui-v2`（`b4ec7fa`）与远端 `gh-pages`（`8007374`）不受影响。
- 数据层：无持久化数据变更；`data-legacy.mjs` 可随时删除并恢复 `static-source.mjs` 指向原 `data.mjs`，无迁移不可逆风险。
- 发布层：本轮不合并 PR、不发布 `gh-pages`；线上版本切换由后续 PR 合并与 Pages 发布流程单独控制，可回退到上一部署提交 `8007374` 或 `1c6c436`。
