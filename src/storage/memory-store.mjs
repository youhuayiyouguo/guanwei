/**
 * 观微（Guanwei）M1 — 内存态 TraceStore（本地零配置与单测用）。
 * 语义与 PgTraceStore 对齐：幂等去重、单 Trace 截断计数、游标分页、只返回深拷贝。
 */

import {
  DEFAULT_SPAN_PAGE_SIZE,
  DEFAULT_TRACE_PAGE_SIZE,
  MAX_SPANS_PER_TRACE,
  TraceStoreError,
  assertProjectId,
  compareSpans,
  compareTraces,
  decodeCursor,
  encodeCursor,
  normalizePageLimit,
  selectSpansWithinLimit,
  summarizeTrace,
  validateBatch
} from './trace-store.mjs';

function clone(value) {
  return structuredClone(value);
}

export class MemoryTraceStore {
  constructor({ kind = 'memory', version = '1.0.0', maxSpansPerTrace = MAX_SPANS_PER_TRACE } = {}) {
    this.kind = kind;
    this.version = version;
    this.maxSpansPerTrace = maxSpansPerTrace;
    this.data = new Map();
  }

  #bucket(projectId, create = false) {
    assertProjectId(projectId);
    let bucket = this.data.get(projectId);
    if (!bucket && create) {
      bucket = new Map();
      this.data.set(projectId, bucket);
    }
    return bucket || null;
  }

  async upsertSpans(batch) {
    validateBatch(batch);
    const bucket = this.#bucket(batch.projectId, true);
    const grouped = new Map();
    for (const span of batch.spans) {
      if (!grouped.has(span.trace_id)) grouped.set(span.trace_id, []);
      grouped.get(span.trace_id).push(clone(span));
    }
    let inserted = 0;
    let duplicates = 0;
    let truncated = 0;
    for (const [traceId, incoming] of grouped) {
      const record = bucket.get(traceId) || { spans: new Map(), truncationCount: 0 };
      const existingUnique = [];
      const freshIncoming = [];
      const seen = new Set(record.spans.keys());
      for (const span of incoming) {
        if (seen.has(span.span_id)) {
          duplicates += 1;
          continue;
        }
        seen.add(span.span_id);
        freshIncoming.push(span);
      }
      for (const span of record.spans.values()) existingUnique.push(span);
      const { kept, droppedCount } = selectSpansWithinLimit(existingUnique, freshIncoming, this.maxSpansPerTrace);
      record.spans = new Map(kept.map((span) => [span.span_id, span]));
      record.truncationCount += droppedCount;
      bucket.set(traceId, record);
      truncated += droppedCount;
      inserted += freshIncoming.length - droppedCount;
    }
    return {
      accepted: batch.spans.length,
      inserted,
      duplicates,
      truncated,
      rejected: 0,
      tracesAffected: grouped.size
    };
  }

  async getTrace(projectId, traceId) {
    const bucket = this.#bucket(projectId);
    const record = bucket ? bucket.get(traceId) : null;
    if (!record) return null;
    const spans = Array.from(record.spans.values()).sort(compareSpans);
    return {
      summary: summarizeTrace(projectId, traceId, spans, record.truncationCount),
      truncation_count: record.truncationCount,
      spans: clone(spans)
    };
  }

  async listTraces(projectId, { cursor = null, limit = DEFAULT_TRACE_PAGE_SIZE } = {}) {
    const bucket = this.#bucket(projectId);
    const pageLimit = normalizePageLimit(limit, DEFAULT_TRACE_PAGE_SIZE);
    const cursorObj = decodeCursor(cursor, ['s', 'i']);
    const summaries = [];
    if (bucket) {
      for (const [traceId, record] of bucket) {
        const spans = Array.from(record.spans.values());
        summaries.push(summarizeTrace(projectId, traceId, spans, record.truncationCount));
      }
    }
    summaries.sort(compareTraces);
    const filtered = cursorObj
      ? summaries.filter((item) => compareTraces(item, { started_at: cursorObj.s, trace_id: cursorObj.i }) > 0)
      : summaries;
    const items = filtered.slice(0, pageLimit);
    const hasMore = filtered.length > pageLimit;
    const last = items[items.length - 1];
    return {
      items: clone(items),
      nextCursor: hasMore && last ? encodeCursor({ s: last.started_at || '', i: last.trace_id }) : null
    };
  }

  async listSpans(projectId, traceId, { cursor = null, limit = DEFAULT_SPAN_PAGE_SIZE } = {}) {
    const bucket = this.#bucket(projectId);
    const record = bucket ? bucket.get(traceId) : null;
    if (!record) throw new TraceStoreError('TRACE_NOT_FOUND', `未找到追踪 ${traceId}`);
    const pageLimit = normalizePageLimit(limit, DEFAULT_SPAN_PAGE_SIZE);
    const cursorObj = decodeCursor(cursor, ['s', 'i']);
    const sorted = Array.from(record.spans.values()).sort(compareSpans);
    const filtered = cursorObj ? sorted.filter((span) => compareSpans(span, { started_at: cursorObj.s, span_id: cursorObj.i }) > 0) : sorted;
    const items = filtered.slice(0, pageLimit);
    const hasMore = filtered.length > pageLimit;
    const last = items[items.length - 1];
    return {
      items: clone(items),
      nextCursor: hasMore && last ? encodeCursor({ s: last.started_at || '', i: last.span_id }) : null,
      total: sorted.length,
      truncation_count: record.truncationCount
    };
  }
}

export function createMemoryTraceStore(options = {}) {
  return new MemoryTraceStore(options);
}
