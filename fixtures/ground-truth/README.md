# Ground Truth 脱敏评测夹具（YOU-6）

本目录包含观微 M1 Ground Truth 客观验收（`docs/m1-ground-truth-report.md`）使用的**100% 脱敏结构化样本**，不含任何原始轨迹正文、源码、提示词、响应、相对/绝对路径、邮箱、密钥或身份标识。

## 文件

| 文件 | 来源组 | 数量 | 说明 |
| :--- | :--- | ---: | :--- |
| `public-derived.json` | `public_derived` | 25 | 由公开 CC BY 4.0 轨迹数据集脱敏派生的结构化事件 + 透明标签 |
| `synthetic.json` | `synthetic` | 30 | 确定性生成的抽象合成正/负对照（正例、阈值/窗口近失例、健康负例） |
| 合计 | — | **55** | 满足 N ≥ 36（公开 ≥15 且合成 ≥21） |

## 公开数据集来源与许可

- **数据集**：`nebius/SWE-rebench-openhands-trajectories`（HuggingFace）
- **许可**：**CC BY 4.0**（https://creativecommons.org/licenses/by/4.0/）
- **固定 revision**：`35455389ab51bf5e2306bfd436ef72d0f98bf882`（数据卡 `license: cc-by-4.0`）
- **采样方式**：数据集为单个约 2.08 GB Parquet、17 个 Row Group；HuggingFace Datasets Server 的 rows/first-rows 接口因 row group 超过 300 MB 扫描上限不可用，故通过 HTTP Range 随机读取最后一个 Row Group（`row_group=16`，1538 行，约 45 MB 压缩列），按确定性规则抽取 25 行（全部 `AgentStuckInLoopError` 5 行、`maximum iteration` 8 行、`submit & resolved=1` 8 行、`submit & resolved=0` 2 行、`Timeout` 2 行），绝不下载全量数据集。
- **原始样本处理**：`scripts/fetch-public-gt-sample.py` 仅将原始样本输出到本地临时路径（**严禁入仓**）；`scripts/import-public-gt.mjs` 在内存中派生特征并立即丢弃原文，转换后原始临时文件必须删除。

## 可复现的脱敏转换命令

```bash
# 1) 可选：在临时 Python venv 中安装 pyarrow（仅用于 HTTP Range 读取 Parquet，不修改系统环境）
python3 -m venv /tmp/gw-gt-venv && /tmp/gw-gt-venv/bin/pip install pyarrow
/tmp/gw-gt-venv/bin/python scripts/fetch-public-gt-sample.py --out /tmp/gw-gt-raw-public.json

# 2) 脱敏转换 → fixtures/ground-truth/public-derived.json（逐条 raw→sanitized 泄漏断言）
node scripts/import-public-gt.mjs --raw /tmp/gw-gt-raw-public.json --out fixtures/ground-truth/public-derived.json

# 3) 立即删除原始临时文件与临时 venv
rm -f /tmp/gw-gt-raw-public.json && rm -rf /tmp/gw-gt-venv

# 4) 重建合成对照
node scripts/build-synthetic-gt.mjs   # → fixtures/ground-truth/synthetic.json
```

## 脱敏规则（`public-derived.json`）

- 每条样本仅保留：匿名样本 ID、`provenance`（数据集/许可/revision/row_group/row_index/row_hash/终止状态类/resolved/转换版本）、`labels`、`expected_evidence`、`spans`。
- Span 仅保留派生元数据：`span_id`（哈希）、`parent_span_id`、`kind`（llm/tool）、`name`（`derived.llm_turn` / `derived.tool.<类别>`）、匿名工具类别（`shell/editor/think/finish/task/search/other`）、`status`、粗粒度 `error_category`（`TIMEOUT/TRUNCATED/COMMAND_FAILED/PERMISSION_DENIED/FILE_NOT_FOUND/COMMAND_NOT_FOUND/TOOL_ERROR`）、`started_at`（每步 1s 确定性合成时钟）、`duration_ms`、`finish_reason`、空 `tokens`、`attributes`（仅 `anonymous_file_id` 与 `action_hash` 两个匿名哈希）、`field_sources`。
- 不保留：消息 `content`、工具参数原文、真实工具名/路径/命令、`repo`/`instance_id`/`trajectory_id`、`tool_call_id`、`model_patch`、system/user prompt。
- 导入脚本对每条样本执行泄漏断言：原始行标识、正文切片（≥24 字符）与常见敏感模式（绝对路径、邮箱、密钥样式）在输出中出现即失败。

## 标签口径（透明、可复现）

| 规则 | 公开派生样本（`public_derived`） | 合成样本（`synthetic`） |
| :--- | :--- | :--- |
| `REPEAT_FAILURE_LOOP` | 数据集终止状态为 `AgentStuckInLoopError`（5）或 `maximum iteration`（8），共 13 正例 | 规则①各触发的正例与阈值/窗口/交替类别近失负例 |
| `FINISH_REASON_LENGTH` | 数据集终止状态 `maximum iteration`（8 正例）；派生事件最终 llm Span 的 `finish_reason='length'` 为其代理（非供应商原生字段） | 显式 `length`/`max_tokens`、推断阈值正例与近失负例 |
| `REPEATED_FILE_OR_FANOUT` | 同一匿名文件标识在连续 60 次工具调用窗口内出现 ≥3 次（24 正例 / 1 负例；公共样本为单 Agent，无扇出场景） | 同文件重复读/编辑、扇出 6 子调用正例与 2 次/超窗/恰好 5 子调用等负例 |

## 诚实局限

- 公开派生事件不是宿主原生 OTel 记录；时间戳/耗时/错误类别/finish_reason 含确定性派生代理。
- 数据集终止状态标签（Stuck/Iteration）与可观测派生特征之间存在真实鸿沟：当前 `REPEAT_FAILURE_LOOP` 在公开派生样本上存在漏报（见报告第 5/6 节），按诚实科研底线如实保留。
- 样本量为 N=55 的小样本评测，指标均附 95% Wilson 区间，不代表总体 SLA。
