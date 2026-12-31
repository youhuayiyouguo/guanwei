#!/usr/bin/env node
/**
 * 观微（Guanwei）M1 端到端链路测试（YOU-5 / AC-007.3）。
 * 真实合成 OTLP Protobuf POST → Relay 白名单裁切与归一化 → MemoryTraceStore →
 * 诊断规则 / 五类计价 / 时间倒挂 → 本机只读 API（127.0.0.1 严格 CSP）→ 无头 Chrome 工作台渲染真实轨迹、
 * 诊断证据、git_dirty 警示与按设备统计标注，并验证切回内置示例与静态离线环境零请求优雅降级。
 * 全流程断言：0 console error / 0 pageerror / 0 HTTP 404 / 0 CSP violation / 0 外链 / 0 敏感原值落库或出网。
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPreviewServer } from '../../scripts/preview-server.mjs';
import { encodeExportLogsServiceRequest, encodeExportTraceServiceRequest } from '../../src/relay/otlp-proto.mjs';
import { createRelayServer } from '../../src/relay/server.mjs';
import { MemoryTraceStore } from '../../src/storage/memory-store.mjs';
import { createLocalApiServer } from '../../src/api/local-api.mjs';
import { runCiCheck } from '../../src/ci/stub-runner.mjs';
import { computeRequestFingerprint } from '../../src/ci/request-fingerprint.mjs';
import { launchChrome, delay } from './cdp.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../..');
const WEB_ROOT = path.join(ROOT, 'web', 'src');

const CSP_PROBE = `
  window.__cspViolations = [];
  document.addEventListener('securitypolicyviolation', (event) => {
    window.__cspViolations.push(String(event.violatedDirective || '') + '|' + String(event.blockedURI || ''));
  });
`;

const TRACE_ID = 'ab'.repeat(16);
const SPAN_ROOT = '1'.repeat(16);
const SPAN_LLM = '2'.repeat(16);
const SPAN_TOOL_1 = '3'.repeat(16);
const SPAN_TOOL_2 = '4'.repeat(16);
const SPAN_TOOL_3 = '5'.repeat(16);
const SPAN_EARLY = '6'.repeat(16);
const BASE_NS = 1700000000000000000n;
const MS = 1000000n;

const results = [];
let stepCounter = 0;

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function step(name, fn) {
  stepCounter += 1;
  const id = `${String(stepCounter).padStart(2, '0')} ${name}`;
  try {
    await fn();
    results.push({ id, passed: true });
    console.log(`  ok   ${id}`);
  } catch (error) {
    results.push({ id, passed: false, error: error && error.message ? error.message : String(error) });
    console.log(`  FAIL ${id}: ${error && error.message ? error.message : error}`);
  }
}

function buildTracePayload() {
  const attrs = (list) => list;
  return encodeExportTraceServiceRequest({
    resourceAttributes: [
      { key: 'service.name', type: 'string', value: 'claude-code' },
      { key: 'service.version', type: 'string', value: '2.1.352' },
      { key: 'os.type', type: 'string', value: 'darwin' }
    ],
    spans: [
      {
        traceId: TRACE_ID,
        spanId: SPAN_ROOT,
        parentSpanId: null,
        name: 'claude_code.interaction',
        kind: 1,
        startTimeUnixNano: BASE_NS,
        endTimeUnixNano: BASE_NS + 2000n * MS,
        statusCode: 1,
        attributes: attrs([
          { key: 'gen_ai.conversation.id', type: 'string', value: 'conv_e2e' },
          { key: 'gen_ai.request.model', type: 'string', value: 'claude-sonnet-4' },
          { key: 'user_prompt', type: 'string', value: 'E2E_PROMPT_SECRET' },
          { key: 'user.email', type: 'string', value: 'e2e@example.com' },
          { key: 'weird_blob_field', type: 'string', value: 'E2E_UNKNOWN_SECRET' }
        ])
      },
      {
        traceId: TRACE_ID,
        spanId: SPAN_EARLY,
        parentSpanId: SPAN_LLM,
        name: 'claude_code.tool',
        kind: 1,
        startTimeUnixNano: BASE_NS + 250n * MS,
        endTimeUnixNano: BASE_NS + 260n * MS,
        statusCode: 1,
        attributes: attrs([{ key: 'gen_ai.tool.name', type: 'string', value: 'read_file' }, { key: 'gen_ai.conversation.id', type: 'string', value: 'conv_e2e' }])
      },
      {
        traceId: TRACE_ID,
        spanId: SPAN_LLM,
        parentSpanId: SPAN_ROOT,
        name: 'claude_code.llm_request',
        kind: 1,
        startTimeUnixNano: BASE_NS + 500n * MS,
        endTimeUnixNano: BASE_NS + 800n * MS,
        statusCode: 1,
        attributes: attrs([
          { key: 'gen_ai.conversation.id', type: 'string', value: 'conv_e2e' },
          { key: 'gen_ai.request.model', type: 'string', value: 'claude-sonnet-4' },
          { key: 'gen_ai.response.finish_reasons', type: 'array', value: ['length'] },
          { key: 'gen_ai.usage.input_tokens', type: 'int', value: 1000 },
          { key: 'gen_ai.usage.output_tokens', type: 'int', value: 200 },
          { key: 'gen_ai.usage.cache_read.input_tokens', type: 'int', value: 100 },
          { key: 'gen_ai.usage.cache_write.input_tokens', type: 'int', value: 0 },
          { key: 'gen_ai.usage.reasoning.output_tokens', type: 'int', value: 50 }
        ])
      },
      ...[
        [SPAN_TOOL_1, 600n],
        [SPAN_TOOL_2, 700n],
        [SPAN_TOOL_3, 800n]
      ].map(([spanId, offset]) => ({
        traceId: TRACE_ID,
        spanId,
        parentSpanId: SPAN_LLM,
        name: 'claude_code.tool',
        kind: 1,
        startTimeUnixNano: BASE_NS + offset * MS,
        endTimeUnixNano: BASE_NS + (offset + 50n) * MS,
        statusCode: 2,
        attributes: attrs([
          { key: 'gen_ai.conversation.id', type: 'string', value: 'conv_e2e' },
          { key: 'gen_ai.tool.name', type: 'string', value: 'edit_file' },
          { key: 'error_category', type: 'string', value: 'TS2345' },
          { key: 'anonymous_file_id', type: 'string', value: 'filehash_e2e' },
          { key: 'tool_result_size_bytes', type: 'int', value: 512 }
        ])
      }))
    ]
  });
}

async function cspViolations(page) {
  return page.evaluate(() => (Array.isArray(window.__cspViolations) ? window.__cspViolations.slice() : ['probe-missing']));
}

async function main() {
  console.log('观微 M1 端到端链路 E2E 启动中…');
  const store = new MemoryTraceStore();
  const relay = createRelayServer({
    store,
    projectId: 'm1-e2e',
    collectorId: 'e2e-dev',
    enrichment: {
      actor_hash: 'actor_e2e_1234',
      fingerprints: {
        prompt_version: 'pt-e2e123456789',
        prompt_template_hash: 'sha256:tmpl-e2e',
        rendered_prompt_hash: null,
        agent_config_hash: null,
        tool_schema_hash: 'sha256:tools-e2e',
        code_commit: 'e2e1234',
        git_dirty: true
      }
    },
    port: 0
  });
  const relayAddress = await relay.listen();
  const relayBase = `http://127.0.0.1:${relayAddress.port}`;

  const regressions = [];
  let api = null;
  let emptyApi = null;
  let preview = null;
  let chrome = null;
  let page = null;
  let offlinePage = null;
  let emptyPage = null;

  try {
    const traceRes = await fetch(`${relayBase}/v1/traces`, { method: 'POST', headers: { 'content-type': 'application/x-protobuf' }, body: buildTracePayload() });
    assert(traceRes.status === 200, `Relay /v1/traces 应返回 200，实际 ${traceRes.status}`);
    assert(traceRes.headers.get('x-guanwei-inserted') === '6', `应写入 6 个 Span，实际 ${traceRes.headers.get('x-guanwei-inserted')}`);
    const logsPayload = encodeExportLogsServiceRequest({
      resourceAttributes: [{ key: 'service.name', type: 'string', value: 'claude-code' }],
      logRecords: [{ timeUnixNano: BASE_NS, attributes: [{ key: 'user_prompt', type: 'string', value: 'E2E_LOG_SECRET' }, { key: 'user.email', type: 'string', value: 'log-e2e@example.com' }] }]
    });
    const logsRes = await fetch(`${relayBase}/v1/logs`, { method: 'POST', headers: { 'content-type': 'application/x-protobuf' }, body: logsPayload });
    assert(logsRes.status === 200, `Relay /v1/logs 应返回 200，实际 ${logsRes.status}`);

    const ciRequest = { model: 'claude-sonnet-4', params: { temperature: 0 }, prompt_template_hash: 'sha256:tmpl-e2e', rendered_prompt_hash: null, tool_schema_hash: 'sha256:tools-e2e', request: { messages: [{ role: 'user', text: 'run read_file' }] } };
    const ciFingerprint = computeRequestFingerprint(ciRequest);
    const ciResult = runCiCheck({
      pipelineHash: 'e2e-pipe',
      fixture: {
        version: 1,
        stubs: [{ match: { fingerprint: ciFingerprint }, responses: [{ status: 'ok', output: { text: 'stub-final' }, tool_calls: [{ name: 'read_file' }] }] }],
        cases: [{ id: 'e2e-stub-case', requests: [ciRequest], assertions: [{ id: 'A1', type: 'contains', path: 'output.text', expected: 'stub-final' }] }]
      },
      trace: (await store.getTrace('m1-e2e', TRACE_ID)).spans
    });
    assert(ciResult.exit_code === 1, '端到端 Trace 命中阻断级规则时 ci check 应退出 1');
    assert(ciResult.blocking_diagnostic_count >= 1, '应命中至少一条阻断级诊断');
    regressions.push({ id: 'ci_e2e_1', name: 'e2e-stub-case', exit_code: 0, passed: true, trace_id: TRACE_ID, summary: '纯本地多响应 Stub 通过（0 网络 / 0 模型调用）' });

    const stored = JSON.stringify(await store.getTrace('m1-e2e', TRACE_ID));
    for (const secret of ['E2E_PROMPT_SECRET', 'e2e@example.com', 'E2E_UNKNOWN_SECRET', 'E2E_LOG_SECRET', 'log-e2e@example.com']) {
      assert(stored.includes(secret) === false, `存储器中不得出现敏感原值 ${secret}`);
    }

    api = createLocalApiServer({ store, webRoot: WEB_ROOT, projectId: 'm1-e2e', regressions, port: 0 });
    const apiAddress = await api.listen();
    const apiBase = `http://127.0.0.1:${apiAddress.port}/`;
    assert(apiAddress.address === '127.0.0.1', '本机 API 必须仅绑定 127.0.0.1');

    emptyApi = createLocalApiServer({ store: new MemoryTraceStore(), webRoot: WEB_ROOT, projectId: 'empty-e2e', port: 0 });
    const emptyAddress = await emptyApi.listen();
    const emptyBase = `http://127.0.0.1:${emptyAddress.port}/`;

    preview = createPreviewServer({ rootDir: WEB_ROOT, port: 0 });
    const previewAddress = await preview.listen();
    const previewBase = `http://127.0.0.1:${previewAddress.port}/`;

    chrome = await launchChrome({ width: 1440, height: 900 });
    page = await chrome.newPage();
    await page.setViewport(1440, 900);
    await page.addInitScript(CSP_PROBE);
    await page.goto(apiBase);
    await delay(200);

    await step('[AC-007.3] 默认内置示例；切换真实本机后渲染 Relay 落库的真实脱敏轨迹、五类成本与诊断证据', async () => {
      const initial = await page.evaluate(() => ({
        rows: document.querySelectorAll('#tracesTableBody .trace-row').length,
        button: document.getElementById('sourceToggleBtn').textContent,
        meta: document.querySelector('meta[name="guanwei-local-api"]')?.getAttribute('content')
      }));
      assert(initial.rows === 6, `默认内置示例应展示 6 条合成追踪，实际 ${initial.rows}`);
      assert(initial.button === '数据源：内置示例', `初始按钮文案异常: ${initial.button}`);
      assert(initial.meta === 'available', '本机 API 托管页面应注入 meta=available');

      await page.click('#sourceToggleBtn');
      await page.waitFor(() => {
        const rows = document.querySelectorAll('#tracesTableBody .trace-row');
        const btn = document.getElementById('sourceToggleBtn').textContent;
        return rows.length === 1 && btn.includes('真实本机');
      }, { timeout: 6000 });
      await delay(200);
      const local = await page.evaluate(() => ({
        rowId: document.querySelector('#tracesTableBody .trace-row')?.dataset.runId,
        rowText: document.querySelector('#tracesTableBody .trace-row')?.textContent.replace(/\s+/g, ' ').trim() || '',
        button: document.getElementById('sourceToggleBtn').textContent,
        projectOption: document.querySelector('#projectSelect option')?.textContent || '',
        drawerTitle: document.getElementById('drawerTitle').textContent,
        summaryText: document.getElementById('drawerSummaryBar').textContent.replace(/\s+/g, ' '),
        nodes: document.querySelectorAll('#spanTreeContainer .span-node').length,
        evidence: document.querySelectorAll('#spanTreeContainer .span-node.is-evidence').length,
        inspectorHeader: document.getElementById('inspectorHeader').textContent.replace(/\s+/g, ' '),
        inspectorBody: document.getElementById('spanDetailBody').textContent.replace(/\s+/g, ' ')
      }));
      assert(local.rowId === TRACE_ID, `真实本机应展示 Relay 写入的 Trace ${TRACE_ID}`);
      assert(local.rowText.includes('claude_code.interaction'), `行标题应来自真实 Span 根名称: ${local.rowText.slice(0, 120)}`);
      assert(local.rowText.includes('阻断规则'), `行诊断标签应提示阻断规则: ${local.rowText.slice(0, 160)}`);
      assert(local.button === '数据源：真实本机', '按钮应显示真实本机');
      assert(local.projectOption.includes('真实本机 · m1-e2e'), `项目选择器应反映本机项目: ${local.projectOption}`);
      assert(local.drawerTitle === 'claude_code.interaction', `抽屉标题应同步根 Span 名称: ${local.drawerTitle}`);
      assert(local.nodes === 6, `应渲染 6 个真实 Span 节点，实际 ${local.nodes}`);
      assert(local.evidence >= 4, `应标记 ≥4 个诊断证据 Span，实际 ${local.evidence}`);
      assert(local.summaryText.includes('¥0.04'), `五类计价费用应展示为 ¥0.04: ${local.summaryText.slice(0, 200)}`);
      assert(local.summaryText.includes('git_dirty 未提交改动'), '应展示 git_dirty 警示徽标');
      assert(local.summaryText.includes('时间倒挂告警 +250ms'), '应展示时间倒挂告警徽标');
      assert(local.summaryText.includes('按采集设备统计（非跨设备自然人归并）'), '应展示按设备统计口径标注');
      assert(local.summaryText.includes('actor_e2e_1234'), '应展示设备 actor_hash 前缀');
      assert(local.inspectorBody.includes('本机诊断证据'), '检视器应展示本机诊断证据卡');
      for (const rule of ['FINISH_REASON_LENGTH', 'REPEAT_FAILURE_LOOP', 'REPEATED_FILE_OR_FANOUT', '观测事实']) {
        assert(local.inspectorBody.includes(rule), `诊断证据卡应包含 ${rule}`);
      }
    });

    await step('[AC-007.3] 时间倒挂告警、证据定位跳转、脱敏审计与协议字段在真实 Span 上生效', async () => {
      const earlyNode = await page.evaluate(`(() => {
        const node = document.querySelector('#spanTreeContainer .span-node[data-span-id="${SPAN_EARLY}"]');
        return node ? node.textContent.replace(/\\s+/g, ' ') : null;
      })()`);
      assert(earlyNode && earlyNode.includes('时间倒挂 +250ms'), `倒挂 Span 节点应展示告警徽标: ${earlyNode}`);
      await page.click(`.span-node[data-span-id="${SPAN_EARLY}"]`);
      await delay(160);
      let state = await page.evaluate(() => ({
        selected: document.querySelector('.span-node.is-selected')?.dataset.spanId,
        header: document.getElementById('inspectorHeader').textContent.replace(/\s+/g, ' '),
        body: document.getElementById('spanDetailBody').textContent
      }));
      assert(state.selected === SPAN_EARLY, '点击倒挂 Span 应选中');
      assert(state.header.includes('时间倒挂 +250ms'), `检视器标题应提示时间倒挂: ${state.header}`);
      assert(state.body.includes('真实 OTLP Span') && state.body.includes('默认无正文'), '摘要应为人话摘要且声明默认无正文');

      await page.click('.insp-tab[data-insp-tab="privacy"]');
      await delay(140);
      let bodyText = await page.evaluate(() => document.getElementById('spanDetailBody').textContent);
      assert(bodyText.includes('metadata-only'), '脱敏审计页应展示 metadata-only 标识');
      await page.click('.insp-tab[data-insp-tab="raw"]');
      await delay(140);
      bodyText = await page.evaluate(() => document.getElementById('spanDetailBody').textContent);
      assert(bodyText.includes('"content_policy": "metadata-only"'), '协议字段页应输出 metadata-only 元数据');
      await page.click('.insp-tab[data-insp-tab="summary"]');
      await delay(140);

      const before = await page.evaluate(() => document.querySelector('.span-node.is-selected')?.dataset.spanId);
      const jumpId = await page.evaluate(() => {
        const btn = document.querySelector('#spanDetailBody [data-jump-span]');
        return btn ? btn.dataset.jumpSpan : null;
      });
      assert(jumpId, '诊断卡应提供证据定位按钮');
      await page.click(`#spanDetailBody [data-jump-span="${jumpId}"]`);
      await delay(160);
      state = await page.evaluate(() => ({
        selected: document.querySelector('.span-node.is-selected')?.dataset.spanId,
        header: document.getElementById('inspectorHeader').textContent
      }));
      assert(state.selected === jumpId && state.selected !== before, `证据定位应切到 ${jumpId}: ${JSON.stringify(state)}`);

      await page.click('.seg-btn[data-span-mode="waterfall"]');
      await delay(200);
      const wf = await page.evaluate(() => ({
        rows: document.querySelectorAll('#spanTreeContainer .wf-row').length,
        bars: document.querySelectorAll('#spanTreeContainer .wf-bar').length
      }));
      assert(wf.rows === 6 && wf.bars === 6, `真实 Span 瀑布流应渲染 6 行 6 条: ${JSON.stringify(wf)}`);
      await page.click('.seg-btn[data-span-mode="tree"]');
      await delay(160);
    });

    await step('[AC-007.3] 真实本机回归记录展示与切回内置示例：本地项目与合成示例互不污染', async () => {
      await page.click('.rail-btn[data-view="evals"]');
      await page.waitFor('!document.getElementById("view-evals").hidden');
      await delay(160);
      const evals = await page.evaluate(() => ({
        baseline: document.getElementById('evalBaselineRef').textContent,
        candidate: document.getElementById('evalCandidateRef').textContent,
        rows: document.querySelectorAll('#evalMatrixBody .eval-row').length,
        rowText: document.querySelector('#evalMatrixBody .eval-row')?.textContent.replace(/\s+/g, ' ') || '',
        inspector: document.getElementById('evalCaseInspector').textContent.replace(/\s+/g, ' ')
      }));
      assert(evals.baseline === '本地回归记录', `本地回归基线引用异常: ${evals.baseline}`);
      assert(evals.candidate.includes('ci check（1）'), `本地回归候选引用异常: ${evals.candidate}`);
      assert(evals.rows === 1 && evals.rowText.includes('e2e-stub-case') && evals.rowText.includes('CI 通过'), `应展示 1 条 CI 回归记录: ${evals.rowText}`);
      assert(evals.inspector.includes('CI 退出码'), '回归记录检视器应展示断言证据');
      await page.click('.rail-btn[data-view="traces"]');
      await delay(160);

      await page.click('#sourceToggleBtn');
      await page.waitFor(() => {
        const rows = document.querySelectorAll('#tracesTableBody .trace-row');
        const btn = document.getElementById('sourceToggleBtn').textContent;
        return rows.length === 6 && btn === '数据源：内置示例';
      }, { timeout: 6000 });
      const demo = await page.evaluate(() => ({
        rows: document.querySelectorAll('#tracesTableBody .trace-row').length,
        projectOption: document.querySelector('#projectSelect option')?.textContent || '',
        meta: document.querySelector('meta[name="guanwei-local-api"]')?.getAttribute('content')
      }));
      assert(demo.rows === 6 && demo.projectOption.includes('code-copilot'), `切回内置示例应恢复 6 条合成追踪: ${JSON.stringify(demo)}`);
      assert(demo.meta === 'available', '页面 meta 标记不应被修改');
    });

    await step('[AC-007.3] 静态预览离线降级：meta=auto 时零网络请求，点击数据源切换不产生 404/报错并保持内置示例', async () => {
      offlinePage = await chrome.newPage();
      await offlinePage.setViewport(1440, 900);
      await offlinePage.addInitScript(CSP_PROBE);
      await offlinePage.goto(previewBase);
      await delay(200);
      const before = await offlinePage.evaluate(() => ({
        meta: document.querySelector('meta[name="guanwei-local-api"]')?.getAttribute('content'),
        rows: document.querySelectorAll('#tracesTableBody .trace-row').length,
        button: document.getElementById('sourceToggleBtn').textContent
      }));
      assert(before.meta === 'auto', `静态预览 meta 应为 auto，实际 ${before.meta}`);
      assert(before.rows === 6 && before.button === '数据源：内置示例');
      await offlinePage.click('#sourceToggleBtn');
      await delay(320);
      const after = await offlinePage.evaluate(() => ({
        rows: document.querySelectorAll('#tracesTableBody .trace-row').length,
        button: document.getElementById('sourceToggleBtn').textContent,
        active: document.querySelector('.rail-btn.is-active')?.dataset.view,
        toast: document.getElementById('toastRegion').textContent,
        meta: document.querySelector('meta[name="guanwei-local-api"]')?.getAttribute('content')
      }));
      assert(after.rows === 6 && after.button === '数据源：内置示例' && after.active === 'traces', `离线点击后应保持内置示例: ${JSON.stringify(after)}`);
      assert(after.toast.includes('未检测到本机 API') || after.toast.includes('内置示例'), `离线点击应给出优雅降级提示: ${after.toast}`);
      assert(after.meta === 'auto', '静态托管 meta 应保持 auto');
      const apiRequests = offlinePage.requests.filter((url) => url.includes('/api/'));
      assert(apiRequests.length === 0, `离线静态环境不得发起任何 /api 请求: ${JSON.stringify(apiRequests)}`);
      assert(offlinePage.consoleErrors.length === 0, `静态离线页出现 console error: ${JSON.stringify(offlinePage.consoleErrors)}`);
      assert(offlinePage.pageErrors.length === 0, `静态离线页出现 pageerror: ${JSON.stringify(offlinePage.pageErrors)}`);
      const bad = offlinePage.responses.filter((r) => r.status >= 400);
      assert(bad.length === 0, `静态离线页出现 4xx/5xx: ${JSON.stringify(bad)}`);
      const violations = await cspViolations(offlinePage);
      assert(violations.length === 0, `静态离线页出现 CSP 违规: ${JSON.stringify(violations)}`);
    });

    await step('[AC-007.3] 空本机数据源空态：列表与抽屉均不残留内置示例内容且零报错', async () => {
      emptyPage = await chrome.newPage();
      await emptyPage.setViewport(1440, 900);
      await emptyPage.addInitScript(CSP_PROBE);
      await emptyPage.goto(emptyBase);
      await delay(200);
      await emptyPage.click('#sourceToggleBtn');
      await emptyPage.waitFor(() => {
        const btn = document.getElementById('sourceToggleBtn').textContent;
        const emptyRow = document.querySelector('#tracesTableBody .empty-state');
        return btn.includes('真实本机') && Boolean(emptyRow && emptyRow.textContent.includes('暂无本机追踪数据'));
      }, { timeout: 6000 });
      await delay(200);
      const state = await emptyPage.evaluate(() => ({
        rowText: document.querySelector('#tracesTableBody .empty-state')?.textContent || '',
        drawerTitle: document.getElementById('drawerTitle').textContent,
        drawerTraceId: document.getElementById('drawerTraceId').textContent,
        summaryHtml: document.getElementById('drawerSummaryBar').innerHTML,
        spanNodes: document.querySelectorAll('#spanTreeContainer .span-node').length,
        treeText: document.getElementById('spanTreeContainer').textContent,
        inspectorHeader: document.getElementById('inspectorHeader').textContent,
        inspectorBody: document.getElementById('spanDetailBody').textContent,
        bodyText: document.body.innerText,
        projectOption: document.querySelector('#projectSelect option')?.textContent || '',
        countText: document.getElementById('traceCountText').textContent
      }));
      assert(state.rowText.includes('暂无本机追踪数据'), `列表应展示本机空态: ${state.rowText}`);
      assert(state.drawerTitle === '—' && state.drawerTraceId === '—', `抽屉标题应清空: ${state.drawerTitle}/${state.drawerTraceId}`);
      assert(state.summaryHtml === '', '空本机数据源时抽屉摘要不得残留内置示例内容');
      assert(state.spanNodes === 0, `空本机数据源不得残留内置示例 Span 节点，实际 ${state.spanNodes}`);
      assert(state.treeText.includes('暂无本机追踪数据'), `Span 树应展示本机空态: ${state.treeText}`);
      assert(state.inspectorBody.includes('暂无数据可选择'), `检视器应展示空态: ${state.inspectorBody}`);
      assert(state.bodyText.includes('修复支付回调幂等校验并发锁') === false, '页面不得残留内置示例追踪标题');
      assert(state.bodyText.includes('edit_file: payment_lock.ts') === false, '页面不得残留内置示例步骤');
      assert(state.projectOption.includes('真实本机 · empty-e2e'), `项目选择器应反映空本机项目: ${state.projectOption}`);
      assert(state.countText.includes('共 0 条匹配记录'), `计数应显示 0 条: ${state.countText}`);
      assert(emptyPage.consoleErrors.length === 0, `空本机页面出现 console error: ${JSON.stringify(emptyPage.consoleErrors)}`);
      assert(emptyPage.pageErrors.length === 0, `空本机页面出现 pageerror: ${JSON.stringify(emptyPage.pageErrors)}`);
      const bad = emptyPage.responses.filter((r) => r.status >= 400);
      assert(bad.length === 0, `空本机页面出现 4xx/5xx: ${JSON.stringify(bad)}`);
      const violations = await cspViolations(emptyPage);
      assert(violations.length === 0, `空本机页面出现 CSP 违规: ${JSON.stringify(violations)}`);
    });

    await step('[AC-007.3] 全流程 0 console error / 0 pageerror / 0 404 / 0 CSP 违规 / 0 外链，敏感原值 0 出网 0 落库', async () => {
      const detail = await (await fetch(`${apiBase}api/traces/${TRACE_ID}`)).text();
      for (const secret of ['E2E_PROMPT_SECRET', 'e2e@example.com', 'E2E_UNKNOWN_SECRET', 'E2E_LOG_SECRET', 'log-e2e@example.com']) {
        assert(detail.includes(secret) === false, `API 详情与页面链路不得出现敏感原值 ${secret}`);
      }
      assert(page.consoleErrors.length === 0, `主页面出现 console error: ${JSON.stringify(page.consoleErrors)}`);
      assert(page.pageErrors.length === 0, `主页面出现 pageerror: ${JSON.stringify(page.pageErrors)}`);
      assert(page.externalRequests.length === 0, `出现外链请求: ${JSON.stringify(page.externalRequests)}`);
      const bad = page.responses.filter((r) => r.status >= 400);
      assert(bad.length === 0, `主页面出现 4xx/5xx: ${JSON.stringify(bad)}`);
      const ico = page.requests.filter((url) => url.endsWith('/favicon.ico'));
      assert(ico.length === 0, `不应请求 /favicon.ico: ${JSON.stringify(ico)}`);
      const apiCalls = page.requests.filter((url) => url.includes('/api/'));
      assert(apiCalls.length >= 3, `应通过本机 API 读取真实数据: ${apiCalls.length}`);
      const violations = await cspViolations(page);
      assert(violations.length === 0, `主页面出现 CSP 违规: ${JSON.stringify(violations)}`);
    });
  } catch (error) {
    results.push({ id: 'fatal', passed: false, error: error && error.message ? error.message : String(error) });
    console.error('E2E-M1 致命错误:', error);
  } finally {
    if (emptyPage) await emptyPage.close().catch(() => {});
    if (offlinePage) await offlinePage.close().catch(() => {});
    if (page) await page.close().catch(() => {});
    if (chrome) await chrome.close().catch(() => {});
    if (preview) await preview.close().catch(() => {});
    if (emptyApi) await emptyApi.close().catch(() => {});
    if (api) await api.close().catch(() => {});
    await relay.close().catch(() => {});
  }

  const failed = results.filter((item) => !item.passed);
  const summary = {
    passed: failed.length === 0,
    total: results.length,
    passedCount: results.length - failed.length,
    failedCount: failed.length,
    failures: failed
  };
  console.log(JSON.stringify(summary, null, 2));
  if (failed.length > 0) process.exit(1);
}

main().catch((error) => {
  console.error('E2E-M1 启动失败:', error);
  process.exit(1);
});
