# 观微（Guanwei）M1 Ground Truth 客观验收报告（YOU-6）

> 本报告由 `npm run eval:ground-truth`（`scripts/eval-ground-truth.mjs`）离线确定性生成；所有指标均可由入仓脱敏 fixture 复算。
> **诚实科研底线**：如实暴露全部漏报（FN）与误报（FP），不删除难例、不修改标签；规则修复按 Red-to-Green 执行并给出修复前后对比。

## 1. 数据集、许可与样本构成

| 来源 | 数量 | 说明 |
| :--- | ---: | :--- |
| 公开 CC BY 4.0 派生（public_derived） | 25 | 数据集 `nebius/SWE-rebench-openhands-trajectories`（许可 CC BY 4.0，revision `35455389ab51bf5e2306bfd436ef72d0f98bf882`），仅保留匿名结构化派生事件与透明标签 |
| 合成正负对照（synthetic） | 30 | 100% 抽象合成样本，覆盖 3 条规则正例、阈值/窗口边界近失例与健康负例 |
| **合计 N** | **55** | 满足 N ≥ 36（公开 ≥15 且合成 ≥21） |

- 原始公开轨迹正文/源码/工具参数/路径/身份标识在 `scripts/import-public-gt.mjs` 转换时于内存中派生特征后即丢弃，入仓 fixture 仅含白名单结构化字段（详见 `fixtures/ground-truth/README.md`）。
- 公开样本派生口径为透明代理：每步 1s 合成时钟；`finish_reason=length` 为 OpenHands `maximum iteration` 的派生代理（非模型供应商原生 finish_reason）；工具名仅保留匿名类别（shell/editor/think/finish/task/search/other）；文件与动作指纹为匿名哈希。

## 2. 指标定义

- 逐规则二分类：正例 = Ground Truth 标签为 true；预测 = 内置诊断规则命中该 `rule_id`（任何触发与严重级）。
- `Recall = TP/(TP+FN)`，`Precision = TP/(TP+FP)`，`FPR = FP/(FP+TN)`。
- 置信区间为 **95% Wilson 区间**（比例型指标的精确小样本区间，非正态近似）。

## 3. 总体结果（overall，N = 55）

| 规则 | 正例 | 负例 | TP | FP | FN | TN | Recall（95% Wilson CI） | Precision（95% Wilson CI） | FPR（95% Wilson CI） |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | :--- | :--- | :--- |
| ① 工具/参数异常或重复失败循环（REPEAT_FAILURE_LOOP） | 19 | 36 | 13 | 1 | 6 | 35 | 68.4% [46.0%, 84.6%] | 92.9% [68.5%, 98.7%] | 2.8% [0.5%, 14.2%] |
| ② 长度截断 finish_reason=length（FINISH_REASON_LENGTH） | 14 | 41 | 14 | 0 | 0 | 41 | 100.0% [78.5%, 100.0%] | 100.0% [78.5%, 100.0%] | 0.0% [0.0%, 8.6%] |
| ③ 反复读同匿名文件 / 子调用扇出（REPEATED_FILE_OR_FANOUT） | 29 | 26 | 29 | 0 | 0 | 26 | 100.0% [88.3%, 100.0%] | 100.0% [88.3%, 100.0%] | 0.0% [0.0%, 12.9%] |

## 4. 分来源结果

### 4.1 公开 CC BY 4.0 派生样本（public_derived，n = 25）

| 规则 | 正例 | 负例 | TP | FP | FN | TN | Recall（95% Wilson CI） | Precision（95% Wilson CI） | FPR（95% Wilson CI） |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | :--- | :--- | :--- |
| ① 工具/参数异常或重复失败循环（REPEAT_FAILURE_LOOP） | 13 | 12 | 7 | 1 | 6 | 11 | 53.8% [29.1%, 76.8%] | 87.5% [52.9%, 97.8%] | 8.3% [1.5%, 35.4%] |
| ② 长度截断 finish_reason=length（FINISH_REASON_LENGTH） | 8 | 17 | 8 | 0 | 0 | 17 | 100.0% [67.6%, 100.0%] | 100.0% [67.6%, 100.0%] | 0.0% [0.0%, 18.4%] |
| ③ 反复读同匿名文件 / 子调用扇出（REPEATED_FILE_OR_FANOUT） | 24 | 1 | 24 | 0 | 0 | 1 | 100.0% [86.2%, 100.0%] | 100.0% [86.2%, 100.0%] | 0.0% [0.0%, 79.3%] |

### 4.2 合成正负对照样本（synthetic，n = 30）

| 规则 | 正例 | 负例 | TP | FP | FN | TN | Recall（95% Wilson CI） | Precision（95% Wilson CI） | FPR（95% Wilson CI） |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | :--- | :--- | :--- |
| ① 工具/参数异常或重复失败循环（REPEAT_FAILURE_LOOP） | 6 | 24 | 6 | 0 | 0 | 24 | 100.0% [61.0%, 100.0%] | 100.0% [61.0%, 100.0%] | 0.0% [0.0%, 13.8%] |
| ② 长度截断 finish_reason=length（FINISH_REASON_LENGTH） | 6 | 24 | 6 | 0 | 0 | 24 | 100.0% [61.0%, 100.0%] | 100.0% [61.0%, 100.0%] | 0.0% [0.0%, 13.8%] |
| ③ 反复读同匿名文件 / 子调用扇出（REPEATED_FILE_OR_FANOUT） | 5 | 25 | 5 | 0 | 0 | 25 | 100.0% [56.5%, 100.0%] | 100.0% [56.5%, 100.0%] | 0.0% [0.0%, 13.3%] |

## 5. 如实披露：当前漏报（FN）与误报（FP）明细

共 **7** 条失败项（如实保留）：

| 样本 ID | 来源 | 规则 | 类型 | 该样本全部预测命中规则 |
| :--- | :--- | :--- | :--- | :--- |
| `pub-1bd1143df6` | public_derived | REPEAT_FAILURE_LOOP | **FN** | FINISH_REASON_LENGTH, REPEATED_FILE_OR_FANOUT |
| `pub-a24e47facc` | public_derived | REPEAT_FAILURE_LOOP | **FN** | FINISH_REASON_LENGTH, REPEATED_FILE_OR_FANOUT |
| `pub-ac41c0797b` | public_derived | REPEAT_FAILURE_LOOP | **FN** | FINISH_REASON_LENGTH, REPEATED_FILE_OR_FANOUT |
| `pub-b0a77451a7` | public_derived | REPEAT_FAILURE_LOOP | **FN** | FINISH_REASON_LENGTH, REPEATED_FILE_OR_FANOUT |
| `pub-d1f0b413fc` | public_derived | REPEAT_FAILURE_LOOP | **FN** | FINISH_REASON_LENGTH, REPEATED_FILE_OR_FANOUT |
| `pub-de65de743d` | public_derived | REPEAT_FAILURE_LOOP | **FP** | REPEATED_FILE_OR_FANOUT, REPEAT_FAILURE_LOOP |
| `pub-e3b1326cf8` | public_derived | REPEAT_FAILURE_LOOP | **FN** | FINISH_REASON_LENGTH, REPEATED_FILE_OR_FANOUT |

## 6. 规则修复 Red-to-Green 前后对比（REPEAT_FAILURE_LOOP）

首轮评测暴露 `REPEAT_FAILURE_LOOP` 在公开派生样本上存在明确算法缺陷：

- **误报根因（修复前 v1）**：规则按「同一工具 + 同一错误类别在整条 Trace 内**累计** ≥3 次失败」判定，导致正常「失败 → 修改 → 再失败」的迭代调试轨迹（最终 `submit` 且部分 `resolved=1`）被误报为循环（公开样本 7 个 FP）。
- **漏报根因（修复前 v1）**：`stuck_in_loop` / `maximum iteration` 轨迹中存在两类循环形态未被捕获——① 失败类别每次不同或非连续失败的循环；② 反复执行**完全相同的工具动作**但宿主未报错误（如反复读取/执行同一命令）。
- **修复（Red-to-Green，Red proof 记录 `BUG-GT-001`：新增回归测试在旧规则下 exitCode=1 失败）**：
  1. `repeat_failure_loop` 改为**连续失败语义**：同一工具自身的调用序列中，同一 `error_category` 连续失败 ≥3 次才命中；同工具成功调用或错误类别变化即打断计数（其他工具的调用不打断）；
  2. 新增 `repeated_identical_action` 触发：同一工具携带相同匿名动作指纹 `attributes.action_hash` 连续重复 ≥4 次即命中；
  3. 公开样本导入器同步补充匿名动作指纹（仅哈希，原参数/命令/路径永不输出）与对应期望证据 Span；合成对照新增 3 条（连续相同动作正例、3 次近失负例、动作各异健康负例）。

| 口径 | 来源 | TP | FP | FN | TN | Recall | Precision | FPR |
| :--- | :--- | ---: | ---: | ---: | ---: | :--- | :--- | :--- |
| 修复前（v1 累计失败） | overall | 15 | 7 | 4 | 29 | 79.0% [56.7%, 91.5%] | 68.2% [47.3%, 83.6%] | 19.4% [9.8%, 35.0%] |
| 修复前（v1 累计失败） | public_derived | 10 | 7 | 3 | 5 | 76.9% [49.7%, 91.8%] | 58.8% [36.0%, 78.4%] | 58.3% [31.9%, 80.7%] |
| 修复前（v1 累计失败） | synthetic | 5 | 0 | 1 | 24 | 83.3% [43.6%, 97.0%] | 100.0% [56.5%, 100.0%] | 0.0% [0.0%, 13.8%] |
| 修复后（v2 连续失败 + 匿名动作） | overall | 13 | 1 | 6 | 35 | 68.4% [46.0%, 84.6%] | 92.9% [68.5%, 98.7%] | 2.8% [0.5%, 14.2%] |
| 修复后（v2 连续失败 + 匿名动作） | public_derived | 7 | 1 | 6 | 11 | 53.8% [29.1%, 76.8%] | 87.5% [52.9%, 97.8%] | 8.3% [1.5%, 35.4%] |
| 修复后（v2 连续失败 + 匿名动作） | synthetic | 6 | 0 | 0 | 24 | 100.0% [61.0%, 100.0%] | 100.0% [61.0%, 100.0%] | 0.0% [0.0%, 13.8%] |

- **权衡如实说明**：修复后 FP 由 7 降至 1（FPR 19.4% → 2.8%），Precision 由 68.2% 升至 92.9%；但 Recall 由 79.0% 变为 68.4%（公开派生样本漏报 6 条）。漏报集中在数据集级 `AgentStuckInLoopError` / `maximum iteration` 轨迹中未能从脱敏派生事件观测到「连续同错失败或连续相同动作」的样本——这是标签口径（数据集终止状态）与可观测派生特征之间的真实鸿沟，不通过删难例/改标签掩盖。
- 修复后仍保留 1 条公开派生 FP 与全部公开派生 FN（见第 5 节），供后续规则迭代与人工复核。

## 7. 公开派生样本逐条透明台账

| 样本 ID | 终止状态类 | resolved | GT: R1 | GT: R2 | GT: R3 | 预测命中 |
| :--- | :--- | ---: | :---: | :---: | :---: | :--- |
| `pub-05722f3b88` | submit | 1 | ✗ | ✗ | ✓ | REPEATED_FILE_OR_FANOUT |
| `pub-06d3c427e3` | stuck_in_loop | 0 | ✓ | ✗ | ✗ | REPEAT_FAILURE_LOOP |
| `pub-0b261bc07b` | stuck_in_loop | 0 | ✓ | ✗ | ✓ | REPEATED_FILE_OR_FANOUT, REPEAT_FAILURE_LOOP |
| `pub-1bd1143df6` | max_iteration | 0 | ✓ | ✓ | ✓ | FINISH_REASON_LENGTH, REPEATED_FILE_OR_FANOUT |
| `pub-210b08e8ed` | max_iteration | 1 | ✓ | ✓ | ✓ | FINISH_REASON_LENGTH, REPEATED_FILE_OR_FANOUT, REPEAT_FAILURE_LOOP |
| `pub-35313a54f0` | submit | 1 | ✗ | ✗ | ✓ | REPEATED_FILE_OR_FANOUT |
| `pub-3a74201232` | submit | 1 | ✗ | ✗ | ✓ | REPEATED_FILE_OR_FANOUT |
| `pub-3cc7c81e96` | timeout | 1 | ✗ | ✗ | ✓ | REPEATED_FILE_OR_FANOUT |
| `pub-5731618c02` | submit | 0 | ✗ | ✗ | ✓ | REPEATED_FILE_OR_FANOUT |
| `pub-64fada1f64` | submit | 1 | ✗ | ✗ | ✓ | REPEATED_FILE_OR_FANOUT |
| `pub-815f49fa00` | stuck_in_loop | 0 | ✓ | ✗ | ✓ | REPEATED_FILE_OR_FANOUT, REPEAT_FAILURE_LOOP |
| `pub-830a246c30` | submit | 0 | ✗ | ✗ | ✓ | REPEATED_FILE_OR_FANOUT |
| `pub-92e9ab44bd` | submit | 1 | ✗ | ✗ | ✓ | REPEATED_FILE_OR_FANOUT |
| `pub-a0daef96c6` | submit | 1 | ✗ | ✗ | ✓ | REPEATED_FILE_OR_FANOUT |
| `pub-a24e47facc` | max_iteration | 0 | ✓ | ✓ | ✓ | FINISH_REASON_LENGTH, REPEATED_FILE_OR_FANOUT |
| `pub-ac41c0797b` | max_iteration | 0 | ✓ | ✓ | ✓ | FINISH_REASON_LENGTH, REPEATED_FILE_OR_FANOUT |
| `pub-ac6f5ecdaf` | stuck_in_loop | 0 | ✓ | ✗ | ✓ | REPEATED_FILE_OR_FANOUT, REPEAT_FAILURE_LOOP |
| `pub-b0a77451a7` | max_iteration | 0 | ✓ | ✓ | ✓ | FINISH_REASON_LENGTH, REPEATED_FILE_OR_FANOUT |
| `pub-bcf7ccfcfa` | max_iteration | 0 | ✓ | ✓ | ✓ | FINISH_REASON_LENGTH, REPEATED_FILE_OR_FANOUT, REPEAT_FAILURE_LOOP |
| `pub-d1f0b413fc` | max_iteration | 1 | ✓ | ✓ | ✓ | FINISH_REASON_LENGTH, REPEATED_FILE_OR_FANOUT |
| `pub-de65de743d` | submit | 1 | ✗ | ✗ | ✓ | REPEATED_FILE_OR_FANOUT, REPEAT_FAILURE_LOOP |
| `pub-e3b1326cf8` | max_iteration | 0 | ✓ | ✓ | ✓ | FINISH_REASON_LENGTH, REPEATED_FILE_OR_FANOUT |
| `pub-e8fdd5b584` | timeout | 0 | ✗ | ✗ | ✓ | REPEATED_FILE_OR_FANOUT |
| `pub-ec1fb50254` | stuck_in_loop | 0 | ✓ | ✗ | ✓ | REPEATED_FILE_OR_FANOUT, REPEAT_FAILURE_LOOP |
| `pub-f65bd268d9` | submit | 1 | ✗ | ✗ | ✓ | REPEATED_FILE_OR_FANOUT |

## 8. 定位效率自动化基准（自动化基准，非真人盲测）

> 自动化基准（非真人盲测）：步骤数与本机处理耗时由无头脚本测量，不含人眼阅读时间；真人盲测待招募 ≥8 人执行（见 docs/m1-blind-study-protocol.md）。

- 任务数：62（来自 Ground Truth 正例规则 × 期望证据 Span；每条任务 = 定位到正确可疑 Span）；迭代次数：30；真人盲测已执行：**否**。

| 路径 | 任务数 | 成功率 | 中位步数 | P90 步数 | 中位耗时 (ms) | P90 耗时 (ms) | 诊断首点命中率 | 回退任务数 |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| A. 原始日志检索 | 62 | 100.0% | 24 | 199 | 0.001 | 0.007 | — | — |
| B. 工作台证据跳转（诊断命中 1 步，漏报回退人工逐条） | 62 | 100.0% | 1 | 12 | 0.037 | 0.065 | 88.7% | 7 |

| 来源 | 任务数 | 原始中位步数 | 原始 P90 步数 | 工作台中位步数 | 工作台 P90 步数 | 诊断首点命中率 |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| public_derived | 45 | 31 | 199 | 1 | 16 | 84.4% |
| synthetic | 17 | 1 | 2 | 1 | 1 | 100.0% |

- 解释边界：耗时为本机脚本同步处理耗时（毫秒级），**不含人眼阅读/理解时间**；步数差反映「诊断证据直达」相对「逐条日志检索」的机械操作减少；工作台路径在规则漏报时如实计入回退成本。

## 9. 真人随机分组交叉盲测（未执行）

- 状态：**未执行**（待招募 ≥8 名真实参与者 × 3 题；严禁伪造真人数据）。
- 协议：`docs/m1-blind-study-protocol.md`（随机分组 AB/BA 均衡交叉、任务顺序随机、盲评与统一计分口径）。
- 计分脚本：`scripts/score-blind-study.mjs`（`npm run score:blind-study`），含单测覆盖分组均衡/交叉/符号检验/bootstrap 区间。

## 10. 局限与诚实边界

- 公开派生样本为「脱敏派生事件」而非宿主原生 OTel 记录：时间戳/耗时/错误类别/`finish_reason` 含确定性派生代理；结论代表规则在派生特征上的表现。
- 公开样本标签口径：R1/R2 来自数据集终止状态（`AgentStuckInLoopError` / `maximum iteration`），R3 来自同匿名文件在 60 次工具调用窗口内 ≥3 次的轨迹结构；公共样本为单 Agent，无扇出场景（R3 公开负例仅 1 条，置信区间很宽）。
- N = 55 属小样本评测，所有区间均为 95% Wilson 区间；不得将点估计解读为总体 SLA。
- 本轮未在真实 PostgreSQL 16 容器上执行集成测试（本机无 Docker/PG 驱动；`npm run test:pg-live` 由 `GUANWEI_TEST_PG_URL` 门控，待环境就绪一键执行）。

## 11. 复现命令

```bash
npm run eval:ground-truth   # 离线重跑全部样本并重建本报告
npm run bench:locate        # 重建自动化定位基准 docs/m1-locate-benchmark.json
npm run score:blind-study -- --template   # 输出真人盲测空白采集模板（待招募执行）
npm run test:pg-live        # 仅当 GUANWEI_TEST_PG_URL 就绪时执行真实 PG 集成，否则干净跳过
npm run test:unit           # 全量单测（含 Ground Truth 隐私/评测/基准/盲测计分测试）
```

