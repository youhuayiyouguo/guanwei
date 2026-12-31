# 观微（Guanwei）— 阶段 0 候选宿主原生 OTel 真实能力实测定案矩阵

- **实测日期**：2026-12-30
- **对应基线**：`观微-Agent调试与回归工作台-开源企业自托管版产品架构与实施方案-v1.5.md`（ADR-004 阶段 0 硬前置任务）
- **实测原则**：严格脱敏、零业务目录接触、临时空目录 + `127.0.0.1` 随机端口回环 OTLP 捕获，仅记录协议、`Content-Type`、Span 名称/父子结构与属性键名/类型，零属性值与正文落盘，实测后已清理临时目录。

---

## 一、核心结论

1. **M1 首选宿主正式定案**：**Claude Code（`2.1.352`）+ 本机 OTLP Relay & Enricher**，判定档位为 **「部分达标 + Relay 补全」**。
   - 实测在 `/v1/traces` 直接通过 **`application/x-protobuf`** 输出完整的 `claude_code.interaction → claude_code.llm_request` 父子 Span 树，且原生实测携带 `gen_ai.conversation.id`、`gen_ai.request.model`、`gen_ai.response.finish_reasons`、`input_tokens`、`output_tokens`、`cache_read_tokens`、`cache_creation_tokens` 等高价值字段。
   - 判定为「部分达标」而非「完全通过」的原因：Trace 仍为 beta、本次无工具玩具对话未测工具 Span、未见 `reasoning` token，且需要 Relay 做 token 字段归一化及敏感日志键剥离。
2. **备选宿主结论**：**Codex CLI（`0.180.0`）** 同样实测通过 `application/x-protobuf` 输出 `/v1/traces` 与 `/v1/logs`（主批 268 spans 中 97.4% 带 `parent_span_id`，日志携带 `conversation.id` + `trace_id`/`span_id`），可列为第二候选源，但本次未实测到含 token 计数的 `response.completed` 事件。
3. **关键安全验证发现（坐实 Relay 入口白名单裁切的必要性）**：
   - 实测抓包发现 Claude `/v1/logs` 出现 `user_prompt`、`response` 属性键，Codex `/v1/logs` 出现 `user.email`、`user.account_id` 身份键——证实本机 Relay **必须在入口立即执行白名单裁切/匿名化**，严禁原始载荷与自然人身份键穿透入库。

---

## 二、阶段 0 候选宿主实测矩阵

| 候选来源 | 本机版本与实测方式 | Wire 协议实测 | Span 与关键字段实测结果 | 判定档位 |
|---|---|---|---|---|
| **Claude Code** | `claude 2.1.352`；临时空目录、无工具玩具提示、禁用 session persistence | `127.0.0.1:50081`；命中 `/v1/traces`、`/v1/logs`、`/v1/metrics`；均为 **`application/x-protobuf`**（无 `Content-Encoding`） | `/v1/traces` 实测 2 spans：`claude_code.interaction`（根）→ `claude_code.llm_request`（子），均含 `trace_id`/`span_id`，子含 `parent_span_id`（1/1）。实测字段：`gen_ai.conversation.id`、`gen_ai.provider.name`、`gen_ai.request.model`、`gen_ai.response.finish_reasons`、`gen_ai.system`、`input_tokens`、`output_tokens`、`cache_read_tokens`、`cache_creation_tokens`、`stop_reason`、`session.id`。未测 tool Span（本次禁用工具）及 reasoning token；`/v1/logs` 含 `user_prompt`/`response` 键（未读值） | **部分达标（M1 首选）** |
| **Codex CLI** | `codex-cli 0.180.0`；`codex exec --ephemeral` 只读沙箱，CLI `-c` 注入 OTel | `127.0.0.1:50427`；命中 `/v1/logs`、`/v1/traces`；均为 **`application/x-protobuf`**（显式禁用 metrics） | 两批导出：268 spans（261 个含 `parent_span_id`，97.4%）+ 3-span 批次（无 `parent_span_id`），含 `codex.exec`、`thread/start` 与大量 runtime Span；Logs 含 `conversation.id` 与 `trace_id`/`span_id`，且含 `user.email`/`user.account_id` 身份键。未抓到含 token 计数的 `response.completed`，token/finish_reason/gen_ai.* 未经本机 wire 证实 | **部分达标（备选源）** |
| **GitHub Copilot** | 本机 VS Code `code` CLI 不可用，未检查或修改用户扩展 | 未实测 | 官方文档支持 `http/json`（默认）、`http/protobuf`、gRPC 及 `invoke_agent → chat/execute_tool`；所有字段待本机 wire 验证 | **未实测** |
| **自研 Python OTel SDK** | Python 3.9.6（仅临时装 `opentelemetry-proto` 解码，未跑 SDK exporter） | 未实测 | 可完全确定性输出任意约定字段，作为可控保底基准，不代表真实宿主原生能力 | **未实测（基准保底）** |
| **公开编程 Agent 样本** | 在线核验数据卡（未下载数据） | 非 OTLP wire 样本 | Nebius `SWE-rebench-openhands-trajectories`（数据卡标 CC BY 4.0，约 67,074 条多轮轨迹含 assistant/tool/action/observation），规模足以抽取 `N >= 30`；但含真实 issue/代码/观察文本，使用前须做许可复核与脱敏转换，不替代宿主实测 | **可补 Ground Truth** |

---

## 三、阶段 0 锁定后的 M1 事件契约字段表

| 契约字段 | M1 要求 | 来源与实测置信度 |
|---|---|---|
| `trace_id`, `span_id`, `parent_span_id`（根可为 `null`） | **必填**（归一化后强制） | Claude 实测 100% 完整（1/1 非根）；Codex 主批 97.4% / 合计 96.3% 含 parent 字段 |
| 时间戳、Span 名称/类型、OTel Resource（host/service/version） | **必填** | OTel 基础信号字段 |
| `gen_ai.conversation.id` | **必填**（Claude 原生实测） | Claude 2.1.352 在 interaction 与 llm_request Span 均原生实测；Codex 日志 `conversation.id` 可高置信映射 |
| `gen_ai.system`, `gen_ai.request.model`, `gen_ai.response.finish_reasons` | 可选（Claude 原生映射） | Claude 原生 wire 实测通过；其他宿主待实测 |
| `input_tokens`, `output_tokens` | 可选（失败/中断允许缺失） | Claude 原生 wire 实测；Codex 待实测完成事件 |
| `cache_read_tokens`, `cache_creation_tokens` | 可选（Relay 归一化并保留来源） | Claude 原生实测；Relay 映射至 `gen_ai.usage.cache_read.input_tokens` / `cache_write.input_tokens` |
| `reasoning_tokens` | 可选（缺失显式标注未提供） | Claude / Codex 本次 wire 均未证实 |
| `tool_name`, `tool_call_id`, tool Span | 可选（有工具调用时结构化） | 本次玩具提示未调用工具，**M1 开发前补跑 1 次只读工具调用（如 `pwd`）验证 tool Span 父子链** |
| 身份与正文（`user_prompt`, `response`, `user.email`, `user.account_id`） | **默认禁止持久化** | 本次 wire 实测均在日志键中观察到；Relay 入口必须立即 strip/drop |

> **关联率口径声明**：本次单次无工具样本观测到 Claude 非根 Span 结构关联 `1/1 (100%)`，Codex `parent_span_id` 字段存在率 `261/271 (96.3%)`；跨工具/多轮场景下的启发式关联占比目前保持 **「未知」**，待补跑带工具样本与阶段 2 `N >= 30` 样本后统计，绝不预先拍脑袋外推。

---

## 四、可复现脱敏实测步骤

1. 创建临时目录：`mktemp -d /tmp/guanwei-stage0-probe-XXXXXX`，以 Python `ThreadingHTTPServer(("127.0.0.1", 0), ...)` 绑定随机回环端口并加载 `opentelemetry-proto` 解码 `/v1/traces`、`/v1/logs`、`/v1/metrics`；脚本仅打印 Path、`Content-Type`、Span/Log/Metric 名称、ID 存在性与属性键/类型，严禁输出或落盘任何属性值与正文。
2. **Claude Code 捕获**：
   ```bash
   CLAUDE_CODE_ENABLE_TELEMETRY=1 \
   CLAUDE_CODE_ENHANCED_TELEMETRY_BETA=1 \
   OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:<port> \
   OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf \
   OTEL_TRACES_EXPORTER=otlp OTEL_LOGS_EXPORTER=otlp OTEL_METRICS_EXPORTER=otlp \
   OTEL_LOG_USER_PROMPTS=0 \
   claude -p 'Reply with the single word OK and call no tools' --tools '' --no-session-persistence --permission-mode plan
   ```
3. **Codex CLI 捕获**：
   ```bash
   codex exec --ephemeral --skip-git-repo-check -C <tmp_dir> --sandbox read-only \
     -c 'otel.environment="stage0"' -c 'otel.log_user_prompt=false' \
     -c 'otel.exporter={otlp-http={endpoint="http://127.0.0.1:<port>/v1/logs",protocol="binary"}}' \
     -c 'otel.trace_exporter={otlp-http={endpoint="http://127.0.0.1:<port>/v1/traces",protocol="binary"}}' \
     -c 'otel.metrics_exporter="none"' \
     'Reply with the single word OK and call no tools'
   ```
4. 停止本地 listener 并删除临时目录 `/tmp/guanwei-stage0-probe-*`。

---

## 五、参考依据

- Claude Code Monitoring: https://code.claude.com/docs/en/monitoring-usage
- Codex Advanced Configuration: https://learn.chatgpt.com/docs/config-file/config-advanced
- Codex OTel Implementation: https://github.com/openai/codex/blob/main/codex-rs/otel/README.md
- VS Code Agent Monitoring: https://github.com/microsoft/vscode/blob/main/extensions/copilot/docs/monitoring/agent_monitoring.md
- GitHub Copilot OTel Reference: https://docs.github.com/en/copilot/reference/enterprise-administrators/opentelemetry-reference
- Nebius SWE-rebench OpenHands Trajectories: https://huggingface.co/datasets/nebius/SWE-rebench-openhands-trajectories

---

## 六、补充实测：Claude Code 只读工具调用 Span 补测（2026-12-31，M1-R1 / YOU-5）

- **实测环境**：Node `v22.20.0`；`claude 2.1.352`；临时空目录 `mktemp -d /tmp/gw-stage0-probe-XXXXXX`；`127.0.0.1` 随机端口回环 listener；`OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf`；禁用 session persistence（`--no-session-persistence`）；`--allowedTools 'Bash(pwd)'` 只读工具调用；`OTEL_LOG_USER_PROMPTS=0`、`OTEL_LOG_TOOL_CONTENT=0`、`OTEL_LOG_TOOL_DETAILS=0`。
- **脱敏口径**：探针与解码脚本仅打印/记录 Path、`Content-Type`、负载字节数、Span 名、父子链、时长、状态码、属性**键名与类型**、事件名与属性计数；**零属性值、零正文、零身份值落盘**；实测后临时目录已删除，无任何样本进入仓库。
- **结果概述**：
  - CLI 退出码 `0`，3 个端点各 1 次请求，均为 `application/x-protobuf`：`/v1/traces`（7,737 字节）、`/v1/logs`（29,659 字节）、`/v1/metrics`（5,000 字节，4 个 metric）。
  - `/v1/traces` 共 **7 个 Span**（scope `com.anthropic.claude_code.tracing@1.0.0`，kind 均为 INTERNAL=1，status 均为 UNSET=0）：
    - 根：`claude_code.interaction`（2826 ms，无 parent）；
    - `claude_code.tool`（54 ms，parent=interaction）→ 子 Span `claude_code.tool.blocked_on_user`（2 ms）与 `claude_code.tool.execution`（51 ms）；
    - 3 × `claude_code.llm_request`（999 ms / 2126 ms / 559 ms，parent=interaction）。
  - **工具 Span 父子链实测成立**（`interaction → tool → tool.execution / tool.blocked_on_user`），修正阶段 0 首测「未测工具 Span」缺口。
  - 工具 Span 属性键（仅键名/类型）：`tool_name:string`、`tool_name_safe:string`、`gen_ai.tool.name:string`、`tool_use_id:string`、`gen_ai.tool.call.id:string`、`gen_ai.tool.type:string`、`bash_command_class:string`、`bash_argv0:string`、`gen_ai.conversation.id:string`、`gen_ai.operation.name:string`、`success:bool` 等。
  - `llm_request` 原生实测到 `gen_ai.usage.input_tokens`、`gen_ai.usage.output_tokens`、`gen_ai.usage.cache_read.input_tokens`、`gen_ai.usage.cache_write.input_tokens`、**`gen_ai.usage.reasoning.output_tokens:int`**（reasoning Token 已实测可得，Relay 直接原生映射）、`gen_ai.response.finish_reasons:array`、`gen_ai.request.model`、`stop_reason`、`cost_usd:double`，事件 `gen_ai.request.attempt`（1 个属性，未展开值）。
  - **新增敏感发现**：根 Span `claude_code.interaction` 的 attributes 中出现 `user_prompt:string` 与 `user.id:string`（此前仅见 `/v1/logs`）；`/v1/logs`（scope `com.anthropic.claude_code.events@2.1.352`，45 条记录、76 个不同属性键）含 `user_prompt`、`response`、`prompt`、`prompt_text`、`user.id` 等键。据此 M1 Relay 入口白名单覆盖 **span.attributes / resource.attributes / logs** 三处，并将 `user_prompt`、`response`、`user.email`、`user.account_id`、`user.id`、`prompt*` 等列为剥离键，原值 0 落盘。
  - Resource 属性键：`service.name`、`service.version`、`os.type`、`os.version`、`host.arch`（仅白名单保留）。
- **对 M1 契约的影响**：保持「Claude Code 部分达标 + Relay 补全」定档；Token 五类字段均可由原生 `gen_ai.usage.*` 获得（`field_sources: native_otel`），kind 由 Span 名映射为 `relay_enriched`，日志与指标在 Relay 入口安全剥离不落盘。
