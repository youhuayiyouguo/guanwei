import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import {
  encodeExportLogsServiceRequest,
  encodeExportMetricsServiceRequest,
  encodeExportTraceServiceRequest
} from '../src/relay/otlp-proto.mjs';
import { RelayError, assertLocalBindHost, createRelayServer } from '../src/relay/server.mjs';
import { MemoryTraceStore } from '../src/storage/memory-store.mjs';

const PROJECT_ID = 'demo-project';
const TRACE_ID = 'a'.repeat(32);
const ROOT_SPAN_ID = '1'.repeat(16);
const CHILD_SPAN_ID = '2'.repeat(16);

function request({ port, reqPath = '/', method = 'POST', headers = {}, body = Buffer.alloc(0) }) {
  return new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port, path: reqPath, method, headers: { connection: 'close', ...headers } }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', (error) => resolve({ status: 0, headers: {}, body: Buffer.alloc(0), error: error.message }));
    req.end(body);
  });
}

function tracePayload() {
  return encodeExportTraceServiceRequest({
    resourceAttributes: [
      { key: 'service.name', type: 'string', value: 'claude-code' },
      { key: 'service.version', type: 'string', value: '2.1.352' },
      { key: 'os.type', type: 'string', value: 'darwin' }
    ],
    spans: [
      {
        traceId: TRACE_ID,
        spanId: ROOT_SPAN_ID,
        parentSpanId: null,
        name: 'claude_code.interaction',
        kind: 1,
        startTimeUnixNano: 1700000000000000000n,
        endTimeUnixNano: 1700000002826000000n,
        statusCode: 1,
        attributes: [
          { key: 'gen_ai.conversation.id', type: 'string', value: 'conv_1' },
          { key: 'gen_ai.request.model', type: 'string', value: 'claude-sonnet-4' },
          { key: 'user_prompt', type: 'string', value: 'SECRET_PROMPT_X' },
          { key: 'response', type: 'string', value: 'SECRET_RESP_X' },
          { key: 'user.email', type: 'string', value: 'owner@example.com' },
          { key: 'user.account_id', type: 'string', value: 'acct_42' },
          { key: 'user.id', type: 'string', value: 'uid_777' },
          { key: 'weird_field_v9', type: 'string', value: 'ZZZ_SECRET' }
        ]
      },
      {
        traceId: TRACE_ID,
        spanId: CHILD_SPAN_ID,
        parentSpanId: ROOT_SPAN_ID,
        name: 'claude_code.tool',
        kind: 1,
        startTimeUnixNano: 1700000001000000000n,
        endTimeUnixNano: 1700000001054000000n,
        statusCode: 1,
        attributes: [
          { key: 'gen_ai.tool.name', type: 'string', value: 'Bash' },
          { key: 'tool_use_id', type: 'string', value: 'toolu_1' },
          { key: 'tool_result_size_bytes', type: 'int', value: 512 },
          { key: 'gen_ai.conversation.id', type: 'string', value: 'conv_1' }
        ]
      }
    ]
  });
}

const ENRICHMENT = {
  actor_hash: 'actor_test_hash',
  fingerprints: {
    prompt_version: 'pt-abcdef123456',
    prompt_template_hash: 'sha256:tmpl',
    rendered_prompt_hash: null,
    agent_config_hash: null,
    tool_schema_hash: 'sha256:tools',
    code_commit: 'abc1234',
    git_dirty: true
  }
};

async function withRelay(options, fn) {
  const store = options.store || new MemoryTraceStore();
  const relay = createRelayServer({ store, projectId: PROJECT_ID, collectorId: 'dev-1', enrichment: ENRICHMENT, port: 0, ...options });
  const address = await relay.listen();
  try {
    return await fn({ relay, store, port: address.port, address });
  } finally {
    await relay.close();
  }
}

test('[AC-003.1] Relay 仅绑定 127.0.0.1：拒绝 0.0.0.0 / :: / 主机名与非 local 部署模式', async () => {
  assert.equal(assertLocalBindHost('127.0.0.1'), '127.0.0.1');
  for (const host of ['0.0.0.0', '::', 'localhost', '192.168.1.5', '']) {
    assert.throws(() => assertLocalBindHost(host, { deployMode: 'local' }), (error) => error instanceof RelayError && error.code === 'LOCAL_BIND_HOST_FORBIDDEN', `应拒绝 ${host}`);
  }
  assert.throws(() => assertLocalBindHost('127.0.0.1', { deployMode: 'enterprise' }), (error) => error.code === 'DEPLOY_MODE_UNSUPPORTED');
  assert.throws(() => createRelayServer({ store: new MemoryTraceStore(), host: '0.0.0.0' }), (error) => error.code === 'LOCAL_BIND_HOST_FORBIDDEN');
  await withRelay({}, async ({ address, port }) => {
    assert.equal(address.address, '127.0.0.1');
    assert.ok(port > 0);
  });
});

test('[AC-003.1] /v1/traces 解码 Protobuf、白名单裁切、归一化富化并经 TraceStore 幂等落库', async () => {
  await withRelay({}, async ({ store, port }) => {
    const payload = tracePayload();
    const res = await request({ port, reqPath: '/v1/traces', headers: { 'content-type': 'application/x-protobuf' }, body: payload });
    assert.equal(res.status, 200);
    assert.equal(res.headers['content-type'], 'application/x-protobuf');
    assert.equal(res.headers['x-guanwei-accepted'], '2');
    assert.equal(res.headers['x-guanwei-inserted'], '2');
    assert.equal(res.headers['x-guanwei-duplicates'], '0');
    assert.equal(res.headers['x-guanwei-truncated'], '0');

    const trace = await store.getTrace(PROJECT_ID, TRACE_ID);
    assert.ok(trace, '应落库 1 条 Trace');
    assert.equal(trace.spans.length, 2);
    assert.equal(trace.summary.span_count, 2);
    assert.equal(trace.summary.status, 'ok');
    assert.equal(trace.summary.root_name, 'claude_code.interaction');
    assert.equal(trace.summary.session_id, 'conv_1');
    assert.equal(trace.summary.actor_hash, 'actor_test_hash');
    assert.equal(trace.summary.code_commit, 'abc1234');
    assert.equal(trace.summary.git_dirty, true);
    assert.equal(trace.summary.prompt_template_hash, 'sha256:tmpl');

    const serialized = JSON.stringify(trace);
    for (const secret of ['SECRET_PROMPT_X', 'SECRET_RESP_X', 'owner@example.com', 'acct_42', 'uid_777', 'ZZZ_SECRET']) {
      assert.equal(serialized.includes(secret), false, `落库数据不得包含敏感原值 ${secret}`);
    }
    const root = trace.spans.find((span) => span.span_id === ROOT_SPAN_ID);
    assert.equal(root.kind, 'subagent');
    assert.equal(root.session_id, 'conv_1');
    assert.equal(root.model, 'claude-sonnet-4');
    assert.equal(root.started_at, '2023-11-14T22:13:20.000Z');
    assert.equal(root.duration_ms, 2826);
    assert.equal(root.actor_hash, 'actor_test_hash');
    assert.equal(root.fingerprints.prompt_version, 'pt-abcdef123456');
    assert.equal(root.fingerprints.tool_schema_hash, 'sha256:tools');
    assert.equal(root.resource.attributes['service.name'], 'claude-code');
    assert.equal(root.unparsed_meta.entries.some((e) => e.key_path === 'user_prompt' && e.parse_error_code === 'SENSITIVE_KEY_STRIPPED'), true);
    assert.equal(root.unparsed_meta.entries.some((e) => e.key_path === 'user.email' && e.parse_error_code === 'IDENTITY_KEY_STRIPPED'), true);
    assert.equal(root.unparsed_meta.entries.some((e) => e.key_path === 'weird_field_v9' && e.parse_error_code === 'UNKNOWN_FIELD_DROPPED'), true);

    const child = trace.spans.find((span) => span.span_id === CHILD_SPAN_ID);
    assert.equal(child.kind, 'tool');
    assert.equal(child.tool_name, 'Bash');
    assert.equal(child.payload_bytes, 512);
    assert.equal(child.parent_span_id, ROOT_SPAN_ID);
    assert.equal(child.idempotency_key.length, 32);

    const duplicate = await request({ port, reqPath: '/v1/traces', headers: { 'content-type': 'application/x-protobuf' }, body: payload });
    assert.equal(duplicate.status, 200);
    assert.equal(duplicate.headers['x-guanwei-inserted'], '0');
    assert.equal(duplicate.headers['x-guanwei-duplicates'], '2');
    const after = await store.getTrace(PROJECT_ID, TRACE_ID);
    assert.equal(after.spans.length, 2, '重复批次幂等去重');
  });
});

test('[AC-003.4] /v1/logs 与 /v1/metrics 仅校验协议并安全剥离，不落盘任何日志正文或身份值', async () => {
  const store = new MemoryTraceStore();
  await withRelay({ store }, async ({ port }) => {
    const logsPayload = encodeExportLogsServiceRequest({
      resourceAttributes: [{ key: 'service.name', type: 'string', value: 'claude-code' }],
      logRecords: [
        {
          timeUnixNano: 1700000000000000000n,
          attributes: [
            { key: 'user_prompt', type: 'string', value: 'LOG_SECRET_PROMPT' },
            { key: 'response', type: 'string', value: 'LOG_SECRET_RESPONSE' },
            { key: 'user.email', type: 'string', value: 'log@example.com' },
            { key: 'user.account_id', type: 'string', value: 'log_acct' }
          ]
        }
      ]
    });
    const logsRes = await request({ port, reqPath: '/v1/logs', headers: { 'content-type': 'application/x-protobuf' }, body: logsPayload });
    assert.equal(logsRes.status, 200);
    assert.equal(logsRes.headers['content-type'], 'application/x-protobuf');
    assert.equal(logsRes.body.length, 0);

    const metricsRes = await request({ port, reqPath: '/v1/metrics', headers: { 'content-type': 'application/x-protobuf' }, body: encodeExportMetricsServiceRequest({ metricCount: 4 }) });
    assert.equal(metricsRes.status, 200);
    assert.equal(metricsRes.headers['content-type'], 'application/x-protobuf');

    const dump = JSON.stringify(Array.from(store.data.entries()));
    for (const secret of ['LOG_SECRET_PROMPT', 'LOG_SECRET_RESPONSE', 'log@example.com', 'log_acct']) {
      assert.equal(dump.includes(secret), false, `日志敏感值不得入库: ${secret}`);
    }
    assert.equal(store.data.size, 0, '日志与指标不得产生 Trace 记录');
  });
});

test('[AC-003.1] Relay 错误处理：405/404/415/400/413 与 TraceStore 超限透传', async () => {
  await withRelay({}, async ({ port }) => {
    const getRes = await request({ port, reqPath: '/v1/traces', method: 'GET' });
    assert.equal(getRes.status, 405);
    assert.equal(getRes.headers.allow, 'POST');
    const notFound = await request({ port, reqPath: '/v1/unknown', headers: { 'content-type': 'application/x-protobuf' }, body: Buffer.alloc(0) });
    assert.equal(notFound.status, 404);
    const wrongType = await request({ port, reqPath: '/v1/traces', headers: { 'content-type': 'application/json' }, body: Buffer.from('{}') });
    assert.equal(wrongType.status, 415);
    const badProto = await request({ port, reqPath: '/v1/traces', headers: { 'content-type': 'application/x-protobuf' }, body: Buffer.from([0xff, 0xff, 0xff]) });
    assert.equal(badProto.status, 400);
    assert.ok(badProto.body.toString('utf8').includes('INVALID_PROTOBUF'));
    const badLogs = await request({ port, reqPath: '/v1/logs', headers: { 'content-type': 'application/x-protobuf' }, body: Buffer.from([0x0a, 0x7f]) });
    assert.equal(badLogs.status, 400);
    const badMetrics = await request({ port, reqPath: '/v1/metrics', headers: { 'content-type': 'application/x-protobuf' }, body: Buffer.from([0x0a, 0x7f]) });
    assert.equal(badMetrics.status, 400);

    const manySpans = Array.from({ length: 1001 }, (_, i) => ({
      traceId: TRACE_ID,
      spanId: (i + 1).toString(16).padStart(16, '0'),
      parentSpanId: null,
      name: 'claude_code.llm_request',
      kind: 1,
      startTimeUnixNano: 1700000000000000000n + BigInt(i),
      endTimeUnixNano: 1700000000000001000n + BigInt(i),
      statusCode: 1,
      attributes: []
    }));
    const tooMany = await request({ port, reqPath: '/v1/traces', headers: { 'content-type': 'application/x-protobuf' }, body: encodeExportTraceServiceRequest({ spans: manySpans }) });
    assert.equal(tooMany.status, 413);
    assert.ok(tooMany.body.toString('utf8').includes('BATCH_TOO_LARGE'));
  });

  await withRelay({}, async ({ port }) => {
    const malformed = await request({ port, reqPath: '//[', method: 'POST', headers: { 'content-type': 'application/x-protobuf' }, body: Buffer.alloc(0) });
    assert.equal(malformed.status, 400, '畸形请求目标应返回 400 而非崩溃');
    const alive = await request({ port, reqPath: '/v1/traces', method: 'GET' });
    assert.equal(alive.status, 405, '畸形请求后服务应保持存活');
  });

  await withRelay({ maxBodyBytes: 256 }, async ({ port }) => {
    const big = await request({ port, reqPath: '/v1/traces', headers: { 'content-type': 'application/x-protobuf' }, body: Buffer.alloc(1024, 1) });
    assert.equal(big.status, 413);
    assert.ok(big.body.toString('utf8').includes('PAYLOAD_TOO_LARGE'));
  });
});
