# 观微（Guanwei）Phase 1 — 新版前端融合 main 基线（T2）

- **项目**：观微（Guanwei）— 开源企业自托管 Agent 调试、监测与评测工作台（个人开源项目 `youhuayiyouguo/guanwei`）
- **迭代主题**：将老板新版前端 `workbench-ui-v2`（`b4ec7fa`）无损移植到 `main`（`7c205bc`）T2 工程基线之上，保留全部工程资产，修复 favicon 404，保证严格 CSP 兼容，并更新单测与 CDP E2E 后按 SoloSOP T2 门禁提交 PR。
- **Linear 工单**：YOU-4（https://linear.app/youhuayiyouguo/issue/YOU-4/观微新版前端workbench-ui-v2融合-main-基线与加固测试补齐）
- **基线与来源**：基准 `origin/main`（`7c205bc`），移植来源 `origin/feat/workbench-ui-v2`（`b4ec7fa`）
- **交付形态**：零第三方依赖原生 ESM 前端 + 加固版本地预览服务 + 静态构建 `dist/` + `node:test` 单测 + 零依赖 CDP E2E

## Requirements & Verifiable Acceptance Criteria

### REQ-001: 保留主干 T2 工程资产并无损移植新版前端

基于 `main` 的模块化架构承接老板新版前端，不丢失任何工程资产，保证核心引擎与数据源契约持续可测。

- **AC-001.1**: 完整保留 `main` 上 `web/src/core/`（schema / redaction / diagnostics / trace-tree / metrics）、`web/src/sources/`（source-contract / static-source）、`scripts/build.mjs`、加固版 `scripts/preview-server.mjs`、`docs/`（`architecture-v1.2.md`、`architecture-v1.5.md`、`stage0-host-otel-matrix.md`、`workflows/ci.yml`、`workflows/deploy-pages.yml`），旧版 `web/src/ui/` 模块随新版单体前端移除且不再进入构建清单。
- **AC-001.2**: 移植 `b4ec7fa` 新版四文件前端（`web/src/app.mjs`、`data.mjs`、`index.html`、`styles.css`），保留追踪 / 评测 / 脱敏三视图、点击轨迹行进详情、light/dark 主题、项目切换、Live Tail、执行树 / 瀑布流回放、Dry-Run 脱敏沙盒、375 / 768 / 1440 响应式布局与老板新版视觉风格；`app.mjs` 仅引用 `./data.mjs`，零第三方依赖、零外链。
- **AC-001.3**: `web/src/core/` 与 `web/src/sources/` 现有纯函数契约与既有测试保持完整通过；`static-source.mjs` 继续通过 `data.mjs` 兼容层获得 `DATASET`、`PRICING_TABLE`、`DATASET_VERSION`，为下一步 M1 留好底座。

### REQ-002: 严格 CSP 兼容、安全加固、图标 404 修复与静态构建

新版前端必须运行在加固版预览服务的严格 CSP（`style-src 'self'`、`script-src 'self'`）之下，并修复图标请求 404。

- **AC-002.1**: 加固版 `preview-server.mjs` 生效（仅监听 `127.0.0.1`、路径穿越返回 403、响应携带严格 CSP 与安全头、`POST /` 返回 405）；新版前端标记与脚本零内联 `style` 属性、零内联事件、零内联脚本，动态几何量经 CSSOM（`style.setProperty`）写入，在严格 CSP 下 0 违规、0 外链、0 报错。
- **AC-002.2**: 修复 `/favicon.ico` 404：`index.html` 显式声明 `<link rel="icon" href="./favicon.svg" type="image/svg+xml" />`，`web/src/favicon.svg` 随构建产出；各视图 0 console error、0 pageerror、0 个 HTTP 404 响应。
- **AC-002.3**: `scripts/build.mjs` 输出 `dist/` 与含全部资源 SHA-256 的 `manifest.json`（覆盖 `index.html`、`styles.css`、`app.mjs`、`data.mjs`、`favicon.svg`、`core/`、`sources/`、`data-legacy.mjs`），构建版本升级为 `0.3.0`，安全扫描 0 命中且 manifest 校验通过。

### REQ-003: 单测与零依赖 CDP E2E 全量更新覆盖新版交互

以真实断言覆盖新版工作台逻辑与多视口运行时行为，禁止跳过、弱化断言或空断言。

- **AC-003.1**: 新增 `tests/workbench-ui.test.mjs` 覆盖 `app.mjs` 导出的纯函数（`filterRuns`、`pickDefaultSpan`、`fmtMs`、`fmtTokens`、`escapeHtml`、`computeEvalDeltas`、`buildTraceRawMeta`、`redactPayloadObject`）与静态契约（无内联样式、CSP 兼容钩子、数据集合规）；更新 `tests/build.test.mjs`、`tests/preview-server.test.mjs` 覆盖新资源清单、favicon.svg 与 `0.3.0` 版本；`node --test tests/*.test.mjs` 全部通过且总数不少于 45 条。
- **AC-003.2**: 重写 `tests/browser/e2e.mjs`（Node 22+ 无头 Chrome）：覆盖三视图切换、轨迹筛选与行点击详情、抽屉键盘导航、执行树 / 瀑布流回放、三检视器、评测矩阵运行与跳转、脱敏沙盒实时预览与错误处理、Live Tail 注入、light/dark 主题、项目切换、375×812 / 390×844 / 768×1024 / 1440×900 视口 0 横向溢出与触控目标、严格 CSP 0 违规、全流程 0 console error / 0 pageerror / 0 外链请求 / 0 HTTP 404。

### REQ-004: SoloSOP T2 门禁与可追溯提测交付

- **AC-004.1**: 分支落盘 `.sop/current/profile.json`、`01-req.md`、`02-arch.md`、`03-design.md`，`profile.json` 指纹与 `01-req.md` 一致；`solo-sop gate --stage S1..S5`、`solo-sop verify --strict`、`solo-sop diff-audit` 通过，验证报告与当前 HEAD/工作树指纹一致（L4 独立 UAT 签核由测试质检盲审后落盘）。
- **AC-004.2**: 在独立 worktree 的特性分支 `feat/merge-workbench-ui-v2` 完成开发，不改动 `main` 与 `feat/workbench-ui-v2` 历史；推送分支并创建指向 `main` 的 PR，描述附 Linear YOU-4 工单号与逐条 AC 验收对照；不合并 PR、不推送 `gh-pages`。

## Out of Scope（本轮非目标）

- 本轮不做 M1 的本地 Relay、SQLite 存储、真实 OTLP/HTTP 采集、真实 Claude Code / Codex 宿主适配（留待 Phase 2）。
- 本轮不合并 PR、不推送 `gh-pages`、不改动 `main` 与 `feat/workbench-ui-v2` 原分支历史。
- 本轮不引入任何第三方前端框架、打包器或运行时依赖，保持零第三方依赖原生 ESM。
- 本轮不擅自改版老板新版视觉风格：仅做严格 CSP 兼容所需的标记层调整（内联样式改为类名与 CSSOM 动态几何）以及 favicon 声明，不改布局、配色与信息架构。
- 本轮不接入任何真实企业日志、源码、内网域名或凭据；所有数据均为 100% 合成脱敏样例。
