# S3: 观微（Guanwei）T2 升级 — 详细设计、任务切片与 V-Model 验收矩阵

## Design Contract（视觉与交互契约）

- **User + job**：企业 Agent 开发工程师在 1 个屏幕内完成「今天有什么问题 → 证据在哪 → 改完有没有变好 → 怎么接入与合规」的闭环；项目负责人可一眼判断趋势与风险，管理员只在折叠治理区查看只读策略。
- **First-read object**：总览首屏第一眼落在「诊断收件箱」的实时异常归因（严重级别色条 + 事实/推断徽章 + 关联运行与证据 Span），其次才是非等权指标条中的健康趋势主指标。
- **Primary action**：`直达现场`（跳到轨迹调试器并高亮证据 Span）；辅助动作 `转为回归` 与 `静音`。
- **Density**：桌面端紧凑精密（13px 正文、12px 元信息、8px 栅格），1024px 收敛为单列主次流，390px 堆叠为触控友好的卡片流（热区 ≥ 44px）。
- **Hierarchy**：品牌与运行模式 → 顶部上下文与保护锁 → 主指标趋势（不等权 2:1:1）→ 诊断收件箱（主角）→ 最近运行列表 → 次级视图入口（轨迹 / 回归 / 接入治理）。
- **Responsive / mobile priority**：固定侧栏在 ≤ 960px 变为抽屉；诊断卡动作按钮在移动端全宽排布；评测断言卡片在移动端以「基线 / 候选」前缀显式区分；最近运行表格在移动端转为卡片行。
- **Forbidden defaults**：均等 4 宫格 KPI 卡片墙、暗黑运维大屏、荧光赛博风、廉价玻璃拟态/彩虹渐变、付费墙、单一综合健康分、把桌面表格硬挤成不可读窄表。
- **Finish evidence**：`1440×900 / 1024×768 / 390×844` × `Light/Dark` 共 6 组真实截图、0 横向溢出、0 console error、对比度 ≥ 4.5:1、焦点/键盘/空态/静音/模拟运行全链路 E2E 断言。

## Task Slices

- **TASK-001** [REQ-001] [ADR-001]: 实现白名单事件归一化 `parseEvent`，覆盖输入守卫、ID/时间/耗时校验与枚举默认值。
  - Files: `web/src/core/schema.mjs`, `tests/schema.test.mjs`
- **TASK-002** [REQ-002] [ADR-001]: 实现 `redactUnknown` 未知字段元信息脱敏与 Dry-Run 共用纯函数，原值零出现、深度/大小/条数限值。
  - Files: `web/src/core/redaction.mjs`, `tests/redaction.test.mjs`
- **TASK-003** [REQ-003] [ADR-002]: 实现四类确定性诊断规则 `runDiagnostics`，阈值上下边界、缺值处理、断链分类与稳定排序。
  - Files: `web/src/core/diagnostics.mjs`, `tests/diagnostics.test.mjs`
- **TASK-004** [REQ-004] [ADR-002]: 实现 `buildTraceTree` 嵌套调用树、并行泳道、断链缺口节点与循环检测。
  - Files: `web/src/core/trace-tree.mjs`, `tests/trace-tree.test.mjs`
- **TASK-005** [REQ-005] [ADR-003]: 实现 `filterRuns`、`summarizeMetrics`、`computeCost`、`summarizeEvalSamples` 纯函数与无 `NaN` 边界。
  - Files: `web/src/core/metrics.mjs`, `tests/metrics.test.mjs`
- **TASK-006** [REQ-006] [ADR-003] [ADR-004]: 定义 DataSource 契约与静态适配器，构建 3 个合成项目的 100% 脱敏数据集（覆盖 4 类诊断与 unparsed_meta 样例）。
  - Files: `web/src/sources/source-contract.mjs`, `web/src/sources/static-source.mjs`, `web/src/data.mjs`, `tests/source-contract.test.mjs`
- **TASK-007** [REQ-007] [ADR-005]: 重写工作台壳层、设计令牌与双主题、非等权指标条、诊断收件箱、静音持久化、最近运行局部搜索、三类空态与响应式布局。
  - Files: `web/src/index.html`, `web/src/styles.css`, `web/src/app.mjs`, `web/src/ui/dom.mjs`, `web/src/ui/icons.mjs`, `web/src/ui/overview.mjs`, `web/src/ui/render.mjs`, `tests/trace-ui.test.mjs`
- **TASK-008** [REQ-008] [ADR-005]: 实现轨迹调试器（树/泳道/断链/unparsed_meta/键盘导航/三视图抽屉）、回归验证中心（基线 vs 候选/采样点阵/simulated/安全边界确认窗）、接入与治理（6 宿主向导、实时 Dry-Run、采集器 Demo 状态、只读资产、折叠治理区）。
  - Files: `web/src/ui/traces.mjs`, `web/src/ui/evals.mjs`, `web/src/ui/connect.mjs`, `tests/trace-ui.test.mjs`
- **TASK-009** [REQ-009] [ADR-006]: 加固本地预览服务：仅 127.0.0.1、端口参数、路径穿越/sibling-prefix/非法编码/NUL/反斜杠/目录阻断、方法白名单、严格 CSP 与安全响应头、错误不泄漏路径。
  - Files: `scripts/preview-server.mjs`, `tests/preview-server.test.mjs`
- **TASK-010** [REQ-010] [ADR-007]: 实现构建脚本 `build.mjs`（dist + manifest SHA-256 + 安全扫描）、单元测试与无头 Chrome E2E（三视口/双主题/交互全链路）、补齐 package.json 脚本。
  - Files: `scripts/build.mjs`, `tests/build.test.mjs`, `tests/browser/e2e.mjs`, `package.json`
- **TASK-011** [REQ-010] [ADR-007]: 新增 CI 与 Pages 发布工作流模板（归档至 `docs/workflows/`），补齐 `.sop/config.json` 的 L1/L2/L3 真实命令并更新 README 使用说明。
  - Files: `docs/workflows/ci.yml`, `docs/workflows/deploy-pages.yml`, `.sop/config.json`, `README.md`
- **TASK-012** [REQ-001] [REQ-002] [REQ-003] [REQ-004] [REQ-005] [REQ-007] [REQ-008]: 全量回归与视觉自检（三视口 × 双主题截图审阅、`solo-sop verify`、`solo-sop diff-audit`）。
  - Files: `web/src/*`, `scripts/*`, `tests/*`, `docs/workflows/*`, `package.json`, `.sop/config.json`, `README.md`

## Scope Guard 允许改动范围汇总
- Files: `web/src/*`, `scripts/*`, `tests/*`, `docs/workflows/*`, `package.json`, `.sop/config.json`, `README.md`

## V-Model AC ↔ Verification Matrix

| AC ID | Layer | Target Test File / Command | Notes |
| :--- | :--- | :--- | :--- |
| AC-001.1 | L2 | `tests/schema.test.mjs` | 合法事件白名单归一化，未知字段不出现 |
| AC-001.2 | L2 | `tests/schema.test.mjs` | null/数组/字符串/数字返回 INVALID_INPUT |
| AC-001.3 | L2 | `tests/schema.test.mjs` | 非法 ID、时间、负耗时字段级错误 |
| AC-001.4 | L2 | `tests/schema.test.mjs` | kind/status 枚举与 tokens 非负整数默认值 |
| AC-002.1 | L2 | `tests/redaction.test.mjs` | allowlist 裁剪，未知字段原值 0 出现 |
| AC-002.2 | L2 | `tests/redaction.test.mjs` | 六字段元信息，深度/大小超限剥离 |
| AC-002.3 | L2 | `tests/redaction.test.mjs` | 点分 key_path 与 maxEntries 截断 |
| AC-002.4 | L2 | `tests/redaction.test.mjs` | 恶意输入原值 0 命中、幂等、不改入参 |
| AC-003.1 | L2 | `tests/diagnostics.test.mjs` | 重复失败循环等值边界与少 1 次不命中 |
| AC-003.2 | L2 | `tests/diagnostics.test.mjs` | 长耗时瓶颈等值边界 |
| AC-003.3 | L2 | `tests/diagnostics.test.mjs` | 返回体超限阈值与缺值不误判 |
| AC-003.4 | L2 | `tests/diagnostics.test.mjs` | 缺父/迟到/成环分别报告，不伪造父节点 |
| AC-003.5 | L2 | `tests/diagnostics.test.mjs` | 稳定排序、完整字段、不修改入参 |
| AC-004.1 | L2 | `tests/trace-tree.test.mjs` | 嵌套树与 roots |
| AC-004.2 | L2 | `tests/trace-tree.test.mjs` | 并行泳道分组与排序 |
| AC-004.3 | L2 | `tests/trace-tree.test.mjs` | 断链缺口节点与 missingParents |
| AC-004.4 | L2 | `tests/trace-tree.test.mjs` | 自引用与成环检测不丢 Span |
| AC-005.1 | L2 | `tests/metrics.test.mjs` | 组合筛选且不修改原数组 |
| AC-005.2 | L2 | `tests/metrics.test.mjs` | 空/单条/极值无 NaN 与 Infinity |
| AC-005.3 | L2 | `tests/metrics.test.mjs` | CNY/USD 换算、版本来源、缺价返回 null |
| AC-005.4 | L2 | `tests/metrics.test.mjs` | 均值/中位数/标准差/波动区间与空样本 |
| AC-006.1 | L2 | `tests/source-contract.test.mjs` | DataSource 契约与 local-http 回环校验 |
| AC-006.2 | L2 | `tests/source-contract.test.mjs` | static-demo 版本、Promise 与深拷贝隔离 |
| AC-006.3 | L2 | `tests/source-contract.test.mjs` | 3 个项目、4 类诊断、断链与 unparsed_meta 覆盖 |
| AC-006.4 | L2 | `tests/source-contract.test.mjs` | 合规扫描零真实数据与六字段元信息 |
| AC-007.1 | L3 | `tests/browser/e2e.mjs` | 壳层项目切换、模式标识、宿主心跳、零正文锁、币种、主题、⌘K、演示空态 |
| AC-007.2 | L2 | `tests/trace-ui.test.mjs` | 非等权指标条、诊断收件箱、静音持久化结构 |
| AC-007.2 | L3 | `tests/browser/e2e.mjs` | 静音计数、一键恢复与 localStorage |
| AC-007.3 | L3 | `tests/browser/e2e.mjs` | 搜索局部更新、焦点/选区/滚动保持、组合筛选 |
| AC-007.4 | L2 | `tests/trace-ui.test.mjs` | 三类空态渲染与恢复入口 |
| AC-007.4 | L3 | `tests/browser/e2e.mjs` | 演示空态切换、无待处理诊断、筛选空结果 |
| AC-007.5 | L2 | `tests/trace-ui.test.mjs` | 无内联事件/脚本/样式、CSS reduced-motion 与 44px 规则 |
| AC-007.5 | L3 | `tests/browser/e2e.mjs` | 三视口零横向溢出、双主题、对比度与触控热区 |
| AC-008.1 | L2 | `tests/trace-ui.test.mjs` | 调用树、泳道、断链缺口、unparsed_meta 渲染 |
| AC-008.1 | L3 | `tests/browser/e2e.mjs` | 断链节点可选中并展示原因 |
| AC-008.2 | L2 | `tests/trace-ui.test.mjs` | 键盘导航与证据高亮标记 |
| AC-008.2 | L3 | `tests/browser/e2e.mjs` | 直达现场、↑/↓/Enter 与 focus-visible |
| AC-008.3 | L2 | `tests/trace-ui.test.mjs` | 三视图抽屉内容 |
| AC-008.3 | L3 | `tests/browser/e2e.mjs` | 抽屉三标签切换 |
| AC-008.4 | L2 | `tests/trace-ui.test.mjs` | 基线/候选、采样点阵、无关联 Span 提示、simulated 标记 |
| AC-008.4 | L3 | `tests/browser/e2e.mjs` | 安全边界确认窗与 simulated 流转 |
| AC-008.5 | L2 | `tests/trace-ui.test.mjs` | 6 宿主向导、cmd-block 不截断、Dry-Run 实时脱敏、采集器 Demo、资产清点 |
| AC-008.5 | L3 | `tests/browser/e2e.mjs` | 切换 SDK、复制、编辑 Dry-Run 实时脱敏、暂停恢复 |
| AC-008.6 | L2 | `tests/trace-ui.test.mjs` | 认证只读无降级控件、受控清理确认与审计、价目表未定价 |
| AC-008.6 | L3 | `tests/browser/e2e.mjs` | 治理区折叠、二次确认短语与审计记录 |
| AC-009.1 | L2 | `tests/preview-server.test.mjs` | 127.0.0.1 监听、端口参数与非法端口 |
| AC-009.2 | L2 | `tests/preview-server.test.mjs` | 穿越、sibling-prefix、非法编码、NUL、反斜杠、目录阻断 |
| AC-009.3 | L2 | `tests/preview-server.test.mjs` | 方法白名单 405 与全部安全响应头 |
| AC-009.4 | L2 | `tests/preview-server.test.mjs` | HEAD 空响应体、错误不崩溃不泄漏路径 |
| AC-010.1 | L1 | `npm run test:unit` | node:test 全量单测、AC 标签与反作弊审计 |
| AC-010.2 | L1 | `npm run test:e2e` | 无头 Chrome 全链路 E2E |
| AC-010.2 | L1 | `npm test` | 单测 + E2E 总入口 |
| AC-010.3 | L1 | `npm run build:check` | dist 构建、manifest SHA-256 与安全扫描 |
| AC-010.4 | L1 | `solo-sop verify` | config L1/L2/L3 真实命令、CI 工作流存在性 |
