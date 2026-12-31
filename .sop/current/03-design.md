# 观微（Guanwei）新版前端融合 main 基线 — 详细设计与 V-Model 测试矩阵（S3）

- **关联需求**：`.sop/current/01-req.md`（REQ-001 ~ REQ-004，AC-001.1 ~ AC-004.2）
- **关联架构**：`.sop/current/02-arch.md`（ADR-001 ~ ADR-004）
- **工作分支**：`feat/merge-workbench-ui-v2`（工作区 `.worktrees/merge-workbench-ui-v2`）

## Task Slices

- **TASK-001** [REQ-001] [ADR-001]: 移植新版前端四文件（`app.mjs`、`data.mjs`、`index.html`、`styles.css`），移除旧版 `web/src/ui/` 与 `tests/trace-ui.test.mjs`，新增 `web/src/data-legacy.mjs` 并在 `data.mjs` 末尾兼容导出 `DATASET / PRICING_TABLE / DATASET_VERSION / SDK_GUIDES`，`app.mjs` 导出纯函数并将 DOM 引导收敛至 `initApp()`。
  - Files: `web/src/app.mjs`, `web/src/data.mjs`, `web/src/data-legacy.mjs`, `web/src/index.html`, `web/src/styles.css`, `web/src/ui/`, `tests/trace-ui.test.mjs`
- **TASK-002** [REQ-002] [ADR-002]: 严格 CSP 兼容改造：15 处内联样式下沉为 `styles.css` 样式钩子类，动态几何量改为 `data-*` + CSSOM `style.setProperty` 写入；`index.html` 新增 `<link rel="icon" href="./favicon.svg">` 修复 404；`scripts/build.mjs` 与 `package.json` 构建版本升级至 `0.3.0`。
  - Files: `web/src/app.mjs`, `web/src/styles.css`, `web/src/index.html`, `scripts/build.mjs`, `package.json`
- **TASK-003** [REQ-003] [ADR-003]: 新增 `tests/workbench-ui.test.mjs` 覆盖纯函数与静态契约；更新 `tests/build.test.mjs`、`tests/preview-server.test.mjs`；更新 `tests/browser/cdp.mjs`（就绪选择器与响应状态采集）并重写 `tests/browser/e2e.mjs` 覆盖三视图、多视口、双主题、严格 CSP 0 违规与 0 404。
  - Files: `tests/workbench-ui.test.mjs`, `tests/build.test.mjs`, `tests/preview-server.test.mjs`, `tests/browser/cdp.mjs`, `tests/browser/e2e.mjs`
- **TASK-004** [REQ-004] [ADR-004]: 落盘 `.sop/current/` 工件、更新 `README.md` 与工作流说明、执行 `solo-sop profile / gate / verify / diff-audit` 全量门禁，推送特性分支并创建指向 `main` 的 PR（附 Linear YOU-4 与 AC 对照）。
  - Files: `.sop/current/`, `README.md`, `web/src/favicon.svg`

## V-Model AC ↔ Verification Matrix

| AC ID | Verification Layer | Target Test File / Command | Mandatory Check |
| :--- | :--- | :--- | :--- |
| AC-001.1 | L2 | `tests/workbench-ui.test.mjs`（资产保留与旧 ui/ 移除） | L2:existing_data_compatibility_tests |
| AC-001.2 | L2 + L3 | `tests/workbench-ui.test.mjs`（纯函数/静态契约）+ `tests/browser/e2e.mjs`（三视图与交互） | L3:e2e_critical_user_flow |
| AC-001.3 | L2 | `node --test tests/schema.test.mjs tests/redaction.test.mjs tests/diagnostics.test.mjs tests/trace-tree.test.mjs tests/metrics.test.mjs tests/source-contract.test.mjs` | L2:existing_data_compatibility_tests |
| AC-002.1 | L1 + L2 + L3 | `tests/preview-server.test.mjs`（加固服务+CSP/405）+ `tests/workbench-ui.test.mjs`（零内联样式/CSSOM 钩子）+ `tests/browser/e2e.mjs`（securitypolicyviolation 0 违规） | L3:e2e_critical_user_flow |
| AC-002.2 | L2 + L3 | `tests/workbench-ui.test.mjs`（favicon 契约）+ `tests/browser/e2e.mjs`（0 console error / 0 pageerror / 0 404） | L3:zero_console_and_page_errors |
| AC-002.3 | L1 + L2 | `node scripts/build.mjs --check` + `tests/build.test.mjs`（manifest 覆盖新版资产、0.3.0、安全扫描 0 命中） | L1:static_lint_build |
| AC-003.1 | L2 | `node --test tests/*.test.mjs`（含 `tests/workbench-ui.test.mjs`、`tests/build.test.mjs` 测试体系自检） | L2:unit_tests |
| AC-003.2 | L3 | `node tests/browser/e2e.mjs`（多视口 × 双主题全链路、CSP 0 违规、0 外链、0 404） | L3:zero_console_and_page_errors |
| AC-004.1 | L2 + Gate | `tests/workbench-ui.test.mjs`（SoloSOP 工件与指纹）+ `solo-sop gate --stage S1..S5` + `solo-sop verify --strict` + `solo-sop diff-audit` | S5:anti_cheat_diff_audit |
| AC-004.2 | L2 + Gate | `tests/build.test.mjs` + `tests/workbench-ui.test.mjs`（npm 脚本/README 契约）+ PR 描述 AC 对照 | L1:static_lint_build |

## Scope Guard — Allowed Files

- Files: `web/src/app.mjs`, `web/src/data.mjs`, `web/src/data-legacy.mjs`, `web/src/index.html`, `web/src/styles.css`, `web/src/ui/`, `web/src/favicon.svg`
- Files: `scripts/build.mjs`, `package.json`, `README.md`
- Files: `tests/workbench-ui.test.mjs`, `tests/build.test.mjs`, `tests/preview-server.test.mjs`, `tests/trace-ui.test.mjs`, `tests/browser/cdp.mjs`, `tests/browser/e2e.mjs`
- Files: `.sop/current/`, `.sop/config.json`

## Implementation Notes

- **CSP 等价映射**：`s-val` 协议字号 `11.5px/500` → `.s-val-protocol`；`kv-grid margin-top:10px` → `.kv-grid-spaced`；隐私卡片说明段落 `margin-top:10px` → `.info-card-note`；沙盒跳转按钮 `margin-top:6px` → `.insp-sandbox-btn`；协议检视器 `font-size:11px;color:var(--ink-muted)` → `.protocol-inline`；评测安全边界主值 `font-size:14px` → `.m-main-sm`；用例标题 `font-weight:500` → `.eval-case-title`；用例说明 `font-size:11px;color:var(--ink-muted);margin-top:2px` → `.eval-case-delta`；评测检视器头部弹性布局 → `.eval-insp-head`；UID 标注 `font-size:11px` → `.mono-sm`；网络策略值 `font-size:12px` → `.kv-v-sm`；资产表代码 `font-size:11.5px` → `.code-sm`。
- **动态几何**：`.span-node { margin-left: var(--indent, 0px) }`、`.wf-bar { left: var(--wf-left, 0%); width: var(--wf-width, 0%) }`、`.eval-progress-fill { width: var(--eval-width, 0%) }`，由 `applyDynamicGeometry(root)` 在 `renderSpanList()` 与 `renderEvalsView()` 挂载后通过 CSSOM 写入。
- **测试策略**：所有新增或重写的测试用例标题均带 `[AC-xxx.y]` 标签且包含真实断言；不修改 `core/`、`sources/` 既有测试文件；E2E 通过 CDP `Page.addScriptToEvaluateOnNewDocument` 注入 `securitypolicyviolation` 采集器，并记录 `Network.responseReceived` 状态码断言无 4xx/5xx。
