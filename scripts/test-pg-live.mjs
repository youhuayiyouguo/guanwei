#!/usr/bin/env node
/**
 * 观微（Guanwei）M1 — 真实 PostgreSQL 16 集成测试一键脚本（`npm run test:pg-live`，YOU-6 / AC-004.2）。
 *
 * 门控：环境变量 `GUANWEI_TEST_PG_URL`（例如 postgres://guanwei:guanwei_local_dev@127.0.0.1:5433/guanwei）。
 * - 未设置时：干净跳过（exit 0，JSON 明示 executed=false 与启动命令），绝不伪装通过真实 PG 测试；
 * - 已设置时：真实连接 PostgreSQL，依次验证
 *   1) `0001_init` 前向迁移幂等（连续 up 两次第二次 0 执行）；
 *   2) 真库表结构存在（gw_spans / gw_traces / gw_schema_migrations）；
 *   3) PgTraceStore 真库写入 / 重复批次幂等去重 / getTrace；
 *   4) listTraces 与 listSpans 复合游标分页；
 *   5) 单 Trace 截断策略（临时小上限 store：保留根/错误/祖先 + truncation_count）；
 *   6) `0001_init.down.sql` 回滚后表已删除。
 *
 * 启动本地 PG 16（需本机已安装 Docker/OrbStack）：
 *   docker compose -f compose.local.yml up -d
 *   export GUANWEI_TEST_PG_URL=postgres://guanwei:guanwei_local_dev@127.0.0.1:5433/guanwei
 *   npm install            # 安装 optionalDependencies 中的 pg 驱动
 *   npm run test:pg-live
 */

import { runMigrations } from '../src/storage/migrations.mjs';
import { PgTraceStore } from '../src/storage/pg-store.mjs';
import { loadPgPool } from '../src/storage/pg-client.mjs';

const SKIP_REASON = 'GUANWEI_TEST_PG_URL_NOT_SET';

function span(projectId, traceId, spanId, overrides = {}) {
  return {
    schema_version: '1.0',
    project_id: projectId,
    collector_id: 'pg-live-runner',
    trace_id: traceId,
    span_id: spanId,
    parent_span_id: null,
    adapter_name: 'claude-code-otlp',
    adapter_version: '1.0.0',
    source_type: 'otlp',
    name: overrides.name || 'claude_code.interaction',
    kind: overrides.kind || 'subagent',
    status: overrides.status || 'ok',
    started_at: overrides.started_at || '2026-12-31T10:00:00.000Z',
    ingested_at: '2026-12-31T10:00:05.000Z',
    duration_ms: overrides.duration_ms ?? 100,
    model: overrides.model || null,
    tool_name: overrides.tool_name || null,
    finish_reason: overrides.finish_reason || null,
    session_id: 'conv_pg_live',
    tokens: overrides.tokens || { input: null, output: null, cache_read: null, cache_write: null, reasoning: null },
    payload_bytes: null,
    error_category: overrides.error_category || null,
    correlation_confidence: 'exact',
    field_sources: { kind: 'relay_enriched' },
    unparsed_meta: null,
    attributes: overrides.attributes || {},
    resource: { attributes: {} },
    events: [],
    actor_hash: 'actor_pg_live',
    idempotency_key: `idem_${spanId}`,
    fingerprints: { prompt_template_hash: 'sha256:pg-live', rendered_prompt_hash: null, code_commit: 'pgtest', git_dirty: false }
  };
}

async function runLive() {
  const pool = await loadPgPool(process.env.GUANWEI_TEST_PG_URL);
  const checks = [];
  const record = (name, pass, detail) => {
    checks.push({ name, pass: Boolean(pass), detail });
    if (!pass) throw new Error(`check failed: ${name} (${detail || ''})`);
  };
  const projectId = `pglive-${process.pid}-${Date.now().toString(36)}`;
  const traceA = 'a1'.repeat(16);
  const traceB = 'b2'.repeat(16);
  const traceC = 'c3'.repeat(16);
  try {
    const up1 = await runMigrations(pool, { direction: 'up' });
    const up2 = await runMigrations(pool, { direction: 'up' });
    record('migrate_up_idempotent', up2.executed.length === 0, `first=${up1.executed.join(',')} second=${up2.executed.join(',') || 'none'}`);

    const tables = await pool.query("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name IN ('gw_spans','gw_traces','gw_schema_migrations') ORDER BY table_name");
    record('tables_exist', (tables.rows || []).length === 3, (tables.rows || []).map((row) => row.table_name).join(','));

    const store = new PgTraceStore({ client: pool });
    const batch = [
      span(projectId, traceA, '1'.repeat(16), { name: 'claude_code.interaction', started_at: '2026-12-31T10:00:00.000Z' }),
      span(projectId, traceA, '2'.repeat(16), { name: 'claude_code.llm_request', kind: 'llm', parent_span_id: '1'.repeat(16), model: 'claude-sonnet-4', finish_reason: 'length', tokens: { input: 1000, output: 200, cache_read: 50, cache_write: 10, reasoning: 20 }, started_at: '2026-12-31T10:00:00.500Z' }),
      span(projectId, traceA, '3'.repeat(16), { name: 'claude_code.tool', kind: 'tool', tool_name: 'edit_file', status: 'error', error_category: 'TS2345', parent_span_id: '2'.repeat(16), started_at: '2026-12-31T10:00:00.600Z' }),
      span(projectId, traceA, '4'.repeat(16), { name: 'claude_code.tool', kind: 'tool', tool_name: 'edit_file', status: 'error', error_category: 'TS2345', parent_span_id: '2'.repeat(16), started_at: '2026-12-31T10:00:00.700Z' }),
      span(projectId, traceB, '5'.repeat(16), { name: 'claude_code.llm_request', kind: 'llm', model: 'claude-sonnet-4', started_at: '2026-12-31T10:05:00.000Z' })
    ];
    const first = await store.upsertSpans({ projectId, collectorId: 'pg-live-runner', spans: batch });
    record('insert_fresh', first.inserted === 5 && first.duplicates === 0, JSON.stringify(first));
    const repeat = await store.upsertSpans({ projectId, collectorId: 'pg-live-runner', spans: batch });
    record('insert_idempotent', repeat.inserted === 0 && repeat.duplicates === 5, JSON.stringify(repeat));

    const trace = await store.getTrace(projectId, traceA);
    record('get_trace', Boolean(trace) && trace.spans.length === 4 && trace.summary.status === 'error' && trace.summary.root_name === 'claude_code.interaction', trace ? `spans=${trace.spans.length} status=${trace.summary.status}` : 'null');
    const missing = await store.getTrace(projectId, 'f'.repeat(32));
    record('get_missing_trace_null', missing === null, String(missing));

    const page1 = await store.listTraces(projectId, { limit: 1 });
    const page2 = page1.nextCursor ? await store.listTraces(projectId, { limit: 1, cursor: page1.nextCursor }) : { items: [] };
    const traceIds = [...page1.items, ...page2.items].map((item) => item.trace_id);
    record('list_traces_cursor', page1.items.length === 1 && page2.items.length === 1 && traceIds[0] === traceB && traceIds[1] === traceA, traceIds.join(','));

    const spanPage1 = await store.listSpans(projectId, traceA, { limit: 2 });
    const spanPage2 = spanPage1.nextCursor ? await store.listSpans(projectId, traceA, { limit: 2, cursor: spanPage1.nextCursor }) : { items: [], nextCursor: null };
    const spanIds = [...spanPage1.items, ...spanPage2.items].map((item) => item.span_id);
    record('list_spans_cursor', spanPage1.total === 4 && spanIds.length === 4 && spanPage2.nextCursor === null, spanIds.join(','));

    const small = new PgTraceStore({ client: pool, maxSpansPerTrace: 3 });
    const truncSpans = [
      span(projectId, traceC, 'a'.repeat(16), { name: 'root', started_at: '2026-12-31T10:10:00.000Z' }),
      span(projectId, traceC, 'b'.repeat(16), { name: 'err', kind: 'tool', status: 'error', error_category: 'X', parent_span_id: 'a'.repeat(16), started_at: '2026-12-31T10:10:01.000Z' }),
      span(projectId, traceC, 'c'.repeat(16), { name: 'mid1', parent_span_id: 'b'.repeat(16), started_at: '2026-12-31T10:10:02.000Z' }),
      span(projectId, traceC, 'd'.repeat(16), { name: 'mid2', parent_span_id: 'b'.repeat(16), started_at: '2026-12-31T10:10:03.000Z' }),
      span(projectId, traceC, 'e'.repeat(16), { name: 'mid3', parent_span_id: 'b'.repeat(16), started_at: '2026-12-31T10:10:04.000Z' })
    ];
    const truncResult = await small.upsertSpans({ projectId, collectorId: 'pg-live-runner', spans: truncSpans });
    const truncated = await small.getTrace(projectId, traceC);
    const keptIds = truncated ? truncated.spans.map((item) => item.span_id) : [];
    record('trace_truncation', truncResult.truncated === 2 && truncated.spans.length === 3 && truncated.truncation_count === 2 && keptIds.includes('a'.repeat(16)) && keptIds.includes('b'.repeat(16)), `truncated=${truncResult.truncated} kept=${truncated.spans.length} count=${truncated.truncation_count}`);

    const down = await runMigrations(pool, { direction: 'down' });
    // 迁移契约：down 仅删除业务表 gw_spans / gw_traces，gw_schema_migrations 作为迁移记录表保留（版本记录已清除，applied=[]）
    const afterDown = await pool.query("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name IN ('gw_spans','gw_traces')");
    const bookkeeping = await pool.query("SELECT COUNT(*)::int AS count FROM gw_schema_migrations");
    record(
      'migrate_down',
      down.applied.length === 0 && (afterDown.rows || []).length === 0 && Number(bookkeeping.rows?.[0]?.count ?? -1) === 0,
      `executed=${down.executed.join(',')} remaining_business_tables=${(afterDown.rows || []).length} migration_rows=${bookkeeping.rows?.[0]?.count}`
    );
    return { executed: true, ok: true, project_id: projectId, checks };
  } finally {
    await pool.end().catch(() => {});
  }
}

async function main() {
  if (!process.env.GUANWEI_TEST_PG_URL) {
    process.stdout.write(
      `${JSON.stringify(
        {
          executed: false,
          skipped: true,
          ok: true,
          reason: SKIP_REASON,
          message: 'GUANWEI_TEST_PG_URL 未设置：真实 PostgreSQL 16 集成测试未执行（非通过）。具备环境后执行：docker compose -f compose.local.yml up -d && export GUANWEI_TEST_PG_URL=postgres://guanwei:guanwei_local_dev@127.0.0.1:5433/guanwei && npm install && npm run test:pg-live'
        },
        null,
        2
      )}\n`
    );
    return;
  }
  try {
    const result = await runLive();
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } catch (error) {
    process.stdout.write(`${JSON.stringify({ executed: true, ok: false, error: error && error.message ? error.message : String(error) }, null, 2)}\n`);
    process.exitCode = 1;
  }
}

main();
