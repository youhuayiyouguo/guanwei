import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  MAX_BATCH_BYTES,
  MAX_BATCH_SPANS,
  MAX_SPANS_PER_TRACE,
  TraceStoreError,
  assertTraceStore,
  decodeCursor,
  encodeCursor,
  selectSpansWithinLimit,
  summarizeTrace,
  validateBatch
} from '../src/storage/trace-store.mjs';
import { MemoryTraceStore } from '../src/storage/memory-store.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const PROJECT = 'demo-project';
const TRACE_A = 'a'.repeat(32);
const TRACE_B = 'b'.repeat(32);

function span(overrides = {}) {
  return {
    schema_version: '1.0',
    project_id: PROJECT,
    collector_id: 'dev-1',
    trace_id: TRACE_A,
    span_id: '1'.repeat(16),
    parent_span_id: null,
    adapter_name: 'claude-code-otlp',
    adapter_version: '1.0.0',
    source_type: 'otlp',
    name: 'claude_code.interaction',
    kind: 'subagent',
    status: 'ok',
    started_at: '2026-12-31T10:00:00.000Z',
    ingested_at: '2026-12-31T10:00:01.000Z',
    duration_ms: 100,
    ...overrides
  };
}

function spanAt(index, overrides = {}) {
  const started = new Date(Date.UTC(2026, 11, 31, 10, 0, 0) + index * 1000).toISOString();
  return span({ span_id: index.toString(16).padStart(16, '0'), started_at: started, name: `step-${index}`, ...overrides });
}

test('[AC-002.1] compose.local.yml 仅将 PostgreSQL 16 映射至 127.0.0.1 且含健康检查与持久卷', () => {
  const compose = fs.readFileSync(path.join(ROOT, 'compose.local.yml'), 'utf8');
  assert.match(compose, /image:\s*postgres:16/);
  assert.ok(compose.includes('"127.0.0.1:${GUANWEI_PG_PORT:-5433}:5432"'), '端口仅可映射到 127.0.0.1');
  assert.equal(/0\.0\.0\.0:\d/.test(compose), false, '不得出现 0.0.0.0 端口映射');
  assert.equal(/^\s*-\s*"\d+:\d+"/m.test(compose), false, '不得出现无 host 绑定的端口映射');
  assert.ok(compose.includes('healthcheck:') && compose.includes('pg_isready'), '需配置 pg_isready 健康检查');
  assert.ok(compose.includes('interval:') && compose.includes('retries:'));
  assert.ok(compose.includes('volumes:') && compose.includes('guanwei_pgdata'));
  const up = fs.readFileSync(path.join(ROOT, 'src/storage/migrations/0001_init.up.sql'), 'utf8');
  const down = fs.readFileSync(path.join(ROOT, 'src/storage/migrations/0001_init.down.sql'), 'utf8');
  assert.ok(up.includes('CREATE TABLE IF NOT EXISTS gw_spans') && up.includes('CREATE TABLE IF NOT EXISTS gw_traces'));
  assert.ok(up.includes('PRIMARY KEY (project_id, trace_id, span_id)') && up.includes('gw_spans_project_started_idx'));
  assert.ok(down.includes('DROP TABLE IF EXISTS gw_traces') && down.includes('DROP TABLE IF EXISTS gw_spans'));
  assert.ok(down.indexOf('gw_traces') < down.indexOf('DROP TABLE IF EXISTS gw_spans'));
});

test('[AC-002.4] 批次硬限制：超过 1000 Span 或 5 MiB 拒绝，非法 Span/项目号返回结构化错误码', () => {
  assert.equal(MAX_BATCH_SPANS, 1000);
  assert.equal(MAX_BATCH_BYTES, 5 * 1024 * 1024);
  assert.equal(MAX_SPANS_PER_TRACE, 10000);
  assert.throws(() => validateBatch({ projectId: PROJECT, spans: Array.from({ length: 1001 }, (_, i) => spanAt(i)) }), (error) => error instanceof TraceStoreError && error.code === 'BATCH_TOO_LARGE');
  assert.throws(() => validateBatch({ projectId: PROJECT, spans: [span({ name: 'x'.repeat(MAX_BATCH_BYTES + 10) })] }), (error) => error.code === 'BATCH_TOO_LARGE');
  assert.throws(() => validateBatch({ projectId: '../bad', spans: [] }), (error) => error.code === 'INVALID_PROJECT_ID');
  assert.throws(() => validateBatch({ projectId: PROJECT, spans: [span({ trace_id: 'not-hex' })] }), (error) => error.code === 'INVALID_BATCH');
  assert.throws(() => validateBatch({ projectId: PROJECT, spans: [span({ span_id: 'short' })] }), (error) => error.code === 'INVALID_BATCH');
  assert.throws(() => validateBatch({ projectId: PROJECT, spans: [span({ parent_span_id: 'zz' })] }), (error) => error.code === 'INVALID_BATCH');
  assert.throws(() => validateBatch({ projectId: PROJECT, spans: [span({ name: undefined })] }), (error) => error.code === 'INVALID_BATCH');
  assert.throws(() => validateBatch(null), (error) => error.code === 'INVALID_BATCH');
  const ok = validateBatch({ projectId: PROJECT, spans: Array.from({ length: 1000 }, (_, i) => spanAt(i)) });
  assert.equal(ok.count, 1000);
});

test('[AC-002.2] TraceStore 契约、MemoryTraceStore 幂等去重与深拷贝隔离', async () => {
  const store = new MemoryTraceStore();
  assert.deepEqual(assertTraceStore(store), { ok: true, errors: [] });
  assert.equal(assertTraceStore({ kind: 'x', version: '1' }).ok, false);
  assert.equal(assertTraceStore(null).ok, false);

  const batch = {
    projectId: PROJECT,
    collectorId: 'dev-1',
    spans: [
      span({ span_id: '1'.repeat(16), name: 'claude_code.interaction', started_at: '2026-12-31T10:00:00.000Z' }),
      span({ span_id: '2'.repeat(16), parent_span_id: '1'.repeat(16), name: 'claude_code.llm_request', kind: 'llm', started_at: '2026-12-31T10:00:00.500Z', status: 'error' })
    ]
  };
  const first = await store.upsertSpans(batch);
  assert.deepEqual(first, { accepted: 2, inserted: 2, duplicates: 0, truncated: 0, rejected: 0, tracesAffected: 1 });
  const second = await store.upsertSpans(batch);
  assert.deepEqual(second, { accepted: 2, inserted: 0, duplicates: 2, truncated: 0, rejected: 0, tracesAffected: 1 });

  const trace = await store.getTrace(PROJECT, TRACE_A);
  assert.equal(trace.spans.length, 2);
  assert.equal(trace.summary.span_count, 2);
  assert.equal(trace.summary.status, 'error');
  assert.equal(trace.summary.error_count, 1);
  assert.equal(trace.summary.root_name, 'claude_code.interaction');
  assert.equal(trace.truncation_count, 0);
  assert.equal(await store.getTrace(PROJECT, TRACE_B), null);
  assert.equal(await store.getTrace('other-project', TRACE_A), null);

  trace.spans[0].name = 'MUTATED';
  const again = await store.getTrace(PROJECT, TRACE_A);
  assert.notEqual(again.spans[0].name, 'MUTATED', '返回结果必须与内部存储深拷贝隔离');
});

test('[AC-002.2] 游标分页：Trace 按 started_at 降序、Span 按升序稳定分页并可拒绝非法游标', async () => {
  const store = new MemoryTraceStore();
  for (let t = 0; t < 5; t += 1) {
    const traceId = (t + 1).toString(16).padStart(32, 'a');
    await store.upsertSpans({
      projectId: PROJECT,
      spans: [span({ trace_id: traceId, span_id: (t + 1).toString(16).padStart(16, '0'), started_at: new Date(Date.UTC(2026, 11, 31, 10, 0, t)).toISOString() })]
    });
  }
  const seen = [];
  let cursor = null;
  let pages = 0;
  do {
    const page = await store.listTraces(PROJECT, { cursor, limit: 2 });
    pages += 1;
    seen.push(...page.items.map((item) => item.trace_id));
    cursor = page.nextCursor;
  } while (cursor);
  assert.equal(pages, 3);
  assert.equal(seen.length, 5);
  assert.deepEqual(seen, [...seen].sort().reverse(), 'Trace 应按 started_at 降序');
  assert.equal(new Set(seen).size, 5);
  await assert.rejects(() => store.listTraces(PROJECT, { cursor: 'not-a-cursor' }), (error) => error.code === 'INVALID_CURSOR');
  await assert.rejects(() => store.listTraces(PROJECT, { limit: 0 }), (error) => error.code === 'INVALID_ARGUMENT');

  const spanStore = new MemoryTraceStore();
  const spans = [3, 0, 4, 1, 2].map((i) => spanAt(i));
  await spanStore.upsertSpans({ projectId: PROJECT, spans });
  const spanIds = [];
  let spanCursor = null;
  do {
    const page = await spanStore.listSpans(PROJECT, TRACE_A, { cursor: spanCursor, limit: 2 });
    assert.equal(page.total, 5);
    spanIds.push(...page.items.map((item) => item.span_id));
    spanCursor = page.nextCursor;
  } while (spanCursor);
  assert.equal(spanIds.length, 5);
  assert.deepEqual(spanIds, [...spanIds].sort(), 'Span 应按 started_at/span_id 升序');
  assert.equal(spanIds[0], '0'.repeat(15) + '0');
  await assert.rejects(() => spanStore.listSpans(PROJECT, TRACE_B, { limit: 2 }), (error) => error.code === 'TRACE_NOT_FOUND');
  await assert.rejects(() => spanStore.listSpans(PROJECT, TRACE_A, { cursor: encodeCursor({ s: 1 }) }), (error) => error.code === 'INVALID_CURSOR');
  assert.deepEqual(decodeCursor(encodeCursor({ s: 'x', i: 'y' }), ['s', 'i']), { v: 1, s: 'x', i: 'y' });
  assert.equal(decodeCursor(null), null);
  assert.equal(decodeCursor(''), null);
});

test('[AC-002.4] 单 Trace 超过 10,000 Span 截断：保留根/错误/祖先与前后窗并累计 truncation_count', async () => {
  const limit = 5;
  const store = new MemoryTraceStore({ maxSpansPerTrace: limit });
  const rootId = '0'.repeat(16);
  const ancestorId = '1'.repeat(16);
  const errorDeepId = '2'.repeat(16);
  const spans = [
    spanAt(0, { span_id: rootId, parent_span_id: null, started_at: '2026-12-31T10:00:00.000Z' }),
    spanAt(1, { span_id: ancestorId, parent_span_id: rootId, started_at: '2026-12-31T10:00:01.000Z' }),
    spanAt(2, { span_id: errorDeepId, parent_span_id: ancestorId, status: 'error', started_at: '2026-12-31T10:00:02.000Z' }),
    ...Array.from({ length: 5 }, (_, i) => spanAt(10 + i, { span_id: (10 + i).toString(16).padStart(16, '0'), parent_span_id: ancestorId, name: `mid-${i}` }))
  ];
  const result = await store.upsertSpans({ projectId: PROJECT, spans });
  assert.equal(result.accepted, 8);
  assert.equal(result.truncated, 3);
  assert.equal(result.inserted, 5);
  const trace = await store.getTrace(PROJECT, TRACE_A);
  assert.equal(trace.spans.length, 5);
  assert.equal(trace.truncation_count, 3);
  const keptIds = trace.spans.map((item) => item.span_id);
  assert.ok(keptIds.includes(rootId), '必须保留根 Span');
  assert.ok(keptIds.includes(errorDeepId), '必须保留错误 Span');
  assert.ok(keptIds.includes(ancestorId), '必须保留错误 Span 的祖先');
  assert.ok(keptIds.includes('a'.padStart(16, '0')), '应保留最早窗口的普通 Span');
  assert.ok(keptIds.includes('e'.padStart(16, '0')), '应保留最晚窗口的普通 Span');
  assert.equal(keptIds.includes('b'.padStart(16, '0')), false);

  const more = await store.upsertSpans({ projectId: PROJECT, spans: [spanAt(20, { span_id: 'f'.repeat(16) })] });
  assert.equal(more.truncated, 1);
  assert.equal(more.inserted, 0);
  const after = await store.getTrace(PROJECT, TRACE_A);
  assert.equal(after.spans.length, 5);
  assert.equal(after.truncation_count, 4, 'truncation_count 应累计');

  const pure = selectSpansWithinLimit(
    [spanAt(0, { span_id: 'a'.repeat(16) }), spanAt(1, { span_id: 'b'.repeat(16) })],
    [spanAt(0, { span_id: 'a'.repeat(16) }), spanAt(2, { span_id: 'c'.repeat(16) })],
    10
  );
  assert.equal(pure.kept.length, 3, '同 span_id 去重且 existing 优先');
  assert.equal(pure.droppedCount, 0);
  const summary = summarizeTrace(PROJECT, TRACE_A, after.spans, after.truncation_count);
  assert.equal(summary.truncation_count, 4);
  assert.equal(summary.span_count, 5);
});
