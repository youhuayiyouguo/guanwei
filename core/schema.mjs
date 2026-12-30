/**
 * 观微（Guanwei）核心事件契约与白名单归一化。
 * 纯函数、零依赖：Node 18+ 与浏览器共用，不访问 DOM / 网络 / 时钟。
 *
 * 安全红线（ADR-001 / ADR-003）：
 * - 只输出白名单字段，输入中的未知字段绝不原样透传；
 * - 所有非法输入返回结构化错误，不抛出未捕获错误。
 */

export const SCHEMA_VERSION = '1.0';

export const KIND_ENUM = Object.freeze(['llm', 'tool', 'subagent', 'skill_load', 'error', 'unparsed_meta']);
export const STATUS_ENUM = Object.freeze(['ok', 'warn', 'error']);
export const SOURCE_TYPE_ENUM = Object.freeze(['host', 'otlp', 'collector']);
const VALUE_TYPE_ENUM = Object.freeze(['string', 'number', 'boolean', 'object', 'array', 'null', 'unknown']);

export const TOKEN_FIELDS = Object.freeze(['in', 'out', 'cache_read', 'cache_write', 'reasoning']);

export const EVENT_FIELDS = Object.freeze([
  'schema_version',
  'trace_id',
  'span_id',
  'parent_span_id',
  'source_type',
  'adapter_name',
  'adapter_version',
  'started_at',
  'duration_ms',
  'status',
  'kind',
  'tool_name',
  'model',
  'tokens',
  'payload_bytes',
  'error_category',
  'parse_error_code',
  'unparsed_meta',
  'cost_estimate'
]);

export const UNPARSED_META_FIELDS = Object.freeze([
  'key_path',
  'value_type',
  'byte_size',
  'location',
  'parse_error_code',
  'adapter_version'
]);

const TRACE_ID_RE = /^[0-9a-f]{32}$/i;
const SPAN_ID_RE = /^[0-9a-f]{16}$/i;
const ISO_TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
const MAX_TEXT_LEN = 200;

function fail(code, field, message) {
  return { ok: false, error: { code, field, message } };
}

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function cleanText(value, fallback = null, maxLen = MAX_TEXT_LEN) {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  if (!trimmed) return fallback;
  return trimmed.length > maxLen ? trimmed.slice(0, maxLen) : trimmed;
}

function normalizeNonNegativeInt(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  return Math.floor(value);
}

function normalizeTokens(raw) {
  const base = isPlainObject(raw) ? raw : {};
  const tokens = {};
  for (const field of TOKEN_FIELDS) {
    const parsed = normalizeNonNegativeInt(base[field]);
    tokens[field] = parsed === null ? 0 : parsed;
  }
  return tokens;
}

function normalizeValueType(rawType, value) {
  if (typeof rawType === 'string' && VALUE_TYPE_ENUM.includes(rawType)) return rawType;
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'string') return 'string';
  if (typeof value === 'number') return 'number';
  if (typeof value === 'boolean') return 'boolean';
  if (typeof value === 'object') return 'object';
  return 'unknown';
}

/**
 * 归一化 unparsed_meta：只允许六类元信息字段，绝不接受任何原值字段。
 * 兼容 { entries: [...] } 与 { unknown_fields: [...] } 两种输入形状。
 */
export function normalizeUnparsedMeta(raw, fallbackAdapterVersion = '1.0.0') {
  if (!isPlainObject(raw)) return [];
  const list = Array.isArray(raw.entries)
    ? raw.entries
    : Array.isArray(raw.unknown_fields)
      ? raw.unknown_fields
      : [];
  const out = [];
  for (const item of list) {
    if (!isPlainObject(item)) continue;
    const keyPath = cleanText(item.key_path, null, 240);
    if (!keyPath) continue;
    const byteSize = normalizeNonNegativeInt(item.byte_size);
    out.push({
      key_path: keyPath,
      value_type: normalizeValueType(item.value_type, null),
      byte_size: byteSize === null ? 0 : byteSize,
      location: cleanText(item.location, `root.${keyPath}`, 240),
      parse_error_code: cleanText(item.parse_error_code, 'UNKNOWN_FIELD_DROPPED', 64),
      adapter_version: cleanText(item.adapter_version, fallbackAdapterVersion, 64)
    });
  }
  return out;
}

function normalizeCostEstimate(raw) {
  if (!isPlainObject(raw)) return null;
  const amount = raw.amount;
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0) return null;
  const currency = raw.currency === 'USD' ? 'USD' : raw.currency === 'CNY' ? 'CNY' : null;
  if (!currency) return null;
  return {
    amount,
    currency,
    pricing_version: cleanText(raw.pricing_version, 'unknown', 64),
    source: cleanText(raw.source, 'unknown', 64)
  };
}

/**
 * 将任意宿主原始事件归一化为白名单结构化事件。
 * @param {unknown} input
 * @param {{ source?: { type?: string, name?: string, version?: string } }} [options]
 * @returns {{ ok: true, value: object } | { ok: false, error: { code: string, field: string, message: string } }}
 */
export function parseEvent(input, options = {}) {
  if (!isPlainObject(input)) {
    return fail('INVALID_INPUT', 'input', '事件必须是非空对象');
  }

  const traceId = input.trace_id;
  if (typeof traceId !== 'string' || !TRACE_ID_RE.test(traceId)) {
    return fail('INVALID_ID', 'trace_id', 'trace_id 必须是 32 位十六进制字符串');
  }

  const spanId = input.span_id;
  if (typeof spanId !== 'string' || !SPAN_ID_RE.test(spanId)) {
    return fail('INVALID_ID', 'span_id', 'span_id 必须是 16 位十六进制字符串');
  }

  const rawParent = input.parent_span_id;
  let parentSpanId = null;
  if (rawParent !== undefined && rawParent !== null && rawParent !== '') {
    if (typeof rawParent !== 'string' || !SPAN_ID_RE.test(rawParent)) {
      return fail('INVALID_ID', 'parent_span_id', 'parent_span_id 必须是 16 位十六进制字符串或 null');
    }
    parentSpanId = rawParent;
  }

  const startedAt = input.started_at;
  if (typeof startedAt !== 'string' || !ISO_TIME_RE.test(startedAt) || !Number.isFinite(Date.parse(startedAt))) {
    return fail('INVALID_TIME', 'started_at', 'started_at 必须是合法的 ISO-8601 时间字符串');
  }

  const durationMs = input.duration_ms;
  if (typeof durationMs !== 'number' || !Number.isFinite(durationMs)) {
    return fail('INVALID_DURATION', 'duration_ms', 'duration_ms 必须是有限数值');
  }
  if (durationMs < 0) {
    return fail('INVALID_DURATION', 'duration_ms', 'duration_ms 不得为负数');
  }

  let payloadBytes = null;
  if (input.payload_bytes !== undefined && input.payload_bytes !== null) {
    const parsedBytes = normalizeNonNegativeInt(input.payload_bytes);
    if (parsedBytes === null) {
      return fail('INVALID_PAYLOAD_BYTES', 'payload_bytes', 'payload_bytes 必须是非负整数或 null');
    }
    payloadBytes = parsedBytes;
  }

  const source = isPlainObject(options.source) ? options.source : {};
  const adapterName =
    cleanText(source.name, null, 64) || cleanText(input.adapter_name, 'unknown-adapter', 64);
  const adapterVersion =
    cleanText(source.version, null, 64) || cleanText(input.adapter_version, '1.0.0', 64);
  const sourceType = SOURCE_TYPE_ENUM.includes(source.type)
    ? source.type
    : SOURCE_TYPE_ENUM.includes(input.source_type)
      ? input.source_type
      : 'host';

  let parseErrorCode = cleanText(input.parse_error_code, null, 64);
  let kind = input.kind;
  if (!KIND_ENUM.includes(kind)) {
    kind = 'error';
    if (!parseErrorCode) parseErrorCode = 'INVALID_KIND';
  }
  let status = input.status;
  if (!STATUS_ENUM.includes(status)) {
    status = 'error';
    if (!parseErrorCode) parseErrorCode = 'INVALID_STATUS';
  }

  const knownKeys = new Set(EVENT_FIELDS);
  const unknownKeyCount = Object.keys(input).filter((key) => !knownKeys.has(key)).length;
  if (unknownKeyCount > 0 && !parseErrorCode) parseErrorCode = 'UNKNOWN_FIELDS_DROPPED';

  const value = {
    schema_version: SCHEMA_VERSION,
    trace_id: traceId.toLowerCase(),
    span_id: spanId.toLowerCase(),
    parent_span_id: parentSpanId === null ? null : parentSpanId.toLowerCase(),
    source_type: sourceType,
    adapter_name: adapterName,
    adapter_version: adapterVersion,
    started_at: startedAt,
    duration_ms: durationMs,
    status,
    kind,
    tool_name: cleanText(input.tool_name, null, 120),
    model: cleanText(input.model, null, 120),
    tokens: normalizeTokens(input.tokens),
    payload_bytes: payloadBytes,
    error_category: cleanText(input.error_category, null, 64),
    parse_error_code: parseErrorCode,
    unparsed_meta: normalizeUnparsedMeta(input.unparsed_meta, adapterVersion),
    cost_estimate: normalizeCostEstimate(input.cost_estimate)
  };

  return { ok: true, value };
}
