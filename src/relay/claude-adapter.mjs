/**
 * 观微（Guanwei）M1 — Claude Code OTLP Span 适配器（部分达标 + Relay 补全）。
 *
 * 实测基线（Claude Code 2.1.352，见 docs/stage0-host-otel-matrix.md）：
 * - 根 Span：claude_code.interaction；子 Span：claude_code.llm_request / claude_code.tool / claude_code.tool.execution / claude_code.tool.blocked_on_user
 * - 原生携带：gen_ai.conversation.id、gen_ai.request.model、gen_ai.response.finish_reasons、
 *   gen_ai.usage.{input_tokens,output_tokens,reasoning.output_tokens,cache_read.input_tokens,cache_write.input_tokens}、
 *   tool_name / gen_ai.tool.name / gen_ai.tool.call.id 等。
 *
 * 本适配器输入必须是已经过 allowlist 裁切的 Span（见 allowlist.mjs），逐字段输出 field_sources：
 * native_otel | relay_enriched | heuristic_inferred | missing。
 */

import crypto from 'node:crypto';

export const ADAPTER_NAME = 'claude-code-otlp';
export const ADAPTER_VERSION = '1.0.0';
export const SCHEMA_VERSION = '1.0';

const KIND_BY_SPAN_NAME = Object.freeze({
  'claude_code.interaction': 'subagent',
  'claude_code.llm_request': 'llm',
  'claude_code.tool': 'tool',
  'claude_code.tool.execution': 'tool',
  'claude_code.tool.blocked_on_user': 'tool'
});

function finiteNumber(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value);
  return null;
}

function nonNegInt(value) {
  const n = finiteNumber(value);
  if (n === null || n < 0) return null;
  return Math.round(n);
}

function firstString(value) {
  if (typeof value === 'string' && value.length) return value;
  if (Array.isArray(value) && value.length && typeof value[0] === 'string' && value[0].length) return value[0];
  return null;
}

function nanosToIso(nanos) {
  if (typeof nanos !== 'bigint') return null;
  if (nanos <= 0n) return null;
  const ms = Number(nanos / 1000000n);
  if (!Number.isFinite(ms) || ms <= 0) return null;
  return new Date(ms).toISOString();
}

function pickKind(sanitizedSpan, attrs, sources) {
  const mapped = KIND_BY_SPAN_NAME[sanitizedSpan.name];
  if (mapped) {
    sources.kind = 'relay_enriched';
    return mapped;
  }
  const operation = typeof attrs['gen_ai.operation.name'] === 'string' ? attrs['gen_ai.operation.name'] : '';
  if (operation === 'chat' || operation === 'generate_content' || attrs['gen_ai.request.model']) {
    sources.kind = 'heuristic_inferred';
    return 'llm';
  }
  if (attrs.tool_name || attrs['gen_ai.tool.name'] || operation === 'execute_tool') {
    sources.kind = 'heuristic_inferred';
    return 'tool';
  }
  sources.kind = 'missing';
  return 'unparsed_meta';
}

function pickTokens(attrs, sources) {
  const tokens = { input: null, output: null, cache_read: null, cache_write: null, reasoning: null };
  sources.tokens = {};
  const fields = [
    ['input', ['gen_ai.usage.input_tokens', 'input_tokens']],
    ['output', ['gen_ai.usage.output_tokens', 'output_tokens']],
    ['cache_read', ['gen_ai.usage.cache_read.input_tokens', 'cache_read_tokens']],
    ['cache_write', ['gen_ai.usage.cache_write.input_tokens', 'cache_creation_tokens']],
    ['reasoning', ['gen_ai.usage.reasoning.output_tokens', 'gen_ai.usage.reasoning_tokens', 'reasoning_tokens']]
  ];
  for (const [name, keys] of fields) {
    let source = 'missing';
    for (const key of keys) {
      const n = nonNegInt(attrs[key]);
      if (n !== null) {
        tokens[name] = n;
        source = 'native_otel';
        break;
      }
    }
    sources.tokens[name] = source;
  }
  return tokens;
}

/**
 * 将单个已裁切 Span 归一化为观微统一事件（不含项目/指纹/actor 富化字段，由 Relay 注入）。
 */
export function normalizeClaudeSpan(sanitizedSpan, { resource = { attributes: {} }, adapterVersion = ADAPTER_VERSION } = {}) {
  const attrs = sanitizedSpan.attributes || {};
  const sources = {};
  const resourceAttrs = resource.attributes || {};

  const spanName = sanitizedSpan.name || '';
  const kind = pickKind(sanitizedSpan, attrs, sources);
  const tokens = pickTokens(attrs, sources);

  const conversationId = firstString(attrs['gen_ai.conversation.id']) || firstString(attrs['session.id']);
  const sessionId = firstString(attrs['gen_ai.conversation.id']) || firstString(attrs['session.id']);
  sources.session_id = sessionId ? (attrs['gen_ai.conversation.id'] ? 'native_otel' : 'relay_enriched') : 'missing';

  const model = firstString(attrs['gen_ai.request.model']) || firstString(attrs['gen_ai.response.model']) || firstString(attrs.model);
  sources.model = model ? 'native_otel' : 'missing';

  const finishReason = firstString(attrs['gen_ai.response.finish_reasons']) || firstString(attrs.stop_reason);
  sources.finish_reason = finishReason
    ? attrs['gen_ai.response.finish_reasons']
      ? 'native_otel'
      : 'relay_enriched'
    : 'missing';

  const toolName = firstString(attrs['gen_ai.tool.name']) || firstString(attrs.tool_name) || firstString(attrs.tool_name_safe);
  sources.tool_name = toolName ? 'native_otel' : 'missing';

  let status;
  if (sanitizedSpan.statusCode === 2) {
    status = 'error';
    sources.status = 'native_otel';
  } else if (sanitizedSpan.statusCode === 1) {
    status = 'ok';
    sources.status = 'native_otel';
  } else if (attrs.success === false) {
    status = 'error';
    sources.status = 'relay_enriched';
  } else {
    status = 'ok';
    sources.status = 'relay_enriched';
  }

  const errorCategory =
    status === 'error'
      ? firstString(attrs.error_category) || firstString(attrs.error_code) || firstString(attrs['error.type']) || 'UNKNOWN_ERROR'
      : null;
  sources.error_category = status === 'error' ? (attrs.error_category || attrs.error_code || attrs['error.type'] ? 'native_otel' : 'relay_enriched') : 'missing';

  const startedAt = nanosToIso(sanitizedSpan.startTimeUnixNano);
  const elapsedNanos = sanitizedSpan.endTimeUnixNano - sanitizedSpan.startTimeUnixNano;
  let durationMs = elapsedNanos > 0n ? Math.round(Number(elapsedNanos) / 10000) / 100 : 0;
  let durationSource = 'native_otel';
  if (!(elapsedNanos > 0n)) {
    const fallback = finiteNumber(attrs.duration_ms) ?? finiteNumber(attrs['interaction.duration_ms']);
    durationMs = fallback !== null && fallback >= 0 ? fallback : 0;
    durationSource = fallback !== null ? 'relay_enriched' : 'missing';
  }
  sources.duration_ms = durationSource;
  sources.started_at = startedAt ? 'native_otel' : 'missing';
  sources.parent_span_id = sanitizedSpan.parentSpanId ? 'native_otel' : 'missing';

  const payloadBytes =
    nonNegInt(attrs.tool_result_size_bytes) ?? nonNegInt(attrs.tool_input_size_bytes) ?? nonNegInt(attrs.payload_bytes);
  sources.payload_bytes = payloadBytes !== null ? 'native_otel' : 'missing';

  const sanitizedMeta = sanitizedSpan.unparsedMeta;
  return {
    schema_version: SCHEMA_VERSION,
    source_type: 'otlp',
    adapter_name: ADAPTER_NAME,
    adapter_version: adapterVersion,
    trace_id: sanitizedSpan.traceId,
    span_id: sanitizedSpan.spanId,
    parent_span_id: sanitizedSpan.parentSpanId || null,
    correlation_confidence: sanitizedSpan.parentSpanId ? 'exact' : 'exact',
    name: spanName,
    kind,
    status,
    started_at: startedAt,
    duration_ms: durationMs,
    model,
    tool_name: toolName,
    finish_reason: finishReason,
    session_id: sessionId,
    conversation_id: conversationId,
    tokens,
    payload_bytes: payloadBytes,
    error_category: errorCategory,
    cost_estimate: null,
    field_sources: sources,
    unparsed_meta: sanitizedMeta,
    attributes: attrs,
    resource: { attributes: resourceAttrs },
    events: sanitizedSpan.events || []
  };
}

/** 面向联合测试/调试的辅助：批量归一化（输入为 sanitizeSpan 之后的 span 列表）。 */
export function normalizeClaudeSpans(sanitizedSpans, { resource = { attributes: {} } } = {}) {
  return sanitizedSpans.map((span) => normalizeClaudeSpan(span, { resource }));
}

/** 幂等键：同一项目内 (trace_id, span_id) 唯一。 */
export function buildIdempotencyKey({ projectId, traceId, spanId }) {
  return crypto.createHash('sha256').update(`${projectId}|${traceId}|${spanId}`).digest('hex').slice(0, 32);
}

/** 注入项目、采集器、设备 actor_hash 与版本指纹，产出可落库事件。 */
export function applyEnrichment(event, { projectId, collectorId, actorHash, fingerprints = {}, ingestedAt = new Date().toISOString() }) {
  return {
    ...event,
    project_id: projectId,
    collector_id: collectorId || 'local',
    actor_hash: actorHash || null,
    ingested_at: ingestedAt,
    idempotency_key: buildIdempotencyKey({ projectId, traceId: event.trace_id, spanId: event.span_id }),
    fingerprints: {
      prompt_version: fingerprints.prompt_version ?? null,
      prompt_template_hash: fingerprints.prompt_template_hash ?? null,
      rendered_prompt_hash: fingerprints.rendered_prompt_hash ?? null,
      agent_config_hash: fingerprints.agent_config_hash ?? null,
      tool_schema_hash: fingerprints.tool_schema_hash ?? null,
      code_commit: fingerprints.code_commit ?? null,
      git_dirty: typeof fingerprints.git_dirty === 'boolean' ? fingerprints.git_dirty : null
    }
  };
}
