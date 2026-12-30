# 观微（Guanwei）— Agent 调试与回归工作台
## 开源企业自托管版 · 产品架构与分阶段实施方案（v1.5 冻结终稿版）

| 项目 | 内容 |
|---|---|
| 项目名称 | **观微（Guanwei）** — 见微知著，洞观智能体每一步 |
| 文档版本 | **v1.5（冻结基线版）** — 在 v1.4 消除三大矛盾基础上，补齐 CI 纯本地模式、Stub 诚实边界与多响应匹配、哈希规范化细则（相对路径/模板与渲染分离/git_dirty）、部分达标宿主与公开样本、`pending` 选型、`late_update` 上限、`time_inconsistency_ms`、全量诊断吞吐、按设备口径标注，并将原 M2 务实拆分为 **M2 企业只读版 + M3 受控评测版** |
| 日期 | 2026-12-30 |
| 开源协议 | **Apache-2.0**（100% 纯粹开源，无商业收费墙、无 License 校验、无外部遥测后门） |
| 产品定位 | 面向编程/工程 Agent 开发者的 **调试与回归工作台**（首版不做实时告警/APM） |
| 目标用户 | **企业编程/工程 Agent 开发工程师**（兼顾 Tech Lead 与企业平台/安全团队） |
| 交付策略 | 保留企业自托管完整 V1.0 蓝图，务实拆为三里程碑：**M1（V0.1 本地调试与 Stub/Cassette 闭环）→ M2（V0.9 企业只读观测与治理版，提前拿企业用户）→ M3（V1.0 受控评测 Worker/Egress 完整 GA）** |

> **冻结声明与核心原则**：本 v1.5 文档即日起作为正式架构基线冻结，不再继续纸面演进 v1.6；下一步直接执行**阶段 0 候选宿主原生 OTel 真实能力实测**以真实数据锁定契约与 M1 宿主。本文所有容量、吞吐、延迟与成本数字均为**建议初值或待压测目标，非无条件 SLA**。**阶段 0–M1 严禁真实企业数据；M2 仅在全部企业安全门禁验收通过后方可开展受控企业只读试点。**

---

## 1. 执行摘要

### 1.1 产品定位与长期护城河重心

**观微（Guanwei）** 是一款纯粹开源（Apache-2.0）、面向**编程/工程 Agent 开发者**的**调试与回归工作台**。

- **长期护城河重心**：多宿主 OTel 管道适配只是早期接入抓手，易被追平。观微真正具备复利且难以复制的核心资产是：
  1. **经公开 Ground Truth 与真实脱敏样本验证召回率/误报率的 Agent 特有故障规则库**（每版记录适用范围、Span 证据、事实/推断分级、样本量与误报率）；
  2. **可复用、版本化的 Cassette / 多响应 Stub 回归资产**（开源社区仅贡献合成或公开许可夹具，企业夹具绝不进入公开仓库）。
- **破解低频调试难题**：通过提供**纯本地 CLI 与 CI 回归卡点**（默认不依赖服务端、不等静默窗口、以退出码阻断合并），将观微从“出故障才打开的低频排障工具”前移为每次 Agent 变更的高频工程卡点。
- **聚焦边界**：首版明确不做实时告警或异常率推送，不替代通用 APM（平台运维 `/metrics` 可供企业现有 Prometheus/Alertmanager 抓取）。

### 1.2 核心架构结论（10 条零矛盾硬基线）

1. **差异化清晰，与生态互补（ADR-000）**：不做 Prompt 版本管理平台、商业云端 LLM Judge、通用 APM/告警；明确按需配合 Langfuse、Phoenix、LangSmith、Prometheus/Alertmanager 使用。
2. **双模式硬隔离 + 认证防降级（ADR-001 / ADR-002）**：`DEPLOY_MODE=local` 仅监听 `127.0.0.1`；`DEPLOY_MODE=enterprise` 启动期配置锁定 OIDC，初始化自动锁定与 OIDC 故障带外双人 15 分钟应急窗口严格分离，控制台无降级开关。
3. **本机 OTLP Relay & Enricher + 确定性哈希规范化（ADR-003）**：宿主原生 OTLP 发往本机采集器回环端口，采集器按 `.guanwei.yaml` 规范化计算版本指纹（按仓库相对路径排序、UTF-8 去 BOM/LF 统一、区分模板指纹与渲染后指纹、附带 `git_dirty` 标记），正文/源码/路径永不出本机，未知字段原值丢弃。
4. **阶段 0 宿主实测（支持「部分达标」+ 公开样本）（ADR-004）**：原生 OTel 优先；允许骨架完整但字段不全的「部分达标」宿主入选 M1（由本地 Relay 补齐关键字段并逐字段标来源/置信度），同时引入**社区公开编程 Agent 脱敏 Trace 样本**保障规则召回率与盲测公信力。**Orca** 是一类多 Agent 编排宿主环境，仅作可选参考适配器。
5. **非持久化 `pending` + 静默完结窗口 + 服务端尾采样（ADR-006）**：采集端仅做合规过滤与错误优先缓冲；服务端 `pending` 采用内存/Redis 或 PG `UNLOGGED` 表避免主表写放大与 `VACUUM` 压力；静默窗口（默认 45s）内绝不丢弃，`late_update` 设最大重开 3 次与 15 分钟总时长封顶；先全量诊断（对齐 ≥500 Span/s 入口吞吐）再做服务端尾部采样。
6. **三层隐私边界 + Stub 诚实能力声明 + 改动适用矩阵（ADR-007）**：① 生产轨迹默认零正文；② 真实响应 Cassette 为独立加密回归资产（逐用例人工勾选授权 + 全审计与 TTL）；③ 零授权默认走 **Synthetic Stub（支持按请求指纹匹配多响应脚本）**，诚实限定仅验工具适配/Schema/错误处理/重试/断言本身，不验模型驱动的分支选择与多轮推理路径。
7. **CI 纯本地回归卡点（6.5）**：CI 默认纯本地运行、不依赖服务端、不等 45s 静默窗口、以退出码阻断合并，诊断结果可选异步补传；使用项目级 CI Token 与 `ci_runner:<pipeline_hash>` 标识，不依赖 OS Keychain 且不存 commit author。
8. **`TraceStore` 抽象 + 分账磁盘 + 五类 Token 计价 + `time_inconsistency_ms`（ADR-005）**：业务层仅经 `TraceStore` 读写（V1 默认 PG，可扩 ClickHouse）；单节点 500 Span/s 吞吐与项目软配额自洽、数据/索引与循环固定 WAL 分账、五类 Token 独立单价、推断终态成本强制标注不确定性、时间倒挂诚实命名为 `time_inconsistency_ms`、按设备 `actor_hash` 指标在 UI 明确标注「按设备统计」。
9. **安全威胁模型闭环 + PG RLS + 开放格式导出（ADR-008 / ADR-009 / ADR-010）**：PG 审计防应用误改不防 DBA（强合规可选 hash-chain + 外发 SIEM/WORM）；项目隔离叠加 PostgreSQL RLS；M1 本地 CLI 与 M3 受限 Worker（受信任内部代码，单任务内存态夹具密钥即毁）边界清晰；支持 **OTLP JSONL / Parquet** 受控导出防锁定。
10. **务实三里程碑 + 客观验收（ADR-011）**：以「定位点击/耗时、Ground Truth 召回/误报率、小样本随机盲测」作为 M1 客观验收；拆为 **M1 本地闭环 → M2 企业只读版（先拿真实企业用户）→ M3 企业受控评测 GA**，1–2 人参考时间盒 20–27 人周。

---

## 2. 用户角色与核心使用流程

### 2.1 三类用户与关注点分离

- **编程/工程 Agent 开发工程师（第一核心用户）**：日常通过本地 Relay 采集脱敏轨迹，定位工具/参数幻觉、截断、递归或重复读文件等故障证据，在本地 CLI 与 CI 跑多响应 Stub 或授权 Cassette 回归卡点；可按 `actor_hash` 申请自查与删除本人采集元数据。
- **项目负责人 / Tech Lead**：按项目回顾运行趋势、规则误报率、单 Trace（M1）与跨 Trace 任务（M2，推断终态与按设备口径均显式标注）成本及回归结果（均为查询回顾，无告警推送）。
- **企业管理员 / 安全团队**：管控启动期锁定 OIDC、带外双人 15 分钟 Break-glass、RBAC + PostgreSQL RLS、策略与采样配额、受控导出、隐私删除审批、审计外发及（M3）Egress Proxy 白名单/频控。

### 2.2 端到端使用流程

1. **单机体验或企业部署**：开发者在 `127.0.0.1` 启动 `compose.local.yml`；企业管理员通过离线 Docker Compose 完成 M2/M3 部署、OIDC 验收与初始化凭据自动锁定。
2. **本机 OTLP Relay & Enricher 接入**：配置项目级 `.guanwei.yaml`（仅本机读取），宿主原生 OTLP 发往本机采集器回环端口，采集器按规范化规则注入版本指纹、`git_dirty` 与 `actor_hash`，正文/路径永不出本机；工程师通过 `collector preview`（Dry-Run）核验脱敏结构。
3. **服务端聚合、静默完结、全量诊断与尾采样**：服务端幂等写入非持久化 `pending`（内存/Redis/PG `UNLOGGED`），待 45s 静默窗口届满转为 `quiescent` 后，执行全量诊断（对齐入口吞吐）再做服务端尾部采样并写入持久化 `TraceStore`（迟到 Span 在重开上限内触发 `late_update`）。
4. **证据定位与静音反馈**：工程师在「人话摘要 / 基线对比 / OTLP 协议字段」视图直达故障 Span；静音误报时可标原因，形成规则候选并经 Ground Truth 回归验证后迭代。
5. **本地 CLI / CI 卡点与多轨回归**：日常提交在本地 CLI 或 CI 跑纯本地 Stub / 授权 Cassette 回归（0 延迟等待，退出码阻断合并）；M3 阶段 Prompt/模型变更进入受控内网网关非确定性轨与 Champion-Challenger + Holdout 验证。

---

## 3. 产品边界（做什么 vs 首版坚决不做）

### 3.1 首版（V1.0 GA）必须解决的问题
- 沉淀经过 Ground Truth 与真实脱敏样本验证误报率的编程 Agent 故障规则库。
- 通过本机 Relay 规范化指纹（模板/渲染分离 + `git_dirty`），在不泄露正文前提下实现可靠回归归因。
- 通过纯本地 CLI / CI 回归卡点（多响应 Stub + 人工授权加密 Cassette）与 M3 统计回归，验证工具、编排与模型变更。
- 满足企业离线部署、未知字段防绕过、PG RLS 纵深隔离、开放格式受控迁出与清晰安全威胁边界。

### 3.2 首版明确不承担的工作（Out of Scope）
- **不做实时告警 / 异常率推送**（留作 V1.5+，或由企业 Prometheus/Alertmanager 抓取 `/metrics`）。
- **不做 Prompt 版本管理平台、商业云端 LLM Judge、通用 APM 或模型托管**（建议配合 Langfuse、Phoenix、LangSmith 或既有 APM）。
- **不做商业化收费墙、License 校验或公有云多租户 SaaS**。
- **不做 OTLP/gRPC（`:4317`）首版全量支持**（规划为 P1）。
- **不做 MCP 中间人抓包、工具自动重放、自动改代码/提 PR 或自动部署**。
- **不做运行不可信外部恶意代码的强沙箱承诺**（不可信代码需额外引入 gVisor/Kata）。
- **不做“单一综合健康分”**，严禁把确定性回放与非确定性真实模型结果混算为单一总分。

---

## 4. 关键架构决策记录（ADR-000 ~ ADR-011）

### ADR-000：差异化定位、长期护城河与许可证

| 产品 | 主要强项 | 观微的差异与配合方式 |
|---|---|---|
| **Langfuse** | 通用 LLM/应用观测、Prompt 管理与评测生态（ClickHouse 底座） | 观微聚焦编程/工程 Agent 的故障证据规则库、默认零正文/未知字段剥离与本地 CLI/CI 回归资产；需要 Prompt 编排工作流时可与 Langfuse 配合 |
| **Arize Phoenix** | OpenTelemetry / LLM tracing、实验对比与评估 | 观微强调经过 Ground Truth 验证的 Agent 故障规则与受控回归闭环；Phoenix 适合通用 LLM tracing 与实验分析 |
| **LangSmith** | LangChain 生态追踪、调试与托管评测/沙箱 | 观微坚持 Apache-2.0 企业自托管、不绑定单一框架、可控本地与私有回归；深度 LangChain 工作流可继续使用 LangSmith |

> 竞品能力随版本演进，上表为产品边界判断，不构成逐项功能兼容承诺。观微许可证正式锁定 **Apache-2.0**；长期护城河锚定 **Agent 故障规则库 + 可复用回归资产**，配合 CLI/CI 回归卡点提升使用频次。

### ADR-001：双模式部署与数据准入硬隔离
- **`DEPLOY_MODE=local`**：代码级强制仅监听 `127.0.0.1`，仅限合成样例、个人或公开开源项目使用，禁止作为企业共享服务暴露。
- **`DEPLOY_MODE=enterprise`**：单企业自托管（多项目隔离），启用 OIDC、RBAC + RLS、策略、审计、受控导出与备份恢复。
- **数据准入硬红线**：阶段 0–M1 严禁真实企业数据；M2 仅在全部企业安全门禁（OIDC/RLS/审计/导出/压测）验收通过后，方可开展经授权的企业只读试点；M3 评测 Worker 须另过沙箱/密钥/Egress 门禁。

### ADR-002：OIDC 锁定、初始化封禁与 Break-glass 带外应急
- 企业模式认证由启动期只读配置锁定，Web 控制台**严禁**提供关闭 OIDC 或降级本地认证的开关。
- 首次初始化管理员完成 OIDC 验收后，初始化凭据自动锁定并禁用日常登录。
- OIDC 故障恢复走独立带外流程：宿主机运维凭据触发 + 双人审批 + 重启激活固定 **15 分钟不可续期**应急窗口（仅限恢复 OIDC 配置），全量高优审计并通知企业安全监控，到期自动关闭重新锁定。

### ADR-003：本机 OTLP Relay & Enricher、确定性哈希规范化与按设备 `actor_hash`
- **Local OTLP Relay & Enricher**：本机采集器监听回环端口承接宿主原生 OTLP，执行本地白名单裁切、未知字段原值丢弃（仅留路径/类型/字节数/错误码/适配器版本）与指纹富化后加密转发，服务端再做独立二次裁切。绕过 Relay 直发服务端导致指纹缺失时，UI 必须显式标注缺失，严禁猜值。
- **本地映射（`.guanwei.yaml`）**：声明 prompt 模板 glob、agent 配置文件、tool schema 清单、git 根目录与 session/actor 映射。配置路径仅本机读取，**路径、文件名、源码、提示词与密钥永不上传**；仅读显式配置、**不跟随仓库外 symlink**；异常文件跳过并在 Dry-Run 报告，不阻塞 Trace 转发。
- **确定性哈希规范化规则（杜绝跨机器指纹漂移）**：
  1. **相对路径排序**：所有参与聚合哈希的文件严格按**仓库相对路径（POSIX `/` 分隔、UTF-8 字典序）**排序，绝不将本机绝对路径纳入哈希输入；
  2. **文本预处理**：统一 UTF-8 解码、剥离 BOM、换行符归一化为 `LF (\n)`、去除每行末尾尾随空白（JSON/YAML 逻辑键按字典序规范化序列化）；
  3. **模板指纹 vs 渲染后指纹分离**：明确区分 **`prompt_template_hash`**（本地 Prompt 模板文件集合哈希）与 **`rendered_prompt_hash`**（每次调用变量渲染后的请求级哈希，用于 Cassette 匹配）；UI 显式提示是模板变更还是运行时变量渲染变化导致指纹不同；
  4. **脏工作区标记（`git_dirty`）**：读取 `git HEAD` 短 SHA 作为 `code_commit` 的同时，检查工作区是否存在未提交改动并强制注入 **`git_dirty: true | false`**；当 `git_dirty=true` 时 UI 与回归报告显式警示，杜绝“commit 没变但行为已变”的归因误判。
- **按设备 `actor_hash` 与 UI 口径**：工程师侧 `actor_hash` 由本机 HMAC-SHA-256 生成，密钥引用 OS Keychain 或受保护本地密钥文件，服务端不接触密钥；默认每设备独立（跨设备本人自查须企业安全分发同项目密钥或启用企业身份映射服务）。**在未启用统一身份映射时，UI 与报表对按 `actor_hash` 聚合的统计必须显式标注「按采集设备统计（非跨设备自然人归并）」**。CI 场景走独立 `ci_runner:<pipeline_hash>`（见 6.5）。

### ADR-004：阶段 0 宿主实测矩阵（「部分达标」准入 + 公开样本）
- **原生 OTel 优先，合理启用「部分达标」档位**：接入优先级为 ① 宿主原生 OTel 导出 → ② 部分达标原生骨架 + Relay 本地字段补全 → ③ 稳定事件导出接口 → ④ 本地日志流式解析兜底。
  - **部分达标准入规则**：若候选宿主已原生输出稳定 `trace_id`/`parent_span_id` Span 骨架，但缺失部分 `gen_ai.*` 属性（如 `finish_reason`、`tool_name`），允许入选 M1，由本地 Relay 从本地事件补齐关键字段，并**逐字段标注来源与置信度**（`native_otel | relay_enriched | heuristic_inferred`），避免因追求“全有全无”被迫退回纯自造合成数据。
- **阶段 0 强制实测矩阵（新增第 5 候选：社区公开编程 Agent 脱敏 Trace 样本）**：

| 候选来源 | OTel 版本/传输实测 | `gen_ai.*` 实际字段 | `trace_id` / `parent_span_id` | `conversation.id` | Token (`in/out/cache/reasoning`) | 判定档位 |
|---|---|---|---|---|---|---|
| Claude Code | 待实测记录版本与事件 | 实测 / 缺失 | 实测 / 缺失 | 实测 / 缺失 | 实测 / 缺失 | 完全通过 / 部分达标 / 不通过 |
| Codex | 待实测记录版本与事件 | 实测 / 缺失 | 实测 / 缺失 | 实测 / 缺失 | 实测 / 缺失 | 完全通过 / 部分达标 / 不通过 |
| Copilot | 待实测记录版本与事件 | 实测 / 缺失 | 实测 / 缺失 | 实测 / 缺失 | 实测 / 缺失 | 完全通过 / 部分达标 / 不通过 |
| 自研 Python OTel SDK | OTLP/HTTP Protobuf 实测 | 实测 | 实测 | 实测 | 实测 / 缺失 | 基准保底（仅作补充，不单独撑起规则盲测公信力） |
| 社区公开编程 Agent 脱敏 Trace 样本 | 公开开源许可核验 | 字段盘点 | 字段盘点 | 字段盘点 | 字段盘点 | 用于阶段 2 规则召回与盲测外部公信力 |

- **Orca 定位**：**Orca** 是一类多 Agent 编排宿主环境，仅作可选参考适配器，非 M1 前置条件。

### ADR-005：`TraceStore` 抽象、吞吐配额与磁盘分账模型
- **存储抽象**：业务 API 与诊断仅经 `TraceStore` 接口访问持久化观测数据（V1 默认 PG，可平滑扩展 ClickHouse）；分区清理（`DETACH CONCURRENTLY` 或分批清理）须经压测验证锁等待，绝不承诺“零锁表”。
- **吞吐目标 vs 项目配额（含全量诊断算力目标）**：
  - 单节点入口持续写入目标：**500 Span/s**（≈ 4,320 万 Span/日），短时突发 **1,000 Span/s**；
  - **全量诊断吞吐目标**：因诊断运行于服务端尾部采样之前（按全量流量计），诊断引擎须对齐入口全量吞吐——**持续 ≥ 500 Span/s、突发 ≥ 1,000 Span/s，单 Trace 完结批处理诊断 P95 < 100ms**，纳入 M2 压测；
  - 单项目软配额：**100 万 – 500 万 Span/日**；单节点推荐承载 **5 – 10 个活跃项目**（项目按单个核心 Agent 服务或研发小组划分）；满配额组合须按活跃率降配或扩容，全局 admission control 触发 `429` 限流；
  - 单 Trace 上限 **10,000 Span**（超限保留根/错误/祖先及前后窗并写 `truncation_count`）；单批上限 **1,000 Span 或 5 MiB**。
- **磁盘分账公式（数据/索引 vs 循环固定 WAL 分离）**：
  - `D_ts = R × S × B × (1 + I)`（`R` 保留天数默认 30，7–90 可配；`B` 初值 1.5 KiB；`I` 索引比初值 0.5；例：`S=100万/日, R=30, I=0.5` 时约 **64.4 GB**，`I=1.0` 时约 **92.2 GB**）；
  - 独立分账：`D_unknown = R × U × B_u × (1 + I_u)`、`D_diag = R × D × B_d × (1 + I_d)`、`D_eval_meta`、`D_eval_assets`；
  - **循环固定 WAL（不乘 `R`）**：`D_wal = max(2 × W_peak × H, configured_min_wal)`；
  - **总盘建议**：`D_total = (D_ts + D_unknown + D_diag + D_eval_meta + D_eval_assets + D_wal) × 1.30`（M2 实测校准 `B/I/W_peak`）。
- **查询与前端双指标**：按 `trace_id` 摘要 P95 **< 2s**（首批 ≤500 条），Span 明细游标分页 P95 **< 1s**；前端 500 Span 内首屏交互 P95 < 2s，数千 Span 走服务端分页、按需展开与虚拟列表。

### ADR-006：非持久化 `pending`、静默完结窗口（带收敛上限）与服务端尾采样
- **分层分工**：
  - **采集侧**：仅做合规过滤与 **512 MiB 加密环形缓冲**的「错误优先」队列管理，**绝不做跨 Span/Trace 尾部采样**；满载按 Trace 整组淘汰最旧未确认低优先级记录并上报丢弃计数。
  - **服务端固定流水线**：`Ingest 鉴权/二次裁切 → 写入非持久化 pending → Quiescence Window（默认 45s）→ 全量诊断与完整性判定 → 服务端尾部采样 → 持久化 TraceStore`。
- **`pending` 暂存层选型（消除 PG 写放大与 VACUUM 压力）**：
  - `pending` 聚合区**严禁**写入主持久化 PG 表再批量删改；采用 **进程内有界内存（单机小规模）/ Redis（多实例部署）或独立 PostgreSQL `UNLOGGED` 表**暂存窗口内 Span，仅在窗口届满并通过尾部采样后一次性批量落盘至持久化 `TraceStore`；`pending` 配额耗尽直接返回 `429 + Retry-After`（绝不接受后静默丢弃）。
- **静默完结窗口与 `late_update` 收敛上限**：
  - 默认 **45 秒**（30–60 秒可配），以最近 Span 的服务端 `ingested_at` 起算；窗口内状态 `collecting`，不报断链、不采样；窗口届满标 `quiescent`（仅代表静默，不等于任务成功），触发全量诊断（断链规则排除已知 `incomplete_reason`）与服务端尾部采样（错/超时/诊断命中全留，正常按策略采样并记录版本与原因）。
  - **迟到收敛硬上限**：迟到 Span 到达后可触发 `late_update` 重开窗口增量重算，但单 Trace **最多重开 3 次且距首次入库总时长封顶 15 分钟**（可配）；超限后不再重开，记入 `late_dropped_count` 指标并在 UI 显示「存在超窗迟到事件未重算」，防止异常 Trace 永不收敛。

### ADR-007：三层隐私边界、Stub 诚实范围与改动适用矩阵
- **三层隐私边界**：
  1. **生产运行轨迹**：默认强制零正文，未知字段原值丢弃；
  2. **独立加密 Cassette（真实模型响应）**：与 Trace 物理分离的独立加密回归资产，须逐用例由所有者人工勾选授权并获项目策略批准，全审计并设 TTL，撤销后立即不可读/运行；
  3. **零授权默认：多响应 Synthetic Stub**：不含真实模型响应正文，**支持按请求指纹匹配的多响应脚本**（而非单一写死响应）。**诚实能力边界**：Stub **只能验证工具适配、Schema 序列化、参数校验、错误处理、超时重试与断言本身**，**不能验证模型驱动的分支选择与多轮推理路径**。
- **改动类型 × 评测轨道适用矩阵**：

| 变更内容 | 轨道 ① 多响应 Stub / 授权 Cassette | 轨道 ② 受控内网网关真实模型（M3） | 硬性规则 |
|---|---|---|---|
| 改工具实现 / 参数校验 / 错误处理 / 重试（模型输入与分支不变） | **多响应 Stub 与匹配 Cassette 均适用** | 可选 | 指纹与运行时兼容才复用；Stub 仅验工程逻辑 |
| 改编排分支逻辑（依赖模型响应决定路由） | **需匹配的多轮 Cassette**（单响应 Stub 不可靠） | 建议验证 | 不可把固定 Stub 通过当成分支路由验证通过 |
| 改 Prompt 模板 / 渲染变量 / 模型 / 生成参数 | **旧 Cassette 不可验证**；Stub 仅验结构 | **必须运行** | 区分 `prompt_template_hash` 与 `rendered_prompt_hash`，禁止宣称旧 Cassette 通过 |
| 改工具 Schema | 旧 Cassette 不可用，**必须重录** | 若影响工具选择/调用须运行 | `tool_schema_hash` 不匹配硬失败 |
| 仅改断言规则 | 可复用已有响应（更新断言版本） | 可选 | 标明仅断言变更 |

- **匹配与统计规范**：指纹涵盖模型/版本、`prompt_template_hash`、`rendered_prompt_hash`、生成参数、`tool_schema_hash`、规范化请求结构与适配器版本，未命中一律硬失败绝不静默调真实模型。M3 轨道 ② 显式标「非确定性」（含 `temperature=0`），默认 **`N >= 5` 独立采样**（`N < 5` 标样本不足），报告通过率与 **95% Wilson 区间**、**Pass@k**、延迟中位数/P95 及 Token 分布（成功率变化 ≥10pp 且区间不重叠标明确变化；延迟/Token >20% 标退化，同时附绝对值）；采用 **Champion-Challenger + 独立 Holdout 验证集** 防过拟合。

### ADR-008：审计诚实分级与 PostgreSQL RLS 纵深隔离
- PG append-only 审计防应用层误改、**不防高权限 DBA / 宿主机 root**；强合规可选 append-only hash-chain 校验 + 外发只读 SIEM / 对象存储 WORM 锚定。
- 企业项目隔离采用「应用层 `org_id + project_id` 校验 + **PostgreSQL RLS**」纵深防御（受限应用角色禁用 `BYPASSRLS` 与表所有权、每事务绑定租户上下文、自动化测试覆盖连接池上下文重置与跨项目阻断）。

### ADR-009：M1 本地 CLI 与 M3 受限 Worker 威胁模型、夹具密钥与 Egress Proxy
- **M1 本地 CLI / CI 执行边界**：仅在本地 CLI 或项目 CI Runner 进程内执行，面向合成样例及个人/公开项目代码，**严禁在企业服务端 API 进程内直接执行任何 Agent/夹具代码**；不宣称具备恶意代码沙箱能力。
- **M3 受限容器 Worker 威胁模型**：明确仅适用于**受信任的内部测试代码与受控命令**（防误操作与越权访问，不等同防恶意代码内核提权；不可信外部代码须部署 gVisor/Kata 并单独评审）；强制非 root、只读根 FS、单任务临时目录、无宿主敏感挂载、零 DB 凭证、无默认公网路由、超时强杀进程树。
- **夹具按任务短周期内存解密（M3）**：服务端按单任务动态封装/签发短生命周期单任务临时解密凭证，Worker 仅在内存中解密当前夹具，任务结束/超时立即擦除并吊销，永不持有主密钥或 DB 凭证。
- **Egress Proxy（M3）**：域名/IP 白名单 + 单任务 **1 MiB** 请求体上限 + 频控与总 Token 预算 + 出口元数据/策略审批摘要审计（诚实声明降低而非彻底消除 Prompt 编码外泄侧信道风险）。

### ADR-010：开源安全卫生、社区基建、规则演进与员工隐私权
- 开源仓库强制 `pre-commit` + CI 敏感词/凭据/绝对路径扫描、PR 模板零企业数据勾选、`SECURITY.md`、`CONTRIBUTING.md`、适配器开发指南、脱敏 Issue 模板与公开 Roadmap。
- **规则演进**：M1 落 **2–3 条内置高价值 Agent 规则 + 稳定函数签名**；M2 升级为可插拔规则引擎，补齐 4 条通用底座（重复失败循环、长耗时瓶颈、异常大返回体、断链/不完整 Trace）与全部 **5 条 Agent 特有规则**（不存在工具/参数 Schema 幻觉、`finish_reason=length` 截断、子 Agent 递归/扇出失控、短时间循环反复读同一匿名文件标识、越权调用未授权工具）。静音误报形成候选队列，须经 Ground Truth 回归验证后迭代。
- **员工隐私自查与删除权（M2）**：工程师可按 `actor_hash` 申请自查与删除获批项目内本人采集元数据（明示设备密钥边界与合规保留冲突，获批删除覆盖在线表、索引、缓存与备份到期策略）。

### ADR-011：无告警定位、M1 客观验收与 M1 → M2 → M3 务实分期
- 保持「调试与回归工作台」定位（无实时告警推送）；“10 倍提效”保留为长期愿景而非验收门槛。
- **M1 三项客观验收指标**：
  1. **定位点击数与耗时**：冻结 `N` 个 Ground Truth 任务与统一起点，自动埋点记录（匿名动作类别与时间，可退出清除）首次点击正确可疑 Span 的点击数、秒数与成功率，与原始日志基线对比中位数与 P90；
  2. **规则召回率与误报率**：基于公开脱敏/合成故障集（建议 `N >= 30`，含社区公开真实样本防自造题自答）按类别报告召回率、误报率、Precision 与 95% Wilson 区间；
  3. **小样本随机分组盲测**：工具组 vs 原始日志组随机分组/交叉顺序、盲评评分（建议 ≥8 人 × 3 题，不足标探索性），公开脚本与全量分布。

---

## 5. 总体系统架构（含本机 Relay、纯本地 CI、非持久化 `pending` 与 M2/M3 分层）

~~~mermaid
flowchart LR
  subgraph Workstation["工程师电脑 / 项目 CI Runner"]
    Host["原生/部分达标 OTel 宿主（阶段0实测选定）<br/>OTLP/HTTP (:4318) Protobuf(M1) / JSON(M2)"]
    Cfg[".guanwei.yaml<br/>相对路径规范化 · git_dirty · 正文永不上传"]
    Relay["本机 OTLP Relay & Enricher<br/>模板/渲染指纹富化 · 未知字段丢原值<br/>合规过滤 · 512MiB 错误优先加密缓冲"]
    LocalCI["M1 本地 CLI / 纯本地 CI 回归卡点<br/>多响应 Stub / 本地授权 Cassette<br/>(不等静默窗 · 退出码阻断 · 可选异步回传)"]
    Host --> Relay
    Cfg -.本机只读计算.-> Relay
  end

  Relay -->|"HTTPS Batch gzip / 429 指数退避"| Ingest
  LocalCI -. "CI Token 可选异步回传" .-> Ingest

  subgraph Enterprise["企业自托管环境（M1 local 127.0.0.1 / M2 只读企业版 / M3 评测完整版）"]
    Ingest["采集入口<br/>鉴权 · 限流(429) · 二次裁切 · 幂等"]
    Pending["非持久化 Pending 聚合区<br/>(内存 / Redis / PG UNLOGGED)<br/>45s 静默窗 · late_update ≤3次/15m"]
    Diagnose["全量诊断引擎（对齐 ≥500 Span/s）<br/>M1: 2-3 内置规则+签名<br/>M2: 插件引擎(4通用+5 Agent规则)"]
    TailSample["服务端尾部采样<br/>错/超时/命中全留 · 正常按策略"]
    Store["TraceStore 抽象接口"]
    DB[("PostgreSQL (V1 默认)<br/>M2 启 RLS + 分区 + 开放导出<br/>(超规模可扩展 ClickHouse)")]
    API["工作台 API & 调度服务<br/>(M2: OIDC 锁定 + 带外 15m Break-glass<br/>RBAC · OTLP/Parquet 导出 · 隐私请求 · 审计)"]
    UI["工程师调试与回归工作台<br/>(无告警 · 分页加载 · 时间倒挂/设备口径标注)"]
    Queue["M3 内部队列 / 单任务临时密钥封装"]

    subgraph SandboxNet["M3 受限内部隔离网络（无公网路由 · 无宿主敏感挂载）"]
      Eval["M3 受限 Worker（受信任内部代码）<br/>零 DB 凭证 · 内存态单任务夹具解密<br/>轨道① Cassette/Stub · 轨道② 经代理真实模型"]
    end

    Proxy["M3 独立 Egress Proxy<br/>白名单 · 1MiB 上限 · 频控/Token 预算 · 审计"]

    Ingest --> Pending
    Pending -->|"quiescent"| Diagnose
    Diagnose --> TailSample
    TailSample --> Store
    Store <--> DB
    Store <--> API
    API <--> UI
    API -->|"仅 M3 调度"| Queue
    Queue <--> Eval
    Eval -->|"仅回传结构化结果与证据"| API
    Eval -. "仅轨道②白名单" .-> Proxy
  end

  Proxy -. "获批内网模型网关" .-> InternalLLM["企业内网模型网关（可选）"]
~~~

---

## 6. 数据契约、计价、时间一致性、受控导出与 CI 模式

### 6.1 统一事件契约（完整对齐规范化指纹与时间倒挂字段）
- **传输协议**：M1 支持 **OTLP/HTTP（`:4318`，`application/x-protobuf`）**；M2 补齐 `application/json`；OTLP/gRPC（`:4317`）规划为 P1。
- **核心字段**：`org_id`、`project_id`、`collector_id`、`trace_id`、`span_id`、`parent_span_id`、`source_type`、`correlation_confidence (exact|heuristic_inferred)`、`field_sources`（逐字段标注 `native_otel|relay_enriched|heuristic_inferred`）、`adapter_name`、`adapter_version`、`schema_version`、`idempotency_key`、`started_at`（客户端墙钟）、`ingested_at`（服务端接收时间）、`duration_ms`（同进程单调时钟）、`time_inconsistency_ms`（子 Span 早于父 Span 的倒挂毫秒数）、`trace_state (collecting|quiescent|late_update)`、`late_reopen_count`、`incomplete_reason`、`truncation_count`、`status`、`kind (llm|tool|subagent|skill_load|error|unparsed_meta)`、`model`、`finish_reason`、`tokens (input|output|cache_read|cache_write|reasoning)`、`payload_bytes`、`error_category`、`cost_estimate`。
- **规范化版本指纹（本机 Relay 计算）**：`prompt_version`、`prompt_template_hash`、`rendered_prompt_hash`、`agent_config_hash`、`tool_schema_hash`、`code_commit`（短 SHA）、`git_dirty (boolean)`。
- **会话/任务与隐私（M1 可选采集，M2 汇总）**：`gen_ai.conversation.id`（映射 `session_id`）、`task_id`、`task_outcome (explicit|inferred|missing)`、`actor_hash`（本机设备密钥 HMAC；CI 场景为 `ci_runner:<pipeline_hash>`）。
- **未知字段降级（`unparsed_meta`）**：仅留 `unknown_keys[]`、`value_types[]`、`byte_sizes[]`、`parse_error_code`、`adapter_version`，原值 0 落盘。

### 6.2 五类 Token 分档计价与口径标注
- **公式**：`C_call = (T_input×P_input + T_output×P_output + T_cache_read×P_cache_read + T_cache_write×P_cache_write + T_reasoning×P_reasoning) / unit_tokens`
- 五类 Token 维护独立单价、币种（`¥ / $`）与 `pricing_version`；若供应商将 `reasoning` 包含在 `output` 中，价目表须显式声明去重规则防止双计；缺单价或用量返回部分估算或 `null`（UI 显「未定价」）。
- M1 聚焦单 Trace 精细成本；M2 新增跨 Trace `task_id` 成功任务成本，显式与推断终态分列，凡基于 `inferred` 终态计算的成本在 UI 与导出中强制标 **「基于推断终态」**；未启用企业身份映射时，按 `actor_hash` 聚合的统计在 UI 强制标 **「按采集设备统计」**。

### 6.3 时间倒挂与 Trace 完结处理
- `duration_ms` 由同进程单调时钟计算，严禁跨机墙钟相减；当检测到子 Span 早于父 Span 超过 **100ms** 时，记录 `time_inconsistency_ms`（不改原始时间戳），UI 在泳道层做可读钳制并标 **「时间倒挂告警」**，因果拓扑以 `trace_id`/`parent_span_id` 为准。
- 静默窗口默认 45s（30–60s 可配，按服务端 `ingested_at` 计），窗口内标「收集中」；届满标 `quiescent` 触发诊断与尾采样；迟到 Span 最多重开 3 次且总时长封顶 15 分钟，超限记 `late_dropped_count`。

### 6.4 开放格式受控导出（M2）
- 支持按项目导出 **OTLP JSONL**（附 `schema_version`）与 **Parquet**（含 Schema 元数据），确保反锁定无损迁出；受 RBAC + RLS、脱敏白名单、体积上限、过期链接与全量审计约束；独立加密 Cassette 正文不随普通 Trace 导出。

### 6.5 CI 回归卡点模式（破解低频，高频工程闭环）
- **纯本地默认执行**：CI 环境中 `guanwei ci check` 默认**完全离线/纯本地运行**，不依赖企业服务端、**不等待 45s 静默窗口**，本地同步执行多响应 Stub（或 CI 获批加密 Cassette）与内置诊断规则检查。
- **标准退出码阻断合并**：
  - `0`：全部断言通过且无新增阻断级规则回归；
  - `1`：断言失败或命中阻断级 Agent 故障规则（阻断 PR 合并）；
  - `2`：配置错误、Cassette 指纹未命中或夹具校验失败。
- **可选异步补传与独立凭据**：CI Runner 无 OS Keychain 与自然人身份，若需将 CI 诊断结果与规则触发统计回传服务端（喂养规则库误报率分析），采用**项目级受限 CI Token**（与个人设备凭据隔离，可单独轮换撤销）异步上传汇总指标；`actor_hash` 固定标记为 `ci_runner:<pipeline_hash>`（严禁直接上报 commit author 姓名/邮箱）。

---

## 7. 分阶段实施路线与务实 1–2 人时间盒（M1 → M2 只读 → M3 完整 GA）

> **参考人力假设**：1 名全栈主力工程师 + 0–1 名兼职安全/QA/文档支持（不含企业外部审批等待），**总计约 20 – 27 人周**。任何延期均**不降安全与验收门槛**。

### 阶段 0：宿主真实能力实测与契约锁定（1 – 2 周）
- **核心任务（决定 M1 成败的第一件事）**：完成 4 类候选宿主原生 OTel 实测矩阵 + 收集整理社区公开编程 Agent 脱敏 Trace 样本，按「完全通过 / 部分达标」锁定 M1 宿主与必填契约字段；同步落定 `TraceStore` 接口、开源安全门禁与 `SECURITY.md` / `CONTRIBUTING.md` / 模板。

### M1（V0.1 本地调试与 CLI/CI 回归闭环 · 实现 4–6 周 + 样本与盲测 2–3 周）
- **实现内容**：`compose.local.yml`（仅 `127.0.0.1`）+ `TraceStore` 接口与 PG 基础表 + OTLP/HTTP Protobuf 单编码 + 1 个阶段 0 实测宿主（支持部分达标 Relay 补字段标置信度）+ 本机 OTLP Relay & Enricher（`.guanwei.yaml` 相对路径规范化、模板/渲染分离、`git_dirty`、Dry-Run）+ 2–3 条高价值内置 Agent 规则与稳定签名 + 单 Trace 五类 Token 计价 + 纯本地 CLI/CI 回归卡点（多响应 Stub 默认 + 可选本地授权 Cassette，退出码阻断）+ 极简调试工作台。
- **M1 独立验证（2–3 周，显式计入样本与招募工期）**：构造/整理 `N >= 30` 含公开真实脱敏样本的 Ground Truth 故障集，执行三项客观验收（点击/耗时对比、规则召回/误报率与 95% Wilson 区间、≥8 人 × 3 题随机分组盲测）并公开脚本与数据。
- **止损线**：若延期，保留 CLI/CI、Protobuf、单宿主、多响应 Stub 与 2 条核心规则，裁剪 UI 锦上添花项。

### M2（V0.9 企业只读观测与治理版 · 6 – 8 周 · 提前获取真实企业用户）
- **聚焦企业第一刚需「安全地看」**：补齐 OTLP/HTTP JSON、更多宿主适配器、非持久化 `pending`（内存/Redis/PG `UNLOGGED`）+ 45s 静默窗口（`late_update` ≤3次/15m）+ 全量诊断（对齐 ≥500 Span/s 入口吞吐）+ 服务端尾采样、可插拔规则引擎（4 通用 + 5 Agent 规则 + 静音候选反馈）、跨 Trace `task_id` 成本（标推断与按设备口径）、启动锁定 OIDC + 带外双人 15m Break-glass、RBAC + PostgreSQL RLS、审计分级（可选 hash-chain/SIEM）、员工自查/删除、OTLP JSONL / Parquet 受控导出、512 MiB 错误优先缓冲与 `429` 退避、容量/分账磁盘/诊断吞吐/清理锁等待全量压测。
- **准入门禁**：全部企业安全与压测门禁通过后，开展首个受控企业只读试点，**不依赖 M3 评测 Worker 即可提前数月拿到真实企业用户反馈**。

### M3（V1.0 企业自托管完整 GA · 6 – 8 周）
- **聚焦受控企业级回归评测**：独立内部任务队列 + 单任务短周期内存态夹具密钥封装 + 受限容器 Worker（受信任内部代码威胁模型、零 DB 凭证）+ 独立 Egress Proxy（域名白名单 + 1 MiB + 频控/Token 预算审计）+ 轨道 ② 真实模型非确定性轨（`N >= 5` Wilson 区间、Pass@k）+ Champion-Challenger & Holdout 验证集 + 受控试点与 Apache-2.0 V1.0 GA 正式发布。
- **止损线**：绝不削减 OIDC/RLS/密钥/Egress 安全边界；若 M3 延期，M2 企业只读版已可独立稳定交付。

---

## 8. V1.0 GA 验收总清单

- [ ] 开源协议锁定 **Apache-2.0**；仓库完备 `pre-commit`/CI 敏感扫描、`SECURITY.md`、`CONTRIBUTING.md`、适配器指南、脱敏 Issue 模板与公开 Roadmap，发布包零企业数据。
- [ ] 阶段 0 完成宿主 OTel 真实能力实测矩阵与公开脱敏样本收集，按「完全通过/部分达标」锁定 M1 宿主；本机 OTLP Relay & Enricher 实现相对路径规范化、模板/渲染指纹分离与 `git_dirty`，正文/源码/路径 0 上传，未知字段原值 0 落盘。
- [ ] M1 完成纯本地 CLI/CI 回归卡点（退出码 `0/1/2`、不等静默窗口、独立 CI Token 与 `ci_runner:<pipeline_hash>`），并公开三项客观验收数据（点击/耗时、含真实样本 Ground Truth 召回/误报与 Wilson 区间、随机分组盲测）。
- [ ] M2 服务端 `pending` 采用非持久化存储（内存/Redis/PG `UNLOGGED`），严格按 `pending → 45s 静默窗（late_update ≤3次/15m）→ 全量诊断（≥500 Span/s）→ 服务端尾部采样` 运行；跨机倒挂 >100ms 标 `time_inconsistency_ms` 告警。
- [ ] M2 企业治理全门禁通过：启动锁定 OIDC + 初始化锁定 + 带外双人 15m Break-glass、RBAC + PostgreSQL RLS（含连接池重置）、审计分级、员工自查/删除、OTLP JSONL / Parquet 受控导出、分账磁盘与锁等待压测，以及五类 Token 计价 + 推断终态/按设备口径显式标注。
- [ ] M3 受控评测全门禁通过：生产轨迹零正文、独立加密 Cassette 逐用例授权与 TTL、多响应 Stub 诚实边界与改动适用矩阵、Worker 受信任代码威胁边界与单任务内存密钥即毁、Egress Proxy 白名单 + 1 MiB + 频控/Token 预算审计、轨道 ② `N>=5` Wilson 区间与 Champion-Challenger + Holdout。
- [ ] 工作台定位统一为「Agent 调试与回归工作台」（无实时告警推送），`/metrics` 对接企业既有告警栈。
