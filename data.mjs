/**
 * Synthetic enterprise Agent engineering datasets for Guanwei workbench preview.
 * Strictly zero real company logs, secrets, or proprietary source code.
 */
export const PROJECTS = {
  'code-copilot': {
    id: 'code-copilot',
    name: 'code-copilot · 研发组',
    collectorsOnline: 4,
    clusters: [
      {
        id: 'clu_edit_loop',
        severity: 'danger',
        evidenceKind: '观测事实',
        shortLabel: 'edit_file 死循环',
        title: 'edit_file 连续触发 TypeScript 类型错误死循环',
        hint: '修改前未先读取接口定义或运行类型检查，导致 Agent 连续 3–5 次盲目重试。建议在 Skill 规则中要求同类错误连续出现 2 次即暂停改查类型定义。',
        affectedRuns: 31,
        wastedCostCny: 57.35,
        representativeRunId: 'run_pay_lock_01',
        ruleId: 'ERR_LOOP_CONSECUTIVE',
        suggestedEval: {
          title: '防复发：阻止 edit_file 连续 TS2345 死循环',
          assertions: [
            '同一工具连续失败次数 < 3',
            '单次任务总耗时 <= 15,000ms',
            '全链路总 Token <= 32,000'
          ]
        }
      },
      {
        id: 'clu_mcp_bloat',
        severity: 'warn',
        evidenceKind: '观测事实',
        shortLabel: 'MCP 返回超 40KB',
        title: 'MCP 工具 query_schema_explain 单次返回超 40KB 拉高上下文费用',
        hint: '全表执行计划未限制行数，单步吐出 41.0 KB 原始文本，使后续 3 轮推理成本上涨 2.4 倍。建议增加返回条数上限与字段摘要裁剪。',
        affectedRuns: 24,
        wastedCostCny: 34.8,
        representativeRunId: 'run_points_refactor_02',
        ruleId: 'LARGE_PAYLOAD_SPIKE',
        suggestedEval: {
          title: '防膨胀：MCP 工具返回体与上下文上限校验',
          assertions: [
            '单步工具返回体 < 20 KB',
            '全链路总 Token <= 25,000'
          ]
        }
      },
      {
        id: 'clu_subagent_wait',
        severity: 'warn',
        evidenceKind: '启发推断',
        shortLabel: '子任务长尾 8.4s',
        title: '多智能体并行派发阶段存在单路长尾等待（8.4s）',
        hint: '主 Agent 等待全部子任务汇合时，单路依赖扫描占总耗时 75%，建议拆分异步超时降级或引入依赖图缓存。',
        affectedRuns: 14,
        wastedCostCny: 11.2,
        representativeRunId: 'run_orca_release_03',
        ruleId: 'SLOW_BOTTLENECK_STEP',
        suggestedEval: {
          title: '延迟守护：子任务并行汇合耗时控制在 8s 内',
          assertions: ['全链路端到端耗时 <= 8,000ms']
        }
      }
    ],
    runs: [
      {
        id: 'run_pay_lock_01',
        traceShortId: 'tr_94f2a8c1',
        title: '修复支付回调幂等校验并发锁',
        host: 'Claude Code',
        protocol: 'claude-code-jsonl',
        model: 'claude-sonnet-4',
        status: 'error',
        issueTag: '死循环 (3次)',
        startedAt: '14:07:22',
        relativeTime: '3 分钟前',
        durationMs: 14200,
        tokens: 29650,
        costCny: 0.56,
        hasUnparsedMeta: true,
        evalBadges: [
          { name: 'no-error-loop', score: '0.00', pass: false },
          { name: 'metadata-only', score: 'PASS', pass: true }
        ],
        baselineCompare: { avgDurationMs: 7400, avgTokens: 16200, avgCostCny: 0.31 },
        clusterId: 'clu_edit_loop',
        spans: [
          {
            id: 'sp_01',
            parentId: null,
            depth: 0,
            kind: 'llm',
            name: '任务规划与上下文读取',
            startMs: 0,
            durationMs: 1650,
            status: 'ok',
            tokensIn: 6420,
            tokensOut: 820,
            cacheRead: 4100,
            costCny: 0.08,
            model: 'claude-sonnet-4',
            summary: '读取任务描述并加载项目编码规范，命中 64% 提示词缓存。',
            redactionStats: { droppedFields: ['prompt.messages', 'system_instructions'], keptMetaKeys: 9, rawBytesBlocked: 14820 }
          },
          {
            id: 'sp_02',
            parentId: 'sp_01',
            depth: 1,
            kind: 'tool',
            name: 'skill:sop-build 加载规范',
            startMs: 1700,
            durationMs: 45,
            status: 'ok',
            outputBytes: 1820,
            summary: '成功加载工程构建规范，确认需要隔离分支与单测验证。',
            redactionStats: { droppedFields: ['tool.output'], keptMetaKeys: 6, rawBytesBlocked: 1820 }
          },
          {
            id: 'sp_03',
            parentId: 'sp_01',
            depth: 1,
            kind: 'tool',
            name: 'read_file: payment_lock.ts',
            startMs: 1800,
            durationMs: 120,
            status: 'ok',
            outputBytes: 4820,
            summary: '读取目标并发锁文件元数据（4.7 KB，源码正文已在本地采集器阻断，未上送服务端）。',
            redactionStats: { droppedFields: ['tool.output', 'file.content'], keptMetaKeys: 7, rawBytesBlocked: 4820 }
          },
          {
            id: 'sp_04',
            parentId: null,
            depth: 0,
            kind: 'llm',
            name: '生成并发锁修复方案',
            startMs: 2100,
            durationMs: 1980,
            status: 'ok',
            tokensIn: 8910,
            tokensOut: 1140,
            cacheRead: 5200,
            costCny: 0.14,
            model: 'claude-sonnet-4',
            summary: '输出分布式锁续期与幂等键改造方案，随后尝试连续写入。',
            redactionStats: { droppedFields: ['prompt.messages', 'completion.text'], keptMetaKeys: 9, rawBytesBlocked: 19400 }
          },
          {
            id: 'sp_05',
            parentId: 'sp_04',
            depth: 1,
            kind: 'tool',
            name: 'edit_file: payment_lock.ts (第 1 次)',
            startMs: 4300,
            durationMs: 410,
            status: 'error',
            isEvidence: true,
            errorCode: 'TS2345',
            summary: '写入变更后触发 TypeScript 类型校验失败（错误码 TS2345：参数类型不兼容）。',
            redactionStats: { droppedFields: ['tool.arguments.patch', 'tool.output'], keptMetaKeys: 8, rawBytesBlocked: 3420 }
          },
          {
            id: 'sp_06',
            parentId: 'sp_04',
            depth: 1,
            kind: 'tool',
            name: 'edit_file: payment_lock.ts (第 2 次)',
            startMs: 5100,
            durationMs: 390,
            status: 'error',
            isEvidence: true,
            errorCode: 'TS2345',
            summary: '未先读取上游类型定义直接重试写入，再次触发完全相同的 TS2345 报错。',
            redactionStats: { droppedFields: ['tool.arguments.patch', 'tool.output'], keptMetaKeys: 8, rawBytesBlocked: 3390 }
          },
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
            summary: '第 3 次触发同一错误并命中确定性死循环规则；同时检测到宿主新增未知字段，已按默认零正文策略剥离原值。',
            redactionStats: { droppedFields: ['tool.arguments.patch', 'experimental_host_blob_v9'], keptMetaKeys: 8, rawBytesBlocked: 3860 },
            unparsedMeta: {
              adapter_version: 'claude-code-jsonl@1.2.0',
              parse_error_code: 'UNKNOWN_FIELDS_DROPPED',
              unknown_fields: [
                { key_path: 'experimental_host_blob_v9', value_type: 'string', byte_size: 40 },
                { key_path: 'trace_ctx.private_env_dump', value_type: 'object', byte_size: 218 }
              ]
            }
          },
          {
            id: 'sp_08',
            parentId: null,
            depth: 0,
            kind: 'llm',
            name: '补读接口类型并修正实现',
            startMs: 6700,
            durationMs: 2450,
            status: 'ok',
            tokensIn: 11400,
            tokensOut: 960,
            cacheRead: 7800,
            costCny: 0.16,
            model: 'claude-sonnet-4',
            summary: '重新检查上游接口声明后修正返回类型，消除编译报错。',
            redactionStats: { droppedFields: ['prompt.messages', 'completion.text'], keptMetaKeys: 9, rawBytesBlocked: 21200 }
          },
          {
            id: 'sp_09',
            parentId: 'sp_08',
            depth: 1,
            kind: 'tool',
            name: 'run_command: npm test',
            startMs: 9300,
            durationMs: 4900,
            status: 'ok',
            outputBytes: 3120,
            summary: '执行单元测试全部通过（退出码 0，耗时 4.90s）。',
            redactionStats: { droppedFields: ['tool.stdout'], keptMetaKeys: 7, rawBytesBlocked: 3120 }
          }
        ]
      },
      {
        id: 'run_points_refactor_02',
        traceShortId: 'tr_81c3e0b4',
        title: '重构会员积分对账定时任务',
        host: 'Codex',
        protocol: 'codex-jsonl',
        model: 'codex-5.2',
        status: 'warn',
        issueTag: '返回体 41KB',
        startedAt: '13:48:10',
        relativeTime: '22 分钟前',
        durationMs: 12400,
        tokens: 31450,
        costCny: 0.42,
        hasUnparsedMeta: false,
        evalBadges: [
          { name: 'payload-under-20kb', score: '0.00', pass: false },
          { name: 'metadata-only', score: 'PASS', pass: true }
        ],
        baselineCompare: { avgDurationMs: 8900, avgTokens: 15800, avgCostCny: 0.21 },
        clusterId: 'clu_mcp_bloat',
        spans: [
          {
            id: 'c_01',
            parentId: null,
            depth: 0,
            kind: 'llm',
            name: '主规划拆解两路并行子任务',
            startMs: 0,
            durationMs: 1420,
            status: 'ok',
            tokensIn: 3200,
            tokensOut: 580,
            costCny: 0.05,
            model: 'codex-5.2',
            summary: '将对账重构拆分为“代码依赖检索”与“SQL 索引审查”两路并行子任务。',
            redactionStats: { droppedFields: ['prompt.messages'], keptMetaKeys: 8, rawBytesBlocked: 8200 }
          },
          {
            id: 'c_02',
            parentId: 'c_01',
            depth: 1,
            kind: 'subagent',
            name: '子智能体：代码依赖检索',
            startMs: 1700,
            durationMs: 4200,
            status: 'ok',
            tokensIn: 4100,
            tokensOut: 940,
            costCny: 0.06,
            summary: '并行检索积分服务所有调用点，正常返回结构化摘要。',
            redactionStats: { droppedFields: ['subagent.transcript'], keptMetaKeys: 7, rawBytesBlocked: 9600 }
          },
          {
            id: 'c_03',
            parentId: 'c_02',
            depth: 2,
            kind: 'tool',
            name: 'mcp:repo_grep',
            startMs: 2100,
            durationMs: 880,
            status: 'ok',
            outputBytes: 6400,
            summary: 'MCP 检索命中 12 处调用，返回体正常（6.3 KB）。',
            redactionStats: { droppedFields: ['tool.output'], keptMetaKeys: 6, rawBytesBlocked: 6400 }
          },
          {
            id: 'c_04',
            parentId: 'c_01',
            depth: 1,
            kind: 'subagent',
            name: '子智能体：SQL 与索引审查',
            startMs: 1750,
            durationMs: 5100,
            status: 'ok',
            tokensIn: 5800,
            tokensOut: 1210,
            costCny: 0.09,
            summary: '并行审查对账 SQL 执行计划，调用了未分页的 explain 工具。',
            redactionStats: { droppedFields: ['subagent.transcript'], keptMetaKeys: 7, rawBytesBlocked: 11200 }
          },
          {
            id: 'c_05',
            parentId: 'c_04',
            depth: 2,
            kind: 'tool',
            name: 'mcp:query_schema_explain',
            startMs: 2400,
            durationMs: 1920,
            status: 'warn',
            isEvidence: true,
            outputBytes: 42000,
            summary: '单次返回 41.0 KB 原始执行计划，直接导致下一轮综合推理输入 Token 激增至 12,600（费用放大 2.4x）。',
            redactionStats: { droppedFields: ['tool.output'], keptMetaKeys: 7, rawBytesBlocked: 42000 }
          },
          {
            id: 'c_06',
            parentId: null,
            depth: 0,
            kind: 'llm',
            name: '汇总并行结果并输出 Diff',
            startMs: 7100,
            durationMs: 3650,
            status: 'ok',
            tokensIn: 12600,
            tokensOut: 1890,
            costCny: 0.22,
            model: 'codex-5.2',
            summary: '消费全部子任务结果生成最终补丁，上下文被前一步大返回塞满。',
            redactionStats: { droppedFields: ['prompt.messages', 'completion.text'], keptMetaKeys: 9, rawBytesBlocked: 48600 }
          },
          {
            id: 'c_07',
            parentId: 'c_06',
            depth: 1,
            kind: 'tool',
            name: 'run_tests: points.spec.ts',
            startMs: 10900,
            durationMs: 1450,
            status: 'ok',
            outputBytes: 2150,
            summary: '回归单测执行通过（退出码 0）。',
            redactionStats: { droppedFields: ['tool.stdout'], keptMetaKeys: 6, rawBytesBlocked: 2150 }
          }
        ]
      },
      {
        id: 'run_orca_release_03',
        traceShortId: 'tr_67b9d12e',
        title: '生成本周接口变更影响评估报告',
        host: 'Orca',
        protocol: 'orca-export',
        model: 'deepseek-v3 (内网)',
        status: 'warn',
        issueTag: '单步慢 8.4s',
        startedAt: '13:15:44',
        relativeTime: '54 分钟前',
        durationMs: 11200,
        tokens: 14800,
        costCny: 0.08,
        hasUnparsedMeta: false,
        evalBadges: [
          { name: 'latency-under-8s', score: '0.00', pass: false },
          { name: 'egress-allowlist', score: 'PASS', pass: true }
        ],
        baselineCompare: { avgDurationMs: 5100, avgTokens: 13200, avgCostCny: 0.07 },
        clusterId: 'clu_subagent_wait',
        spans: [
          {
            id: 'o_01',
            parentId: null,
            depth: 0,
            kind: 'llm',
            name: '汇总本周 PR 变更范围',
            startMs: 0,
            durationMs: 1100,
            status: 'ok',
            tokensIn: 4200,
            tokensOut: 620,
            costCny: 0.02,
            model: 'deepseek-v3 (内网)',
            summary: '解析 9 个合并请求的接口契约元数据。',
            redactionStats: { droppedFields: ['prompt.messages'], keptMetaKeys: 8, rawBytesBlocked: 7400 }
          },
          {
            id: 'o_02',
            parentId: 'o_01',
            depth: 1,
            kind: 'subagent',
            name: 'Orca 派发：跨服务依赖分析',
            startMs: 1200,
            durationMs: 8420,
            status: 'warn',
            isEvidence: true,
            tokensIn: 6800,
            tokensOut: 1150,
            costCny: 0.04,
            summary: '单步耗时 8.42s（占全链路 75%），主 Agent 阻塞等待该子任务完成，为主要延迟瓶颈。',
            redactionStats: { droppedFields: ['subagent.output'], keptMetaKeys: 8, rawBytesBlocked: 12800 }
          },
          {
            id: 'o_03',
            parentId: null,
            depth: 0,
            kind: 'llm',
            name: '输出结构化影响清单',
            startMs: 9700,
            durationMs: 1480,
            status: 'ok',
            tokensIn: 1400,
            tokensOut: 630,
            costCny: 0.02,
            model: 'deepseek-v3 (内网)',
            summary: '按风险等级生成发布核对清单。',
            redactionStats: { droppedFields: ['completion.text'], keptMetaKeys: 7, rawBytesBlocked: 5100 }
          }
        ]
      },
      {
        id: 'run_otlp_catalog_04',
        traceShortId: 'tr_50a8c41f',
        title: '商品目录接口异常自动归因与自检',
        host: 'Python OTLP',
        protocol: 'otlp-http-protobuf',
        model: 'gpt-5-mini',
        status: 'ok',
        issueTag: '运行平稳',
        startedAt: '12:52:09',
        relativeTime: '1 小时前',
        durationMs: 2320,
        tokens: 3920,
        costCny: 0.05,
        hasUnparsedMeta: false,
        evalBadges: [
          { name: 'latency-under-8s', score: '1.00', pass: true },
          { name: 'metadata-only', score: 'PASS', pass: true }
        ],
        baselineCompare: { avgDurationMs: 2450, avgTokens: 4100, avgCostCny: 0.05 },
        clusterId: null,
        spans: [
          {
            id: 'p_01',
            parentId: null,
            depth: 0,
            kind: 'llm',
            name: 'gen_ai.chat 意图路由',
            startMs: 0,
            durationMs: 1480,
            status: 'ok',
            tokensIn: 2420,
            tokensOut: 380,
            costCny: 0.03,
            model: 'gpt-5-mini',
            summary: '通过 OTLP/HTTP Protobuf (:4318) 上报，耗时与 Token 均在基线内。',
            redactionStats: { droppedFields: ['gen_ai.prompt'], keptMetaKeys: 10, rawBytesBlocked: 4100 }
          },
          {
            id: 'p_02',
            parentId: 'p_01',
            depth: 1,
            kind: 'tool',
            name: 'mcp:query_catalog_health',
            startMs: 1520,
            durationMs: 420,
            status: 'ok',
            outputBytes: 4200,
            summary: '返回目录健康摘要（4.1 KB）。',
            redactionStats: { droppedFields: ['tool.output'], keptMetaKeys: 6, rawBytesBlocked: 4200 }
          },
          {
            id: 'p_03',
            parentId: null,
            depth: 0,
            kind: 'llm',
            name: '生成诊断回复',
            startMs: 1960,
            durationMs: 360,
            status: 'ok',
            tokensIn: 820,
            tokensOut: 300,
            costCny: 0.02,
            model: 'gpt-5-mini',
            summary: '输出精简排查结论。',
            redactionStats: { droppedFields: ['gen_ai.completion'], keptMetaKeys: 8, rawBytesBlocked: 2600 }
          }
        ]
      },
      {
        id: 'run_ts_schema_05',
        traceShortId: 'tr_42d7e90a',
        title: '补齐订单导出接口 OpenAPI Schema 校验',
        host: 'Claude Code',
        protocol: 'claude-code-jsonl',
        model: 'claude-sonnet-4',
        status: 'ok',
        issueTag: '运行平稳',
        startedAt: '12:18:37',
        relativeTime: '2 小时前',
        durationMs: 5410,
        tokens: 9120,
        costCny: 0.16,
        hasUnparsedMeta: false,
        evalBadges: [
          { name: 'no-error-loop', score: '1.00', pass: true },
          { name: 'metadata-only', score: 'PASS', pass: true }
        ],
        baselineCompare: { avgDurationMs: 5900, avgTokens: 10200, avgCostCny: 0.19 },
        clusterId: null,
        spans: [
          {
            id: 't_01',
            parentId: null,
            depth: 0,
            kind: 'llm',
            name: '解析导出字段契约',
            startMs: 0,
            durationMs: 1620,
            status: 'ok',
            tokensIn: 4800,
            tokensOut: 740,
            costCny: 0.08,
            model: 'claude-sonnet-4',
            summary: '命中提示词缓存 71%，准确识别 6 个新增字段。',
            redactionStats: { droppedFields: ['prompt.messages'], keptMetaKeys: 9, rawBytesBlocked: 9100 }
          },
          {
            id: 't_02',
            parentId: 't_01',
            depth: 1,
            kind: 'tool',
            name: 'edit_file: export.schema.ts',
            startMs: 1700,
            durationMs: 310,
            status: 'ok',
            outputBytes: 1940,
            summary: '一次性写入并通过类型检查。',
            redactionStats: { droppedFields: ['tool.arguments.patch'], keptMetaKeys: 7, rawBytesBlocked: 1940 }
          },
          {
            id: 't_03',
            parentId: 't_01',
            depth: 1,
            kind: 'tool',
            name: 'run_command: npm run typecheck',
            startMs: 2150,
            durationMs: 3260,
            status: 'ok',
            outputBytes: 980,
            summary: '类型检查零错误通过。',
            redactionStats: { droppedFields: ['tool.stdout'], keptMetaKeys: 6, rawBytesBlocked: 980 }
          }
        ]
      },
      {
        id: 'run_go_gateway_06',
        traceShortId: 'tr_31f0b82c',
        title: '排查内网限流网关健康探针抖动',
        host: 'Go OTLP',
        protocol: 'otlp-http-json',
        model: 'deepseek-v3 (内网)',
        status: 'ok',
        issueTag: '运行平稳',
        startedAt: '11:44:12',
        relativeTime: '2 小时前',
        durationMs: 3180,
        tokens: 6150,
        costCny: 0.04,
        hasUnparsedMeta: false,
        evalBadges: [
          { name: 'egress-allowlist', score: 'PASS', pass: true }
        ],
        baselineCompare: { avgDurationMs: 3300, avgTokens: 6400, avgCostCny: 0.04 },
        clusterId: null,
        spans: [
          {
            id: 'g_01',
            parentId: null,
            depth: 0,
            kind: 'llm',
            name: '读取探针指标摘要并定位超时项',
            startMs: 0,
            durationMs: 1850,
            status: 'ok',
            tokensIn: 4300,
            tokensOut: 520,
            costCny: 0.02,
            model: 'deepseek-v3 (内网)',
            summary: '通过 Go otlptracehttp (:4318) 显式配置上报成功。',
            redactionStats: { droppedFields: ['gen_ai.prompt'], keptMetaKeys: 9, rawBytesBlocked: 5200 }
          },
          {
            id: 'g_02',
            parentId: 'g_01',
            depth: 1,
            kind: 'tool',
            name: 'mcp:prometheus_window_query',
            startMs: 1920,
            durationMs: 1260,
            status: 'ok',
            outputBytes: 3420,
            summary: '返回近 15 分钟 P99 指标摘要（3.3 KB）。',
            redactionStats: { droppedFields: ['tool.output'], keptMetaKeys: 6, rawBytesBlocked: 3420 }
          }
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
          sourceRunId: 'run_pay_lock_01',
          networkMode: 'strict_offline',
          timeoutSec: 60,
          memoryMb: 512,
          stability: '3 / 3 通过',
          status: 'pass',
          baselineDurationMs: 14200,
          durationMs: 6100,
          baselineTokens: 29650,
          tokens: 15800,
          deltaText: '通过率 +100% · 耗时 -57%',
          assertions: [
            { name: '连续同类报错次数 < 3', passed: true, evidence: '实测 0 次连续失败（基线为 3 次）' },
            { name: '端到端耗时 <= 15,000ms', passed: true, evidence: '3 次采样均值 6.10s（σ = 0.14s）' },
            { name: '无跳过测试或弱化断言', passed: true, evidence: '确定性 Diff 审计 0 项违规' }
          ]
        },
        {
          id: 'case_02',
          title: '防膨胀：限制 MCP 工具单次返回体与上下文 Token',
          sourceRunId: 'run_points_refactor_02',
          networkMode: 'strict_offline',
          timeoutSec: 45,
          memoryMb: 512,
          stability: '3 / 3 通过',
          status: 'pass',
          baselineDurationMs: 12400,
          durationMs: 5300,
          baselineTokens: 31450,
          tokens: 16900,
          deltaText: 'Token -46% · 费用 -41%',
          assertions: [
            { name: '单步工具返回体 < 20 KB', passed: true, evidence: '最大返回体 8.2 KB（基线 41.0 KB）' },
            { name: '全链路总 Token <= 25,000', passed: true, evidence: '均值 16,900 Tokens' }
          ]
        },
        {
          id: 'case_03',
          title: '延迟守护：Orca 多子任务并行汇合耗时回归',
          sourceRunId: 'run_orca_release_03',
          networkMode: 'allowlisted_internal_gateway',
          timeoutSec: 90,
          memoryMb: 1024,
          stability: '2 / 3 通过',
          status: 'warn',
          baselineDurationMs: 11200,
          durationMs: 8150,
          baselineTokens: 14800,
          tokens: 14100,
          deltaText: '存在 1 次长尾波动 (+420ms)',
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
    name: 'order-agent · 交易组',
    collectorsOnline: 2,
    clusters: [
      {
        id: 'clu_refund_timeout',
        severity: 'danger',
        evidenceKind: '观测事实',
        shortLabel: '退款查询超时重试',
        title: '查询退款流水 MCP 接口超时引发二次盲目重试',
        hint: '下游账务接口 P99 超过 3s，触发 Agent 连续重调造成等待翻倍。建议缩短超时并配置降级转人工话术。',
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
        traceShortId: 'tr_77e1a09d',
        title: '排查客户工单退款状态查询超时',
        host: 'Python OTLP',
        protocol: 'otlp-http-protobuf',
        model: 'qwen3-32b (内网)',
        status: 'error',
        issueTag: '工具超时 (2次)',
        startedAt: '14:12:05',
        relativeTime: '1 分钟前',
        durationMs: 7600,
        tokens: 5400,
        costCny: 0.04,
        hasUnparsedMeta: false,
        evalBadges: [
          { name: 'timeout-fallback', score: '0.00', pass: false },
          { name: 'pii-redacted', score: 'PASS', pass: true }
        ],
        baselineCompare: { avgDurationMs: 2200, avgTokens: 3100, avgCostCny: 0.02 },
        clusterId: 'clu_refund_timeout',
        spans: [
          {
            id: 'r_01',
            parentId: null,
            depth: 0,
            kind: 'llm',
            name: '识别工单意图与脱敏订单号',
            startMs: 0,
            durationMs: 620,
            status: 'ok',
            tokensIn: 1400,
            tokensOut: 180,
            costCny: 0.01,
            model: 'qwen3-32b (内网)',
            summary: '提取结构化查询意图，客户手机号与姓名已于采集端脱敏。',
            redactionStats: { droppedFields: ['customer.phone', 'prompt.messages'], keptMetaKeys: 8, rawBytesBlocked: 2900 }
          },
          {
            id: 'r_02',
            parentId: 'r_01',
            depth: 1,
            kind: 'tool',
            name: 'mcp:refund_ledger_query (第 1 次)',
            startMs: 680,
            durationMs: 3050,
            status: 'error',
            isEvidence: true,
            errorCode: 'TIMEOUT',
            summary: '超过 3000ms 接口超时阈值。',
            redactionStats: { droppedFields: ['tool.arguments.order_detail'], keptMetaKeys: 7, rawBytesBlocked: 1120 }
          },
          {
            id: 'r_03',
            parentId: 'r_01',
            depth: 1,
            kind: 'tool',
            name: 'mcp:refund_ledger_query (重试)',
            startMs: 3820,
            durationMs: 3040,
            status: 'error',
            isEvidence: true,
            errorCode: 'TIMEOUT',
            summary: '重复调用同一超时接口，拉长响应至 7.6s。',
            redactionStats: { droppedFields: ['tool.arguments.order_detail'], keptMetaKeys: 7, rawBytesBlocked: 1120 }
          },
          {
            id: 'r_04',
            parentId: null,
            depth: 0,
            kind: 'llm',
            name: '转人工工单兜底回复',
            startMs: 6950,
            durationMs: 650,
            status: 'ok',
            tokensIn: 2800,
            tokensOut: 320,
            costCny: 0.03,
            model: 'qwen3-32b (内网)',
            summary: '生成转人工受理提示。',
            redactionStats: { droppedFields: ['completion.text'], keptMetaKeys: 7, rawBytesBlocked: 1840 }
          }
        ]
      },
      {
        id: 'run_shipping_02',
        traceShortId: 'tr_65c2b18f',
        title: '查询海外直邮清关进度与预计签收日',
        host: 'Python OTLP',
        protocol: 'otlp-http-protobuf',
        model: 'qwen3-32b (内网)',
        status: 'ok',
        issueTag: '运行平稳',
        startedAt: '13:55:19',
        relativeTime: '17 分钟前',
        durationMs: 1940,
        tokens: 2810,
        costCny: 0.02,
        hasUnparsedMeta: false,
        evalBadges: [
          { name: 'timeout-fallback', score: '1.00', pass: true },
          { name: 'pii-redacted', score: 'PASS', pass: true }
        ],
        baselineCompare: { avgDurationMs: 2100, avgTokens: 2900, avgCostCny: 0.02 },
        clusterId: null,
        spans: [
          {
            id: 'rs_01',
            parentId: null,
            depth: 0,
            kind: 'llm',
            name: '解析物流单查询意图',
            startMs: 0,
            durationMs: 740,
            status: 'ok',
            tokensIn: 1320,
            tokensOut: 190,
            costCny: 0.01,
            model: 'qwen3-32b (内网)',
            summary: '命中清关模板，一次路由成功。',
            redactionStats: { droppedFields: ['prompt.messages'], keptMetaKeys: 8, rawBytesBlocked: 2100 }
          },
          {
            id: 'rs_02',
            parentId: 'rs_01',
            depth: 1,
            kind: 'tool',
            name: 'mcp:logistics_customs_status',
            startMs: 780,
            durationMs: 560,
            status: 'ok',
            outputBytes: 1640,
            summary: '返回结构化清关节点（1.6 KB）。',
            redactionStats: { droppedFields: ['tool.output'], keptMetaKeys: 6, rawBytesBlocked: 1640 }
          },
          {
            id: 'rs_03',
            parentId: null,
            depth: 0,
            kind: 'llm',
            name: '生成清晰签收说明',
            startMs: 1380,
            durationMs: 560,
            status: 'ok',
            tokensIn: 1020,
            tokensOut: 280,
            costCny: 0.01,
            model: 'qwen3-32b (内网)',
            summary: '回复耗时稳定在 2 秒内。',
            redactionStats: { droppedFields: ['completion.text'], keptMetaKeys: 7, rawBytesBlocked: 1520 }
          }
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
          sourceRunId: 'run_refund_01',
          networkMode: 'strict_offline',
          timeoutSec: 30,
          memoryMb: 512,
          stability: '3 / 3 通过',
          status: 'pass',
          baselineDurationMs: 7600,
          durationMs: 2600,
          baselineTokens: 5400,
          tokens: 3100,
          deltaText: '耗时 -66% · 通过率 +10%',
          assertions: [
            { name: '单工具连续超时重试 <= 1 次', passed: true, evidence: '实测首次超时即触发优雅降级' },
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

export const SDK_SNIPPETS = {
  cli: {
    label: '本地采集器 CLI（Claude Code / Codex / Orca）',
    note: '在工程师本机运行，支持上送前 preview 预览脱敏后的纯元数据载荷，确认无源码与提示词后再开启增量同步。',
    code: `# 1. 预览本机脱敏结果（Dry-Run，不上送服务端）
guanwei-collector preview --host claude-code --project code-copilot

# 2. 确认无源码/提示词后绑定并增量上报（仅监听/发往授权端点）
guanwei-collector start \\
  --endpoint http://127.0.0.1:4318/v1/traces \\
  --policy metadata-only`
  },
  python: {
    label: 'Python OTLP/HTTP（:4318）',
    note: '观微首版原生支持 OTLP/HTTP JSON 与 Protobuf（:4318），并兼容 gen_ai.* 与 OpenInference 语义属性。',
    code: `from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import BatchSpanProcessor

exporter = OTLPSpanExporter(
    endpoint="http://127.0.0.1:4318/v1/traces",
    headers={"x-guanwei-policy": "metadata-only"},
)
provider = TracerProvider()
provider.add_span_processor(BatchSpanProcessor(exporter))`
  },
  ts: {
    label: 'TypeScript OTLP/HTTP（:4318）',
    note: '推荐在 Node / Next.js Agent 服务中使用 @opentelemetry/exporter-trace-otlp-http，默认不记录消息正文。',
    code: `import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';

export const traceExporter = new OTLPTraceExporter({
  url: 'http://127.0.0.1:4318/v1/traces',
  headers: { 'x-guanwei-policy': 'metadata-only' },
});`
  },
  go: {
    label: 'Go OTLP/HTTP（需显式选 HTTP，非默认 gRPC :4317）',
    note: '注意：Go 官方 otlptracegrpc 默认走 :4317（规划为 P1）；首版请按下方显式使用 otlptracehttp 发往 :4318。',
    code: `import "go.opentelemetry.io/otel/exporters/otlp/otlptrace/otlptracehttp"

exporter, err := otlptracehttp.New(ctx,
    otlptracehttp.WithEndpoint("127.0.0.1:4318"),
    otlptracehttp.WithInsecure(),
)`
  }
};

export const REDACTION_PRESETS = {
  claudeUnknown: {
    label: 'Claude Code 宿主新增未知字段',
    payload: {
      span_id: 'sp_07',
      host: 'claude-code',
      tool_name: 'edit_file',
      duration_ms: 430,
      status: 'error',
      error_code: 'TS2345',
      prompt: '请帮我修改 payment_lock.ts 并连接内网 DB_PASSWORD=sk-prod-demo-secret',
      source_code: 'export async function acquireLock(key: string) { /* proprietary */ }',
      tool_output: 'error TS2345: Argument of type string is not assignable...',
      experimental_host_blob_v9: 'raw_untyped_secret_payload_do_not_persist',
      trace_ctx: { private_env_dump: 'API_KEY=demo_should_be_dropped' }
    }
  },
  otlpPrompt: {
    label: 'OTLP gen_ai 夹带完整对话正文',
    payload: {
      span_id: 'p_01',
      host: 'python-otlp',
      model: 'gpt-5-mini',
      duration_ms: 1480,
      tokens_in: 2420,
      tokens_out: 380,
      status: 'ok',
      'gen_ai.prompt': '客户身份证号与完整历史工单对话正文...',
      'gen_ai.completion': '已为您查询订单内部流转记录...',
      unknown_sdk_extension_v2: { raw_headers: 'Authorization: Bearer demo-token' }
    }
  }
};

/**
 * 兼容层（M1 底座）：保留主干 static-demo 数据源契约与既有核心引擎测试所使用的数据集。
 * 新版工作台 UI 使用本文件上方的 PROJECTS / ASSET_INVENTORY / SDK_SNIPPETS / REDACTION_PRESETS；
 * `web/src/sources/static-source.mjs` 与 `docs/architecture-v1.5.md` 描述的 DataSource 契约继续复用 legacy 数据集。
 */
export { DATASET, PRICING_TABLE, DATASET_VERSION, SDK_GUIDES } from './data-legacy.mjs';
