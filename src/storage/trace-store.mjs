/**
 * 观微（Guanwei）M1 — `TraceStore` 抽象契约、批量限制与截断策略（ADR-005）。
 *
 * 业务层只经 `TraceStore` 读写持久化观测数据；M1 提供 MemoryTraceStore（本地零配置）
 * 与 PgTraceStore（PostgreSQL 16+，100% 参数化 SQL），两者共用本文件定义的限制与游标契约。
 */

export const MAX_BATCH_SPANS = 1000;
export const MAX_BATCH_BYTES = 5 * 1024 * 1024;
export const MAX_SPANS_PER_TRACE = 10000;
export const DEFAULT_TRACE_PAGE_SIZE = 50;
export const DEFAULT_SPAN_PAGE_SIZE = 200;
export const MAX_PAGE_SIZE = 500;

export class TraceStoreError extends Error {
  constructor(code, message, details = undefined) {
    super(message);
    this.name = 'TraceStoreError';
    this.code = code;
    this.details = details;
  }
}

const TRACE_ID_RE = /^[0-9a-f]{32}$/;
const SPAN_ID_RE = /^[0-9a-f]{16}$/;
const PROJECT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export function assertProjectId(projectId) {
  if (typeof projectId !== 'string' || !PROJECT_ID_RE.test(projectId)) {
    throw new TraceStoreError('INVALID_PROJECT_ID', 'projectId 格式非法');
  }
  return projectId;
}

function assertSpan(span, index) {
  if (!span || typeof span !== 'object') throw new TraceStoreError('INVALID_BATCH', `第 ${index + 1} 条 Span 不是对象`);
  if (typeof span.trace_id !== 'string' || !TRACE_ID_RE.test(span.trace_id)) {
    throw new TraceStoreError('INVALID_BATCH', `第 ${index + 1} 条 Span 的 trace_id 非法`);
  }
  if (typeof span.span_id !== 'string' || !SPAN_ID_RE.test(span.span_id)) {
    throw new TraceStoreError('INVALID_BATCH', `第 ${index + 1} 条 Span 的 span_id 非法`);
  }
  if (span.parent_span_id !== null && span.parent_span_id !== undefined && (typeof span.parent_span_id !== 'string' || !SPAN_ID_RE.test(span.parent_span_id))) {
    throw new TraceStoreError('INVALID_BATCH', `第 ${index + 1} 条 Span 的 parent_span_id 非法`);
  }
  if (typeof span.name !== 'string') throw new TraceStoreError('INVALID_BATCH', `第 ${index + 1} 条 Span 缺少 name`);
  if (typeof span.kind !== 'string') throw new TraceStoreError('INVALID_BATCH', `第 ${index + 1} 条 Span 缺少 kind`);
}

/**
 * 校验一批写入请求：数量上限 1000 Span、序列化体积上限 5 MiB（ADR-005）。
 */
export function validateBatch(batch) {
  if (!batch || typeof batch !== 'object') throw new TraceStoreError('INVALID_BATCH', '批次必须为对象');
  assertProjectId(batch.projectId);
  if (!Array.isArray(batch.spans)) throw new TraceStoreError('INVALID_BATCH', 'spans 必须为数组');
  if (batch.spans.length > MAX_BATCH_SPANS) {
    throw new TraceStoreError('BATCH_TOO_LARGE', `单批 Span 数 ${batch.spans.length} 超过上限 ${MAX_BATCH_SPANS}`);
  }
  const serialized = JSON.stringify(batch.spans);
  const bytes = Buffer.byteLength(serialized, 'utf8');
  if (bytes > MAX_BATCH_BYTES) {
    throw new TraceStoreError('BATCH_TOO_LARGE', `单批负载 ${bytes} 字节超过上限 ${MAX_BATCH_BYTES}`);
  }
  batch.spans.forEach(assertSpan);
  return { bytes, count: batch.spans.length };
}

export function compareSpans(a, b) {
  const ta = String(a.started_at || '');
  const tb = String(b.started_at || '');
  if (ta !== tb) return ta < tb ? -1 : 1;
  const ia = String(a.span_id || '');
  const ib = String(b.span_id || '');
  return ia < ib ? -1 : ia > ib ? 1 : 0;
}

export function compareTraces(a, b) {
  // started_at 降序，trace_id 降序（稳定可分页）
  const ta = String(a.started_at || '');
  const tb = String(b.started_at || '');
  if (ta !== tb) return ta > tb ? -1 : 1;
  const ia = String(a.trace_id || '');
  const ib = String(b.trace_id || '');
  return ia > ib ? -1 : ia < ib ? 1 : 0;
}

/**
 * 单 Trace 超过 10,000 Span 时的确定性截断策略（ADR-005）：
 * 1. 必留：根 Span（无 parent）与错误 Span，及其祖先闭包；
 * 2. 其余槽位按 (started_at, span_id) 排序后，交替保留最早与最晚的「前后窗」Span；
 * 3. 返回 kept（按时间升序）与 droppedCount；同一 span_id 去重（existing 优先，保证幂等）。
 */
export function selectSpansWithinLimit(existingSpans = [], incomingSpans = [], limit = MAX_SPANS_PER_TRACE) {
  const byId = new Map();
  for (const span of existingSpans) byId.set(span.span_id, span);
  for (const span of incomingSpans) {
    if (!byId.has(span.span_id)) byId.set(span.span_id, span);
  }
  const all = Array.from(byId.values()).sort(compareSpans);
  if (all.length <= limit) {
    return { kept: all, droppedCount: 0, total: all.length };
  }
  const index = new Map(all.map((span) => [span.span_id, span]));
  const mandatory = new Set();

  const markAncestors = (span) => {
    let cursor = span;
    let guard = 0;
    while (cursor && guard < all.length + 1) {
      if (mandatory.has(cursor.span_id)) break;
      mandatory.add(cursor.span_id);
      const parentId = cursor.parent_span_id;
      cursor = parentId ? index.get(parentId) : null;
      guard += 1;
    }
  };

  for (const span of all) {
    const isRoot = !span.parent_span_id;
    const isError = span.status === 'error';
    if ((isRoot || isError) && !mandatory.has(span.span_id)) markAncestors(span);
  }
  if (mandatory.size >= limit) {
    const keptByPriority = all.filter((span) => mandatory.has(span.span_id)).slice(0, limit);
    return { kept: keptByPriority.sort(compareSpans), droppedCount: all.length - keptByPriority.length, total: all.length };
  }

  const optional = all.filter((span) => !mandatory.has(span.span_id));
  const remaining = limit - mandatory.size;
  const headCount = Math.ceil(remaining / 2);
  const tailCount = remaining - headCount;
  const picked = new Set(mandatory);
  for (let i = 0; i < headCount && i < optional.length; i += 1) picked.add(optional[i].span_id);
  for (let i = 0; i < tailCount; i += 1) {
    const candidate = optional[optional.length - 1 - i];
    if (candidate && !picked.has(candidate.span_id)) picked.add(candidate.span_id);
  }
  const kept = all.filter((span) => picked.has(span.span_id)).slice(0, limit);
  return { kept, droppedCount: all.length - kept.length, total: all.length };
}

/**
 * 生成 Trace 级摘要（列表页与详情页头部共用）。
 */
export function summarizeTrace(projectId, traceId, spans, truncationCount = 0) {
  const sorted = [...spans].sort(compareSpans);
  let startedAt = null;
  let errorCount = 0;
  let root = null;
  let sessionId = null;
  let actorHash = null;
  let codeCommit = null;
  let gitDirty = null;
  let promptTemplateHash = null;
  let renderedPromptHash = null;
  for (const span of sorted) {
    if (span.started_at && (!startedAt || span.started_at < startedAt)) startedAt = span.started_at;
    if (span.status === 'error') errorCount += 1;
    if (!root && !span.parent_span_id) root = span;
    if (!sessionId && span.session_id) sessionId = span.session_id;
    if (!actorHash && span.actor_hash) actorHash = span.actor_hash;
    const fp = span.fingerprints || {};
    if (!codeCommit && fp.code_commit) codeCommit = fp.code_commit;
    if (gitDirty === null && typeof fp.git_dirty === 'boolean') gitDirty = fp.git_dirty;
    if (!promptTemplateHash && fp.prompt_template_hash) promptTemplateHash = fp.prompt_template_hash;
    if (!renderedPromptHash && fp.rendered_prompt_hash) renderedPromptHash = fp.rendered_prompt_hash;
  }
  return {
    project_id: projectId,
    trace_id: traceId,
    root_name: root ? root.name : null,
    started_at: startedAt,
    span_count: spans.length,
    error_count: errorCount,
    status: errorCount > 0 ? 'error' : 'ok',
    truncation_count: truncationCount,
    session_id: sessionId,
    actor_hash: actorHash,
    code_commit: codeCommit,
    git_dirty: gitDirty,
    prompt_template_hash: promptTemplateHash,
    rendered_prompt_hash: renderedPromptHash
  };
}

export function encodeCursor(payload) {
  return Buffer.from(JSON.stringify({ v: 1, ...payload }), 'utf8').toString('base64url');
}

export function decodeCursor(cursor, requiredKeys = []) {
  if (cursor === undefined || cursor === null || cursor === '') return null;
  if (typeof cursor !== 'string' || cursor.length > 512) throw new TraceStoreError('INVALID_CURSOR', '游标格式非法');
  let parsed;
  try {
    parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    throw new TraceStoreError('INVALID_CURSOR', '游标无法解码');
  }
  if (!parsed || typeof parsed !== 'object' || parsed.v !== 1) throw new TraceStoreError('INVALID_CURSOR', '游标版本不受支持');
  for (const key of requiredKeys) {
    if (typeof parsed[key] !== 'string' || !parsed[key]) throw new TraceStoreError('INVALID_CURSOR', `游标缺少字段 ${key}`);
  }
  return parsed;
}

export function normalizePageLimit(limit, fallback, max = MAX_PAGE_SIZE) {
  if (limit === undefined || limit === null) return fallback;
  const n = Number(limit);
  if (!Number.isInteger(n) || n < 1) throw new TraceStoreError('INVALID_ARGUMENT', '分页 limit 必须为正整数');
  return Math.min(n, max);
}

/**
 * 校验实现满足 TraceStore 契约。返回 { ok, errors }。
 */
export function assertTraceStore(store) {
  const errors = [];
  if (!store || typeof store !== 'object') return { ok: false, errors: ['store 不是对象'] };
  if (typeof store.kind !== 'string' || !store.kind) errors.push('缺少 kind');
  if (typeof store.version !== 'string' || !store.version) errors.push('缺少 version');
  for (const method of ['upsertSpans', 'getTrace', 'listTraces', 'listSpans']) {
    if (typeof store[method] !== 'function') errors.push(`缺少方法 ${method}`);
  }
  return { ok: errors.length === 0, errors };
}
