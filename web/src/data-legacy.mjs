/**
 * 观微（Guanwei）100% 合成脱敏样例数据集（ADR-004）。
 *
 * 红线：
 * - 零真实企业日志、源码、内网域名、真实用户路径或凭据；
 * - 所有路径均为 synthetic:// 或 /synthetic/ 占位；
 * - unparsed_meta 仅包含 key_path / value_type / byte_size / location / parse_error_code / adapter_version。
 */

export const DATASET_VERSION = '2.0.0';

const BASE_TS = Date.UTC(2026, 11, 30, 6, 0, 0);

function at(minutes, seconds = 0) {
  return BASE_TS + minutes * 60000 + seconds * 1000;
}

export const PRICING_TABLE = {
  version: '2026.12',
  currency: 'CNY',
  rates: [
    { model: 'gw-sonnet-4.5', inputPerM: 21.6, outputPerM: 108, cacheReadPerM: 2.16, cacheWritePerM: 27, source: '内置基准' },
    { model: 'gw-codex-5', inputPerM: 14.4, outputPerM: 57.6, cacheReadPerM: 1.44, cacheWritePerM: 18, source: '内置基准' },
    { model: 'gw-deepseek-v3', inputPerM: 2, outputPerM: 8, cacheReadPerM: 0.2, cacheWritePerM: 2.5, source: '企业自定义' },
    { model: 'gw-qwen3-32b', inputPerM: 1.2, outputPerM: 4.8, cacheReadPerM: 0.12, cacheWritePerM: 1.5, source: '企业自定义' },
    { model: 'gw-gpt-5-mini', inputPerM: 5, outputPerM: 20, cacheReadPerM: 0.5, cacheWritePerM: 6.25, source: '内置基准' }
  ]
};

export const GLOBAL_HOSTS = [
  { name: 'Claude Code', adapter: 'claude-code@1.2.0', mode: 'demo', heartbeatMs: 1200, runsToday: 412 },
  { name: 'Codex', adapter: 'codex@1.1.0', mode: 'demo', heartbeatMs: 2100, runsToday: 386 },
  { name: 'Orca', adapter: 'orca@1.0.0', mode: 'demo', heartbeatMs: 900, runsToday: 294 },
  { name: 'Python OTLP', adapter: 'otlp-http@1.0.0', mode: 'demo', heartbeatMs: 1600, runsToday: 192 }
];

const SYNTHETIC_PARTITIONS = [
  { name: 'spans_2026_12_30', status: 'active', sizeMb: 412, rows: 182400, expiresAt: '2027-01-29' },
  { name: 'spans_2026_11_30', status: 'expiring', sizeMb: 508, rows: 221000, expiresAt: '2026-12-31' },
  { name: 'spans_2026_11_15', status: 'expired', sizeMb: 396, rows: 176500, expiresAt: '2026-12-15' }
];

const SYNTHETIC_EGRESS = {
  defaultPolicy: 'deny',
  mode: '独立 Egress Proxy（默认全拒）',
  allowlist: [
    { host: 'llm-gateway.synthetic.example', port: 443, purpose: '企业内网模型网关', addedBy: 'Org Admin', addedAt: '2026-12-18' },
    { host: 'eval-fixtures.synthetic.example', port: 443, purpose: '脱敏夹具只读仓库', addedBy: 'Org Admin', addedAt: '2026-12-20' }
  ],
  auditLogCount: 1284
};

function makePolicies(retentionDays = 30) {
  return {
    retention: {
      days: retentionDays,
      partitionMode: '时间范围分区（按日）',
      schedule: '每日 04:00 定时清理作业',
      lockNote: '分区解绑与分批清理期间可能产生短暂锁等待，不承诺零锁表',
      partitions: SYNTHETIC_PARTITIONS.map((p) => ({ ...p })),
      cleanupJob: {
        lastRunAt: '2026-12-30T04:00:00Z',
        removedPartitions: 2,
        durationMs: 18400,
        result: 'success',
        note: '分批解绑 + 清理；样例锁等待 120ms，实测以压测为准'
      }
    },
    egress: {
      ...SYNTHETIC_EGRESS,
      allowlist: SYNTHETIC_EGRESS.allowlist.map((item) => ({ ...item }))
    },
    auth: {
      localContract: 'DEPLOY_MODE=local 仅绑定 127.0.0.1，仅装载合成样例，禁止跨机共享',
      enterpriseContract: 'DEPLOY_MODE=enterprise 启动期锁定企业 OIDC，控制台不可关闭或降级',
      breakGlass: 'Break-glass 仅用于首次初始化与 OIDC 故障应急，一次性强凭据 + 高优先级不可篡改审计'
    }
  };
}

const UNPARSED_SAMPLE = {
  entries: [
    {
      key_path: 'host_ext.experimental_blob_v9',
      value_type: 'string',
      byte_size: 40,
      location: 'root.host_ext.experimental_blob_v9',
      parse_error_code: 'UNKNOWN_FIELD_DROPPED',
      adapter_version: 'claude-code@1.2.0'
    }
  ]
};

const PROJECT_CODE_COPILOT = {
  id: 'code-copilot',
  name: '代码研发助手',
  owner: '研发组',
  subtitle: '编码 Agent 的规划、改码、测试与评审链路调试',
  hosts: [
    { name: 'Claude Code', adapter: 'claude-code@1.2.0', mode: 'demo', heartbeatMs: 1200, online: true },
    { name: 'Codex', adapter: 'codex@1.1.0', mode: 'demo', heartbeatMs: 2100, online: true },
    { name: 'Orca', adapter: 'orca@1.0.0', mode: 'demo', heartbeatMs: 900, online: true },
    { name: 'Python OTLP', adapter: 'otlp-http@1.0.0', mode: 'demo', heartbeatMs: 1600, online: true }
  ],
  pricing: PRICING_TABLE,
  policies: makePolicies(30),
  runs: [
    {
      id: 'run_cc_lock_01',
      projectId: 'code-copilot',
      title: '修复支付回调幂等校验并发锁',
      host: 'Claude Code',
      protocol: 'claude-code-jsonl',
      model: 'gw-sonnet-4.5',
      status: 'error',
      startedAtMs: at(7, 22),
      durationMs: 14200,
      tokens: { in: 27400, out: 3100, cache_read: 17100, cache_write: 0, reasoning: 600 },
      cost: { amount: 0.96, currency: 'CNY' },
      baseline: { ref: '同任务 24 次正常样本', sampleCount: 24, avgDurationMs: 7400, stdDurationMs: 620, avgTokens: 16200, avgCostCny: 0.31 },
      spans: [
        { id: 'sp_cc_01', parentId: null, name: '任务规划与上下文读取', kind: 'llm', startMs: 0, durationMs: 1650, status: 'ok', model: 'gw-sonnet-4.5', tokens: { in: 6420, out: 820, cache_read: 4100 }, summary: '读取任务描述并加载项目编码规范，命中 64% 提示词缓存。' },
        { id: 'sp_cc_02', parentId: 'sp_cc_01', name: 'skill:sop-build 加载规范', kind: 'skill_load', toolName: 'skill_load', startMs: 1700, durationMs: 45, status: 'ok', payloadBytes: 1820, summary: '成功加载工程构建规范，确认需要隔离分支与单测验证。' },
        { id: 'sp_cc_03', parentId: 'sp_cc_01', name: 'read_file: payment_lock.ts', kind: 'tool', toolName: 'read_file', startMs: 1800, durationMs: 120, status: 'ok', payloadBytes: 4820, summary: '读取目标锁逻辑文件元数据（synthetic://repo/payment_lock.ts，默认不保存源码正文）。' },
        { id: 'sp_cc_04', parentId: null, name: '生成并发锁修复方案', kind: 'llm', startMs: 2100, durationMs: 1980, status: 'ok', model: 'gw-sonnet-4.5', tokens: { in: 8910, out: 1140, cache_read: 5200 }, summary: '输出分布式锁续期与幂等键改造方案。' },
        { id: 'sp_cc_05', parentId: 'sp_cc_04', name: 'edit_file: payment_lock.ts (第 1 次)', kind: 'tool', toolName: 'edit_file', startMs: 4300, durationMs: 410, status: 'error', errorCategory: 'TS2345', payloadBytes: 640, summary: '写入变更后触发 TypeScript 类型校验失败（错误码 TS2345）。' },
        { id: 'sp_cc_06', parentId: 'sp_cc_04', name: 'edit_file: payment_lock.ts (第 2 次)', kind: 'tool', toolName: 'edit_file', startMs: 5100, durationMs: 390, status: 'error', errorCategory: 'TS2345', payloadBytes: 640, summary: '未检查上游接口类型直接重试修改，再次报相同错误 TS2345。' },
        { id: 'sp_cc_07', parentId: 'sp_cc_04', name: 'edit_file: payment_lock.ts (第 3 次)', kind: 'tool', toolName: 'edit_file', startMs: 6000, durationMs: 430, status: 'error', errorCategory: 'TS2345', payloadBytes: 720, unparsedMeta: UNPARSED_SAMPLE, summary: '第 3 次触发同一错误并命中重复失败循环；宿主新增未知字段原值已丢弃，仅保留元信息。' },
        { id: 'sp_cc_08', parentId: null, name: '重新定位类型定义并修正', kind: 'llm', startMs: 6700, durationMs: 2450, status: 'ok', model: 'gw-sonnet-4.5', tokens: { in: 11400, out: 960, cache_read: 7800 }, summary: '补读接口声明后修正返回类型，消除编译报错。' },
        { id: 'sp_cc_09', parentId: 'sp_cc_08', name: 'run_command: npm test', kind: 'tool', toolName: 'run_command', startMs: 9300, durationMs: 4900, status: 'ok', payloadBytes: 3120, summary: '执行单元测试全部通过（退出码 0）。' }
      ]
    },
    {
      id: 'run_cc_points_02',
      projectId: 'code-copilot',
      title: '重构会员积分对账定时任务',
      host: 'Codex',
      protocol: 'codex-jsonl',
      model: 'gw-codex-5',
      status: 'warn',
      startedAtMs: at(3, 10),
      durationMs: 12400,
      tokens: { in: 21500, out: 4100, cache_read: 9800, cache_write: 0, reasoning: 0 },
      cost: { amount: 0.56, currency: 'CNY' },
      baseline: { ref: '同任务 18 次正常样本', sampleCount: 18, avgDurationMs: 8900, stdDurationMs: 740, avgTokens: 15800, avgCostCny: 0.21 },
      spans: [
        { id: 'sp_pt_01', parentId: null, name: '主规划拆解并行任务', kind: 'llm', startMs: 0, durationMs: 1420, status: 'ok', model: 'gw-codex-5', tokens: { in: 3200, out: 580 }, summary: '将对账重构拆分为“代码检索”与“表结构审查”两路并行子任务。' },
        { id: 'sp_pt_02', parentId: 'sp_pt_01', name: '子智能体：代码依赖检索', kind: 'subagent', startMs: 1700, durationMs: 4200, status: 'ok', tokens: { in: 4100, out: 940 }, summary: '并行检索积分服务所有调用点，正常返回。' },
        { id: 'sp_pt_03', parentId: 'sp_pt_02', name: 'mcp:repo_grep', kind: 'tool', toolName: 'repo_grep', startMs: 2100, durationMs: 880, status: 'ok', payloadBytes: 6400, summary: 'MCP 检索命中 12 处调用，返回体正常（6.3 KB）。' },
        { id: 'sp_pt_04', parentId: 'sp_pt_01', name: '子智能体：SQL 与索引审查', kind: 'subagent', startMs: 1750, durationMs: 5100, status: 'ok', tokens: { in: 5800, out: 1210 }, summary: '并行审查对账 SQL 执行计划。' },
        { id: 'sp_pt_05', parentId: 'sp_pt_04', name: 'mcp:query_schema_explain', kind: 'tool', toolName: 'query_schema_explain', startMs: 2400, durationMs: 1920, status: 'warn', payloadBytes: 42000, summary: '单次返回 41.0 KB 执行计划，导致下一轮综合推理输入 Token 激增至 12,600。' },
        { id: 'sp_pt_06', parentId: null, name: '汇总并行结果并输出 Diff', kind: 'llm', startMs: 7100, durationMs: 3650, status: 'ok', model: 'gw-codex-5', tokens: { in: 12600, out: 1890 }, summary: '消费全部子任务结果生成最终补丁。' },
        { id: 'sp_pt_07', parentId: 'sp_pt_06', name: 'run_tests: points.spec.ts', kind: 'tool', toolName: 'run_tests', startMs: 10900, durationMs: 1450, status: 'ok', payloadBytes: 2150, summary: '回归单测执行通过。' }
      ]
    },
    {
      id: 'run_cc_release_03',
      projectId: 'code-copilot',
      title: '生成本周接口变更影响评估报告',
      host: 'Orca',
      protocol: 'orca-export',
      model: 'gw-deepseek-v3',
      status: 'warn',
      startedAtMs: at(-45, 44),
      durationMs: 11200,
      tokens: { in: 12400, out: 2400, cache_read: 2100, cache_write: 0, reasoning: 0 },
      cost: { amount: 0.04, currency: 'CNY' },
      baseline: { ref: '同任务 15 次正常样本', sampleCount: 15, avgDurationMs: 5100, stdDurationMs: 480, avgTokens: 13200, avgCostCny: 0.07 },
      spans: [
        { id: 'sp_or_01', parentId: null, name: '汇总本周 PR 变更范围', kind: 'llm', startMs: 0, durationMs: 1100, status: 'ok', model: 'gw-deepseek-v3', tokens: { in: 4200, out: 620 }, summary: '解析 9 个合并请求的接口契约元数据。' },
        { id: 'sp_or_02', parentId: 'sp_or_01', name: 'Orca 派发：跨服务依赖分析', kind: 'subagent', startMs: 1200, durationMs: 8420, status: 'warn', tokens: { in: 6800, out: 1150 }, summary: '单步耗时 8.42s（占全链路 75%），为主要延迟瓶颈。' },
        { id: 'sp_or_03', parentId: null, name: '输出结构化影响清单', kind: 'llm', startMs: 9700, durationMs: 1480, status: 'ok', model: 'gw-deepseek-v3', tokens: { in: 1400, out: 630 }, summary: '按风险等级生成发布核对清单。' }
      ]
    },
    {
      id: 'run_cc_otlp_04',
      projectId: 'code-copilot',
      title: '商品目录接口自动归因与自检',
      host: 'Python OTLP',
      protocol: 'otlp-http-protobuf',
      model: 'gw-gpt-5-mini',
      status: 'ok',
      startedAtMs: at(-68, 9),
      durationMs: 2320,
      tokens: { in: 3240, out: 680, cache_read: 0, cache_write: 0, reasoning: 0 },
      cost: { amount: 0.03, currency: 'CNY' },
      baseline: { ref: '同任务 30 次正常样本', sampleCount: 30, avgDurationMs: 2450, stdDurationMs: 210, avgTokens: 4100, avgCostCny: 0.03 },
      spans: [
        { id: 'sp_ot_01', parentId: null, name: 'gen_ai.chat 意图路由', kind: 'llm', startMs: 0, durationMs: 1480, status: 'ok', model: 'gw-gpt-5-mini', tokens: { in: 2420, out: 380 }, summary: '通过 OTLP/HTTP 上报，耗时与 Token 均在基线内。' },
        { id: 'sp_ot_02', parentId: 'sp_ot_01', name: 'mcp:query_catalog_health', kind: 'tool', toolName: 'query_catalog_health', startMs: 1520, durationMs: 420, status: 'ok', payloadBytes: 4200, summary: '返回目录健康摘要（4.1 KB）。' },
        { id: 'sp_ot_03', parentId: null, name: '生成诊断回复', kind: 'llm', startMs: 1960, durationMs: 360, status: 'ok', model: 'gw-gpt-5-mini', tokens: { in: 820, out: 300 }, summary: '输出精简排查结论。' }
      ]
    },
    {
      id: 'run_cc_broken_05',
      projectId: 'code-copilot',
      title: '校验发布流水线依赖图（断链样例）',
      host: 'Claude Code',
      protocol: 'claude-code-jsonl',
      model: 'gw-sonnet-4.5',
      status: 'warn',
      startedAtMs: at(-2 * 24 * 60 + 18),
      durationMs: 5400,
      tokens: { in: 8200, out: 900, cache_read: 1200, cache_write: 0, reasoning: 0 },
      cost: { amount: 0.27, currency: 'CNY' },
      baseline: { ref: '同任务 12 次正常样本', sampleCount: 12, avgDurationMs: 4100, stdDurationMs: 380, avgTokens: 7600, avgCostCny: 0.22 },
      spans: [
        { id: 'sp_br_01', parentId: null, name: '解析发布流水线配置', kind: 'llm', startMs: 0, durationMs: 1200, status: 'ok', model: 'gw-sonnet-4.5', tokens: { in: 3200, out: 420 }, summary: '读取流水线依赖元数据并规范化。' },
        { id: 'sp_br_02', parentId: 'sp_missing_parent_99', name: 'verify_dependency_graph（父 Span 缺失）', kind: 'tool', toolName: 'verify_dependency_graph', startMs: 1300, durationMs: 900, status: 'error', errorCategory: 'ETIMEDOUT', payloadBytes: 760, summary: '父 Span 未随本批次上报，按断链缺口呈现，绝不伪造父节点。' },
        { id: 'sp_br_03', parentId: 'sp_br_01', name: 'catalog_lookup 依赖版本', kind: 'tool', toolName: 'catalog_lookup', startMs: 900, durationMs: 300, status: 'ok', payloadBytes: 1500, summary: '查询依赖版本索引。' },
        { id: 'sp_br_04', parentId: null, name: '汇总依赖风险', kind: 'llm', startMs: 2200, durationMs: 1400, status: 'ok', model: 'gw-sonnet-4.5', tokens: { in: 2600, out: 280 }, summary: '生成依赖风险清单。' },
        { id: 'sp_br_05', parentId: 'sp_br_04', name: 'render_report（迟到乱序样例）', kind: 'tool', toolName: 'render_report', startMs: 1800, durationMs: 400, status: 'ok', payloadBytes: 900, summary: '该步骤开始时间早于父 Span（2200ms），属于迟到/乱序上报。' }
      ]
    },
    {
      id: 'run_cc_unpriced_06',
      projectId: 'code-copilot',
      title: '私有化部署审计脚本问答',
      host: 'Orca',
      protocol: 'orca-export',
      model: 'gw-internal-unpriced',
      status: 'ok',
      startedAtMs: at(-9 * 24 * 60 + 33),
      durationMs: 3200,
      tokens: { in: 6400, out: 1100, cache_read: 800, cache_write: 0, reasoning: 0 },
      cost: null,
      baseline: { ref: '同任务 9 次正常样本', sampleCount: 9, avgDurationMs: 3400, stdDurationMs: 320, avgTokens: 7200, avgCostCny: null },
      spans: [
        { id: 'sp_up_01', parentId: null, name: '检索审计脚本目录', kind: 'llm', startMs: 0, durationMs: 1100, status: 'ok', model: 'gw-internal-unpriced', tokens: { in: 3600, out: 520 }, summary: '该模型未在价目表中登记，费用展示为“未定价”。' },
        { id: 'sp_up_02', parentId: 'sp_up_01', name: 'mcp:list_audit_scripts', kind: 'tool', toolName: 'list_audit_scripts', startMs: 1200, durationMs: 480, status: 'ok', payloadBytes: 2400, summary: '返回脚本目录元数据（2.3 KB）。' },
        { id: 'sp_up_03', parentId: null, name: '生成答复摘要', kind: 'llm', startMs: 1760, durationMs: 1440, status: 'ok', model: 'gw-internal-unpriced', tokens: { in: 2800, out: 580 }, summary: '输出审计脚本问答摘要。' }
      ]
    }
  ],
  evals: {
    baselineRef: 'v1.4-baseline',
    candidateRef: 'v1.5-typecheck-guard',
    summary: { passRateBefore: 78, passRateAfter: 96, avgDurationBeforeMs: 9400, avgDurationAfterMs: 6100, avgCostBefore: 0.64, avgCostAfter: 0.38 },
    cases: [
      {
        id: 'case_cc_01',
        title: '防复发：阻止 edit_file 连续 TS2345 失败循环',
        runId: 'run_cc_lock_01',
        networkMode: 'strict_offline',
        quotas: { timeoutSec: 60, memoryMb: 512, cpuCores: 1, pidsMax: 64 },
        baseline: { ref: 'v1.4-baseline', passRate: 78, durationSamplesMs: [8900, 9400, 9700], tokenSamples: [31000, 32200, 31800] },
        candidate: { ref: 'v1.5-typecheck-guard', passRate: 96, durationSamplesMs: [5900, 6100, 6000], tokenSamples: [18200, 19000, 18600] },
        assertions: [
          { id: 'as_cc_1', name: '连续同类报错次数 < 3', passed: true, evidence: '实测 0 次连续失败（基线为 3 次）', runId: 'run_cc_lock_01', spanId: 'sp_cc_07' },
          { id: 'as_cc_2', name: '端到端耗时 <= 15s', passed: true, evidence: '3 次采样均值 6.00s（σ = 0.08s）', runId: 'run_cc_lock_01', spanId: 'sp_cc_09' },
          { id: 'as_cc_3', name: '无跳过测试或空断言', passed: true, evidence: '确定性 Diff 审计 0 项违规', runId: 'run_cc_lock_01', spanId: null }
        ]
      },
      {
        id: 'case_cc_02',
        title: '防膨胀：限制 MCP 工具单次返回体与上下文 Token',
        runId: 'run_cc_points_02',
        networkMode: 'strict_offline',
        quotas: { timeoutSec: 45, memoryMb: 512, cpuCores: 1, pidsMax: 64 },
        baseline: { ref: 'v1.4-baseline', passRate: 72, durationSamplesMs: [11200, 11800, 11500], tokenSamples: [30400, 31200, 30800] },
        candidate: { ref: 'v1.5-typecheck-guard', passRate: 94, durationSamplesMs: [5100, 5300, 5200], tokenSamples: [16600, 17100, 16900] },
        assertions: [
          { id: 'as_cc_4', name: '单步工具返回体 < 20KB', passed: true, evidence: '最大返回体 8.2 KB（原 41.0 KB）', runId: 'run_cc_points_02', spanId: 'sp_pt_05' },
          { id: 'as_cc_5', name: '全链路总 Token <= 25,000', passed: true, evidence: '均值 16,900 Tokens', runId: 'run_cc_points_02', spanId: 'sp_pt_06' }
        ]
      },
      {
        id: 'case_cc_03',
        title: '延迟守护：Orca 并行子任务汇合耗时回归',
        runId: 'run_cc_release_03',
        networkMode: 'egress_allowlist',
        quotas: { timeoutSec: 90, memoryMb: 1024, cpuCores: 2, pidsMax: 64 },
        baseline: { ref: 'v1.4-baseline', passRate: 67, durationSamplesMs: [8200, 8400, 8300], tokenSamples: [14600, 15000, 14800] },
        candidate: { ref: 'v1.5-typecheck-guard', passRate: 67, durationSamplesMs: [8100, 8420, 8150], tokenSamples: [14700, 14950, 14820] },
        assertions: [
          { id: 'as_cc_6', name: '全链路耗时 <= 8,000ms', passed: false, evidence: '第 2 次采样耗时 8.42s 超出阈值 420ms', runId: 'run_cc_release_03', spanId: 'sp_or_02' },
          { id: 'as_cc_7', name: '出口代理仅放行获批内网网关', passed: true, evidence: 'Egress Proxy 审计 0 次越权请求', runId: 'run_cc_release_03', spanId: null }
        ]
      }
    ]
  },
  assets: [
    { name: 'mcp:query_schema_explain', kind: 'MCP Schema', tokens: 4680, limit: 3000, drift: 'drifted', note: '常驻上下文偏胖，建议拆分高频只读工具' },
    { name: 'mcp:repo_grep', kind: 'MCP Schema', tokens: 1420, limit: 3000, drift: 'none', note: '体积合理，结构精简' },
    { name: 'skill:sop-build', kind: 'Agent Skill', tokens: 840, limit: 2000, drift: 'none', note: 'Frontmatter 规范，无触发词冲突' },
    { name: 'skill:sop-verify', kind: 'Agent Skill', tokens: 960, limit: 2000, drift: 'none', note: '已同步至 3 个宿主，零哈希漂移' }
  ]
};

const PROJECT_ORDER_AGENT = {
  id: 'order-agent',
  name: '订单客服智能体',
  owner: '交易组',
  subtitle: '退款查询、物流催单与多仓库存的客服 Agent 归因',
  hosts: [
    { name: 'Claude Code', adapter: 'claude-code@1.2.0', mode: 'demo', heartbeatMs: 2400, online: true },
    { name: 'Codex', adapter: 'codex@1.1.0', mode: 'demo', heartbeatMs: 3100, online: true },
    { name: 'Orca', adapter: 'orca@1.0.0', mode: 'demo', heartbeatMs: 1700, online: true },
    { name: 'Python OTLP', adapter: 'otlp-http@1.0.0', mode: 'demo', heartbeatMs: 800, online: true }
  ],
  pricing: PRICING_TABLE,
  policies: makePolicies(14),
  runs: [
    {
      id: 'run_od_refund_01',
      projectId: 'order-agent',
      title: '排查客户工单退款状态查询超时',
      host: 'Python OTLP',
      protocol: 'otlp-http-protobuf',
      model: 'gw-qwen3-32b',
      status: 'error',
      startedAtMs: at(12, 5),
      durationMs: 10800,
      tokens: { in: 5400, out: 640, cache_read: 1200, cache_write: 0, reasoning: 0 },
      cost: { amount: 0.01, currency: 'CNY' },
      baseline: { ref: '同任务 40 次正常样本', sampleCount: 40, avgDurationMs: 2200, stdDurationMs: 260, avgTokens: 3100, avgCostCny: 0.01 },
      spans: [
        { id: 'sp_od_01', parentId: null, name: '识别工单意图与订单号', kind: 'llm', startMs: 0, durationMs: 620, status: 'ok', model: 'gw-qwen3-32b', tokens: { in: 1400, out: 180 }, summary: '提取结构化查询意图，客户隐私字段已于采集端脱敏。' },
        { id: 'sp_od_02', parentId: 'sp_od_01', name: 'mcp:refund_ledger_query (第 1 次)', kind: 'tool', toolName: 'refund_ledger_query', startMs: 680, durationMs: 3050, status: 'error', errorCategory: 'TIMEOUT', payloadBytes: 512, summary: '超过 3000ms 接口超时阈值。' },
        { id: 'sp_od_03', parentId: 'sp_od_01', name: 'mcp:refund_ledger_query (第 2 次)', kind: 'tool', toolName: 'refund_ledger_query', startMs: 3820, durationMs: 3040, status: 'error', errorCategory: 'TIMEOUT', payloadBytes: 512, summary: '未做降级直接重试同一超时接口。' },
        { id: 'sp_od_04', parentId: 'sp_od_01', name: 'mcp:refund_ledger_query (第 3 次)', kind: 'tool', toolName: 'refund_ledger_query', startMs: 6950, durationMs: 3050, status: 'error', errorCategory: 'TIMEOUT', payloadBytes: 512, summary: '第 3 次重复超时，命中重复失败循环规则。' },
        { id: 'sp_od_05', parentId: null, name: '转人工工单兜底回复', kind: 'llm', startMs: 10050, durationMs: 650, status: 'ok', model: 'gw-qwen3-32b', tokens: { in: 2800, out: 320 }, summary: '生成转人工受理提示。' }
      ]
    },
    {
      id: 'run_od_kb_02',
      projectId: 'order-agent',
      title: '物流异常催单的多仓库存同步',
      host: 'Python OTLP',
      protocol: 'otlp-http-protobuf',
      model: 'gw-qwen3-32b',
      status: 'warn',
      startedAtMs: at(8, 38),
      durationMs: 30200,
      tokens: { in: 41200, out: 3800, cache_read: 9000, cache_write: 0, reasoning: 500 },
      cost: { amount: 0.08, currency: 'CNY' },
      baseline: { ref: '同任务 21 次正常样本', sampleCount: 21, avgDurationMs: 8400, stdDurationMs: 900, avgTokens: 14800, avgCostCny: 0.03 },
      spans: [
        { id: 'sp_od_06', parentId: null, name: '识别物流异常催单意图', kind: 'llm', startMs: 0, durationMs: 900, status: 'ok', model: 'gw-qwen3-32b', tokens: { in: 2200, out: 260 }, summary: '解析订单号与物流异常类型。' },
        { id: 'sp_od_07', parentId: 'sp_od_06', name: 'mcp:kb_search 商品知识库检索', kind: 'tool', toolName: 'kb_search', startMs: 950, durationMs: 2100, status: 'warn', payloadBytes: 1840000, summary: '单次返回 1.84 MB 原始文本，86% 是折叠菜单噪声，撑爆了下一轮上下文。' },
        { id: 'sp_od_08', parentId: 'sp_od_06', name: '外部 ERP 库存同步（并行子任务）', kind: 'subagent', startMs: 3100, durationMs: 18400, status: 'warn', tokens: { in: 6200, out: 800 }, summary: '外部 ERP 库存同步单步耗时 18.4s，占总时长 61%。' },
        { id: 'sp_od_09', parentId: null, name: '汇总库存并回复用户', kind: 'llm', startMs: 21600, durationMs: 8600, status: 'ok', model: 'gw-qwen3-32b', tokens: { in: 32800, out: 2740, cache_read: 9000 }, summary: '消费膨胀后的上下文生成回复。' }
      ]
    },
    {
      id: 'run_od_cycle_03',
      projectId: 'order-agent',
      title: '会员积分兑换查询（循环引用样例）',
      host: 'Orca',
      protocol: 'orca-export',
      model: 'gw-deepseek-v3',
      status: 'warn',
      startedAtMs: at(2, 12),
      durationMs: 4200,
      tokens: { in: 9800, out: 1100, cache_read: 600, cache_write: 0, reasoning: 0 },
      cost: { amount: 0.03, currency: 'CNY' },
      baseline: { ref: '同任务 16 次正常样本', sampleCount: 16, avgDurationMs: 2800, stdDurationMs: 300, avgTokens: 8200, avgCostCny: 0.02 },
      spans: [
        { id: 'sp_od_10', parentId: 'sp_od_11', name: '会员积分兑换查询（A）', kind: 'llm', startMs: 0, durationMs: 1800, status: 'ok', model: 'gw-deepseek-v3', tokens: { in: 4200, out: 520 }, summary: '与父步骤形成循环引用，演示安全中断。' },
        { id: 'sp_od_11', parentId: 'sp_od_10', name: '积分根因聚合（B）', kind: 'subagent', startMs: 400, durationMs: 1500, status: 'ok', tokens: { in: 2600, out: 320 }, summary: '根因聚合子智能体。' },
        { id: 'sp_od_12', parentId: 'sp_od_11', name: 'mcp:points_ledger', kind: 'tool', toolName: 'points_ledger', startMs: 700, durationMs: 600, status: 'ok', payloadBytes: 3200, summary: '查询积分流水元数据。' },
        { id: 'sp_od_13', parentId: null, name: '生成回复', kind: 'llm', startMs: 3000, durationMs: 1200, status: 'ok', model: 'gw-deepseek-v3', tokens: { in: 1600, out: 220 }, summary: '生成最终答复。' },
        { id: 'sp_od_14', parentId: 'sp_od_13', name: 'render_template（迟到乱序样例）', kind: 'tool', toolName: 'render_template', startMs: 2800, durationMs: 300, status: 'ok', payloadBytes: 900, summary: '开始时间早于父 Span，属于迟到/乱序上报。' }
      ]
    },
    {
      id: 'run_od_ok_04',
      projectId: 'order-agent',
      title: '常规物流查询 · 订单 #SO-20517',
      host: 'Claude Code',
      protocol: 'claude-code-jsonl',
      model: 'gw-gpt-5-mini',
      status: 'ok',
      startedAtMs: at(-3 * 24 * 60 + 5),
      durationMs: 2300,
      tokens: { in: 3600, out: 520, cache_read: 400, cache_write: 0, reasoning: 0 },
      cost: { amount: 0.02, currency: 'CNY' },
      baseline: { ref: '同任务 35 次正常样本', sampleCount: 35, avgDurationMs: 2400, stdDurationMs: 180, avgTokens: 3900, avgCostCny: 0.02 },
      spans: [
        { id: 'sp_od_15', parentId: null, name: '解析订单与运单意图', kind: 'llm', startMs: 0, durationMs: 800, status: 'ok', model: 'gw-gpt-5-mini', tokens: { in: 1600, out: 220 }, summary: '识别物流查询意图。' },
        { id: 'sp_od_16', parentId: 'sp_od_15', name: 'mcp:logistics_track', kind: 'tool', toolName: 'logistics_track', startMs: 850, durationMs: 600, status: 'ok', payloadBytes: 2600, summary: '返回运单轨迹摘要（2.5 KB）。' },
        { id: 'sp_od_17', parentId: null, name: '生成物流回复', kind: 'llm', startMs: 1500, durationMs: 800, status: 'ok', model: 'gw-gpt-5-mini', tokens: { in: 2000, out: 300 }, summary: '输出物流进展说明。' }
      ]
    }
  ],
  evals: {
    baselineRef: 'v2.0-baseline',
    candidateRef: 'v2.1-timeout-fallback',
    summary: { passRateBefore: 89, passRateAfter: 99, avgDurationBeforeMs: 5200, avgDurationAfterMs: 2600, avgCostBefore: 0.05, avgCostAfter: 0.03 },
    cases: [
      {
        id: 'case_od_01',
        title: '防重试：退款接口超时即刻降级转人工',
        runId: 'run_od_refund_01',
        networkMode: 'strict_offline',
        quotas: { timeoutSec: 30, memoryMb: 512, cpuCores: 1, pidsMax: 64 },
        baseline: { ref: 'v2.0-baseline', passRate: 67, durationSamplesMs: [7400, 7600, 7500], tokenSamples: [5200, 5400, 5300] },
        candidate: { ref: 'v2.1-timeout-fallback', passRate: 100, durationSamplesMs: [2500, 2600, 2550], tokenSamples: [2000, 2100, 2050] },
        assertions: [
          { id: 'as_od_1', name: '单工具连续超时重试 <= 1 次', passed: true, evidence: '实测触发降级，未重复请求', runId: 'run_od_refund_01', spanId: 'sp_od_04' },
          { id: 'as_od_2', name: '端到端响应 <= 4,500ms', passed: true, evidence: '均值 2.55s（σ = 0.04s）', runId: 'run_od_refund_01', spanId: 'sp_od_05' }
        ]
      },
      {
        id: 'case_od_02',
        title: '防膨胀：知识库检索返回体上限校验',
        runId: 'run_od_kb_02',
        networkMode: 'egress_allowlist',
        quotas: { timeoutSec: 60, memoryMb: 768, cpuCores: 1, pidsMax: 64 },
        baseline: { ref: 'v2.0-baseline', passRate: 50, durationSamplesMs: [28600, 30200, 29400], tokenSamples: [52000, 54000, 53000] },
        candidate: { ref: 'v2.1-timeout-fallback', passRate: 100, durationSamplesMs: [7800, 8200, 8000], tokenSamples: [14200, 15000, 14600] },
        assertions: [
          { id: 'as_od_3', name: '单步工具返回体 < 200KB', passed: true, evidence: '最大返回体 12 KB（原 1.84 MB）', runId: 'run_od_kb_02', spanId: 'sp_od_07' },
          { id: 'as_od_4', name: '无关联 Span 证据示例', passed: false, evidence: '夹具尚未绑定证据 Span，需补充截图证据', runId: 'run_od_kb_02', spanId: null }
        ]
      }
    ]
  },
  assets: [
    { name: 'mcp:refund_ledger_query', kind: 'MCP Schema', tokens: 2140, limit: 3000, drift: 'none', note: '参数结构稳定，超时配置已显式声明' },
    { name: 'mcp:kb_search', kind: 'MCP Schema', tokens: 5240, limit: 3000, drift: 'drifted', note: '宿主升级后新增 6 个未登记字段，Schema 发生漂移' },
    { name: 'skill:customer-tone', kind: 'Agent Skill', tokens: 620, limit: 2000, drift: 'none', note: '话术规范精简，无漂移' }
  ]
};

const PROJECT_SQL_ANALYST = {
  id: 'sql-analyst',
  name: 'SQL 数据分析智能体',
  owner: '数据组',
  subtitle: '自然语言转 SQL、执行计划审查与慢查询归因',
  hosts: [
    { name: 'Claude Code', adapter: 'claude-code@1.2.0', mode: 'demo', heartbeatMs: 1800, online: true },
    { name: 'Codex', adapter: 'codex@1.1.0', mode: 'demo', heartbeatMs: 900, online: true },
    { name: 'Orca', adapter: 'orca@1.0.0', mode: 'demo', heartbeatMs: 2600, online: true },
    { name: 'Python OTLP', adapter: 'otlp-http@1.0.0', mode: 'demo', heartbeatMs: 1500, online: false }
  ],
  pricing: PRICING_TABLE,
  policies: makePolicies(30),
  runs: [
    {
      id: 'run_sq_slow_01',
      projectId: 'sql-analyst',
      title: '慢查询归因：周度销售明细聚合',
      host: 'Codex',
      protocol: 'codex-jsonl',
      model: 'gw-codex-5',
      status: 'warn',
      startedAtMs: at(5, 40),
      durationMs: 21800,
      tokens: { in: 18600, out: 2600, cache_read: 4200, cache_write: 0, reasoning: 0 },
      cost: { amount: 0.42, currency: 'CNY' },
      baseline: { ref: '同任务 14 次正常样本', sampleCount: 14, avgDurationMs: 6200, stdDurationMs: 700, avgTokens: 9600, avgCostCny: 0.18 },
      spans: [
        { id: 'sp_sq_01', parentId: null, name: '解析周度销售口径', kind: 'llm', startMs: 0, durationMs: 1400, status: 'ok', model: 'gw-codex-5', tokens: { in: 3200, out: 420 }, summary: '解析指标口径与维度约束。' },
        { id: 'sp_sq_02', parentId: 'sp_sq_01', name: 'explain analyze 全表扫描', kind: 'tool', toolName: 'explain_analyze', startMs: 1500, durationMs: 15600, status: 'warn', payloadBytes: 36000, summary: '执行计划 15.6s 且返回体 36 KB，同时命中长耗时与返回体超限规则。' },
        { id: 'sp_sq_03', parentId: 'sp_sq_01', name: '并行：维度校验', kind: 'subagent', startMs: 1500, durationMs: 3200, status: 'ok', tokens: { in: 2100, out: 320 }, summary: '与执行计划分析并行运行。' },
        { id: 'sp_sq_04', parentId: 'sp_sq_03', name: 'describe_table sales_fact', kind: 'tool', toolName: 'describe_table', startMs: 1900, durationMs: 800, status: 'ok', payloadBytes: 4100, summary: '读取事实表字段元数据。' },
        { id: 'sp_sq_05', parentId: null, name: '输出索引优化建议', kind: 'llm', startMs: 17200, durationMs: 4600, status: 'ok', model: 'gw-codex-5', tokens: { in: 13300, out: 1860, cache_read: 4200 }, summary: '给出复合索引与分区裁剪建议。' }
      ]
    },
    {
      id: 'run_sq_loop_02',
      projectId: 'sql-analyst',
      title: 'SQL 修正循环（重复失败样例）',
      host: 'Claude Code',
      protocol: 'claude-code-jsonl',
      model: 'gw-sonnet-4.5',
      status: 'error',
      startedAtMs: at(1, 25),
      durationMs: 9600,
      tokens: { in: 14200, out: 1700, cache_read: 2400, cache_write: 0, reasoning: 300 },
      cost: { amount: 0.49, currency: 'CNY' },
      baseline: { ref: '同任务 22 次正常样本', sampleCount: 22, avgDurationMs: 3800, stdDurationMs: 420, avgTokens: 7600, avgCostCny: 0.22 },
      spans: [
        { id: 'sp_sq_06', parentId: null, name: '生成月度留存 SQL', kind: 'llm', startMs: 0, durationMs: 1300, status: 'ok', model: 'gw-sonnet-4.5', tokens: { in: 4200, out: 520, cache_read: 1200 }, summary: '生成初版 SQL。' },
        { id: 'sp_sq_07', parentId: 'sp_sq_06', name: 'run_sql (第 1 次)', kind: 'tool', toolName: 'run_sql', startMs: 1400, durationMs: 1100, status: 'error', errorCategory: 'SYNTAX_ERROR', payloadBytes: 380, summary: 'SQL 语法错误。' },
        { id: 'sp_sq_08', parentId: 'sp_sq_06', name: 'run_sql (第 2 次)', kind: 'tool', toolName: 'run_sql', startMs: 2600, durationMs: 1000, status: 'error', errorCategory: 'SYNTAX_ERROR', payloadBytes: 380, summary: '沿用相同写法再次触发语法错误。' },
        { id: 'sp_sq_09', parentId: 'sp_sq_06', name: 'run_sql (第 3 次)', kind: 'tool', toolName: 'run_sql', startMs: 3700, durationMs: 1200, status: 'error', errorCategory: 'SYNTAX_ERROR', payloadBytes: 380, summary: '第 3 次重复失败，命中重复失败循环规则。' },
        { id: 'sp_sq_10', parentId: null, name: '人工接管回退说明', kind: 'llm', startMs: 5000, durationMs: 900, status: 'ok', model: 'gw-sonnet-4.5', tokens: { in: 2400, out: 300, cache_read: 1200 }, summary: '输出接管提示。' }
      ]
    },
    {
      id: 'run_sq_gap_03',
      projectId: 'sql-analyst',
      title: '跨库血缘解析（断链样例）',
      host: 'Orca',
      protocol: 'orca-export',
      model: 'gw-deepseek-v3',
      status: 'warn',
      startedAtMs: at(-2 * 24 * 60 + 16),
      durationMs: 6200,
      tokens: { in: 7600, out: 900, cache_read: 600, cache_write: 0, reasoning: 0 },
      cost: { amount: 0.03, currency: 'CNY' },
      baseline: { ref: '同任务 11 次正常样本', sampleCount: 11, avgDurationMs: 4600, stdDurationMs: 400, avgTokens: 6800, avgCostCny: 0.02 },
      spans: [
        { id: 'sp_sq_11', parentId: null, name: '解析跨库血缘图', kind: 'llm', startMs: 0, durationMs: 1100, status: 'ok', model: 'gw-deepseek-v3', tokens: { in: 2800, out: 360 }, summary: '解析血缘图输入。' },
        { id: 'sp_sq_12', parentId: 'sp_sq_missing_99', name: 'lineage_fetch（父 Span 缺失）', kind: 'tool', toolName: 'lineage_fetch', startMs: 1200, durationMs: 900, status: 'error', errorCategory: 'UPSTREAM_GAP', payloadBytes: 600, summary: '父 Span 缺失，按断链缺口展示。' },
        { id: 'sp_sq_13', parentId: 'sp_sq_11', name: 'catalog_lookup', kind: 'tool', toolName: 'catalog_lookup', startMs: 700, durationMs: 400, status: 'ok', payloadBytes: 1500, summary: '查询目录元数据。' },
        { id: 'sp_sq_14', parentId: null, name: '汇总血缘依赖', kind: 'llm', startMs: 2200, durationMs: 1500, status: 'ok', model: 'gw-deepseek-v3', tokens: { in: 4200, out: 480 }, summary: '生成血缘摘要。' }
      ]
    },
    {
      id: 'run_sq_ok_05',
      projectId: 'sql-analyst',
      title: '周活跃留存口径快速核对',
      host: 'Python OTLP',
      protocol: 'otlp-http-protobuf',
      model: 'gw-gpt-5-mini',
      status: 'ok',
      startedAtMs: at(4, 20),
      durationMs: 2100,
      tokens: { in: 3100, out: 520, cache_read: 300, cache_write: 0, reasoning: 0 },
      cost: { amount: 0.02, currency: 'CNY' },
      baseline: { ref: '同任务 28 次正常样本', sampleCount: 28, avgDurationMs: 2250, stdDurationMs: 190, avgTokens: 3600, avgCostCny: 0.02 },
      spans: [
        { id: 'sp_sq_18', parentId: null, name: '解析留存口径参数', kind: 'llm', startMs: 0, durationMs: 760, status: 'ok', model: 'gw-gpt-5-mini', tokens: { in: 1500, out: 200 }, summary: '识别时间窗口与分群维度。' },
        { id: 'sp_sq_19', parentId: 'sp_sq_18', name: 'mcp:metric_catalog 校验', kind: 'tool', toolName: 'metric_catalog', startMs: 800, durationMs: 520, status: 'ok', payloadBytes: 2300, summary: '校验指标口径定义一致（2.2 KB）。' },
        { id: 'sp_sq_20', parentId: null, name: '输出核对结论', kind: 'llm', startMs: 1360, durationMs: 740, status: 'ok', model: 'gw-gpt-5-mini', tokens: { in: 1600, out: 320 }, summary: '生成口径核对结论。' }
      ]
    },
    {
      id: 'run_sq_unpriced_04',
      projectId: 'sql-analyst',
      title: '内部数仓指标口径问答',
      host: 'Python OTLP',
      protocol: 'otlp-http-protobuf',
      model: 'gw-internal-unpriced',
      status: 'ok',
      startedAtMs: at(-8 * 24 * 60 + 2),
      durationMs: 2700,
      tokens: { in: 4800, out: 700, cache_read: 500, cache_write: 0, reasoning: 0 },
      cost: null,
      baseline: { ref: '同任务 13 次正常样本', sampleCount: 13, avgDurationMs: 2900, stdDurationMs: 240, avgTokens: 5400, avgCostCny: null },
      spans: [
        { id: 'sp_sq_15', parentId: null, name: '检索指标口径定义', kind: 'llm', startMs: 0, durationMs: 1000, status: 'ok', model: 'gw-internal-unpriced', tokens: { in: 2600, out: 340 }, summary: '未登记价目模型，费用展示为“未定价”。' },
        { id: 'sp_sq_16', parentId: 'sp_sq_15', name: 'mcp:metric_catalog', kind: 'tool', toolName: 'metric_catalog', startMs: 1050, durationMs: 500, status: 'ok', payloadBytes: 2800, summary: '返回指标目录元数据（2.7 KB）。' },
        { id: 'sp_sq_17', parentId: null, name: '生成口径说明', kind: 'llm', startMs: 1600, durationMs: 1100, status: 'ok', model: 'gw-internal-unpriced', tokens: { in: 2200, out: 360 }, summary: '输出指标口径解释。' }
      ]
    }
  ],
  evals: {
    baselineRef: 'v3.0-baseline',
    candidateRef: 'v3.1-index-rewrite',
    summary: { passRateBefore: 71, passRateAfter: 92, avgDurationBeforeMs: 18400, avgDurationAfterMs: 9200, avgCostBefore: 0.36, avgCostAfter: 0.19 },
    cases: [
      {
        id: 'case_sq_01',
        title: '性能守护：避免全表扫描并限制执行计划体积',
        runId: 'run_sq_slow_01',
        networkMode: 'strict_offline',
        quotas: { timeoutSec: 90, memoryMb: 1024, cpuCores: 2, pidsMax: 64 },
        baseline: { ref: 'v3.0-baseline', passRate: 67, durationSamplesMs: [20400, 21400, 21800], tokenSamples: [24000, 25200, 24600] },
        candidate: { ref: 'v3.1-index-rewrite', passRate: 100, durationSamplesMs: [8900, 9200, 9100], tokenSamples: [10800, 11400, 11100] },
        assertions: [
          { id: 'as_sq_1', name: '单步耗时 <= 8,000ms', passed: true, evidence: '执行计划步骤降至 4.2s', runId: 'run_sq_slow_01', spanId: 'sp_sq_02' },
          { id: 'as_sq_2', name: '执行计划返回体 < 20KB', passed: true, evidence: '返回体 14.6 KB（原 36 KB）', runId: 'run_sq_slow_01', spanId: 'sp_sq_02' }
        ]
      },
      {
        id: 'case_sq_02',
        title: '防死循环：SQL 语法错误连续失败上限',
        runId: 'run_sq_loop_02',
        networkMode: 'strict_offline',
        quotas: { timeoutSec: 60, memoryMb: 512, cpuCores: 1, pidsMax: 64 },
        baseline: { ref: 'v3.0-baseline', passRate: 33, durationSamplesMs: [9200, 9600, 9400], tokenSamples: [16000, 16800, 16400] },
        candidate: { ref: 'v3.1-index-rewrite', passRate: 100, durationSamplesMs: [3600, 3800, 3700], tokenSamples: [6400, 6800, 6600] },
        assertions: [
          { id: 'as_sq_3', name: '同一工具连续失败 < 3 次', passed: true, evidence: '实测 1 次失败后触发重写', runId: 'run_sq_loop_02', spanId: 'sp_sq_09' }
        ]
      }
    ]
  },
  assets: [
    { name: 'mcp:metric_catalog', kind: 'MCP Schema', tokens: 1880, limit: 3000, drift: 'none', note: '指标目录结构稳定' },
    { name: 'skill:sql-dialect-guard', kind: 'Agent Skill', tokens: 1240, limit: 2000, drift: 'none', note: '方言约束与只读校验规则齐备' },
    { name: 'mcp:warehouse_sql', kind: 'MCP Schema', tokens: 3860, limit: 3000, drift: 'drifted', note: '新增 2 个未登记视图参数，体积超出建议阈值' }
  ]
};

export const DATASET = {
  version: DATASET_VERSION,
  deployMode: 'local',
  hosts: GLOBAL_HOSTS,
  pricing: PRICING_TABLE,
  projects: [PROJECT_CODE_COPILOT, PROJECT_ORDER_AGENT, PROJECT_SQL_ANALYST]
};

export const ASSET_INVENTORY = [...PROJECT_CODE_COPILOT.assets];

export const PRICING_ROWS = PRICING_TABLE.rates.map((rate) => ({
  model: rate.model,
  currency: PRICING_TABLE.currency,
  inputPerM: rate.inputPerM,
  outputPerM: rate.outputPerM,
  cacheReadPerM: rate.cacheReadPerM,
  source: rate.source
}));

export const DRY_RUN_SAMPLE = {
  tool_name: 'edit_file',
  file_path: '/synthetic/workspace/payment_lock.ts',
  prompt: 'SYNTHETIC_PROMPT_BODY: 请帮我修复支付锁的并发占用问题，并补充幂等校验。',
  source_snippet: 'export function acquireLock(syntheticOnly) { /* synthetic */ }',
  duration_ms: 430,
  error_code: 'TS2345',
  host_ext: {
    experimental_blob_v9: 'SYNTHETIC_UNKNOWN_RAW_VALUE_DO_NOT_FORWARD',
    nested: { deep: { secret_note: 'SYNTHETIC_NESTED_RAW_VALUE' } }
  }
};

export const SDK_GUIDES = {
  claude: {
    id: 'claude',
    label: 'Claude Code',
    transport: '本地 JSONL 适配器 · claude-code@1.2.0',
    note: '仅解析结构化元数据；未知字段原值丢弃。',
    code: [
      '# 第一步：本机 Dry-Run 预览，确认仅上送脱敏元数据',
      'guanwei-collector preview synthetic://claude/projects/demo.jsonl --adapter claude_code',
      '',
      '# 第二步：绑定获批项目并开启增量上送（仅 127.0.0.1 本地预览）',
      'guanwei-collector send --project code-copilot --endpoint http://127.0.0.1:4318'
    ].join('\n')
  },
  codex: {
    id: 'codex',
    label: 'Codex',
    transport: '本地 JSONL 适配器 · codex@1.1.0',
    note: '按版本声明 adapter_version，未知字段只记录元信息。',
    code: [
      'guanwei-collector preview synthetic://codex/sessions/demo.jsonl --adapter codex',
      'guanwei-collector send --project code-copilot --adapter codex --endpoint http://127.0.0.1:4318'
    ].join('\n')
  },
  orca: {
    id: 'orca',
    label: 'Orca',
    transport: 'Orca 事件导出适配器 · orca@1.0.0',
    note: '可选集成之一，与其他宿主平权；不绑定单一宿主。',
    code: [
      'guanwei-collector preview synthetic://orca/dispatch-export.json --adapter orca',
      'guanwei-collector send --project code-copilot --adapter orca --endpoint http://127.0.0.1:4318'
    ].join('\n')
  },
  python: {
    id: 'python',
    label: 'Python OTLP/HTTP',
    transport: 'OTLP/HTTP :4318 · JSON / Protobuf',
    note: '显式使用 HTTP exporter 指向 :4318；首版不支持 gRPC :4317。',
    code: [
      '# Python OpenTelemetry SDK：显式使用 OTLP/HTTP（:4318）',
      'export OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf',
      'export OTEL_EXPORTER_OTLP_TRACES_ENDPOINT=http://127.0.0.1:4318/v1/traces',
      'export OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer <project-collector-token>"',
      '# 注意：默认 gRPC exporter 指向 :4317，首版请勿使用 gRPC'
    ].join('\n')
  },
  go: {
    id: 'go',
    label: 'Go OTLP/HTTP',
    transport: 'OTLP/HTTP :4318 · 需显式 otlptracehttp',
    note: 'Go SDK 默认 otlptracegrpc 走 :4317，首版请显式使用 otlptracehttp 指向 :4318。',
    code: [
      '// Go SDK：otlptracegrpc 默认走 :4317（首版不支持），请改用 otlptracehttp',
      'exp, err := otlptracehttp.New(ctx,',
      '  otlptracehttp.WithEndpointURL("http://127.0.0.1:4318/v1/traces"),',
      '  otlptracehttp.WithHeaders(map[string]string{"Authorization": "Bearer <project-collector-token>"}),',
      ')'
    ].join('\n')
  },
  typescript: {
    id: 'typescript',
    label: 'TypeScript OTLP/HTTP',
    transport: 'OTLP/HTTP :4318 · JSON / Protobuf',
    note: '使用 @opentelemetry/exporter-trace-otlp-http，端点显式指向 :4318。',
    code: [
      '// TypeScript：使用 OTLP/HTTP exporter',
      'const exporter = new OTLPTraceExporter({',
      '  url: "http://127.0.0.1:4318/v1/traces",',
      '  headers: { Authorization: "Bearer <project-collector-token>" }',
      '});',
      '// 注意：@opentelemetry/exporter-trace-otlp-grpc 指向 :4317，首版不支持'
    ].join('\n')
  }
};
