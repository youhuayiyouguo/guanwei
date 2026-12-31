/**
 * 观微（Guanwei）M1 — PostgreSQL TraceStore 实现（PostgreSQL 16+）。
 *
 * 安全与正确性契约（ADR-005 / ADR-008）：
 * - 100% 参数化 SQL：所有值经 `$n` 绑定，绝不把任何事件字段拼接进 SQL 文本；
 * - 幂等去重：`ON CONFLICT (project_id, trace_id, span_id) DO NOTHING`；
 * - 单 Trace 超 10,000 Span：按共享策略 selectSpansWithinLimit 删除多余 Span 并累加 truncation_count；
 * - 列表与 Span 明细采用 (started_at, id) 复合游标分页；
 * - 批次内所有写入与摘要更新位于同一事务，异常整体回滚。
 *
 * 客户端注入：`client` 仅需提供 `query(text, params)`；若同时提供 `connect()`（如 pg.Pool）则自动用独立连接开事务。
 * 真实 pg 驱动由 `src/storage/pg-client.mjs` 懒加载，未安装时不影响零依赖单测。
 */

import {
  DEFAULT_SPAN_PAGE_SIZE,
  DEFAULT_TRACE_PAGE_SIZE,
  MAX_SPANS_PER_TRACE,
  TraceStoreError,
  assertProjectId,
  compareSpans,
  decodeCursor,
  encodeCursor,
  normalizePageLimit,
  selectSpansWithinLimit,
  summarizeTrace,
  validateBatch
} from './trace-store.mjs';

export const SPAN_COLUMNS = Object.freeze([
  'project_id',
  'trace_id',
  'span_id',
  'parent_span_id',
  'collector_id',
  'schema_version',
  'source_type',
  'adapter_name',
  'adapter_version',
  'name',
  'kind',
  'status',
  'started_at',
  'ingested_at',
  'duration_ms',
  'model',
  'tool_name',
  'finish_reason',
  'session_id',
  'tokens',
  'payload_bytes',
  'error_category',
  'correlation_confidence',
  'field_sources',
  'unparsed_meta',
  'attributes',
  'resource',
  'events',
  'actor_hash',
  'prompt_version',
  'prompt_template_hash',
  'rendered_prompt_hash',
  'agent_config_hash',
  'tool_schema_hash',
  'code_commit',
  'git_dirty',
  'idempotency_key'
]);

const JSON_COLUMNS = new Set(['tokens', 'field_sources', 'unparsed_meta', 'attributes', 'resource', 'events']);

const EPOCH = "'1970-01-01T00:00:00.000Z'::timestamptz";

export const PG_SQL = Object.freeze({
  INSERT_SPAN: `INSERT INTO gw_spans (${SPAN_COLUMNS.join(', ')}) VALUES (${SPAN_COLUMNS.map((_, i) => `$${i + 1}`).join(', ')}) ON CONFLICT (project_id, trace_id, span_id) DO NOTHING`,
  COUNT_TRACE_SPANS: 'SELECT COUNT(*)::int AS count FROM gw_spans WHERE project_id = $1 AND trace_id = $2',
  LIST_TRACE_SPAN_KEYS: 'SELECT span_id, parent_span_id, status, started_at FROM gw_spans WHERE project_id = $1 AND trace_id = $2 ORDER BY started_at ASC, span_id ASC',
  DELETE_SPANS: 'DELETE FROM gw_spans WHERE project_id = $1 AND trace_id = $2 AND span_id = ANY($3::text[])',
  GET_TRACE_META: 'SELECT truncation_count FROM gw_traces WHERE project_id = $1 AND trace_id = $2',
  GET_SPANS: 'SELECT * FROM gw_spans WHERE project_id = $1 AND trace_id = $2 ORDER BY started_at ASC, span_id ASC',
  COUNT_SPANS: 'SELECT COUNT(*)::int AS total FROM gw_spans WHERE project_id = $1 AND trace_id = $2',
  LIST_SPANS_FIRST: 'SELECT * FROM gw_spans WHERE project_id = $1 AND trace_id = $2 ORDER BY started_at ASC, span_id ASC LIMIT $3',
  LIST_SPANS_AFTER: 'SELECT * FROM gw_spans WHERE project_id = $1 AND trace_id = $2 AND (started_at, span_id) > ($3::timestamptz, $4) ORDER BY started_at ASC, span_id ASC LIMIT $5',
  LIST_TRACES_FIRST: `SELECT * FROM gw_traces WHERE project_id = $1 ORDER BY COALESCE(started_at, ${EPOCH}) DESC, trace_id DESC LIMIT $2`,
  LIST_TRACES_AFTER: `SELECT * FROM gw_traces WHERE project_id = $1 AND (COALESCE(started_at, ${EPOCH}), trace_id) < ($2::timestamptz, $3) ORDER BY COALESCE(started_at, ${EPOCH}) DESC, trace_id DESC LIMIT $4`,
  UPSERT_TRACE_SUMMARY: `INSERT INTO gw_traces (
  project_id, trace_id, root_name, started_at, updated_at, span_count, error_count, status,
  truncation_count, session_id, actor_hash, code_commit, git_dirty, prompt_template_hash, rendered_prompt_hash
)
SELECT
  $1, $2,
  (array_agg(name ORDER BY (parent_span_id IS NULL) DESC, started_at ASC, span_id ASC))[1],
  MIN(started_at),
  now(),
  COUNT(*)::int,
  COUNT(*) FILTER (WHERE status = 'error')::int,
  CASE WHEN COUNT(*) FILTER (WHERE status = 'error') > 0 THEN 'error' ELSE 'ok' END,
  $3::int,
  (array_agg(session_id ORDER BY started_at ASC, span_id ASC) FILTER (WHERE session_id IS NOT NULL))[1],
  (array_agg(actor_hash ORDER BY started_at ASC, span_id ASC) FILTER (WHERE actor_hash IS NOT NULL))[1],
  (array_agg(code_commit ORDER BY started_at ASC, span_id ASC) FILTER (WHERE code_commit IS NOT NULL))[1],
  (array_agg(git_dirty ORDER BY started_at ASC, span_id ASC) FILTER (WHERE git_dirty IS NOT NULL))[1],
  (array_agg(prompt_template_hash ORDER BY started_at ASC, span_id ASC) FILTER (WHERE prompt_template_hash IS NOT NULL))[1],
  (array_agg(rendered_prompt_hash ORDER BY started_at ASC, span_id ASC) FILTER (WHERE rendered_prompt_hash IS NOT NULL))[1]
FROM gw_spans
WHERE project_id = $1 AND trace_id = $2
GROUP BY project_id, trace_id
ON CONFLICT (project_id, trace_id) DO UPDATE SET
  root_name = EXCLUDED.root_name,
  started_at = EXCLUDED.started_at,
  updated_at = now(),
  span_count = EXCLUDED.span_count,
  error_count = EXCLUDED.error_count,
  status = EXCLUDED.status,
  truncation_count = gw_traces.truncation_count + $3::int,
  session_id = EXCLUDED.session_id,
  actor_hash = EXCLUDED.actor_hash,
  code_commit = EXCLUDED.code_commit,
  git_dirty = EXCLUDED.git_dirty,
  prompt_template_hash = EXCLUDED.prompt_template_hash,
  rendered_prompt_hash = EXCLUDED.rendered_prompt_hash`
});

export function spanToParams(span) {
  const fp = span.fingerprints || {};
  const values = {
    project_id: span.project_id,
    trace_id: span.trace_id,
    span_id: span.span_id,
    parent_span_id: span.parent_span_id ?? null,
    collector_id: span.collector_id || 'local',
    schema_version: span.schema_version || '1.0',
    source_type: span.source_type || 'otlp',
    adapter_name: span.adapter_name || 'claude-code-otlp',
    adapter_version: span.adapter_version || '1.0.0',
    name: span.name,
    kind: span.kind,
    status: span.status,
    started_at: span.started_at,
    ingested_at: span.ingested_at || new Date().toISOString(),
    duration_ms: Number(span.duration_ms) || 0,
    model: span.model ?? null,
    tool_name: span.tool_name ?? null,
    finish_reason: span.finish_reason ?? null,
    session_id: span.session_id ?? null,
    tokens: span.tokens || {},
    payload_bytes: span.payload_bytes ?? null,
    error_category: span.error_category ?? null,
    correlation_confidence: span.correlation_confidence || 'exact',
    field_sources: span.field_sources || {},
    unparsed_meta: span.unparsed_meta ?? null,
    attributes: span.attributes || {},
    resource: span.resource || {},
    events: span.events || [],
    actor_hash: span.actor_hash ?? null,
    prompt_version: fp.prompt_version ?? null,
    prompt_template_hash: fp.prompt_template_hash ?? null,
    rendered_prompt_hash: fp.rendered_prompt_hash ?? null,
    agent_config_hash: fp.agent_config_hash ?? null,
    tool_schema_hash: fp.tool_schema_hash ?? null,
    code_commit: fp.code_commit ?? null,
    git_dirty: typeof fp.git_dirty === 'boolean' ? fp.git_dirty : null,
    idempotency_key: span.idempotency_key || `${span.project_id}:${span.trace_id}:${span.span_id}`
  };
  return SPAN_COLUMNS.map((column) => (JSON_COLUMNS.has(column) && values[column] !== null ? JSON.stringify(values[column]) : values[column]));
}

function toIso(value) {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

export function rowToSpan(row) {
  return {
    schema_version: row.schema_version,
    project_id: row.project_id,
    collector_id: row.collector_id,
    trace_id: row.trace_id,
    span_id: row.span_id,
    parent_span_id: row.parent_span_id ?? null,
    adapter_name: row.adapter_name,
    adapter_version: row.adapter_version,
    source_type: row.source_type,
    name: row.name,
    kind: row.kind,
    status: row.status,
    started_at: toIso(row.started_at),
    ingested_at: toIso(row.ingested_at),
    duration_ms: Number(row.duration_ms),
    model: row.model ?? null,
    tool_name: row.tool_name ?? null,
    finish_reason: row.finish_reason ?? null,
    session_id: row.session_id ?? null,
    tokens: row.tokens || {},
    payload_bytes: row.payload_bytes === null || row.payload_bytes === undefined ? null : Number(row.payload_bytes),
    error_category: row.error_category ?? null,
    correlation_confidence: row.correlation_confidence,
    field_sources: row.field_sources || {},
    unparsed_meta: row.unparsed_meta ?? null,
    attributes: row.attributes || {},
    resource: row.resource || {},
    events: row.events || [],
    actor_hash: row.actor_hash ?? null,
    idempotency_key: row.idempotency_key,
    fingerprints: {
      prompt_version: row.prompt_version ?? null,
      prompt_template_hash: row.prompt_template_hash ?? null,
      rendered_prompt_hash: row.rendered_prompt_hash ?? null,
      agent_config_hash: row.agent_config_hash ?? null,
      tool_schema_hash: row.tool_schema_hash ?? null,
      code_commit: row.code_commit ?? null,
      git_dirty: typeof row.git_dirty === 'boolean' ? row.git_dirty : null
    }
  };
}

export function rowToTraceSummary(row) {
  return {
    project_id: row.project_id,
    trace_id: row.trace_id,
    root_name: row.root_name ?? null,
    started_at: toIso(row.started_at),
    updated_at: toIso(row.updated_at),
    span_count: Number(row.span_count) || 0,
    error_count: Number(row.error_count) || 0,
    status: row.status || 'ok',
    truncation_count: Number(row.truncation_count) || 0,
    session_id: row.session_id ?? null,
    actor_hash: row.actor_hash ?? null,
    code_commit: row.code_commit ?? null,
    git_dirty: typeof row.git_dirty === 'boolean' ? row.git_dirty : null,
    prompt_template_hash: row.prompt_template_hash ?? null,
    rendered_prompt_hash: row.rendered_prompt_hash ?? null
  };
}

export class PgTraceStore {
  constructor({ client, kind = 'postgres', version = '1.0.0', maxSpansPerTrace = MAX_SPANS_PER_TRACE } = {}) {
    if (!client || typeof client.query !== 'function') {
      throw new TraceStoreError('INVALID_CLIENT', 'PgTraceStore 需要提供 query(text, params) 的数据库客户端');
    }
    this.client = client;
    this.kind = kind;
    this.version = version;
    this.maxSpansPerTrace = maxSpansPerTrace;
  }

  async #withConnection(fn) {
    if (typeof this.client.connect === 'function') {
      const conn = await this.client.connect();
      try {
        return await fn(conn);
      } finally {
        if (typeof conn.release === 'function') conn.release();
      }
    }
    return fn(this.client);
  }

  async upsertSpans(batch) {
    validateBatch(batch);
    const grouped = new Map();
    for (const span of batch.spans) {
      if (!grouped.has(span.trace_id)) grouped.set(span.trace_id, []);
      grouped.get(span.trace_id).push(span);
    }
    const stats = { accepted: batch.spans.length, inserted: 0, duplicates: 0, truncated: 0, rejected: 0, tracesAffected: grouped.size };
    await this.#withConnection(async (conn) => {
      await conn.query('BEGIN');
      try {
        for (const [traceId, spans] of grouped) {
          for (const span of spans) {
            const result = await conn.query(PG_SQL.INSERT_SPAN, spanToParams(span));
            const affected = typeof result.rowCount === 'number' ? result.rowCount : Array.isArray(result.rows) ? result.rows.length : 0;
            if (affected > 0) stats.inserted += 1;
            else stats.duplicates += 1;
          }
          const countRes = await conn.query(PG_SQL.COUNT_TRACE_SPANS, [batch.projectId, traceId]);
          const count = Number(countRes.rows?.[0]?.count ?? countRes.rows?.[0]?.total ?? 0);
          let droppedThisTime = 0;
          if (count > this.maxSpansPerTrace) {
            const keysRes = await conn.query(PG_SQL.LIST_TRACE_SPAN_KEYS, [batch.projectId, traceId]);
            const existingKeys = (keysRes.rows || []).map((row) => ({
              span_id: row.span_id,
              parent_span_id: row.parent_span_id ?? null,
              status: row.status,
              started_at: toIso(row.started_at)
            }));
            const { kept, droppedCount } = selectSpansWithinLimit(existingKeys, [], this.maxSpansPerTrace);
            if (droppedCount > 0) {
              const keptIds = new Set(kept.map((span) => span.span_id));
              const dropIds = existingKeys.map((span) => span.span_id).filter((id) => !keptIds.has(id));
              await conn.query(PG_SQL.DELETE_SPANS, [batch.projectId, traceId, dropIds]);
              droppedThisTime = droppedCount;
              stats.truncated += droppedCount;
              stats.inserted -= droppedCount;
            }
          }
          await conn.query(PG_SQL.UPSERT_TRACE_SUMMARY, [batch.projectId, traceId, droppedThisTime]);
        }
        await conn.query('COMMIT');
      } catch (error) {
        try {
          await conn.query('ROLLBACK');
        } catch {
          // 回滚失败时保留原始异常
        }
        throw error;
      }
    });
    return stats;
  }

  async getTrace(projectId, traceId) {
    assertProjectId(projectId);
    const spansRes = await this.client.query(PG_SQL.GET_SPANS, [projectId, traceId]);
    const rows = spansRes.rows || [];
    if (!rows.length) return null;
    const metaRes = await this.client.query(PG_SQL.GET_TRACE_META, [projectId, traceId]);
    const truncationCount = Number(metaRes.rows?.[0]?.truncation_count ?? 0);
    const spans = rows.map(rowToSpan).sort(compareSpans);
    return { summary: summarizeTrace(projectId, traceId, spans, truncationCount), truncation_count: truncationCount, spans };
  }

  async listTraces(projectId, { cursor = null, limit = DEFAULT_TRACE_PAGE_SIZE } = {}) {
    assertProjectId(projectId);
    const pageLimit = normalizePageLimit(limit, DEFAULT_TRACE_PAGE_SIZE);
    const cursorObj = decodeCursor(cursor, ['s', 'i']);
    const res = cursorObj
      ? await this.client.query(PG_SQL.LIST_TRACES_AFTER, [projectId, cursorObj.s, cursorObj.i, pageLimit + 1])
      : await this.client.query(PG_SQL.LIST_TRACES_FIRST, [projectId, pageLimit + 1]);
    const rows = res.rows || [];
    const hasMore = rows.length > pageLimit;
    const items = rows.slice(0, pageLimit).map(rowToTraceSummary);
    const last = items[items.length - 1];
    return {
      items,
      nextCursor: hasMore && last ? encodeCursor({ s: last.started_at || '1970-01-01T00:00:00.000Z', i: last.trace_id }) : null
    };
  }

  async listSpans(projectId, traceId, { cursor = null, limit = DEFAULT_SPAN_PAGE_SIZE } = {}) {
    assertProjectId(projectId);
    const metaRes = await this.client.query(PG_SQL.GET_TRACE_META, [projectId, traceId]);
    if (!metaRes.rows || !metaRes.rows.length) throw new TraceStoreError('TRACE_NOT_FOUND', `未找到追踪 ${traceId}`);
    const pageLimit = normalizePageLimit(limit, DEFAULT_SPAN_PAGE_SIZE);
    const cursorObj = decodeCursor(cursor, ['s', 'i']);
    const res = cursorObj
      ? await this.client.query(PG_SQL.LIST_SPANS_AFTER, [projectId, traceId, cursorObj.s, cursorObj.i, pageLimit + 1])
      : await this.client.query(PG_SQL.LIST_SPANS_FIRST, [projectId, traceId, pageLimit + 1]);
    const rows = res.rows || [];
    const hasMore = rows.length > pageLimit;
    const items = rows.slice(0, pageLimit).map(rowToSpan);
    const last = items[items.length - 1];
    const totalRes = await this.client.query(PG_SQL.COUNT_SPANS, [projectId, traceId]);
    return {
      items,
      nextCursor: hasMore && last ? encodeCursor({ s: last.started_at || '', i: last.span_id }) : null,
      total: Number(totalRes.rows?.[0]?.total ?? items.length),
      truncation_count: Number(metaRes.rows[0].truncation_count ?? 0)
    };
  }
}

export function createPgTraceStore(options) {
  return new PgTraceStore(options);
}
