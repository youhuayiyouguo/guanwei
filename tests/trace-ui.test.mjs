import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { DATASET } from '../web/src/data.mjs';
import {
  renderOverview,
  renderRunRows,
  renderRunCount,
  computeDiagnosticModel,
  getFilteredRuns,
  buildSparkline
} from '../web/src/ui/overview.mjs';
import { renderTraces, renderTracesInspector, getTraceModel } from '../web/src/ui/traces.mjs';
import { renderEvals } from '../web/src/ui/evals.mjs';
import {
  renderConnect,
  renderDryRunOutput,
  runDryRun,
  parseDryRunInput,
  renderSdkPanel,
  renderCollectorPanel,
  DRY_RUN_DEFAULT_TEXT,
  DRY_RUN_ALLOWLIST,
  SDK_ORDER
} from '../web/src/ui/connect.mjs';
import { esc } from '../web/src/ui/dom.mjs';
import { icon } from '../web/src/ui/icons.mjs';
import { SDK_GUIDES } from '../web/src/data.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const PROJECT = DATASET.projects.find((item) => item.id === 'code-copilot');
const ORDER_PROJECT = DATASET.projects.find((item) => item.id === 'order-agent');

function makeState(overrides = {}) {
  return {
    range: 'today',
    currency: 'CNY',
    projectId: 'code-copilot',
    runFilters: { status: 'all', host: 'all', model: 'all', query: '' },
    mutedDiagIds: new Set(),
    view: 'overview',
    sdkTab: 'claude',
    dryRunText: DRY_RUN_DEFAULT_TEXT,
    collectorPaused: false,
    inspectorTab: 'summary',
    selectedRunId: 'run_cc_lock_01',
    selectedSpanId: 'sp_cc_07',
    highlightSpanId: null,
    demoEmpty: false,
    evalRunResults: {},
    extraEvalCases: {},
    auditEntries: [],
    governanceOpen: false,
    ...overrides
  };
}

function stripTagValues(tag) {
  return tag.replace(/"[^"]*"/g, '""').replace(/'[^']*'/g, "''");
}

function assertNoUnsafeMarkup(html, label) {
  assert.equal(/<script/i.test(html), false, `${label} 不应包含 script 标签`);
  assert.equal(/<style/i.test(html), false, `${label} 不应包含 style 标签`);
  const tags = html.match(/<[a-z][^>]*>/gi) || [];
  for (const tag of tags) {
    const stripped = stripTagValues(tag);
    assert.equal(/\son[a-z]+\s*=/i.test(stripped), false, `${label} 不应包含内联事件处理器: ${tag.slice(0, 80)}`);
    assert.equal(/\sstyle\s*=/i.test(stripped), false, `${label} 不应包含内联 style 属性: ${tag.slice(0, 80)}`);
  }
  assert.equal(/javascript:/i.test(html.replace(/&lt;img[^<]*/g, '')), false, `${label} 不应包含 javascript: 协议`);
}

test('[AC-007.2] 总览渲染非等权指标条、诊断收件箱动态规则结果与动作', () => {
  const html = renderOverview({ project: PROJECT, state: makeState(), projects: DATASET.projects });
  assert.ok(html.includes('metric-strip'));
  assert.ok(html.includes('metric-main'));
  assert.ok(html.includes('spark'));
  assert.ok(html.includes('num'));
  assert.ok(html.includes('诊断收件箱'));
  assert.ok(html.includes('REPEAT_FAILURE_LOOP'));
  assert.ok(html.includes('v1.0.0'));
  assert.ok(html.includes('观测事实'));
  assert.ok(html.includes('严重'));
  assert.ok(html.includes('影响'));
  assert.ok(html.includes('关联运行费用'));
  assert.ok(html.includes('data-action="open-evidence"'));
  assert.ok(html.includes('data-action="mute-diag"'));
  assert.ok(html.includes('data-action="to-eval"'));
  assert.ok(html.includes('直达现场'));
  assert.ok(html.includes('静音'));
  assert.ok(html.includes('转为回归'));
  assert.ok(html.includes('data-action="set-status"'));
  assert.ok(html.includes('id="runSearchInput"'));
  assert.ok(html.includes('id="runsList"'));
  assertNoUnsafeMarkup(html, 'overview');
});

test('[AC-007.2] 静音仅隐藏展示并显示已静音计数与一键恢复入口', () => {
  const base = makeState();
  const model = computeDiagnosticModel(PROJECT, base);
  assert.ok(model.activeEntries.length >= 2);
  const mutedKey = model.activeEntries[0].key;
  const mutedState = makeState({ mutedDiagIds: new Set([mutedKey]) });
  const html = renderOverview({ project: PROJECT, state: mutedState, projects: DATASET.projects });
  assert.ok(html.includes('data-testid="muted-banner"'));
  assert.ok(html.includes('已静音'));
  assert.ok(html.includes('一键恢复'));
  assert.ok(html.includes('data-action="unmute-all"'));
  assert.equal(html.includes(`data-diag-key="${mutedKey}"`), false);
  const afterModel = computeDiagnosticModel(PROJECT, mutedState);
  assert.equal(afterModel.activeEntries.length, model.activeEntries.length - 1);
  assert.equal(afterModel.mutedEntries.length, 1);
});

test('[AC-007.4] 三类空态：演示空态、无待处理诊断、筛选结果为空均独立渲染', () => {
  const firstRun = renderOverview({
    project: PROJECT,
    state: makeState({ demoEmpty: true }),
    projects: DATASET.projects
  });
  assert.ok(firstRun.includes('data-empty="first-run"'));
  assert.ok(firstRun.includes('一键加载脱敏合成样例'));
  assert.equal((firstRun.match(/data-action="open-sdk"/g) || []).length, 6);
  assert.ok(firstRun.includes('Claude Code'));
  assert.ok(firstRun.includes('TypeScript OTLP/HTTP'));

  const model = computeDiagnosticModel(PROJECT, makeState());
  const allKeys = model.entries.map((entry) => entry.key);
  const allMuted = renderOverview({
    project: PROJECT,
    state: makeState({ mutedDiagIds: new Set(allKeys) }),
    projects: DATASET.projects
  });
  assert.ok(allMuted.includes('data-empty="no-diagnostics"'));
  assert.ok(allMuted.includes('无待处理诊断'));
  assert.ok(allMuted.includes('一键恢复已静音诊断'));

  const filterEmpty = renderRunRows({
    project: PROJECT,
    state: makeState({ runFilters: { status: 'all', host: 'all', model: 'all', query: 'no-such-run-xyz' } })
  });
  assert.ok(filterEmpty.includes('data-empty="filter"'));
  assert.ok(filterEmpty.includes('筛选结果为空'));
  assert.ok(filterEmpty.includes('清空筛选条件'));
});

test('[AC-007.3] 组合筛选逻辑与局部渲染行内容正确', () => {
  const filteredError = getFilteredRuns(PROJECT, makeState({ runFilters: { status: 'error', host: 'all', model: 'all', query: '' } }));
  assert.deepEqual(filteredError.map((run) => run.id), ['run_cc_lock_01']);
  const filteredTool = getFilteredRuns(PROJECT, makeState({ runFilters: { status: 'all', host: 'all', model: 'all', query: 'query_schema_explain' } }));
  assert.deepEqual(filteredTool.map((run) => run.id), ['run_cc_points_02']);
  const filteredCombo = getFilteredRuns(PROJECT, makeState({ runFilters: { status: 'warn', host: 'Codex', model: 'gw-codex-5', query: '积分' } }));
  assert.deepEqual(filteredCombo.map((run) => run.id), ['run_cc_points_02']);
  const rows = renderRunRows({ project: PROJECT, state: makeState({ runFilters: { status: 'error', host: 'all', model: 'all', query: '' } }) });
  assert.ok(rows.includes('修复支付回调幂等校验并发锁'));
  assert.equal(rows.includes('重构会员积分对账定时任务'), false);
  assert.equal(renderRunCount({ project: PROJECT, state: makeState() }), '4 / 4');
  assert.ok(buildSparkline([1, 2, 3]).includes('polyline'));

  const initialOverview = renderOverview({ project: PROJECT, state: makeState(), projects: DATASET.projects });
  assert.ok(initialOverview.includes('id="runsCount">4 / 4</span>'), '总览初始渲染应直接输出 4 / 4 而非占位符 —');
  const orderOverview = renderOverview({
    project: ORDER_PROJECT,
    state: makeState({ projectId: ORDER_PROJECT.id }),
    projects: DATASET.projects
  });
  const expectedOrderCount = renderRunCount({ project: ORDER_PROJECT, state: makeState({ projectId: ORDER_PROJECT.id }) });
  assert.ok(orderOverview.includes(`id="runsCount">${expectedOrderCount}</span>`), '切项目后最近运行计数应立即同步');
});

test('[AC-007.2] 总览 3 条 Sparkline 按时间升序（左旧右新）绘制趋势', () => {
  const html = renderOverview({ project: PROJECT, state: makeState(), projects: DATASET.projects });
  const polylines = [...html.matchAll(/<polyline class="spark-line" points="([^"]+)"><\/polyline>/g)].map((m) => m[1]);
  assert.equal(polylines.length, 3, '总览指标条应包含健康、耗时、费用 3 条 sparkline');
  const parseEndpoints = (pts) => {
    const coords = pts.trim().split(/\s+/).map((pair) => pair.split(',').map(Number));
    return { firstY: coords[0][1], lastY: coords[coords.length - 1][1] };
  };
  // PROJECT today: 最旧 run_cc_otlp_04 (ok=100, 2320ms, ¥0.03) -> 最新 run_cc_lock_01 (error=28, 14200ms, ¥0.96)
  // SVG y 轴向下增大：值越高 y 越小
  const health = parseEndpoints(polylines[0]);
  const duration = parseEndpoints(polylines[1]);
  const cost = parseEndpoints(polylines[2]);
  assert.ok(health.firstY < health.lastY, `健康趋势应左高(100)右低(28)，实际 firstY=${health.firstY}, lastY=${health.lastY}`);
  assert.ok(duration.firstY > duration.lastY, `耗时趋势应左低(2.32s)右高(14.20s)，实际 firstY=${duration.firstY}, lastY=${duration.lastY}`);
  assert.ok(cost.firstY > cost.lastY, `费用趋势应左低(0.03)右高(0.96)，实际 firstY=${cost.firstY}, lastY=${cost.lastY}`);
});

test('[AC-007.5] 渲染输出转义 XSS 且无内联事件/脚本/样式，CSS 含无障碍与响应式规则', () => {
  const xss = '<img src=x onerror=alert(1)>"\'></script>';
  const evilProject = {
    ...PROJECT,
    name: xss,
    subtitle: xss,
    runs: [
      {
        ...PROJECT.runs[0],
        title: xss,
        spans: PROJECT.runs[0].spans.map((span) => ({ ...span, name: span.name + xss, summary: xss }))
      }
    ]
  };
  const htmls = [
    renderOverview({ project: evilProject, state: makeState({ range: '30d' }), projects: [evilProject] }),
    renderTraces({ project: evilProject, state: makeState({ selectedSpanId: 'sp_cc_07' }) }),
    renderEvals({ project: evilProject, state: makeState() }),
    renderConnect({ project: evilProject, state: makeState() })
  ];
  for (const html of htmls) {
    assert.equal(html.includes('<img src=x'), false, 'XSS 标签必须被转义');
    assertNoUnsafeMarkup(html, 'xss-suite');
  }
  assert.ok(htmls[0].includes('&lt;img src=x'), '总览应转义项目名与运行标题');
  assert.ok(htmls[1].includes('&lt;img src=x'), '轨迹调试器应转义步骤名与摘要');
  assert.equal(esc('<a href="x">&\'</a>'), '&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;');
  assert.ok(icon('shield').includes('currentColor'));
  assert.ok(icon('unknown-icon-name').includes('<svg'));

  const indexHtml = fs.readFileSync(path.join(ROOT, 'web/src/index.html'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'web/src/styles.css'), 'utf8');
  const appSource = fs.readFileSync(path.join(ROOT, 'web/src/app.mjs'), 'utf8');
  assert.equal(/<script(?![^>]*\bsrc="\.\/app\.mjs")/i.test(indexHtml), false, 'index.html 仅允许外链模块脚本');
  for (const tag of indexHtml.match(/<[a-z][^>]*>/gi) || []) {
    const stripped = stripTagValues(tag);
    assert.equal(/\son[a-z]+\s*=/i.test(stripped), false, `index.html 内联事件: ${tag.slice(0, 80)}`);
    assert.equal(/\sstyle\s*=/i.test(stripped), false, `index.html 内联样式: ${tag.slice(0, 80)}`);
  }
  assert.equal(/<style/i.test(indexHtml), false);
  assert.equal(/https?:\/\/(?!127\.0\.0\.1)/.test(indexHtml + css), false, '不得引用外链资源');
  assert.ok(css.includes('@media (prefers-reduced-motion: reduce)'));
  assert.ok(css.includes('min-height: 44px'));
  assert.ok(css.includes('max-width: 720px'));
  assert.ok(css.includes('tabular-nums'));
  assert.equal(/showModal\s*\(\s*html/i.test(appSource), false, '不得保留原始 HTML 弹窗接口');
  const cmdBlockMatch = css.match(/\.cmd-block\s*\{[^}]*\}/);
  assert.ok(cmdBlockMatch, '应定义 .cmd-block 样式');
  assert.ok(cmdBlockMatch[0].includes('white-space: pre'));
  assert.equal(cmdBlockMatch[0].includes('text-overflow: ellipsis'), false, '.cmd-block 不得截断 http://');
  assert.equal(/overflow:\s*hidden/.test(cmdBlockMatch[0]), false, '.cmd-block 不得裁切长 URL');
});

test('[AC-008.1] 轨迹调试器渲染并行泳道、断链缺口与 unparsed_meta 降级元信息', () => {
  const parallel = renderTraces({
    project: PROJECT,
    state: makeState({ selectedRunId: 'run_cc_points_02', selectedSpanId: 'sp_pt_05' })
  });
  assert.ok(parallel.includes('并行泳道 1/2'));
  assert.ok(parallel.includes('并行泳道 2/2'));
  assert.ok(parallel.includes('lane-rail'));
  assert.ok(parallel.includes('is-parallel'));
  assert.ok(parallel.includes('tree-indent'));

  const broken = renderTraces({
    project: PROJECT,
    state: makeState({ selectedRunId: 'run_cc_broken_05', selectedSpanId: 'sp_br_01' })
  });
  assert.ok(broken.includes('断链缺口'));
  assert.ok(broken.includes('sp_missing_parent_99'));
  assert.ok(broken.includes('is-gap'));
  assert.ok(broken.includes('data-action="select-span"'));
  assertNoUnsafeMarkup(broken, 'traces-broken');

  const gapInspector = renderTracesInspector({
    project: PROJECT,
    state: makeState({ selectedRunId: 'run_cc_broken_05', selectedSpanId: 'gap:sp_missing_parent_99' })
  });
  assert.ok(gapInspector.includes('不伪造父节点'));
  assert.ok(gapInspector.includes('sp_missing_parent_99'));

  const unparsedInspector = renderTracesInspector({
    project: PROJECT,
    state: makeState({ selectedRunId: 'run_cc_lock_01', selectedSpanId: 'sp_cc_07' })
  });
  assert.ok(unparsedInspector.includes('未解析未知字段（原值已丢弃）'));
  assert.ok(unparsedInspector.includes('host_ext.experimental_blob_v9'));
  assert.ok(unparsedInspector.includes('UNKNOWN_FIELD_DROPPED'));
  assert.ok(unparsedInspector.includes('claude-code@1.2.0'));
  assert.ok(unparsedInspector.includes('字段路径'));
  assert.equal(unparsedInspector.includes('SYNTHETIC'), false);
});

test('[AC-008.2] 轨迹证据高亮、键盘提示与键盘可导航标记', () => {
  const html = renderTraces({
    project: PROJECT,
    state: makeState({ selectedRunId: 'run_cc_lock_01', selectedSpanId: 'sp_cc_05', highlightSpanId: 'sp_cc_05' })
  });
  assert.ok(html.includes('is-selected'));
  assert.ok(html.includes('is-highlight'));
  assert.ok(html.includes('is-evidence'));
  assert.ok(html.includes('已定位'));
  assert.ok(html.includes('aria-selected="true"'));
  assert.ok(html.includes('tabindex="0"'));
  assert.ok(html.includes('role="option"'));
  assert.ok(html.includes('ArrowUp') || html.includes('↑'));
  assert.ok(html.includes('Enter'));
  assert.ok(html.includes('tabindex="-1"'));
});

test('[AC-008.3] 详情抽屉支持步骤摘要 / 基线对比 / 协议元数据三视图', () => {
  const summary = renderTracesInspector({ project: PROJECT, state: makeState({ inspectorTab: 'summary', selectedSpanId: 'sp_cc_05' }) });
  assert.ok(summary.includes('写入变更后触发 TypeScript 类型校验失败'));
  assert.ok(summary.includes('步骤类型'));

  const compare = renderTracesInspector({ project: PROJECT, state: makeState({ inspectorTab: 'compare' }) });
  assert.ok(compare.includes('样本数'));
  assert.ok(compare.includes('波动区间'));
  assert.ok(compare.includes('n = 24'));
  assert.ok(compare.includes('±') || compare.includes('σ'));
  // run_cc_lock_01: run.durationMs=14200 vs base.avgDurationMs=7400 => +92% (badge-danger)，不得误用单步 430ms 算出 -94%
  assert.ok(compare.includes('+92%'), '端到端耗时变化率应按整次运行 14.20s vs 基线 7.40s 显示 +92%');
  assert.equal(compare.includes('-94%'), false, '不得误用单步 Span 耗时计算端到端耗时变化率');
  assert.ok(/端到端耗时<\/span><span class="badge badge-danger badge-xs">\+92%<\/span>/.test(compare), '耗时恶化 >10% 应标红 badge-danger');
  assert.ok(compare.includes('¥0.31 → ¥0.96'), 'CNY 模式下单次估算费用应显示人民币');

  const compareUsd = renderTracesInspector({
    project: PROJECT,
    state: makeState({ inspectorTab: 'compare', currency: 'USD' })
  });
  assert.ok(compareUsd.includes('$0.04 → $0.13'), '切换 USD 后基线对比单次估算费用应同步换算为美元');
  assert.equal(compareUsd.includes('¥0.31'), false, 'USD 模式下不得残留硬编码人民币符号');

  const compareFast = renderTracesInspector({
    project: PROJECT,
    state: makeState({ inspectorTab: 'compare', selectedRunId: 'run_cc_otlp_04', selectedSpanId: 'sp_ot_01' })
  });
  // run_cc_otlp_04: 2320ms vs 2450ms => -5% (badge-ok)
  assert.ok(/端到端耗时<\/span><span class="badge badge-ok badge-xs">-5%<\/span>/.test(compareFast), '耗时优于或接近基线应标绿 badge-ok -5%');

  const tracesHtml = renderTraces({ project: PROJECT, state: makeState() });
  const overviewHtml = renderOverview({ project: PROJECT, state: makeState(), projects: DATASET.projects });
  assert.ok(/<div class="select-wrap[^"]*">\s*<select id="traceRunSelect"/.test(tracesHtml), '#traceRunSelect 应包裹 .select-wrap 下拉箭头');
  assert.ok(/<div class="select-wrap[^"]*">\s*<select id="hostFilter"/.test(overviewHtml), '#hostFilter 应包裹 .select-wrap 下拉箭头');
  assert.ok(/<div class="select-wrap[^"]*">\s*<select id="modelFilter"/.test(overviewHtml), '#modelFilter 应包裹 .select-wrap 下拉箭头');

  const protocol = renderTracesInspector({ project: PROJECT, state: makeState({ inspectorTab: 'protocol' }) });
  assert.ok(protocol.includes('&quot;schema_version&quot;: &quot;1.0&quot;'));
  assert.ok(protocol.includes('&quot;trace_id&quot;'));
  assert.ok(protocol.includes('&quot;parent_span_id&quot;'));

  const tabs = summary.match(/data-action="set-insp-tab"/g) || [];
  assert.equal(tabs.length, 3);
  assert.ok(summary.includes('步骤摘要'));
  assert.ok(summary.includes('基线对比'));
  assert.ok(summary.includes('协议元数据'));
});

test('[AC-008.4] 回归验证中心渲染基线/候选、采样点阵、断言直达与 simulated 状态', () => {
  const plain = renderEvals({ project: PROJECT, state: makeState() });
  assert.ok(plain.includes('基线 Baseline'));
  assert.ok(plain.includes('候选 Candidate'));
  assert.ok(plain.includes('dot-matrix'));
  assert.ok(plain.includes('sample-dot'));
  assert.ok(plain.includes('mean'));
  assert.ok(plain.includes('σ'));
  assert.ok(plain.includes('直达源 Span'));
  assert.ok(plain.includes('无关联 Span 证据'));
  assert.ok(plain.includes('data-action="run-eval"'));
  assert.ok(plain.includes('data-action="run-all-evals"'));
  assert.equal(plain.includes('SIMULATED'), false);

  const simulated = renderEvals({
    project: PROJECT,
    state: makeState({ evalRunResults: { case_cc_01: { status: 'simulated', simulated: true, finishedAt: Date.now() } } })
  });
  assert.ok(simulated.includes('SIMULATED'));
  assert.ok(simulated.includes('模拟演示态'));
  assert.ok(simulated.includes('不代表真实'));
  assert.ok(simulated.includes('data-sim-state="simulated"'));
  assert.equal(simulated.includes('succeeded'), true);
  assert.ok(simulated.includes('pass / succeeded'));

  const running = renderEvals({
    project: PROJECT,
    state: makeState({ evalRunResults: { case_cc_01: { status: 'running', startedAt: Date.now() } } })
  });
  assert.ok(running.includes('data-sim-state="running"'));
  assert.ok(running.includes('正在模拟执行'));

  const draft = renderEvals({
    project: PROJECT,
    state: makeState({
      extraEvalCases: {
        'code-copilot': [
          {
            id: 'case_draft_x',
            title: '防复发：草稿',
            runId: 'run_cc_lock_01',
            networkMode: 'strict_offline',
            quotas: { timeoutSec: 60, memoryMb: 512, cpuCores: 1, pidsMax: 64 },
            baseline: { ref: '待采集基线', passRate: null, durationSamplesMs: [], tokenSamples: [] },
            candidate: { ref: '候选草稿', passRate: null, durationSamplesMs: [], tokenSamples: [] },
            assertions: [{ id: 'a', name: '待运行断言', passed: null, evidence: '待运行验证', runId: 'run_cc_lock_01', spanId: 'sp_cc_05' }],
            source: 'from-diagnostic',
            simulated: true
          }
        ]
      }
    })
  });
  assert.ok(draft.includes('simulated 草稿用例'));
  assert.ok(draft.includes('待验证'));
  assertNoUnsafeMarkup(plain, 'evals');
});

test('[AC-008.5] 接入页：6 宿主向导、实时 Dry-Run 脱敏、采集器 Demo 状态与只读资产', () => {
  assert.deepEqual([...SDK_ORDER], ['claude', 'codex', 'orca', 'python', 'go', 'typescript']);
  for (const id of SDK_ORDER) {
    const guide = SDK_GUIDES[id];
    assert.ok(guide && guide.label && guide.code, `缺少 SDK 指南: ${id}`);
  }
  const sdkHtml = renderSdkPanel({ state: makeState({ sdkTab: 'go' }) });
  assert.equal((sdkHtml.match(/data-action="set-sdk"/g) || []).length, 6);
  assert.ok(sdkHtml.includes('Claude Code'));
  assert.ok(sdkHtml.includes('Codex'));
  assert.ok(sdkHtml.includes('Orca'));
  assert.ok(sdkHtml.includes('Python OTLP/HTTP'));
  assert.ok(sdkHtml.includes('Go OTLP/HTTP'));
  assert.ok(sdkHtml.includes('TypeScript OTLP/HTTP'));
  assert.ok(sdkHtml.includes('http://127.0.0.1:4318/v1/traces'));
  assert.ok(sdkHtml.includes(':4317'));
  assert.ok(sdkHtml.includes('cmd-block'));
  assert.ok(sdkHtml.includes('copy-sdk'));
  assertNoUnsafeMarkup(sdkHtml, 'sdk');

  assert.deepEqual(parseDryRunInput('{bad json').ok, false);
  assert.equal(parseDryRunInput('[1,2]').ok, false);
  const dryResult = runDryRun(DRY_RUN_DEFAULT_TEXT);
  assert.equal(dryResult.ok, true);
  assert.deepEqual(Object.keys(dryResult.safe).sort(), [...DRY_RUN_ALLOWLIST].sort());
  assert.ok(dryResult.strippedCount >= 5);
  const outputHtml = renderDryRunOutput(DRY_RUN_DEFAULT_TEXT);
  for (const raw of [
    'SYNTHETIC_PROMPT_BODY',
    '/synthetic/workspace/payment_lock.ts',
    'SYNTHETIC_UNKNOWN_RAW_VALUE_DO_NOT_FORWARD',
    'SYNTHETIC_NESTED_RAW_VALUE'
  ]) {
    assert.equal(outputHtml.includes(raw), false, `Dry-Run 输出泄漏原值: ${raw}`);
  }
  assert.ok(outputHtml.includes('unparsedMeta'));
  assert.ok(outputHtml.includes('key_path'));
  assert.ok(outputHtml.includes('UNKNOWN_FIELD_DROPPED'));

  const custom = runDryRun('{"tool_name":"x","duration_ms":5,"api_key":"SECRET_XYZ_VALUE"}');
  assert.equal(custom.ok, true);
  assert.equal(JSON.stringify(custom).includes('SECRET_XYZ_VALUE'), false);

  const collector = renderCollectorPanel({ state: makeState({ collectorPaused: false }) });
  assert.ok(collector.includes('Demo 模拟状态'));
  assert.ok(collector.includes('data-collector-state="buffering"'));
  assert.ok(collector.includes('模拟暂停缓冲'));
  const paused = renderCollectorPanel({ state: makeState({ collectorPaused: true }) });
  assert.ok(paused.includes('data-collector-state="paused"'));
  assert.ok(paused.includes('模拟恢复缓冲'));
  assert.ok(paused.includes('已暂停（模拟）'));

  const connect = renderConnect({ project: PROJECT, state: makeState() });
  assert.ok(connect.includes('只读资产清点'));
  assert.ok(connect.includes('mcp:query_schema_explain'));
  assert.ok(connect.includes('检测到漂移'));
  assertNoUnsafeMarkup(connect, 'connect');
});

test('[AC-008.6] 治理区只读认证、受控清理与审计、Egress 白名单与缺价未定价', () => {
  const defaultState = makeState();
  const connect = renderConnect({ project: PROJECT, state: defaultState });
  const govMatch = connect.match(/<details[^>]*id="governanceFold"[^>]*>/);
  assert.ok(govMatch, '治理区应为独立折叠 details');
  assert.equal(govMatch[0].includes(' open'), false, '治理区默认折叠');

  const openHtml = renderConnect({ project: PROJECT, state: makeState({ governanceOpen: true }) });
  assert.ok(/<details[^>]*id="governanceFold"[^>]* open/.test(openHtml));

  assert.ok(openHtml.includes('DEPLOY_MODE=local'));
  assert.ok(openHtml.includes('DEPLOY_MODE=enterprise'));
  assert.ok(openHtml.includes('企业 OIDC'));
  assert.ok(openHtml.includes('不提供关闭、降级或切换认证模式的入口'));
  assert.equal(/关闭\s*OIDC|切换认证模式|一键降级/.test(openHtml.replace('不提供关闭、降级或切换认证模式的入口', '')), false, '不得出现认证降级控件文案');
  const govPart = openHtml.slice(openHtml.indexOf('governanceFold'));
  assert.equal(/<button[^>]*>[^<]*(?:关闭 OIDC|切换 OIDC|降级认证|切换部署模式)/.test(govPart), false);
  assert.equal(govPart.includes('DROP PARTITION'), false, '不得出现直接 DROP 分区入口');
  assert.ok(openHtml.includes('不承诺零锁表'));
  assert.ok(openHtml.includes('仅 Org Admin 权限'));
  assert.ok(openHtml.includes('发起受控人工清理'));
  assert.ok(openHtml.includes('影响预览'));
  assert.ok(openHtml.includes('llm-gateway.synthetic.example'));
  assert.ok(openHtml.includes('默认全拒'));
  assert.ok(openHtml.includes('gw-internal-unpriced'));
  assert.ok(openHtml.includes('未定价'));
  assert.ok(openHtml.includes('审计日志'));

  const withAudit = renderConnect({
    project: PROJECT,
    state: makeState({
      governanceOpen: true,
      auditEntries: [
        {
          at: '15:30:00',
          role: 'Org Admin',
          action: 'RETENTION_CLEANUP_REQUEST',
          detail: '影响 1 个过期分区',
          mode: 'recorded · simulated'
        }
      ]
    })
  });
  assert.ok(withAudit.includes('RETENTION_CLEANUP_REQUEST'));
  assert.ok(withAudit.includes('Org Admin'));

  const orderHtml = renderConnect({ project: ORDER_PROJECT, state: makeState({ governanceOpen: true }) });
  assert.ok(orderHtml.includes('spans_2026_11_15'));
  assert.ok(orderHtml.includes('未定价'));
});

function makeMissingPayloadProject() {
  const baseRun = PROJECT.runs[0];
  const run = {
    ...baseRun,
    id: 'run_syn_missing_payload',
    title: '缺少返回体字节数的工具运行',
    status: 'ok',
    startedAtMs: Date.UTC(2026, 11, 30, 6, 0, 0),
    durationMs: 1200,
    spans: [
      {
        id: 'sp_syn_01',
        parentId: null,
        name: '工具步骤无返回体字节数',
        kind: 'tool',
        toolName: 'mystery_tool',
        startMs: 0,
        durationMs: 300,
        status: 'ok',
        summary: '未上报 payloadBytes，应按证据不足处理。'
      }
    ]
  };
  return { ...PROJECT, runs: [run] };
}

test('[AC-007.2] 总览首要诊断唯一突出、沿用既有排序并收起重复徽章', () => {
  const model = computeDiagnosticModel(PROJECT, makeState());
  const html = renderOverview({ project: PROJECT, state: makeState(), projects: DATASET.projects });
  const keys = [...html.matchAll(/data-diag-key="([^"]+)"/g)].map((m) => m[1]).filter((key) => key !== '');
  const expectedKeys = model.activeEntries.map((entry) => entry.key);
  // data-diag-key 在卡片与动作按钮上都会出现，去重后应保持 computeDiagnosticModel 的排序
  const uniqueKeys = keys.filter((key, index) => keys.indexOf(key) === index);
  assert.deepEqual(uniqueKeys, expectedKeys, '总览诊断顺序应沿用严重度/影响/时间排序');
  assert.equal((html.match(/class="diag-card is-danger is-primary"/g) || []).length, 1, '首条诊断应唯一为首要卡');
  assert.equal((html.match(/class="diag-card is-warn is-compact"/g) || []).length, 2, '其余诊断应收起为紧凑行');
  assert.equal((html.match(/class="badge badge-fact"/g) || []).length, 1, '重复的「观测事实」徽章只在首要卡出现一次');
  assert.equal(html.includes('所属运行'), true, '首要卡应明确标注所属运行');
  assert.equal(html.includes('修复支付回调幂等校验并发锁'), true, '首要卡应展示所属运行标题');
  assert.equal((html.match(/class="btn btn-sm btn-primary diag-jump-btn"/g) || []).length, 1, '全页仅首要诊断卡使用实心主操作「直达现场」');
  assert.equal((html.match(/diag-jump-btn/g) || []).length, 3, '每张诊断卡仅保留一个「直达现场」操作');
  assert.equal((html.match(/直达现场/g) || []).length, 3);
  assert.equal(html.includes('代表运行'), false, '首要卡已展示所属运行，不再重复代表运行文案');
});

test('[AC-007.4] 无命中与无数据空态分开提示，仅命中项列为待处理', () => {
  const okOnly = { ...PROJECT, runs: [PROJECT.runs.find((run) => run.id === 'run_cc_otlp_04')] };
  const noHitHtml = renderOverview({ project: okOnly, state: makeState(), projects: [okOnly] });
  assert.ok(noHitHtml.includes('data-empty="no-diagnostics"'), '有运行但无命中应展示无待处理诊断空态');
  assert.ok(noHitHtml.includes('暂无待处理诊断'));
  assert.equal(noHitHtml.includes('data-empty="no-runs"'), false);

  const noDataProject = { ...PROJECT, runs: [] };
  const noDataHtml = renderOverview({ project: noDataProject, state: makeState(), projects: [noDataProject] });
  assert.ok(noDataHtml.includes('data-empty="no-runs"'), '时间窗口内无运行应展示独立的数据空态');
  assert.ok(noDataHtml.includes('当前时间窗口暂无运行数据'));
  assert.ok(noDataHtml.includes('切换到近 7 天'));
  assert.equal(noDataHtml.includes('data-empty="no-diagnostics"'), false);

  const missingPayload = makeMissingPayloadProject();
  const missingModel = computeDiagnosticModel(missingPayload, makeState());
  assert.equal(missingModel.activeEntries.length, 0, 'hit:false 的证据不足诊断不得列入待处理');
  const missingOverview = renderOverview({ project: missingPayload, state: makeState(), projects: [missingPayload] });
  assert.ok(missingOverview.includes('data-empty="no-diagnostics"'), '仅有证据不足诊断时也属于无命中而非无数据');
  assert.equal(missingOverview.includes('LARGE_PAYLOAD'), false, '未命中项不得渲染为诊断卡');
});

test('[AC-008.2] 连续失败三次显示「第 N 次，共 3 次」，三次证据可直接点选且仅当前项已定位', () => {
  const auto = renderTraces({
    project: PROJECT,
    state: makeState({ selectedRunId: 'run_cc_lock_01', selectedSpanId: null, highlightSpanId: null })
  });
  const autoModel = getTraceModel({
    project: PROJECT,
    state: makeState({ selectedRunId: 'run_cc_lock_01', selectedSpanId: null, highlightSpanId: null })
  });
  assert.equal(autoModel.selected.node.id, 'sp_cc_05', '默认应选中首条关联证据');
  assert.ok(auto.includes('第 1 次，共 3 次') && auto.includes('第 2 次，共 3 次') && auto.includes('第 3 次，共 3 次'));
  assert.equal((auto.match(/class="evidence-btn/g) || []).length, 3, '三次证据均应提供直接点选按钮');
  assert.ok(/class="evidence-btn is-current"[^>]*data-span-id="sp_cc_05"/.test(auto));
  assert.equal(auto.includes('已定位'), false, '尚未切换定位时不应误标已定位');

  const switched = renderTraces({
    project: PROJECT,
    state: makeState({ selectedRunId: 'run_cc_lock_01', selectedSpanId: 'sp_cc_06', highlightSpanId: 'sp_cc_06' })
  });
  assert.equal((switched.match(/已定位/g) || []).length, 1, '切换后只有当前项标为已定位');
  assert.ok(/class="trace-row is-selected is-highlight is-evidence"[^>]*data-span-id="sp_cc_06"/.test(switched), '选中行应同步为当前证据并高亮');
  assert.ok(/class="evidence-btn is-current"[^>]*data-span-id="sp_cc_06"[^>]*aria-pressed="true"/.test(switched), '诊断证据按钮应同步当前项');
  const inspector = renderTracesInspector({
    project: PROJECT,
    state: makeState({ selectedRunId: 'run_cc_lock_01', selectedSpanId: 'sp_cc_06', highlightSpanId: 'sp_cc_06' })
  });
  assert.ok(inspector.includes('第 2 次，共 3 次'), '详情抽屉应同步证据序号');
  assert.ok(inspector.includes('未检查上游接口类型直接重试修改'), '详情抽屉应同步第 2 次失败摘要');
});

test('[AC-008.2] 轨迹页仅列命中诊断，证据不足项单列且不标为证据', () => {
  const missingPayload = makeMissingPayloadProject();
  const html = renderTraces({ project: missingPayload, state: makeState({ selectedSpanId: null, highlightSpanId: null }) });
  assert.ok(html.includes('data-testid="non-hit-note"'), '证据不足诊断应以单独提示呈现');
  assert.ok(html.includes('未计入待处理'));
  assert.ok(html.includes('缺少返回体字节数'));
  assert.equal(html.includes('diag-chip'), false, '证据不足项不得列为待处理诊断 chip');
  assert.equal(html.includes('is-evidence'), false, '证据不足项不得被误标为诊断证据');
  const model = getTraceModel({ project: missingPayload, state: makeState({ selectedSpanId: null, highlightSpanId: null }) });
  assert.equal(model.diagnostics.length, 0);
  assert.equal(model.nonHitDiagnostics.length, 1);
  assert.equal(model.evidenceIds.size, 0);
});

test('[AC-008.2] 证据缺失时明确提示并允许查看原轨迹，禁止误标其他步骤', () => {
  const missingState = makeState({ selectedRunId: 'run_cc_lock_01', selectedSpanId: 'sp_missing_ev_9', highlightSpanId: null });
  const model = getTraceModel({ project: PROJECT, state: missingState });
  assert.equal(model.selected, null, '缺失证据时不得自动回退选中其他步骤');
  assert.equal(model.missingEvidence.spanId, 'sp_missing_ev_9');
  assert.equal(model.rawView, true);
  const html = renderTraces({ project: PROJECT, state: missingState });
  assert.ok(html.includes('data-testid="missing-evidence-alert"'));
  assert.ok(html.includes('未找到证据步骤 sp_missing_ev_9'));
  assert.ok(html.includes('不会自动选中或标记其他步骤'));
  assert.ok(html.includes('data-action="view-raw-trace"'));
  assert.ok(html.includes('查看原轨迹'));
  assert.equal((html.match(/class="trace-row[^"]*is-selected/g) || []).length, 0, '不得选中其他步骤');
  assert.equal((html.match(/class="trace-row[^"]*is-highlight/g) || []).length, 0, '不得高亮其他步骤');
  assert.equal(html.includes('已定位'), false, '不得把其他步骤误标已定位');
  assert.equal((html.match(/<button type="button" class="trace-row/g) || []).length, 9, '原轨迹步骤仍应完整可查看');
  const inspector = renderTracesInspector({ project: PROJECT, state: missingState });
  assert.ok(inspector.includes('证据步骤缺失'));
  assert.equal(inspector.includes('请选择一个 Span 查看详情'), false);

  const emptySpanState = makeState({ selectedRunId: 'run_cc_lock_01', selectedSpanId: null, highlightSpanId: null, locateMissingSpanId: '' });
  const emptyHtml = renderTraces({ project: PROJECT, state: emptySpanState });
  assert.ok(emptyHtml.includes('未找到证据步骤 （未提供）'));
  assert.equal((emptyHtml.match(/class="trace-row[^"]*is-selected/g) || []).length, 0);

  const rawState = makeState({ selectedRunId: 'run_cc_lock_01', selectedSpanId: null, highlightSpanId: null, rawTraceView: true });
  const rawHtml = renderTraces({ project: PROJECT, state: rawState });
  assert.ok(rawHtml.includes('data-testid="raw-trace-notice"'));
  assert.equal((rawHtml.match(/class="trace-row[^"]*is-selected/g) || []).length, 0, '原轨迹视图不得自动选中步骤');
});

test('[AC-008.1] 切换运行清除旧定位并恢复默认首条证据，无步骤运行展示空态', () => {
  const switched = renderTraces({
    project: PROJECT,
    state: makeState({ selectedRunId: 'run_cc_points_02', selectedSpanId: null, highlightSpanId: null, locateMissingSpanId: null })
  });
  const model = getTraceModel({ project: PROJECT, state: makeState({ selectedRunId: 'run_cc_points_02', selectedSpanId: null, highlightSpanId: null }) });
  assert.equal(model.selected.node.id, 'sp_pt_05', '切换运行后应默认选中该运行首条证据');
  assert.equal(switched.includes('已定位'), false, '切换运行后旧定位应清除');
  assert.equal((switched.match(/is-highlight/g) || []).length, 0);

  const emptyRunProject = { ...PROJECT, runs: [{ ...PROJECT.runs[0], spans: [] }] };
  const emptyHtml = renderTraces({ project: emptyRunProject, state: makeState({ selectedSpanId: null, highlightSpanId: null }) });
  assert.ok(emptyHtml.includes('data-empty="trace-empty"'));
  assert.ok(emptyHtml.includes('本次运行没有任何步骤'));
  assert.ok(emptyHtml.includes('id="traceRunSelect"'), '空步骤运行仍保留运行切换入口');
});

test('[AC-007.5] 改版样式契约包含首要卡、移动摘要卡、平板双列与触控 44px/8px 规则', () => {
  const css = fs.readFileSync(path.join(ROOT, 'web/src/styles.css'), 'utf8');
  assert.ok(css.includes('.diag-card.is-primary'));
  assert.ok(css.includes('.diag-card.is-compact'));
  assert.ok(css.includes('.mobile-focus-card'));
  assert.ok(css.includes('.evidence-btn'));
  assert.ok(css.includes('@media (max-width: 960px) and (min-width: 721px)'));
  assert.ok(css.includes('grid-template-columns: minmax(0, 1fr) minmax(260px, 300px)'));
  assert.ok(css.includes('min-height: 44px'));
  assert.ok(css.includes('gap: 8px'));
  assert.ok(css.includes('@media (max-width: 720px)'));
});
