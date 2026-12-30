# 观微（Guanwei）

> **见微知著，洞观智能体每一步。**  
> Open-Source Enterprise Self-Hosted AI Agent Debugging, Monitoring & Evaluation Workbench.

**观微（Guanwei）** 是一款 100% 开源（Apache-2.0）、面向企业 Agent 开发工程师的调试、监测与回归评测工作台。当前仓库包含：

- **交互式前端原型**（`web/src/`）：覆盖「运行与异常归因」「沉浸式双栏轨迹调试器」「基线对比回归验证」「接入与合规脱敏预览」四大高频工作区，支持浅色 / 暗夜主题、`CNY / USD` 切换及 `⌘K` 全局搜索；
- **完整企业自托管架构基线**（[docs/architecture-v1.2.md](docs/architecture-v1.2.md)）：涵盖 OTLP/HTTP（JSON + Protobuf）、多宿主版本化适配器、默认无正文与未知字段元数据降级（ADR-003）、PostgreSQL 时间分区、以及零数据库凭证受限评测容器 + 独立出口代理（ADR-006）。

---

## 在线预览（GitHub Pages）

- 预览地址：`https://youhuayiyouguo.github.io/guanwei/`

## 本地 1 秒预览

需要 `Node.js >= 18`（零第三方依赖）：

```bash
npm run preview
# 访问 http://127.0.0.1:4318
```

## 项目结构

```text
guanwei/
├── web/src/                   # 观微前端交互原型（零依赖原生 ESM + 浅/暗双主题）
├── scripts/preview-server.mjs # 仅绑定 127.0.0.1 的本地静态预览服务
├── docs/architecture-v1.2.md  # 企业自托管架构与首版实施方案（v1.2 基线）
└── LICENSE                    # Apache-2.0
```

## 安全声明

本仓库仅包含纯合成脱敏教学样例与开源前端原型代码，不包含任何真实企业日志、源码或内部环境信息。

## License

[Apache-2.0](LICENSE)
