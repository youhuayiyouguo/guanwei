import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { CSP_HEADER } from '../scripts/preview-server.mjs';
import { MemoryTraceStore } from '../src/storage/memory-store.mjs';
import { DEVICE_STAT_NOTE, LocalApiError, assertLocalApiHost, createLocalApiServer } from '../src/api/local-api.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const WEB_ROOT = path.join(ROOT, 'web', 'src');
const PROJECT = 'demo-proj';
const TRACE_A = 'a'.repeat(32);
const TRACE_B = 'b'.repeat(32);
const TRACE_C = 'c'.repeat(32);

function ids(prefix, n) {
  return (prefix + '0'.repeat(15)).slice(0, 15) + n.toString(16);
}

function baseSpan(overrides = {}) {
  return {
    schema_version: '1.0',
    project_id: PROJECT,
    collector_id: 'dev-1',
    trace_id: TRACE_A,
    span_id: ids('0', 1),
    parent_span_id: null,
    adapter_name: 'claude-code-otlp',
    adapter_version: '1.0.0',
    source_type: 'otlp',
    name: 'claude_code.interaction',
    kind: 'subagent',
    status: 'ok',
    started_at: '2026-12-31T10:00:00.000Z',
    ingested_at: '2026-12-31T10:00:05.000Z',
    duration_ms: 2000,
    model: null,
    tool_name: null,
    finish_reason: null,
    session_id: 'conv_a',
    tokens: {},
    payload_bytes: null,
    error_category: null,
    correlation_confidence: 'exact',
    field_sources: { kind: 'relay_enriched' },
    unparsed_meta: null,
    attributes: {},
    resource: { attributes: { 'service.name': 'claude-code' } },
    events: [],
    actor_hash: 'actor_api_test',
    idempotency_key: 'idem_x',
    fingerprints: { prompt_version: 'pt-abc', prompt_template_hash: 'sha256:t', rendered_prompt_hash: null, agent_config_hash: null, tool_schema_hash: null, code_commit: 'abc1234', git_dirty: true },
    ...overrides
  };
}

function seedSpans() {
  const rootId = ids('1', 1);
  const llmId = ids('1', 2);
  return [
    baseSpan({ span_id: rootId, name: 'claude_code.interaction', kind: 'subagent', started_at: '2026-12-31T10:00:00.000Z', duration_ms: 2000 }),
    baseSpan({ span_id: llmId, parent_span_id: rootId, name: 'claude_code.llm_request', kind: 'llm', model: 'claude-sonnet-4', finish_reason: 'length', started_at: '2026-12-31T10:00:00.500Z', duration_ms: 300, tokens: { input: 1000, output: 200, cache_read: 50, cache_write: 10, reasoning: 20 }, attributes: { 'gen_ai.request.model': 'claude-sonnet-4' } }),
    baseSpan({ span_id: ids('1', 3), parent_span_id: llmId, name: 'claude_code.tool', kind: 'tool', tool_name: 'edit_file', status: 'error', error_category: 'TS2345', started_at: '2026-12-31T10:00:00.600Z', duration_ms: 50, attributes: { anonymous_file_id: 'h_abc' }, unparsed_meta: { adapter_version: 'guanwei-relay@1.0.0', parse_error_code: 'UNKNOWN_FIELDS_DROPPED', entries: [{ key_path: 'user_prompt', value_type: 'string', byte_size: 12, location: 'span.attributes', parse_error_code: 'SENSITIVE_KEY_STRIPPED', adapter_version: 'guanwei-relay@1.0.0' }] } }),
    baseSpan({ span_id: ids('1', 4), parent_span_id: llmId, name: 'claude_code.tool', kind: 'tool', tool_name: 'edit_file', status: 'error', error_category: 'TS2345', started_at: '2026-12-31T10:00:00.700Z', duration_ms: 50, attributes: { anonymous_file_id: 'h_abc' } }),
    baseSpan({ span_id: ids('1', 5), parent_span_id: llmId, name: 'claude_code.tool', kind: 'tool', tool_name: 'edit_file', status: 'error', error_category: 'TS2345', started_at: '2026-12-31T10:00:00.800Z', duration_ms: 50, attributes: { anonymous_file_id: 'h_abc' } }),
    baseSpan({ span_id: ids('1', 6), parent_span_id: llmId, name: 'early_tool_step', kind: 'tool', started_at: '2026-12-31T10:00:00.250Z', duration_ms: 10 }),
    baseSpan({ trace_id: TRACE_B, span_id: ids('2', 1), name: 'claude_code.llm_request', kind: 'llm', model: 'gpt-5-mini', started_at: '2026-12-31T10:05:00.000Z', duration_ms: 100, tokens: { input: 500000, output: 0, cache_read: 0, cache_write: 0, reasoning: 0 }, actor_hash: 'actor_b', fingerprints: { prompt_template_hash: null, code_commit: 'abc1234', git_dirty: false } }),
    baseSpan({ trace_id: TRACE_C, span_id: ids('3', 1), name: 'claude_code.llm_request', kind: 'llm', model: 'mystery-model', started_at: '2026-12-31T10:10:00.000Z', duration_ms: 80, tokens: { input: 10, output: 0 }, actor_hash: 'actor_c', fingerprints: { git_dirty: false } })
  ];
}

function request({ port, reqPath = '/', method = 'GET', headers = {} }) {
  return new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port, path: reqPath, method, headers: { connection: 'close', ...headers } }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', (error) => resolve({ status: 0, headers: {}, body: '', error: error.message }));
    req.end();
  });
}

async function withApi(fn, extra = {}) {
  const store = new MemoryTraceStore();
  await store.upsertSpans({ projectId: PROJECT, collectorId: 'dev-1', spans: seedSpans() });
  const api = createLocalApiServer({
    store,
    webRoot: WEB_ROOT,
    projectId: PROJECT,
    regressions: [{ id: 'ci_run_1', name: 'stub-happy-path', exit_code: 0, passed: true, trace_id: TRACE_A, summary: '纯本地 Stub 通过' }],
    port: 0,
    ...extra
  });
  const address = await api.listen();
  try {
    return await fn({ api, store, port: address.port, address });
  } finally {
    await api.close();
  }
}

test('[AC-007.3] 本机 API 仅绑 127.0.0.1 并拒绝非回环地址与非 local 部署模式；只读且 405 拦截写方法', async () => {
  assert.equal(assertLocalApiHost('127.0.0.1'), '127.0.0.1');
  for (const host of ['0.0.0.0', '::', 'localhost', '192.168.1.2', '']) {
    assert.throws(() => assertLocalApiHost(host, { deployMode: 'local' }), (error) => error instanceof LocalApiError && error.code === 'LOCAL_BIND_HOST_FORBIDDEN');
  }
  assert.throws(() => assertLocalApiHost('127.0.0.1', { deployMode: 'enterprise' }), (error) => error.code === 'DEPLOY_MODE_UNSUPPORTED');
  assert.throws(() => createLocalApiServer({ store: new MemoryTraceStore(), webRoot: WEB_ROOT, host: '0.0.0.0' }), (error) => error.code === 'LOCAL_BIND_HOST_FORBIDDEN');
  assert.throws(() => createLocalApiServer({ store: {}, webRoot: WEB_ROOT }), (error) => error.code === 'STORE_REQUIRED');
  assert.throws(() => createLocalApiServer({ store: new MemoryTraceStore(), webRoot: '/no/such/webroot' }), (error) => error.code === 'WEB_ROOT_MISSING');

  await withApi(async ({ port, address }) => {
    assert.equal(address.address, '127.0.0.1');
    const health = await request({ port, reqPath: '/api/health' });
    assert.equal(health.status, 200);
    assert.equal(health.headers['content-type'], 'application/json; charset=utf-8');
    assert.equal(health.headers['content-security-policy'], CSP_HEADER);
    assert.equal(health.headers['x-content-type-options'], 'nosniff');
    assert.equal(health.headers['referrer-policy'], 'no-referrer');
    assert.equal(health.headers['x-frame-options'], 'DENY');
    assert.equal(health.headers['cache-control'], 'no-store');
    const healthJson = JSON.parse(health.body);
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.local_api, true);
    assert.equal(healthJson.read_only, true);
    assert.equal(healthJson.store, 'memory');
    assert.equal(healthJson.project_id, PROJECT);

    for (const [method, reqPath] of [['POST', '/api/traces'], ['POST', '/api/health'], ['DELETE', `/api/traces/${TRACE_A}`], ['PUT', '/api/traces'], ['PATCH', '/api/regressions']]) {
      const res = await request({ port, reqPath, method });
      assert.equal(res.status, 405, `${method} ${reqPath} 应返回 405`);
      const body = JSON.parse(res.body);
      assert.equal(body.ok, false);
      assert.equal(body.error.code, 'METHOD_NOT_ALLOWED');
      assert.equal(res.headers['content-security-policy'], CSP_HEADER);
    }
    const postStatic = await request({ port, reqPath: '/', method: 'POST' });
    assert.equal(postStatic.status, 405);
    assert.equal(postStatic.headers.allow, 'GET, HEAD');
  });
});

test('[AC-007.3] 轨迹列表游标分页与空态：列表含五类成本、Token、诊断计数、git_dirty 与按设备统计口径', async () => {
  await withApi(async ({ port }) => {
    const emptyStore = new MemoryTraceStore();
    const emptyApi = createLocalApiServer({ store: emptyStore, webRoot: WEB_ROOT, projectId: 'empty-proj', port: 0 });
    const emptyAddr = await emptyApi.listen();
    try {
      const emptyRes = await request({ port: emptyAddr.port, reqPath: '/api/traces' });
      assert.equal(emptyRes.status, 200);
      const emptyJson = JSON.parse(emptyRes.body);
      assert.deepEqual(emptyJson.items, []);
      assert.equal(emptyJson.nextCursor, null);
    } finally {
      await emptyApi.close();
    }

    const page1 = await request({ port, reqPath: '/api/traces?limit=2' });
    assert.equal(page1.status, 200);
    const json1 = JSON.parse(page1.body);
    assert.equal(json1.items.length, 2);
    assert.ok(json1.nextCursor, '应返回 nextCursor');
    assert.equal(json1.items[0].trace_id, TRACE_C, '按 started_at 降序，最新 Trace 在前');
    assert.equal(json1.items[1].trace_id, TRACE_B);
    assert.equal(json1.device_policy.label, DEVICE_STAT_NOTE);
    assert.equal(DEVICE_STAT_NOTE, '按采集设备统计（非跨设备自然人归并）');
    const traceC = json1.items[0];
    assert.equal(traceC.cost.amount, null, '缺价模型成本应为 null 而非 0');
    assert.equal(traceC.cost.completeness, null);
    assert.equal(traceC.cost.missing.some((m) => m.kind === 'unpriced_model'), true);
    const traceB = json1.items[1];
    assert.equal(traceB.cost.amount, 0.9, 'gpt-5-mini 500k input × 1.8/M = 0.9');
    assert.equal(traceB.total_tokens.input, 500000);
    assert.equal(traceB.git_dirty, false);
    assert.equal(traceB.diagnostics_count, 0);

    const page2 = await request({ port, reqPath: `/api/traces?limit=2&cursor=${encodeURIComponent(json1.nextCursor)}` });
    const json2 = JSON.parse(page2.body);
    assert.equal(json2.items.length, 1);
    assert.equal(json2.items[0].trace_id, TRACE_A);
    assert.equal(json2.nextCursor, null);
    assert.equal(json2.items[0].git_dirty, true);
    assert.equal(json2.items[0].diagnostics_count >= 2, true);
    assert.equal(json2.items[0].time_inconsistency_ms, 250);
    assert.equal(json2.items[0].has_unparsed_meta, true);
    assert.ok(json2.items[0].cost.amount > 0);
    assert.equal(json2.items[0].cost.completeness, 'complete');

    const badCursor = await request({ port, reqPath: '/api/traces?cursor=not-valid' });
    assert.equal(badCursor.status, 400);
    assert.equal(JSON.parse(badCursor.body).error.code, 'INVALID_CURSOR');
    const badLimit = await request({ port, reqPath: '/api/traces?limit=0' });
    assert.equal(badLimit.status, 400);
  });
});

test('[AC-007.3] 单 Trace 详情：Span 树与时间倒挂、诊断证据、五类成本、unparsed_meta、指纹与设备口径齐全', async () => {
  await withApi(async ({ port }) => {
    const res = await request({ port, reqPath: `/api/traces/${TRACE_A}` });
    assert.equal(res.status, 200);
    assert.equal(res.headers['content-security-policy'], CSP_HEADER);
    const detail = JSON.parse(res.body);
    assert.equal(detail.trace_id, TRACE_A);
    assert.equal(detail.read_only, true);
    assert.equal(detail.spans.length, 6);
    assert.equal(detail.summary.status, 'error');
    assert.equal(detail.summary.actor_hash, 'actor_api_test');
    assert.equal(detail.truncation_count, 0);

    const early = detail.spans.find((s) => s.name === 'early_tool_step');
    assert.equal(early.time_inconsistency_ms, 250);
    assert.equal(early.time_inconsistency_warning, true);
    assert.equal(early.started_at, '2026-12-31T10:00:00.250Z', '原始时间戳不得被修改');
    assert.equal(detail.time_inconsistency.max_ms, 250);
    assert.equal(detail.time_inconsistency.threshold_ms, 100);
    assert.equal(detail.time_inconsistency.warnings.length, 1);
    assert.equal(detail.time_inconsistency.warnings[0].span_id, early.span_id);
    const normal = detail.spans.find((s) => s.name === 'claude_code.llm_request');
    assert.equal(normal.time_inconsistency_ms, 0);

    const ruleIds = detail.diagnostics.map((d) => d.rule_id);
    assert.ok(ruleIds.includes('REPEAT_FAILURE_LOOP'));
    assert.ok(ruleIds.includes('FINISH_REASON_LENGTH'));
    assert.ok(ruleIds.includes('REPEATED_FILE_OR_FANOUT'));
    for (const diag of detail.diagnostics) {
      assert.equal(typeof diag.evidence_kind, 'string');
      assert.ok(Array.isArray(diag.span_ids) && diag.span_ids.length > 0);
    }

    assert.equal(detail.cost.currency, 'CNY');
    assert.equal(detail.cost.completeness, 'complete');
    assert.equal(detail.cost.amount, 0.042368);
    assert.equal(detail.cost.rules.reasoning_dedup, 'reasoning_included_in_output');
    assert.equal(detail.cost.breakdown[0].model, 'claude-sonnet-4');

    const toolWithMeta = detail.spans.find((s) => s.unparsed_meta);
    assert.ok(toolWithMeta, '应保留 unparsed_meta 脱敏审计信息');
    assert.equal(toolWithMeta.unparsed_meta.entries[0].key_path, 'user_prompt');
    assert.equal(toolWithMeta.unparsed_meta.entries[0].parse_error_code, 'SENSITIVE_KEY_STRIPPED');
    assert.equal(JSON.stringify(detail).includes('SECRET'), false);

    assert.deepEqual(detail.fingerprints, { prompt_template_hash: 'sha256:t', rendered_prompt_hash: null, code_commit: 'abc1234', git_dirty: true });
    assert.equal(detail.device_policy.label, DEVICE_STAT_NOTE);
    assert.equal(detail.device_policy.actor_hash, 'actor_api_test');

    const spansPage1 = await request({ port, reqPath: `/api/traces/${TRACE_A}/spans?limit=2` });
    assert.equal(spansPage1.status, 200);
    const sp1 = JSON.parse(spansPage1.body);
    assert.equal(sp1.items.length, 2);
    assert.equal(sp1.total, 6);
    assert.ok(sp1.nextCursor);
    const seen = [...sp1.items];
    let cursor = sp1.nextCursor;
    while (cursor) {
      const next = JSON.parse((await request({ port, reqPath: `/api/traces/${TRACE_A}/spans?limit=2&cursor=${encodeURIComponent(cursor)}` })).body);
      seen.push(...next.items);
      cursor = next.nextCursor;
    }
    assert.equal(seen.length, 6);
    assert.equal(seen.find((s) => s.name === 'early_tool_step').time_inconsistency_ms, 250);
  });
});

test('[AC-007.3] 静态托管与错误处理：HTML 注入本机 API 标记、严格 CSP、404/403 与回归记录接口', async () => {
  await withApi(async ({ port }) => {
    const index = await request({ port, reqPath: '/' });
    assert.equal(index.status, 200);
    assert.equal(index.headers['content-type'], 'text/html; charset=utf-8');
    assert.equal(index.headers['content-security-policy'], CSP_HEADER);
    assert.ok(index.body.includes('<meta name="guanwei-local-api" content="available" />'), '本机 API 服务应注入 available 标记');
    assert.equal(index.body.includes('content="auto"'), false);
    const head = await request({ port, reqPath: '/', method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.body, '');
    assert.equal(head.headers['content-length'], index.headers['content-length']);

    const app = await request({ port, reqPath: '/app.mjs' });
    assert.equal(app.status, 200);
    assert.equal(app.headers['content-type'], 'application/javascript; charset=utf-8');
    assert.equal(app.headers['content-security-policy'], CSP_HEADER);
    const localSource = await request({ port, reqPath: '/local-source.mjs' });
    assert.equal(localSource.status, 200);
    const favicon = await request({ port, reqPath: '/favicon.svg' });
    assert.equal(favicon.status, 200);
    assert.equal(favicon.headers['content-type'], 'image/svg+xml');

    const traversal = await request({ port, reqPath: '/../package.json' });
    assert.equal(traversal.status, 403);
    assert.equal(traversal.headers['content-security-policy'], CSP_HEADER);
    assert.equal(traversal.body.includes('"scripts"'), false);
    const missing = await request({ port, reqPath: '/no-such-file.js' });
    assert.equal(missing.status, 404);
    assert.equal(missing.headers['x-frame-options'], 'DENY');

    const missingTrace = await request({ port, reqPath: `/api/traces/${'f'.repeat(32)}` });
    assert.equal(missingTrace.status, 404);
    assert.equal(JSON.parse(missingTrace.body).error.code, 'TRACE_NOT_FOUND');
    const missingSpans = await request({ port, reqPath: `/api/traces/${'f'.repeat(32)}/spans` });
    assert.equal(missingSpans.status, 404);
    const unknownApi = await request({ port, reqPath: '/api/nope' });
    assert.equal(unknownApi.status, 404);
    assert.equal(JSON.parse(unknownApi.body).error.code, 'NOT_FOUND');

    const regressions = await request({ port, reqPath: '/api/regressions' });
    assert.equal(regressions.status, 200);
    const regJson = JSON.parse(regressions.body);
    assert.equal(regJson.count, 1);
    assert.equal(regJson.items[0].id, 'ci_run_1');
    assert.equal(regJson.items[0].passed, true);

    const malformed = await request({ port, reqPath: '//[' });
    assert.equal(malformed.status, 400, '畸形请求目标应返回 400');
    const aliveAfterMalformed = await request({ port, reqPath: '/api/health' });
    assert.equal(aliveAfterMalformed.status, 200, '畸形请求后本机 API 应保持存活');

    const project = await request({ port, reqPath: '/api/project' });
    const projectJson = JSON.parse(project.body);
    assert.equal(projectJson.project_id, PROJECT);
    assert.equal(projectJson.device_policy.label, DEVICE_STAT_NOTE);
    assert.equal(projectJson.read_only, true);
  });
});

test('[AC-004.1] 畸形百分号编码路径返回 400 JSON（INVALID_PATH_ENCODING），不产生 500 或进程异常', async () => {
  await withApi(async ({ port }) => {
    for (const reqPath of ['/api/traces/%E0%A4%A', '/api/traces/%E0%A4%A/spans', '/api/traces/%ZZ', '/api/traces/%ZZ/spans', '/api/traces/%C0%AF', '/api/traces/%C0%AF/spans']) {
      const res = await request({ port, reqPath });
      assert.equal(res.status, 400, `${reqPath} 应返回 400，实际 ${res.status}: ${res.body.slice(0, 120)}`);
      assert.equal(res.headers['content-type'], 'application/json; charset=utf-8');
      assert.equal(res.headers['content-security-policy'], CSP_HEADER);
      const body = JSON.parse(res.body);
      assert.equal(body.ok, false);
      assert.equal(body.error.code, 'INVALID_PATH_ENCODING');
    }
    const alive = await request({ port, reqPath: `/api/traces/${TRACE_A}` });
    assert.equal(alive.status, 200, '畸形编码请求后服务应保持可用');
  });
});
