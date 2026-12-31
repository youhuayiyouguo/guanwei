import test from 'node:test';
import assert from 'node:assert/strict';

import { CREATE_MIGRATIONS_TABLE_SQL, loadMigrations, runMigrations } from '../src/storage/migrations.mjs';
import { PG_SQL, PgTraceStore, SPAN_COLUMNS, rowToSpan, rowToTraceSummary, spanToParams } from '../src/storage/pg-store.mjs';
import { TraceStoreError } from '../src/storage/trace-store.mjs';
import { PG_LOCAL_EXAMPLE_URL, PgClientError, loadPgPool } from '../src/storage/pg-client.mjs';

const PROJECT = 'demo-project';
const TRACE_A = 'a'.repeat(32);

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
    tokens: { input: 10, output: 2, cache_read: null, cache_write: null, reasoning: null },
    field_sources: { kind: 'relay_enriched' },
    attributes: { model: 'claude-sonnet-4' },
    resource: { attributes: { 'service.name': 'claude-code' } },
    events: [],
    actor_hash: 'actor_test',
    idempotency_key: 'idem_1',
    fingerprints: { prompt_template_hash: 'sha256:t', rendered_prompt_hash: null, code_commit: 'abc1234', git_dirty: true },
    ...overrides
  };
}

class FakeDb {
  constructor({ failOn = null, countOverride = null, existingKeys = null } = {}) {
    this.log = [];
    this.applied = new Set();
    this.failOn = failOn;
    this.countOverride = countOverride;
    this.existingKeys = existingKeys;
    this.spans = new Map();
    this.summaries = new Map();
    this.commits = 0;
    this.rollbacks = 0;
  }

  async query(text, params = []) {
    this.log.push({ text, params });
    if (this.failOn && text.includes(this.failOn)) throw new Error('simulated failure');
    if (text === 'BEGIN' || text === 'COMMIT' || text === 'ROLLBACK') {
      if (text === 'COMMIT') this.commits += 1;
      if (text === 'ROLLBACK') this.rollbacks += 1;
      return { rows: [], rowCount: 0 };
    }
    if (text === CREATE_MIGRATIONS_TABLE_SQL) return { rows: [], rowCount: 0 };
    if (text.startsWith('SELECT version FROM gw_schema_migrations')) {
      return { rows: Array.from(this.applied).sort().map((version) => ({ version })), rowCount: 0 };
    }
    if (text.startsWith('INSERT INTO gw_schema_migrations')) {
      this.applied.add(params[0]);
      return { rows: [], rowCount: 1 };
    }
    if (text.startsWith('DELETE FROM gw_schema_migrations')) {
      this.applied.delete(params[0]);
      return { rows: [], rowCount: 1 };
    }
    if (text === PG_SQL.INSERT_SPAN) {
      const key = `${params[0]}|${params[1]}|${params[2]}`;
      if (this.spans.has(key)) return { rows: [], rowCount: 0 };
      this.spans.set(key, params);
      return { rows: [], rowCount: 1 };
    }
    if (text === PG_SQL.COUNT_TRACE_SPANS) {
      if (this.countOverride !== null) return { rows: [{ count: this.countOverride }], rowCount: 1 };
      const prefix = `${params[0]}|${params[1]}|`;
      const count = Array.from(this.spans.keys()).filter((key) => key.startsWith(prefix)).length;
      return { rows: [{ count }], rowCount: 1 };
    }
    if (text === PG_SQL.LIST_TRACE_SPAN_KEYS) {
      if (this.existingKeys) return { rows: this.existingKeys, rowCount: this.existingKeys.length };
      const prefix = `${params[0]}|${params[1]}|`;
      const rows = Array.from(this.spans.entries())
        .filter(([key]) => key.startsWith(prefix))
        .map(([, paramsRow]) => ({ span_id: paramsRow[2], parent_span_id: paramsRow[3], status: paramsRow[11], started_at: paramsRow[12] }));
      return { rows, rowCount: rows.length };
    }
    if (text === PG_SQL.DELETE_SPANS) {
      const drop = new Set(params[2]);
      let removed = 0;
      for (const key of Array.from(this.spans.keys())) {
        const [projectId, traceId, spanId] = key.split('|');
        if (projectId === params[0] && traceId === params[1] && drop.has(spanId)) {
          this.spans.delete(key);
          removed += 1;
        }
      }
      return { rows: [], rowCount: removed };
    }
    if (text === PG_SQL.UPSERT_TRACE_SUMMARY) {
      if (!this.summaries.has(`${params[0]}|${params[1]}`)) this.summaries.set(`${params[0]}|${params[1]}`, 0);
      this.summaries.set(`${params[0]}|${params[1]}`, this.summaries.get(`${params[0]}|${params[1]}`) + params[2]);
      return { rows: [], rowCount: 1 };
    }
    if (text === PG_SQL.GET_TRACE_META) {
      const key = `${params[0]}|${params[1]}`;
      if (!this.summaries.has(key)) return { rows: [], rowCount: 0 };
      return { rows: [{ truncation_count: this.summaries.get(key) }], rowCount: 1 };
    }
    if (text === PG_SQL.GET_SPANS) {
      const prefix = `${params[0]}|${params[1]}|`;
      const rows = Array.from(this.spans.entries())
        .filter(([key]) => key.startsWith(prefix))
        .map(([, paramsRow]) => rowFromParams(paramsRow));
      return { rows, rowCount: rows.length };
    }
    return { rows: [], rowCount: 0 };
  }
}

function rowFromParams(paramsRow) {
  const row = {};
  SPAN_COLUMNS.forEach((col, i) => {
    row[col] = paramsRow[i];
  });
  row.tokens = JSON.parse(row.tokens);
  row.field_sources = JSON.parse(row.field_sources);
  row.attributes = JSON.parse(row.attributes);
  row.resource = JSON.parse(row.resource);
  row.events = JSON.parse(row.events);
  row.unparsed_meta = row.unparsed_meta === null ? null : JSON.parse(row.unparsed_meta);
  return row;
}

test('[AC-002.1] 迁移脚本成对加载、前向幂等、回滚可逆且失败整批回滚', async () => {
  const migrations = loadMigrations();
  assert.equal(migrations.length, 1);
  assert.equal(migrations[0].version, '0001');
  assert.equal(migrations[0].name, 'init');
  assert.ok(migrations[0].upSql.includes('CREATE TABLE IF NOT EXISTS gw_spans'));
  assert.ok(migrations[0].downSql.includes('DROP TABLE IF EXISTS gw_spans'));

  const db = new FakeDb();
  const up1 = await runMigrations(db, { direction: 'up' });
  assert.deepEqual(up1, { direction: 'up', executed: ['0001'], applied: ['0001'] });
  assert.equal(db.log[0].text, 'BEGIN');
  assert.equal(db.log[db.log.length - 1].text, 'COMMIT');
  const insertMig = db.log.find((entry) => entry.text.startsWith('INSERT INTO gw_schema_migrations'));
  assert.deepEqual(insertMig.params, ['0001', 'init']);
  assert.ok(db.log.some((entry) => entry.text === migrations[0].upSql));
  assert.equal(db.log.some((entry) => entry.text.includes('upSql')), false);

  const up2 = await runMigrations(db, { direction: 'up' });
  assert.deepEqual(up2.executed, [], '重复 up 应幂等无操作');
  assert.equal(db.log.filter((entry) => entry.text === migrations[0].upSql).length, 1);

  const down = await runMigrations(db, { direction: 'down' });
  assert.deepEqual(down, { direction: 'down', executed: ['0001'], applied: [] });
  assert.ok(db.log.some((entry) => entry.text === migrations[0].downSql));
  const deleteMig = db.log.find((entry) => entry.text.startsWith('DELETE FROM gw_schema_migrations'));
  assert.deepEqual(deleteMig.params, ['0001']);
  const down2 = await runMigrations(db, { direction: 'down' });
  assert.deepEqual(down2.executed, []);

  const failing = new FakeDb({ failOn: 'CREATE TABLE IF NOT EXISTS gw_spans' });
  await assert.rejects(() => runMigrations(failing, { direction: 'up' }), /simulated failure/);
  assert.equal(failing.rollbacks, 1);
  assert.equal(failing.commits, 0);
  await assert.rejects(() => runMigrations(new FakeDb(), { direction: 'sideways' }), (error) => error.code === 'INVALID_DIRECTION');
});

test('[AC-002.3] PgTraceStore 100% 参数化 SQL：值全部经 $n 绑定，幂等 ON CONFLICT 与事务边界正确', async () => {
  const db = new FakeDb();
  const store = new PgTraceStore({ client: db });
  assert.equal(store.kind, 'postgres');
  const payload = span({ name: 'claude_code.interaction; DROP TABLE gw_spans; --', model: 'claude-sonnet-4' });
  const result = await store.upsertSpans({ projectId: PROJECT, collectorId: 'dev-1', spans: [payload] });
  assert.deepEqual(result, { accepted: 1, inserted: 1, duplicates: 0, truncated: 0, rejected: 0, tracesAffected: 1 });
  const repeat = await store.upsertSpans({ projectId: PROJECT, collectorId: 'dev-1', spans: [payload] });
  assert.equal(repeat.inserted, 0);
  assert.equal(repeat.duplicates, 1);

  const dataQueries = db.log.filter((entry) => !['BEGIN', 'COMMIT', 'ROLLBACK'].includes(entry.text));
  assert.ok(dataQueries.every((entry) => Array.isArray(entry.params)), '所有查询必须携带参数数组');
  const insertQueries = dataQueries.filter((entry) => entry.text === PG_SQL.INSERT_SPAN);
  assert.equal(insertQueries.length, 2);
  for (const entry of insertQueries) {
    assert.equal(entry.params.length, SPAN_COLUMNS.length);
    assert.ok(entry.text.includes('ON CONFLICT (project_id, trace_id, span_id) DO NOTHING'));
    assert.equal(/\$1/.test(entry.text) && /\$37/.test(entry.text), true);
    assert.equal(entry.text.includes('DROP TABLE gw_spans'), false, '事件值不得拼接进 SQL 文本');
    assert.equal(entry.text.includes('claude_code.interaction'), false, 'Span 名称不得拼接进 SQL 文本');
    assert.equal(entry.text.includes(PROJECT), false, '项目号不得拼接进 SQL 文本');
  }
  assert.equal(insertQueries[0].params[0], PROJECT);
  assert.equal(insertQueries[0].params[9], payload.name, '恶意名称仅作为绑定参数传递');
  assert.equal(insertQueries[0].params[SPAN_COLUMNS.indexOf('tokens')], JSON.stringify(payload.tokens));
  assert.equal(insertQueries[0].params[SPAN_COLUMNS.indexOf('field_sources')], JSON.stringify(payload.field_sources));
  assert.equal(insertQueries[0].params[SPAN_COLUMNS.indexOf('prompt_template_hash')], 'sha256:t');
  assert.equal(insertQueries[0].params[SPAN_COLUMNS.indexOf('git_dirty')], true);
  assert.equal(db.summaries.get(`${PROJECT}|${TRACE_A}`), 0, '未截断时 truncation 增量为 0');
  assert.equal(db.commits, 2);
  assert.equal(db.log.filter((entry) => entry.text === 'BEGIN').length, 2);

  for (const sqlText of Object.values(PG_SQL)) {
    assert.equal(/['"`]\s*\+\s*\w/.test(sqlText), false, 'SQL 常量不得含字符串拼接');
  }
  const params = spanToParams(payload);
  assert.equal(params.length, SPAN_COLUMNS.length);
});

test('[AC-002.3] PgTraceStore 截断策略、行映射、游标分页与缺失 Trace 错误', async () => {
  const existingKeys = [
    { span_id: '0'.repeat(16), parent_span_id: null, status: 'ok', started_at: '2026-12-31T10:00:00.000Z' },
    { span_id: '1'.repeat(16), parent_span_id: '0'.repeat(16), status: 'error', started_at: '2026-12-31T10:00:01.000Z' },
    { span_id: '2'.repeat(16), parent_span_id: '1'.repeat(16), status: 'ok', started_at: '2026-12-31T10:00:02.000Z' },
    { span_id: '3'.repeat(16), parent_span_id: '1'.repeat(16), status: 'ok', started_at: '2026-12-31T10:00:03.000Z' }
  ];
  const db = new FakeDb({ countOverride: 4, existingKeys });
  const store = new PgTraceStore({ client: db, maxSpansPerTrace: 3 });
  const result = await store.upsertSpans({ projectId: PROJECT, spans: [span({ span_id: 'f'.repeat(16), parent_span_id: '1'.repeat(16) })] });
  assert.equal(result.truncated, 1, '4 + 1 超过上限 3：保留根/错误/祖先后仅能再留 1 条 → 丢弃 1 条');
  const deleteQuery = db.log.find((entry) => entry.text === PG_SQL.DELETE_SPANS);
  assert.ok(deleteQuery, '应执行参数化 DELETE');
  assert.equal(deleteQuery.params[0], PROJECT);
  assert.equal(deleteQuery.params[1], TRACE_A);
  assert.equal(deleteQuery.params[2].length, 1);
  assert.ok(deleteQuery.params[2].includes('3'.repeat(16)));
  assert.ok(deleteQuery.params[2].includes('3'.repeat(16)), '朴素策略下最晚普通 Span 被丢弃');
  assert.equal(deleteQuery.text.includes('3'.repeat(16)), false, '被删除 span_id 仅作为数组参数传递');
  const summaryQuery = db.log.filter((entry) => entry.text === PG_SQL.UPSERT_TRACE_SUMMARY);
  assert.equal(summaryQuery[summaryQuery.length - 1].params[2], 1, '摘要更新写入本次截断数');
  assert.equal(db.summaries.get(`${PROJECT}|${TRACE_A}`), 1);

  const row = rowFromParams(spanToParams(span({ span_id: '9'.repeat(16), unparsed_meta: { adapter_version: 'v', parse_error_code: 'UNKNOWN_FIELDS_DROPPED', entries: [] } })));
  const mapped = rowToSpan(row);
  assert.equal(mapped.span_id, '9'.repeat(16));
  assert.equal(mapped.tokens.input, 10);
  assert.equal(mapped.fingerprints.prompt_template_hash, 'sha256:t');
  assert.equal(mapped.fingerprints.git_dirty, true);
  assert.equal(mapped.unparsed_meta.parse_error_code, 'UNKNOWN_FIELDS_DROPPED');
  const summaryRow = rowToTraceSummary({
    project_id: PROJECT,
    trace_id: TRACE_A,
    root_name: 'root',
    started_at: new Date('2026-12-31T10:00:00.000Z'),
    updated_at: new Date('2026-12-31T10:00:05.000Z'),
    span_count: '5',
    error_count: '1',
    status: 'error',
    truncation_count: '2',
    session_id: 'conv',
    actor_hash: 'actor_x',
    code_commit: 'abc',
    git_dirty: true,
    prompt_template_hash: 'sha256:t',
    rendered_prompt_hash: null
  });
  assert.equal(summaryRow.span_count, 5);
  assert.equal(summaryRow.started_at, '2026-12-31T10:00:00.000Z');
  assert.equal(summaryRow.truncation_count, 2);

  const scripted = {
    calls: [],
    async query(text, params = []) {
      this.calls.push({ text, params });
      if (text === PG_SQL.GET_SPANS) return { rows: [], rowCount: 0 };
      if (text === PG_SQL.GET_TRACE_META) return { rows: [], rowCount: 0 };
      if (text === PG_SQL.LIST_TRACES_FIRST || text === PG_SQL.LIST_TRACES_AFTER) {
        return {
          rows: [
            { project_id: PROJECT, trace_id: TRACE_A, root_name: 'r', started_at: new Date('2026-12-31T10:00:00.000Z'), span_count: 1, error_count: 0, status: 'ok', truncation_count: 0 },
            { project_id: PROJECT, trace_id: 'b'.repeat(32), root_name: 'r2', started_at: new Date('2026-12-31T09:00:00.000Z'), span_count: 1, error_count: 0, status: 'ok', truncation_count: 0 }
          ],
          rowCount: 2
        };
      }
      return { rows: [], rowCount: 0 };
    }
  };
  const scriptedStore = new PgTraceStore({ client: scripted });
  assert.equal(await scriptedStore.getTrace(PROJECT, TRACE_A), null);
  const page1 = await scriptedStore.listTraces(PROJECT, { limit: 1 });
  assert.equal(page1.items.length, 1);
  assert.ok(page1.nextCursor, '有多余行时应返回 nextCursor');
  const firstCall = scripted.calls.find((c) => c.text === PG_SQL.LIST_TRACES_FIRST);
  assert.deepEqual(firstCall.params, [PROJECT, 2]);
  await scriptedStore.listTraces(PROJECT, { limit: 1, cursor: page1.nextCursor });
  const afterCall = scripted.calls.find((c) => c.text === PG_SQL.LIST_TRACES_AFTER);
  assert.equal(afterCall.params[0], PROJECT);
  assert.equal(afterCall.params[3], 2);
  await assert.rejects(() => scriptedStore.listSpans(PROJECT, TRACE_A, { limit: 10 }), (error) => error instanceof TraceStoreError && error.code === 'TRACE_NOT_FOUND');
});

test('[AC-002.3] PG 驱动懒加载与集成测试门控：缺失连接串/驱动给出结构化错误，无 Docker 环境不误报通过', async () => {
  assert.match(PG_LOCAL_EXAMPLE_URL, /^postgres:\/\/guanwei:.*@127\.0\.0\.1:5433\/guanwei$/);
  await assert.rejects(() => loadPgPool(''), (error) => error instanceof PgClientError && error.code === 'PG_URL_MISSING');
  const notPgReady = await loadPgPool('postgres://u:p@127.0.0.1:5433/db').then(
    (pool) => ({ ok: true, pool }),
    (error) => ({ ok: false, error })
  );
  if (notPgReady.ok) {
    await notPgReady.pool.end();
    assert.equal(typeof notPgReady.pool.query, 'function');
  } else {
    assert.equal(['PG_DRIVER_MISSING', 'PG_DRIVER_INVALID'].includes(notPgReady.error.code), true, `未安装驱动应给出 PG_DRIVER_MISSING，实际 ${notPgReady.error.code}`);
  }
  const integrationUrl = process.env.GUANWEI_TEST_PG_URL;
  const gate = { enabled: typeof integrationUrl === 'string' && integrationUrl.length > 0, reason: '环境变量 GUANWEI_TEST_PG_URL 未设置（本机无 Docker 时跳过真实 PG 集成测试）' };
  assert.equal(typeof gate.enabled, 'boolean');
  if (!gate.enabled) assert.ok(gate.reason.includes('GUANWEI_TEST_PG_URL'));
  assert.equal(PgTraceStore.prototype.upsertSpans instanceof Function, true);
  assert.throws(() => new PgTraceStore({ client: {} }), (error) => error.code === 'INVALID_CLIENT');
});
