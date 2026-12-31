# 观微（Guanwei）

> **见微知著，洞观智能体每一步。**
> Open-Source Enterprise Self-Hosted AI Agent Debugging, Monitoring & Evaluation Workbench.

**观微（Guanwei）** 是一款 100% 开源（Apache-2.0）、面向企业 Agent 开发工程师的调试、监测与回归评测工作台。当前仓库包含：

- **新版工作台前端（`workbench-ui-v2` 融合版）**（`web/src/`，零第三方依赖原生 ESM）：浅色 / 克制暗夜双主题，覆盖「追踪与排障」（高频根因聚簇、追踪列表 + 侧滑详情抽屉、执行树 / 可播放瀑布流、人话摘要 / 脱敏审计 / 协议字段三检视器）、「回归评测」（基线对比差异矩阵、受限容器断言证据）、「接入与脱敏」（OTLP/SDK 接入向导、资产上下文预算、Dry-Run 实时脱敏沙盒）三大工作区，支持项目切换、Live Tail 模拟流入、`↑/↓/Esc` 键盘导航与 375 / 768 / 1440 响应式布局；
- **严格 CSP 兼容**：页面标记与动态渲染零内联 `style` 属性、零内联事件、零内联脚本；动态几何量经 CSSOM（`style.setProperty`）写入，在 `style-src 'self'` 的严格 CSP 下 0 违规、0 外链；
- **零依赖核心引擎**（`web/src/core/`、`web/src/sources/`，Node 18+ 与浏览器共用纯函数）：白名单事件归一化、未知字段元信息脱敏、4 类确定性诊断规则、调用树/并行泳道/断链缺口、指标与费用统计、评测样本波动统计、`static-demo` 数据源与 `local-http` 预留契约；`web/src/data-legacy.mjs` 作为 `static-demo` 数据源契约的兼容数据集保留；
- **安全加固的本地预览与构建**（`scripts/`）：仅监听 `127.0.0.1`、严格路径穿越阻断与 CSP 响应头；`dist/` + `manifest.json`（SHA-256）与构建产物安全扫描；页面通过 `<link rel="icon" href="./favicon.svg">` 显式声明 `favicon.svg`，不再产生 `/favicon.ico` 404；
- **自动化测试与发布门禁**（`tests/`、`docs/workflows/`）：`node:test` 单元测试（核心引擎 / 工作台 UI / 预览服务 / 构建）与无头 Chrome CDP E2E、CI 与 GitHub Pages 发布工作流模板；
- **M1 本机采集与存储底座（`src/`、`bin/`、`compose.local.yml`）**：零第三方依赖的 OTLP/HTTP Protobuf 编解码、本机 Relay & Enricher（`DEPLOY_MODE=local` 代码级强制仅绑 `127.0.0.1`，入口硬白名单剥离 `user_prompt`/`response`/`user.email`/`user.account_id`/`user.id` 与未知键原值，仅留 `unparsed_meta`）、Claude Code Token/Tool/Conversation 归一化与 `field_sources` 标注、`.guanwei.yaml` 确定性指纹（相对 POSIX 路径排序、去 BOM/CRLF/尾随空白、模板指纹与渲染指纹分离、`git_dirty`）、设备 HMAC `actor_hash`、`guanwei collector preview` Dry-Run、`TraceStore` 抽象（`MemoryTraceStore` + PostgreSQL 16 `PgTraceStore`，100% 参数化 SQL、幂等去重、游标分页、单批 ≤1000 Span/5 MiB 与单 Trace 10,000 截断计数）以及前向/回滚 SQL 迁移；
- **完整企业自托管架构基线**（[docs/architecture-v1.2.md](docs/architecture-v1.2.md)）：OTLP/HTTP（`:4318`）、默认无正文与未知字段元数据降级、PostgreSQL 时间分区、零数据库凭证受限评测容器 + 独立出口代理；
- **架构与阶段 0 实测文档**：最新架构方案见 [docs/architecture-v1.5.md](docs/architecture-v1.5.md)，阶段 0 候选宿主 OTel 实测定案矩阵见 [docs/stage0-host-otel-matrix.md](docs/stage0-host-otel-matrix.md)。

---

## 在线预览（GitHub Pages）

- 预览地址：`https://youhuayiyouguo.github.io/guanwei/`

## 本地 1 秒预览

需要 `Node.js >= 18`（零第三方依赖）：

```bash
npm run preview
# 访问 http://127.0.0.1:4318
# 自定义端口：node scripts/preview-server.mjs --port 4321
```

## M1 本机采集与存储（YOU-5）

零依赖即可使用内存存储跑通 Dry-Run 与 Relay；启用 PostgreSQL 16 需 Docker Compose 与可选 `pg` 驱动（`npm install`，`pg` 为 optionalDependencies）。

```bash
# 1) 复制项目级本地配置并生成本机设备密钥（chmod 600，永不上传）
cp .guanwei.example.yaml .guanwei.yaml
mkdir -p .guanwei && head -c 24 /dev/urandom | base64 > .guanwei/actor.key && chmod 600 .guanwei/actor.key

# 2) Dry-Run：核对版本指纹 / git_dirty / actor_hash / 跳过原因（不输出路径、文件名与正文）
node bin/guanwei.mjs collector preview --json

# 3) 启动本机 Relay（仅 127.0.0.1:4318，DEPLOY_MODE=local 强制回环绑定）
node bin/guanwei.mjs collector serve --port 4318 --store memory

# 4) 可选：PostgreSQL 16 本地容器 + 迁移 + PG 存储
docker compose -f compose.local.yml up -d
export GUANWEI_PG_URL=postgres://guanwei:guanwei_local_dev@127.0.0.1:5433/guanwei
npm install                      # 安装可选驱动 pg
node bin/guanwei.mjs store migrate --up
node bin/guanwei.mjs collector serve --port 4318 --store pg
```

将 Claude Code 原生 OTel 指向本机 Relay：

```bash
CLAUDE_CODE_ENABLE_TELEMETRY=1 CLAUDE_CODE_ENHANCED_TELEMETRY_BETA=1 \
OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318 OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf \
OTEL_TRACES_EXPORTER=otlp OTEL_LOGS_EXPORTER=otlp OTEL_METRICS_EXPORTER=otlp \
OTEL_LOG_USER_PROMPTS=0 OTEL_LOG_TOOL_CONTENT=0 OTEL_LOG_TOOL_DETAILS=0 \
claude -p '<your prompt>'
```

纯本地 CLI/CI 回归卡点与本机工作台直连：

```bash
# 纯本地多响应 Stub（不依赖服务端、不等 45s 静默窗口、不调用真实模型）
node bin/guanwei.mjs ci check --stub fixtures/stub.json --pipeline-hash <pipeline_hash>   # 退出码 0/1/2
# 本地授权加密 Cassette（AES-256-GCM 随机 96-bit IV + 人工授权 + TTL，指纹不命中硬失败 exit 2）
node bin/guanwei.mjs ci check --cassette fixtures/case.cassette.json --key-file ~/.guanwei/cassette.key
# 本机只读 API + 工作台静态托管（127.0.0.1，严格 CSP；工作台顶栏可切换「真实本机 / 内置示例」）
node bin/guanwei.mjs api serve --port 4320 --store memory
```

安全要点：默认 `metadata-only`（零正文）；Relay 仅接收 `application/x-protobuf`（`/v1/logs` 与 `/v1/metrics` 校验后全部剥离不落盘）；`user_prompt`/`response`/`user.email`/`user.account_id`/`user.id` 及未知键原值 0 落盘，只保留 `unparsed_meta` 六字段元信息；`.guanwei.yaml` 拒绝仓外路径穿越与 symlink 逃逸；架构与阶段 0 实测见 `docs/architecture-v1.5.md`、`docs/stage0-host-otel-matrix.md`。

## Ground Truth 客观验收（YOU-6）

- **公开 CC BY 4.0 脱敏样本**（`fixtures/ground-truth/public-derived.json`，25 条，来自 `nebius/SWE-rebench-openhands-trajectories` revision `35455389ab51bf5e2306bfd436ef72d0f98bf882`，逐条泄漏断言，零正文/源码/路径/身份）+ **合成正负对照**（`fixtures/ground-truth/synthetic.json`，30 条），合计 N = 55；来源与许可见 `fixtures/ground-truth/README.md`。
- **离线评测与报告**：`docs/m1-ground-truth-report.md`（分来源分规则 TP/FP/FN/TN、Recall/Precision/FPR 与 95% Wilson 区间、全部失败项如实披露、规则修复前后对比）。
- **定位效率自动化基准**：`docs/m1-locate-benchmark.json`（明确标注「自动化基准，非真人盲测」）；**真人随机分组交叉盲测未执行**（协议 `docs/m1-blind-study-protocol.md` 与计分脚本 `scripts/score-blind-study.mjs`，待招募 ≥8 人）。
- **真实 PostgreSQL 16 集成**：`npm run test:pg-live` 由 `GUANWEI_TEST_PG_URL` 门控；当前环境无 Docker/PG 时干净跳过并明示未执行，具备环境后一键运行。

```bash
npm run eval:ground-truth                 # 离线重跑全部样本并重建 docs/m1-ground-truth-report.md
npm run bench:locate                      # 重建自动化定位基准 docs/m1-locate-benchmark.json
npm run score:blind-study -- --template   # 输出真人盲测空白采集模板
npm run test:pg-live                      # 真实 PG 集成（GUANWEI_TEST_PG_URL 未设置时干净跳过）
```

## 测试与构建

```bash
npm run test:unit     # node:test 单元测试（核心引擎 / 工作台 UI / 预览服务 / 构建 / M1 Relay、指纹、存储）
npm run test:e2e      # 本机无头 Chrome 多视口双主题全链路 E2E（Node 22+）
npm test              # 单测 + E2E
npm run build         # 生成 dist/ 与 dist/manifest.json（含安全扫描）
npm run build:check   # 构建并校验 manifest 完整性与必需产物
```

## CI 与 GitHub Pages 工作流模板

CI 与 GitHub Pages 发布工作流模板位于 `docs/workflows/`（`ci.yml`、`deploy-pages.yml`），仓库默认不在 `.github/workflows/` 中启用。拥有 `workflow` 权限的仓库或 Fork 将模板复制到 `.github/workflows/` 即可启用 GitHub Actions：

```bash
mkdir -p .github/workflows
cp docs/workflows/*.yml .github/workflows/
```

## 项目结构

```text
guanwei/
├── web/src/                   # 观微新版工作台前端（零依赖原生 ESM + 浅/暗双主题 + 严格 CSP 兼容）
│   ├── app.mjs                # 三视图交互控制器（纯函数可单测导出 + CSSOM 动态几何）
│   ├── data.mjs               # 100% 脱敏合成样例（2 个合成项目 + 兼容层导出）
│   ├── local-source.mjs       # 「真实本机」只读数据源适配（meta=available 门控，离线零请求降级）
│   ├── data-legacy.mjs        # static-demo 数据源契约兼容数据集（M1 底座）
│   ├── index.html             # 三视图壳层与 favicon.svg 声明
│   ├── styles.css             # 双主题设计令牌、响应式断点与 CSP 兼容样式钩子
│   ├── favicon.svg            # 站点图标（SVG）
│   ├── core/                  # 纯函数核心引擎：schema / redaction / diagnostics / trace-tree / metrics
│   └── sources/               # DataSource 契约与 static-demo 适配器（预留 local-http）
├── bin/guanwei.mjs            # M1 本地 CLI：collector preview/serve、store migrate、ci check、api serve
├── src/                       # M1 后端（零第三方依赖 ESM）
│   ├── relay/                 # OTLP Protobuf 编解码、入口白名单裁切、Claude Code 适配器、本机 Relay 服务
│   ├── config/                # .guanwei.yaml 解析与路径安全、确定性指纹、设备 actor_hash、Dry-Run
│   ├── storage/               # TraceStore 契约、MemoryTraceStore、PgTraceStore、迁移执行器与 SQL
│   ├── diagnostics/           # 3 条内置 Agent 故障规则、时间倒挂检测与稳定签名
│   ├── eval/                  # Ground Truth 评测引擎（Wilson 区间）、定位基准、盲测分组与计分
│   ├── pricing/               # 单 Trace 五类 Token 分档计价（缺价未定价、reasoning 去重）
│   ├── ci/                    # 多响应 Synthetic Stub 运行器、请求指纹、AES-256-GCM 授权 Cassette
│   └── api/                   # 本机只读 API + 工作台静态托管（仅 127.0.0.1、严格 CSP）
├── compose.local.yml          # PostgreSQL 16 本地容器（仅 127.0.0.1 映射 + healthcheck）
├── scripts/
│   ├── preview-server.mjs     # 仅绑定 127.0.0.1 的加固静态预览服务（严格 CSP / 405 / 路径穿越阻断）
│   └── build.mjs              # dist + manifest SHA-256 + 产物安全扫描
├── tests/                     # node:test 单测 + tests/browser CDP E2E
├── docs/workflows/            # CI 与 GitHub Pages 发布工作流模板（复制到 .github/workflows/ 启用）
├── docs/architecture-v1.2.md  # 企业自托管架构与首版实施方案（v1.2 基线）
├── docs/architecture-v1.5.md  # 企业自托管产品架构与实施方案（v1.5 定稿）
├── docs/stage0-host-otel-matrix.md # 阶段 0 候选宿主 OTel 实测定案矩阵
└── LICENSE                    # Apache-2.0
```

## 安全声明

- `DEPLOY_MODE=local` 仅监听 `127.0.0.1`，页面仅展示 100% 合成的脱敏教学样例，不包含任何真实企业日志、源码、凭据或内部环境信息。
- 默认零正文：提示词、源码与工具原始返回默认不上送；未知字段原值在采集端被剥离，仅保留路径、类型、字节大小与位置等元信息。
- 企业治理区为只读展示：控制台不提供关闭 / 降级 OIDC 的开关；评测执行边界为「零 DB 凭证受限容器 + 独立出口代理」。

## License

[Apache-2.0](LICENSE)
