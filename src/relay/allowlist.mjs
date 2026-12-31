/**
 * 观微（Guanwei）M1 — Relay 入口硬白名单裁切（ADR-003 / ADR-004）。
 *
 * 红线：
 * - 正文键（user_prompt / response / prompt / prompt_text / gen_ai.prompt / completion 等）与
 *   自然人身份键（user.email / user.account_id / user.id）原值在入口立即丢弃，0 字节进入后续链路；
 * - 未知键原值同样丢弃，只保留 unparsed_meta 六字段元信息（key_path / value_type / byte_size /
 *   location / parse_error_code / adapter_version）；
 * - 本模块产出的对象只包含白名单键的元数据值与小整数长度，不含任何原始文本。
 */

export const RELAY_ADAPTER_VERSION = 'guanwei-relay@1.0.0';

/** 与 web/src/core/redaction.mjs 的 UNPARSED_META_FIELDS 保持完全一致（单测守护）。 */
export const RELAY_UNPARSED_META_FIELDS = Object.freeze([
  'key_path',
  'value_type',
  'byte_size',
  'location',
  'parse_error_code',
  'adapter_version'
]);

/** 正文类敏感键：出现即剥离，原值不落地。 */
export const SENSITIVE_CONTENT_KEYS = Object.freeze(
  new Set([
    'user_prompt',
    'response',
    'prompt',
    'prompt_text',
    'completion',
    'gen_ai.prompt',
    'gen_ai.completion',
    'gen_ai.prompt.content',
    'gen_ai.completion.content',
    'system_instructions',
    'source_code',
    'tool_input',
    'tool_output',
    'tool_result',
    'tool_arguments',
    'prompt.messages',
    'completion.text',
    'tool.output',
    'tool.arguments',
    'file.content',
    'subagent.transcript'
  ])
);

/** 自然人身份类敏感键：默认禁止持久化。 */
export const IDENTITY_KEYS = Object.freeze(
  new Set(['user.email', 'user.account_id', 'user.id', 'user.name', 'user.phone', 'user.ip', 'enduser.id', 'enduser.pseudo.id'])
);

/**
 * Span 属性白名单：仅保留运行元数据键（模型、Token 计数、工具名、耗时、状态等），
 * 不含任何提示词、响应、源码、工具入参/出参正文。
 */
export const ALLOWED_SPAN_ATTRIBUTE_KEYS = Object.freeze(
  new Set([
    'session.id',
    'gen_ai.conversation.id',
    'gen_ai.provider.name',
    'gen_ai.system',
    'gen_ai.operation.name',
    'gen_ai.request.model',
    'gen_ai.response.model',
    'gen_ai.response.id',
    'gen_ai.response.finish_reasons',
    'gen_ai.request.max_tokens',
    'gen_ai.request.stream',
    'gen_ai.request.reasoning.level',
    'gen_ai.output.type',
    'gen_ai.response.time_to_first_chunk',
    'gen_ai.tool.name',
    'gen_ai.tool.call.id',
    'gen_ai.tool.type',
    'gen_ai.usage.input_tokens',
    'gen_ai.usage.output_tokens',
    'gen_ai.usage.reasoning.output_tokens',
    'gen_ai.usage.reasoning_tokens',
    'gen_ai.usage.cache_read.input_tokens',
    'gen_ai.usage.cache_write.input_tokens',
    'input_tokens',
    'output_tokens',
    'cache_read_tokens',
    'cache_creation_tokens',
    'reasoning_tokens',
    'duration_ms',
    'interaction.duration_ms',
    'ttft_ms',
    'first_content_ms',
    'success',
    'attempt',
    'stop_reason',
    'speed',
    'effort',
    'model',
    'canonical_model',
    'query_source_safe',
    'llm_request.context',
    'span.type',
    'tool_name',
    'tool_name_safe',
    'tool_use_id',
    'tool_input_size_bytes',
    'tool_result_size_bytes',
    'bash_command_class',
    'bash_argv0',
    'decision',
    'hook_type',
    'hook_name',
    'hook_source',
    'hook_event',
    'num_success',
    'num_cancelled',
    'num_blocking',
    'num_non_blocking_error',
    'user_prompt_length',
    'response_length',
    'interaction.sequence',
    'parent.source',
    'queued_sends',
    'terminal.type',
    'anthropic.provider',
    'anthropic.custom_base_url',
    'cache_outcome',
    'cache_ttl',
    'cost_usd',
    'error_category',
    'error_code',
    'error.type',
    'plugin.name',
    'plugin.scope',
    'plugin.version',
    'plugin_id_hash',
    'skill_path_count',
    'permission_mode',
    'source',
    'anonymous_file_id',
    'file_id_hash'
  ])
);

/** Resource 属性白名单：仅运行环境元信息。 */
export const ALLOWED_RESOURCE_ATTRIBUTE_KEYS = Object.freeze(
  new Set([
    'service.name',
    'service.version',
    'service.namespace',
    'host.arch',
    'os.type',
    'os.version',
    'telemetry.sdk.name',
    'telemetry.sdk.language',
    'telemetry.sdk.version'
  ])
);

function classifyKey(key) {
  if (SENSITIVE_CONTENT_KEYS.has(key)) return 'SENSITIVE_KEY_STRIPPED';
  if (IDENTITY_KEYS.has(key)) return 'IDENTITY_KEY_STRIPPED';
  return 'UNKNOWN_FIELD_DROPPED';
}

function metaEntry(attr, location, parseErrorCode, adapterVersion) {
  return {
    key_path: String(attr.key || ''),
    value_type: String(attr.valueType || 'unknown'),
    byte_size: Number.isFinite(attr.byteSize) ? attr.byteSize : 0,
    location,
    parse_error_code: parseErrorCode,
    adapter_version: adapterVersion
  };
}

/**
 * 裁切一组 KeyValue 能力属性：返回 kept（仅白名单元数据键值）与 entries（unparsed_meta 六字段条目）。
 * 被剥离键只记录元信息，绝不复制其 value。
 */
export function sanitizeAttributes(attributes = [], allowlist = ALLOWED_SPAN_ATTRIBUTE_KEYS, { location = 'span.attributes', adapterVersion = RELAY_ADAPTER_VERSION, maxEntries = 64 } = {}) {
  const kept = {};
  const entries = [];
  let truncated = 0;
  for (const attr of Array.isArray(attributes) ? attributes : []) {
    if (!attr || typeof attr.key !== 'string' || !attr.key) continue;
    const isScalar = attr.valueType === 'string' || attr.valueType === 'bool' || attr.valueType === 'int' || attr.valueType === 'double';
    const isScalarArray = attr.valueType === 'array' && Array.isArray(attr.value) && attr.value.every((item) => typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean');
    if (allowlist.has(attr.key) && attr.value !== undefined && (isScalar || isScalarArray)) {
      kept[attr.key] = attr.value;
      continue;
    }
    if (entries.length >= maxEntries) {
      truncated += 1;
      continue;
    }
    entries.push(metaEntry(attr, location, classifyKey(attr.key), adapterVersion));
  }
  if (truncated > 0) {
    entries.push({
      key_path: '*',
      value_type: 'unknown',
      byte_size: 0,
      location,
      parse_error_code: 'TRUNCATED',
      adapter_version: adapterVersion
    });
  }
  return { kept, entries };
}

/**
 * 裁切单个解码后的 OTLP Span：只保留白名单元数据属性，其余进入 unparsed_meta.entries。
 * 返回值绝不包含原文/身份值；events 仅保留事件名与属性计数（不展开属性）。
 */
export function sanitizeSpan(span, { adapterVersion = RELAY_ADAPTER_VERSION } = {}) {
  const { kept, entries } = sanitizeAttributes(span.attributes || [], ALLOWED_SPAN_ATTRIBUTE_KEYS, {
    location: 'span.attributes',
    adapterVersion
  });
  const eventEntries = [];
  for (const event of span.events || []) {
    if (event && event.attributesCount > 0) {
      eventEntries.push({
        key_path: `events.${event.name || 'unnamed'}.attributes`,
        value_type: 'kvlist',
        byte_size: 0,
        location: 'span.events',
        parse_error_code: 'EVENT_ATTRIBUTES_DROPPED',
        adapter_version: adapterVersion
      });
    }
  }
  const allEntries = [...entries, ...eventEntries];
  return {
    traceId: span.traceId,
    spanId: span.spanId,
    parentSpanId: span.parentSpanId,
    name: typeof span.name === 'string' ? span.name.slice(0, 200) : '',
    kind: span.kind,
    startTimeUnixNano: span.startTimeUnixNano,
    endTimeUnixNano: span.endTimeUnixNano,
    statusCode: span.status?.code ?? 0,
    attributes: kept,
    droppedAttributesCount: span.droppedAttributesCount || 0,
    events: (span.events || []).map((e) => ({ name: e.name || '', attributesCount: e.attributesCount || 0 })),
    linksCount: span.linksCount || 0,
    unparsedMeta: allEntries.length
      ? {
          adapter_version: adapterVersion,
          parse_error_code: 'UNKNOWN_FIELDS_DROPPED',
          entries: allEntries
        }
      : null
  };
}

/** 裁切 Resource 属性：仅保留白名单运行环境元信息。 */
export function sanitizeResource(resource, { adapterVersion = RELAY_ADAPTER_VERSION } = {}) {
  const { kept, entries } = sanitizeAttributes(resource?.attributes || [], ALLOWED_RESOURCE_ATTRIBUTE_KEYS, {
    location: 'resource.attributes',
    adapterVersion
  });
  return { attributes: kept, unparsedMeta: entries.length ? { adapter_version: adapterVersion, parse_error_code: 'UNKNOWN_FIELDS_DROPPED', entries } : null };
}
