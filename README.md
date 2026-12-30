# 观微（Guanwei）

> **见微知著，洞观智能体每一步。**
> Open-Source Enterprise Self-Hosted AI Agent Debugging, Monitoring & Evaluation Workbench.

**观微（Guanwei）** 是一款 100% 开源（Apache-2.0）、面向企业 Agent 开发工程师的调试、监测与回归评测工作台。当前仓库包含：

- **高审美前端工作台**（`web/src/`，零第三方依赖原生 ESM）：Light-first 温润瓷白 + 精致暗夜 Obsidian 双主题，覆盖「总览与诊断收件箱」「沉浸式轨迹调试器」「回归验证中心」「接入与治理」四大工作区，支持 `¥ / $` 切换、`⌘K` 命令面板、三类独立空态与三视口响应式；
- **零依赖核心引擎**（`web/src/core/`、`web/src/sources/`，Node 18+ 与浏览器共用纯函数）：白名单事件归一化、未知字段元信息脱敏、4 类确定性诊断规则、调用树/并行泳道/断链缺口、指标与费用统计、评测样本波动统计、`static-demo` 数据源与 `local-http` 预留契约；
- **安全加固的本地预览与构建**（`scripts/`）：仅监听 `127.0.0.1`、严格路径穿越阻断与 CSP 响应头；`dist/` + `manifest.json`（SHA-256）与构建产物安全扫描；
- **自动化测试与发布门禁**（`tests/`、`docs/workflows/`）：`node:test` 单元测试与无头 Chrome E2E、CI 与 GitHub Pages 发布工作流模板；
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

## 测试与构建

```bash
npm run test:unit     # node:test 单元测试（核心引擎 / 视图渲染 / 预览服务 / 构建）
npm run test:e2e      # 本机无头 Chrome 三视口双主题全链路 E2E（Node 22+）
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
├── web/src/                   # 观微前端工作台（零依赖原生 ESM + 浅/暗双主题）
│   ├── core/                  # 纯函数核心引擎：schema / redaction / diagnostics / trace-tree / metrics
│   ├── sources/               # DataSource 契约与 static-demo 适配器（预留 local-http）
│   ├── ui/                    # 视图渲染与受控 DOM 构建（无内联事件/样式）
│   ├── data.mjs               # 100% 脱敏合成样例（3 个合成项目）
│   ├── app.mjs / styles.css / index.html
├── scripts/
│   ├── preview-server.mjs     # 仅绑定 127.0.0.1 的加固静态预览服务
│   └── build.mjs              # dist + manifest SHA-256 + 产物安全扫描
├── tests/                     # node:test 单测 + tests/browser E2E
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
