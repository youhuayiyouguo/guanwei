/**
 * Realistic, 100% synthetic enterprise Agent engineering datasets for Guanwei frontend preview.
 * Strictly zero real company logs, secrets, or proprietary source code.
 */
export const PROJECTS = {
  'code-copilot': {
    id: 'code-copilot',
    name: '代码研发助手 · 研发组',
    collectorsOnline: 4,
    kpis: {
      runs: 1284,
      runsTrend: [140, 168, 152, 195, 210, 188, 231],
      successRate: 94.6,
      errorRuns: 69,
      successTrend: [96, 95, 95.5, 93, 94.2, 94.8, 94.6],
      avgLatencyMs: 6820,
      p95LatencyMs: 18400,
      latencyTrend: [6.2, 6.5, 6.1, 7.8, 7.1, 6.9, 6.8],
      costCny: 142.6,
      costTrend: [18, 21, 19, 25, 22, 18.5, 19.1]
    },
    clusters: [
      {
        id: 'clu_edit_loop',
        severity: 'danger',
        evidenceKind: '观测事实',
        title: 'edit_file 连续触发 TypeScript 类型错误死循环',
        hint: '修改前未先读取类型定义或运行类型检查，导致 Agent 连续 3–5 次重复试错。建议在 Skill 约束中要求失败 2 次即暂停排查。',
        affectedRuns: 31,
        wastedCostCny: 57.35,
        representativeRunId: 'run_pay_lock_01',
        ruleId: 'ERR_LOOP_CONSECUTIVE',
        suggestedEval: {
          title: '防复发：阻止 edit_file 连续 TS2345 死循环',
          assertions: [
            '同一工具连续失败次数 < 3',
            '单次任务总耗时 <= 15s',
            '总 Token 消耗 <= 32,000'
          ]
        }
      },
      {
        id: 'clu_mcp_bloat',
        severity: 'warn',
        evidenceKind: '观测事实',
        title: 'MCP 工具 query_schema_explain 单次返回超 40KB 拉高上下文费用',
        hint: '全表执行计划未限制行数，单步吐出 42KB 原始文本，使后续 3 轮推理成本上涨 2.4 倍。建议增加返回条数上限。',
        affectedRuns: 24,
        wastedCostCny: 34.8,
        representativeRunId: 'run_points_refactor_02',
        ruleId: 'LARGE_PAYLOAD_SPIKE',
        suggestedEval: {
          title: '防膨胀：MCP 工具返回体与上下文上限校验',
          assertions: [
            '单步工具返回体 < 20KB',
            '全链路总 Token <= 25,000'
          ]
        }
      },
      {
        id: 'clu_subagent_wait',
        severity: 'warn',
        evidenceKind: '启发推断',
        title: '多智能体并行派发阶段存在单路长尾等待（8.4s）',
        hint: '主 Agent 等待全部子任务汇合时，单路依赖检查耗时占总时长 68%，建议拆分为异步超时降级或缓存依赖图。',
        affectedRuns: 14,
        wastedCostCny: 11.2,
        representativeRunId: 'run_orca_release_03',
        ruleId: 'SLOW_BOTTLENECK_STEP',
        suggestedEval: {
          title: '延迟守护：子任务汇合耗时控制在 8s 内',
          assertions: ['全链路端到端耗时 <= 8,000ms']
        }
      }
    ],
    runs: [
      {
        id: 'run_pay_lock_01',
        title: '修复支付回调幂等校验并发锁',
        host: 'Claude Code',
        protocol: 'claude-code-jsonl',
        model: 'claude-sonnet-4',
        status: 'error',
        issueTag: '死循环 (3次)',
        startedAt: '14:07:22',
        durationMs: 14200,
        tokens: 29650,
        costCny: 0.56,
        hasUnparsedMeta: true,
        baselineCompare: { avgDurationMs: 7400, avgTokens: 16200, avgCostCny: 0.31 },
        clusterId: 'clu_edit_loop',
        spans: [
          { id: 'sp_01', parentId: null, depth: 0, kind: 'llm', name: '任务规划与上下文读取', startMs: 0, durationMs: 1650, status: 'ok', tokensIn: 6420, tokensOut: 820, cacheRead: 4100, model: 'claude-sonnet-4', summary: '读取任务描述并加载项目编码规范，命中 64% 提示词缓存。' },
          { id: 'sp_02', parentId: 'sp_01', depth: 1, kind: 'tool', name: 'skill:sop-build 加载规范', startMs: 1700, durationMs: 45, status: 'ok', outputBytes: 1820, summary: '成功加载工程构建规范，确认需要隔离分支与单测验证。' },
          { id: 'sp_03', parentId: 'sp_01', depth: 1, kind: 'tool', name: 'read_file: payment_lock.ts', startMs: 1800, durationMs: 120, status: 'ok', outputBytes: 4820, summary: '读取目标锁逻辑文件元数据（4.7 KB，默认不保存源码正文）。' },
          { id: 'sp_04', parentId: null, depth: 0, kind: 'llm', name: '生成并发锁修复方案', startMs: 2100, durationMs: 1980, status: 'ok', tokensIn: 8910, tokensOut: 1140, cacheRead: 5200, model: 'claude-sonnet-4', summary: '输出分布式锁续期与幂等键改造代码。' },
          { id: 'sp_05', parentId: 'sp_04', depth: 1, kind: 'tool', name: 'edit_file: payment_lock.ts (第 1 次)', startMs: 4300, durationMs: 410, status: 'error', isEvidence: true, errorCode: 'TS2345', summary: '写入变更后触发 TypeScript 类型校验失败（错误码 TS2345）。' },
          { id: 'sp_06', parentId: 'sp_04', depth: 1, kind: 'tool', name: 'edit_file: payment_lock.ts (第 2 次)', startMs: 5100, durationMs: 390, status: 'error', isEvidence: true, errorCode: 'TS2345', summary: '未检查上游接口类型直接重试修改，再次报相同错误 TS2345。' },
          {
            id: 'sp_07',
            parentId: 'sp_04',
            depth: 1,
            kind: 'tool',
            name: 'edit_file: payment_lock.ts (第 3 次)',
            startMs: 6000,
            durationMs: 430,
            status: 'error',
            isEvidence: true,
            errorCode: 'TS2345',
            summary: '第 3 次触发同一错误并命中死循环规则；检测到宿主新增未知字段，已按无正文策略丢弃原值。',
            unparsedMeta: {
              adapter_version: '1.0.0',
              parse_error_code: 'UNKNOWN_FIELDS_DROPPED',
              unknown_fields: [{ key_path: 'experimental_host_blob_v9', value_type: 'string', byte_size: 40 }]
            }
          },
          { id: 'sp_08', parentId: null, depth: 0, kind: 'llm', name: '重新定位类型定义并修正', startMs: 6700, durationMs: 2450, status: 'ok', tokensIn: 11400, tokensOut: 960, cacheRead: 7800, model: 'claude-sonnet-4', summary: '补读接口声明后修正返回类型，消除编译报错。' },
          { id: 'sp_09', parentId: 'sp_08', depth: 1, kind: 'tool', name: 'run_command: npm test', startMs: 9300, durationMs: 4900, status: 'ok', outputBytes: 3120, summary: '执行单元测试全部通过（退出码 0）。' }
        ]
      },
      {
        id: 'run_points_refactor_02',
        title: '重构会员积分对账定时任务',
        host: 'Codex',
        protocol: 'codex-jsonl',
        model: 'codex-5.2',
        status: 'warn',
        issueTag: '返回体 41KB',
        startedAt: '13:48:10',
        durationMs: 12400,
        tokens: 31450,
        costCny: 0.42,
        hasUnparsedMeta: false,
        baselineCompare: { avgDurationMs: 8900, avgTokens: 15800, avgCostCny: 0.21 },
        clusterId: 'clu_mcp_bloat',
        spans: [
          { id: 'c_01', parentId: null, depth: 0, kind: 'llm', name: '主规划拆解并行任务', startMs: 0, durationMs: 1420, status: 'ok', tokensIn: 3200, tokensOut: 580, model: 'codex-5.2', summary: '将对账重构拆分为“代码检索”与“表结构审查”两路并行子任务。' },
          { id: 'c_02', parentId: 'c_01', depth: 1, kind: 'subagent', name: '子智能体：代码依赖检索', startMs: 1700, durationMs: 4200, status: 'ok', tokensIn: 4100, tokensOut: 940, summary: '并行检索积分服务所有调用点，正常返回。' },
          { id: 'c_03', parentId: 'c_02', depth: 2, kind: 'tool', name: 'mcp:repo_grep', startMs: 2100, durationMs: 880, status: 'ok', outputBytes: 6400, summary: 'MCP 检索命中 12 处调用，返回体正常（6.3 KB）。' },
          { id: 'c_04', parentId: 'c_01', depth: 1, kind: 'subagent', name: '子智能体：SQL 与索引审查', startMs: 1750, durationMs: 5100, status: 'ok', tokensIn: 5800, tokensOut: 1210, summary: '并行审查对账 SQL 执行计划。' },
          { id: 'c_05', parentId: 'c_04', depth: 2, kind: 'tool', name: 'mcp:query_schema_explain', startMs: 2400, durationMs: 1920, status: 'warn', isEvidence: true, outputBytes: 42000, summary: '单次返回 41.0 KB 原始执行计划，导致下一轮综合推理输入 Token 激增至 12,600。' },
          { id: 'c_06', parentId: null, depth: 0, kind: 'llm', name: '汇总并行结果并输出 Diff', startMs: 7100, durationMs: 3650, status: 'ok', tokensIn: 12600, tokensOut: 1890, model: 'codex-5.2', summary: '消费全部子任务结果生成最终补丁。' },
          { id: 'c_07', parentId: 'c_06', depth: 1, kind: 'tool', name: 'run_tests: points.spec.ts', startMs: 10900, durationMs: 1450, status: 'ok', outputBytes: 2150, summary: '回归单测执行通过。' }
        ]
      },
      {
        id: 'run_orca_release_03',
        title: '生成本周接口变更影响评估报告',
        host: 'Orca',
        protocol: 'orca-export',
        model: 'deepseek-v3 (内网)',
        status: 'warn',
        issueTag: '单步慢 8.4s',
        startedAt: '13:15:44',
        durationMs: 11200,
        tokens: 14800,
        costCny: 0.08,
        hasUnparsedMeta: false,
        baselineCompare: { avgDurationMs: 5100, avgTokens: 13200, avgCostCny: 0.07 },
        clusterId: 'clu_subagent_wait',
        spans: [
          { id: 'o_01', parentId: null, depth: 0, kind: 'llm', name: '汇总本周 PR 变更范围', startMs: 0, durationMs: 1100, status: 'ok', tokensIn: 4200, tokensOut: 620, model: 'deepseek-v3 (内网)', summary: '解析 9 个合并请求的接口契约元数据。' },
          { id: 'o_02', parentId: 'o_01', depth: 1, kind: 'subagent', name: 'Orca 派发：跨服务依赖分析', startMs: 1200, durationMs: 8420, status: 'warn', isEvidence: true, tokensIn: 6800, tokensOut: 1150, summary: '单步耗时 8.42s（占全链路 75%），为主要延迟瓶颈。' },
          { id: 'o_03', parentId: null, depth: 0, kind: 'llm', name: '输出结构化影响清单', startMs: 9700, durationMs: 1480, status: 'ok', tokensIn: 1400, tokensOut: 630, model: 'deepseek-v3 (内网)', summary: '按风险等级生成发布核对清单。' }
        ]
      },
      {
        id: 'run_otlp_catalog_04',
        title: '商品目录接口异常自动归因与自检',
        host: 'Python OTLP',
        protocol: 'otlp-http-protobuf',
        model: 'gpt-5-mini',
        status: 'ok',
        issueTag: '运行平稳',
        startedAt: '12:52:09',
        durationMs: 2320,
        tokens: 3920,
        costCny: 0.05,
        hasUnparsedMeta: false,
        baselineCompare: { avgDurationMs: 2450, avgTokens: 4100, avgCostCny: 0.05 },
        clusterId: null,
        spans: [
          { id: 'p_01', parentId: null, depth: 0, kind: 'llm', name: 'gen_ai.chat 意图路由', startMs: 0, durationMs: 1480, status: 'ok', tokensIn: 2420, tokensOut: 380, model: 'gpt-5-mini', summary: '通过 OTLP/HTTP Protobuf 上报，耗时与 Token 均在基线内。' },
          { id: 'p_02', parentId: 'p_01', depth: 1, kind: 'tool', name: 'mcp:query_catalog_health', startMs: 1520, durationMs: 420, status: 'ok', outputBytes: 4200, summary: '返回目录健康摘要（4.1 KB）。' },
          { id: 'p_03', parentId: null, depth: 0, kind: 'llm', name: '生成诊断回复', startMs: 1960, durationMs: 360, status: 'ok', tokensIn: 820, tokensOut: 300, model: 'gpt-5-mini', summary: '输出精简排查结论。' }
        ]
      }
    ],
    evals: {
      baselineRef: 'v1.4-baseline',
      candidateRef: 'v1.5-typecheck-guard',
      passRateBefore: 78,
      passRateAfter: 96,
      avgDurationBeforeMs: 9400,
      avgDurationAfterMs: 6100,
      avgCostBeforeCny: 0.64,
      avgCostAfterCny: 0.38,
      cases: [
        {
          id: 'case_01',
          title: '防复发：阻止 edit_file 连续 TS2345 死循环',
          networkMode: 'strict_offline',
          timeoutSec: 60,
          memoryMb: 512,
          stability: '3 / 3 通过',
          status: 'pass',
          durationMs: 6100,
          deltaText: '通过率 +100% · 耗时 -34%',
          assertions: [
            { name: '连续同类报错次数 < 3', passed: true, evidence: '实测 0 次连续失败（基线为 3 次）' },
            { name: '端到端耗时 <= 15s', passed: true, evidence: '3 次采样均值 6.10s（σ = 0.14s）' },
            { name: '无跳过测试或空断言', passed: true, evidence: '确定性 Diff 审计 0 项违规' }
          ]
        },
        {
          id: 'case_02',
          title: '防膨胀：限制 MCP 工具单次返回体与上下文 Token',
          networkMode: 'strict_offline',
          timeoutSec: 45,
          memoryMb: 512,
          stability: '3 / 3 通过',
          status: 'pass',
          durationMs: 5300,
          deltaText: 'Token -46% · 费用 -41%',
          assertions: [
            { name: '单步工具返回体 < 20KB', passed: true, evidence: '最大返回体 8.2 KB（原 41.0 KB）' },
            { name: '全链路总 Token <= 25,000', passed: true, evidence: '均值 16,900 Tokens' }
          ]
        },
        {
          id: 'case_03',
          title: '延迟守护：Orca 多子任务并行汇合耗时回归',
          networkMode: 'allowlisted_internal_gateway',
          timeoutSec: 90,
          memoryMb: 1024,
          stability: '2 / 3 通过',
          status: 'warn',
          durationMs: 8150,
          deltaText: '存在 1 次长尾波动',
          assertions: [
            { name: '全链路耗时 <= 8,000ms', passed: false, evidence: '第 2 次采样耗时 8.42s 超出阈值 420ms' },
            { name: '出口代理仅放行获批内网网关', passed: true, evidence: 'Egress Proxy 审计 0 次越权请求' }
          ]
        }
      ]
    }
  },
  'order-agent': {
    id: 'order-agent',
    name: '订单客服智能体 · 交易组',
    collectorsOnline: 2,
    kpis: {
      runs: 3420,
      runsTrend: [410, 460, 490, 520, 510, 500, 530],
      successRate: 98.2,
      errorRuns: 61,
      successTrend: [97.8, 98.0, 98.1, 98.4, 98.2, 98.3, 98.2],
      avgLatencyMs: 2410,
      p95LatencyMs: 5900,
      latencyTrend: [2.6, 2.5, 2.4, 2.5, 2.4, 2.3, 2.4],
      costCny: 86.4,
      costTrend: [11, 12.2, 12.5, 13.1, 12.6, 12.1, 12.9]
    },
    clusters: [
      {
        id: 'clu_refund_timeout',
        severity: 'danger',
        evidenceKind: '观测事实',
        title: '查询退款流水 MCP 接口超时引发二次重试',
        hint: '下游账务接口 P99 超过 3s，触发 Agent 盲目重调造成用户端等待翻倍。建议缩短工具超时并配置降级话术。',
        affectedRuns: 43,
        wastedCostCny: 14.2,
        representativeRunId: 'run_refund_01',
        ruleId: 'ERR_LOOP_CONSECUTIVE',
        suggestedEval: {
          title: '防重试：退款查询超时 1 次即优雅降级',
          assertions: ['工具超时重试次数 <= 1', '端到端响应 <= 4,500ms']
        }
      }
    ],
    runs: [
      {
        id: 'run_refund_01',
        title: '排查客户工单退款状态查询超时',
        host: 'Python OTLP',
        protocol: 'otlp-http-protobuf',
        model: 'qwen3-32b (内网)',
        status: 'error',
        issueTag: '工具超时',
        startedAt: '14:12:05',
        durationMs: 7600,
        tokens: 5400,
        costCny: 0.04,
        hasUnparsedMeta: false,
        baselineCompare: { avgDurationMs: 2200, avgTokens: 3100, avgCostCny: 0.02 },
        clusterId: 'clu_refund_timeout',
        spans: [
          { id: 'r_01', parentId: null, depth: 0, kind: 'llm', name: '识别工单意图与订单号', startMs: 0, durationMs: 620, status: 'ok', tokensIn: 1400, tokensOut: 180, model: 'qwen3-32b (内网)', summary: '提取结构化查询意图，客户隐私字段已于采集端脱敏。' },
          { id: 'r_02', parentId: 'r_01', depth: 1, kind: 'tool', name: 'mcp:refund_ledger_query (第 1 次)', startMs: 680, durationMs: 3050, status: 'error', isEvidence: true, errorCode: 'TIMEOUT', summary: '超过 3000ms 接口超时阈值。' },
          { id: 'r_03', parentId: 'r_01', depth: 1, kind: 'tool', name: 'mcp:refund_ledger_query (重试)', startMs: 3820, durationMs: 3040, status: 'error', isEvidence: true, errorCode: 'TIMEOUT', summary: '重复调用同一超时接口，拉长响应至 7.6s。' },
          { id: 'r_04', parentId: null, depth: 0, kind: 'llm', name: '转人工工单兜底回复', startMs: 6950, durationMs: 650, status: 'ok', tokensIn: 2800, tokensOut: 320, model: 'qwen3-32b (内网)', summary: '生成转人工受理提示。' }
        ]
      }
    ],
    evals: {
      baselineRef: 'v2.0-baseline',
      candidateRef: 'v2.1-timeout-fallback',
      passRateBefore: 89,
      passRateAfter: 99,
      avgDurationBeforeMs: 5200,
      avgDurationAfterMs: 2600,
      avgCostBeforeCny: 0.05,
      avgCostAfterCny: 0.03,
      cases: [
        {
          id: 'case_refund_01',
          title: '防重试：退款接口超时即刻降级转人工',
          networkMode: 'strict_offline',
          timeoutSec: 30,
          memoryMb: 512,
          stability: '3 / 3 通过',
          status: 'pass',
          durationMs: 2600,
          deltaText: '耗时 -50% · 通过率 +10%',
          assertions: [
            { name: '单工具连续超时重试 <= 1 次', passed: true, evidence: '实测触发降级，未重复请求' },
            { name: '端到端响应 <= 4,500ms', passed: true, evidence: '实测 2.60s' }
          ]
        }
      ]
    }
  }
};

export const ASSET_INVENTORY = [
  { name: 'mcp:query_schema_explain', kind: 'MCP Schema', tools: 19, tokens: 4680, limit: 3000, status: 'warn', note: '常驻上下文偏胖，建议拆分高频只读工具' },
  { name: 'mcp:repo_grep', kind: 'MCP Schema', tools: 6, tokens: 1420, limit: 3000, status: 'ok', note: '体积合理，结构精简' },
  { name: 'skill:sop-build', kind: 'Agent Skill', tools: 1, tokens: 840, limit: 2000, status: 'ok', note: 'Frontmatter 规范，无触发词冲突' },
  { name: 'skill:sop-verify', kind: 'Agent Skill', tools: 1, tokens: 960, limit: 2000, status: 'ok', note: '已同步至 3 个宿主，零哈希漂移' }
];

export const PRICING_ROWS = [
  { model: 'claude-sonnet-4', provider: 'Anthropic', currency: 'USD', input: '3.00', output: '15.00', source: '内置基准' },
  { model: 'codex-5.2', provider: 'OpenAI', currency: 'USD', input: '2.00', output: '8.00', source: '内置基准' },
  { model: 'deepseek-v3', provider: '企业内网网关', currency: 'CNY', input: '2.00', output: '8.00', source: '企业自定义' },
  { model: 'qwen3-32b', provider: '企业内网网关', currency: 'CNY', input: '1.20', output: '4.80', source: '企业自定义' }
];
