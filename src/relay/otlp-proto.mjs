/**
 * 观微（Guanwei）M1 — 零依赖 OTLP/HTTP Protobuf 最小编解码器。
 *
 * 仅覆盖 M1 所需的 OTLP 子集（opentelemetry-proto 字段编号稳定）：
 * - ExportTraceServiceRequest / ResourceSpans / ScopeSpans / Span / KeyValue / AnyValue / Status
 * - ExportLogsServiceRequest / ResourceLogs / ScopeLogs / LogRecord（仅采样计数与键名/类型元信息，不读取正文值）
 * - ExportMetricsServiceRequest / ResourceMetrics（仅计数）
 * - 对应的 Export*ServiceResponse（PartialSuccess）
 *
 * 安全约定：
 * - 未知字段类型（array / kvlist / bytes）只记录类型与字节大小，绝不展开其内容；
 * - 解码结果中 `byteSize` 为原始 AnyValue 子消息字节长度，用于 unparsed_meta 元信息；
 * - 本模块不依赖任何第三方包，Node 18+ 与浏览器均可运行。
 */

export const SPAN_KIND = Object.freeze({
  UNSPECIFIED: 0,
  INTERNAL: 1,
  SERVER: 2,
  CLIENT: 3,
  PRODUCER: 4,
  CONSUMER: 5
});

export const STATUS_CODE = Object.freeze({ UNSET: 0, OK: 1, ERROR: 2 });

const textDecoder = new TextDecoder('utf-8', { fatal: false });

class ProtoError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ProtoError';
    this.code = 'INVALID_PROTOBUF';
  }
}

class Reader {
  constructor(buffer) {
    this.buf = buffer;
    this.pos = 0;
  }

  get remaining() {
    return this.buf.length - this.pos;
  }

  readVarint() {
    let result = 0n;
    let shift = 0n;
    for (let i = 0; i < 10; i += 1) {
      if (this.pos >= this.buf.length) throw new ProtoError('varint truncated');
      const byte = this.buf[this.pos];
      this.pos += 1;
      result |= BigInt(byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) return result;
      shift += 7n;
    }
    throw new ProtoError('varint too long');
  }

  readFixed64() {
    if (this.pos + 8 > this.buf.length) throw new ProtoError('fixed64 truncated');
    const value = this.buf.readBigUInt64LE(this.pos);
    this.pos += 8;
    return value;
  }

  readFixed32() {
    if (this.pos + 4 > this.buf.length) throw new ProtoError('fixed32 truncated');
    const value = this.buf.readUInt32LE(this.pos);
    this.pos += 4;
    return value;
  }

  readBytes() {
    const lenBig = this.readVarint();
    if (lenBig > BigInt(this.remaining)) throw new ProtoError('length-delimited field exceeds buffer');
    const len = Number(lenBig);
    const out = this.buf.subarray(this.pos, this.pos + len);
    this.pos += len;
    return out;
  }

  skip(wireType) {
    if (wireType === 0) this.readVarint();
    else if (wireType === 1) this.readFixed64();
    else if (wireType === 2) this.readBytes();
    else if (wireType === 5) this.readFixed32();
    else throw new ProtoError(`unsupported wire type ${wireType}`);
  }
}

/**
 * 解码一层 protobuf 字段流，返回 { field, wireType, varint?, fixed64?, fixed32?, bytes? } 数组。
 */
export function decodeFields(buffer) {
  if (!(buffer instanceof Uint8Array)) throw new ProtoError('buffer must be Uint8Array');
  const reader = new Reader(buffer);
  const fields = [];
  while (reader.remaining > 0) {
    const tag = Number(reader.readVarint());
    const field = tag >>> 3;
    const wireType = tag & 0x7;
    if (field <= 0) throw new ProtoError('invalid field number 0');
    const entry = { field, wireType };
    if (wireType === 0) entry.varint = reader.readVarint();
    else if (wireType === 1) entry.fixed64 = reader.readFixed64();
    else if (wireType === 2) entry.bytes = reader.readBytes();
    else if (wireType === 5) entry.fixed32 = reader.readFixed32();
    else {
      reader.skip(wireType);
      continue;
    }
    fields.push(entry);
  }
  return fields;
}

function toNumber(big) {
  if (big > BigInt(Number.MAX_SAFE_INTEGER)) return Number.MAX_SAFE_INTEGER;
  if (big < BigInt(Number.MIN_SAFE_INTEGER)) return Number.MIN_SAFE_INTEGER;
  return Number(big);
}

function toSignedInt64(value) {
  // int64 / sint64 以补码 varint 表达
  if (value >= 1n << 63n) return toNumber(value - (1n << 64n));
  return toNumber(value);
}

function bytesToHex(bytes) {
  if (!bytes || bytes.length === 0) return '';
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) out += bytes[i].toString(16).padStart(2, '0');
  return out;
}

function decodeUtf8(bytes) {
  return bytes && bytes.length ? textDecoder.decode(bytes) : '';
}

/** 解码 AnyValue：仅基础标量才读取值；array / kvlist / bytes 只记类型和字节长度，不展开内容。 */
export function decodeAnyValue(bytes) {
  const info = { type: 'unsupported', byteSize: bytes ? bytes.length : 0, value: undefined };
  if (!bytes || bytes.length === 0) {
    info.type = 'empty';
    return info;
  }
  for (const entry of decodeFields(bytes)) {
    if (entry.field === 1 && entry.wireType === 2) {
      info.type = 'string';
      info.value = decodeUtf8(entry.bytes);
    } else if (entry.field === 2 && entry.wireType === 0) {
      info.type = 'bool';
      info.value = entry.varint !== 0n;
    } else if (entry.field === 3 && entry.wireType === 0) {
      info.type = 'int';
      info.value = toSignedInt64(entry.varint);
    } else if (entry.field === 4 && entry.wireType === 1) {
      info.type = 'double';
      info.value = readDoubleFromEntry(entry);
    } else if (entry.field === 5 && entry.wireType === 2) {
      info.type = 'array';
      info.value = decodeArrayValues(entry.bytes);
    } else if (entry.field === 6 && entry.wireType === 2) {
      info.type = 'kvlist';
    } else if (entry.field === 7 && entry.wireType === 2) {
      info.type = 'bytes';
    }
  }
  return info;
}

function decodeArrayValues(bytes) {
  const values = [];
  for (const entry of decodeFields(bytes)) {
    if (entry.field !== 1 || entry.wireType !== 2) continue;
    const item = decodeAnyValue(entry.bytes);
    if (item.type === 'array' || item.type === 'kvlist' || item.type === 'bytes') return undefined;
    values.push(item.value);
  }
  return values;
}

function readDoubleFromEntry(entry) {
  // decodeFields 对 fixed64 按无符号读取，这里按 IEEE-754 双精度位模式还原
  const raw = Buffer.alloc(8);
  raw.writeBigUInt64LE(entry.fixed64);
  return raw.readDoubleLE(0);
}

export function decodeKeyValue(bytes) {
  const kv = { key: '', valueType: 'empty', byteSize: 0, value: undefined };
  for (const entry of decodeFields(bytes)) {
    if (entry.field === 1 && entry.wireType === 2) kv.key = decodeUtf8(entry.bytes);
    else if (entry.field === 2 && entry.wireType === 2) {
      const any = decodeAnyValue(entry.bytes);
      kv.valueType = any.type;
      kv.byteSize = any.byteSize;
      kv.value = any.value;
    }
  }
  return kv;
}

function decodeAttributes(entries) {
  const attrs = [];
  for (const entry of entries) {
    if (entry.field === 1 && entry.wireType === 2) attrs.push(decodeKeyValue(entry.bytes));
  }
  return attrs;
}

function decodeResource(bytes) {
  const resource = { attributes: [], droppedAttributesCount: 0 };
  if (!bytes) return resource;
  for (const entry of decodeFields(bytes)) {
    if (entry.field === 1 && entry.wireType === 2) resource.attributes.push(decodeKeyValue(entry.bytes));
    else if (entry.field === 2 && entry.wireType === 0) resource.droppedAttributesCount = toNumber(entry.varint);
  }
  return resource;
}

function decodeScope(bytes) {
  const scope = { name: '', version: '', attributes: [] };
  if (!bytes) return scope;
  for (const entry of decodeFields(bytes)) {
    if (entry.field === 1 && entry.wireType === 2) scope.name = decodeUtf8(entry.bytes);
    else if (entry.field === 2 && entry.wireType === 2) scope.version = decodeUtf8(entry.bytes);
    else if (entry.field === 3 && entry.wireType === 2) scope.attributes.push(decodeKeyValue(entry.bytes));
  }
  return scope;
}

function decodeStatus(bytes) {
  // opentelemetry/proto/trace/v1/trace.proto: Status { reserved 1; string message = 2; StatusCode code = 3; }
  const status = { code: STATUS_CODE.UNSET, messageDropped: false };
  if (!bytes) return status;
  for (const entry of decodeFields(bytes)) {
    if (entry.field === 3 && entry.wireType === 0) status.code = toNumber(entry.varint);
    else if (entry.field === 2 && entry.wireType === 2) status.messageDropped = true;
  }
  return status;
}

function decodeSpanEvents(entries) {
  // 仅保留事件名与计数；事件属性视为潜在正文载体内含物，一律不展开。
  const events = [];
  for (const entry of entries) {
    if (entry.field !== 1 || entry.wireType !== 2) continue;
    const event = { name: '', attributesCount: 0 };
    for (const sub of decodeFields(entry.bytes)) {
      if (sub.field === 2 && sub.wireType === 2) event.name = decodeUtf8(sub.bytes);
      else if (sub.field === 3 && sub.wireType === 2) event.attributesCount += 1;
    }
    events.push(event);
  }
  return events;
}

export function decodeSpan(bytes) {
  const span = {
    traceId: '',
    spanId: '',
    traceState: '',
    parentSpanId: null,
    name: '',
    kind: SPAN_KIND.UNSPECIFIED,
    startTimeUnixNano: 0n,
    endTimeUnixNano: 0n,
    attributes: [],
    droppedAttributesCount: 0,
    events: [],
    linksCount: 0,
    status: { code: STATUS_CODE.UNSET, messageDropped: false },
    flags: 0
  };
  const rawEvents = [];
  for (const entry of decodeFields(bytes)) {
    switch (entry.field) {
      case 1:
        if (entry.wireType === 2) span.traceId = bytesToHex(entry.bytes);
        break;
      case 2:
        if (entry.wireType === 2) span.spanId = bytesToHex(entry.bytes);
        break;
      case 3:
        if (entry.wireType === 2) span.traceState = decodeUtf8(entry.bytes);
        break;
      case 4:
        if (entry.wireType === 2) {
          const hex = bytesToHex(entry.bytes);
          span.parentSpanId = hex.length ? hex : null;
        }
        break;
      case 5:
        if (entry.wireType === 2) span.name = decodeUtf8(entry.bytes);
        break;
      case 6:
        if (entry.wireType === 0) span.kind = toNumber(entry.varint);
        break;
      case 7:
        if (entry.wireType === 1) span.startTimeUnixNano = entry.fixed64;
        break;
      case 8:
        if (entry.wireType === 1) span.endTimeUnixNano = entry.fixed64;
        break;
      case 9:
        if (entry.wireType === 2) span.attributes.push(decodeKeyValue(entry.bytes));
        break;
      case 10:
        if (entry.wireType === 0) span.droppedAttributesCount = toNumber(entry.varint);
        break;
      case 11:
        if (entry.wireType === 2) rawEvents.push(entry.bytes);
        break;
      case 13:
        if (entry.wireType === 2) span.linksCount += 1;
        break;
      case 15:
        if (entry.wireType === 2) span.status = decodeStatus(entry.bytes);
        break;
      case 16:
        if (entry.wireType === 5) span.flags = entry.fixed32;
        break;
      default:
        break;
    }
  }
  if (rawEvents.length) span.events = decodeSpanEvents(rawEvents.map((bytes) => ({ field: 1, wireType: 2, bytes })));
  return span;
}

export function decodeExportTraceServiceRequest(buffer) {
  const request = { resourceSpans: [] };
  for (const entry of decodeFields(buffer)) {
    if (entry.field !== 1 || entry.wireType !== 2) continue;
    const rs = { resource: { attributes: [], droppedAttributesCount: 0 }, scopeSpans: [], schemaUrl: '' };
    for (const sub of decodeFields(entry.bytes)) {
      if (sub.field === 1 && sub.wireType === 2) rs.resource = decodeResource(sub.bytes);
      else if (sub.field === 2 && sub.wireType === 2) {
        const ss = { scope: { name: '', version: '', attributes: [] }, spans: [], schemaUrl: '' };
        for (const part of decodeFields(sub.bytes)) {
          if (part.field === 1 && part.wireType === 2) ss.scope = decodeScope(part.bytes);
          else if (part.field === 2 && part.wireType === 2) ss.spans.push(decodeSpan(part.bytes));
          else if (part.field === 3 && part.wireType === 2) ss.schemaUrl = decodeUtf8(part.bytes);
        }
        rs.scopeSpans.push(ss);
      } else if (sub.field === 3 && sub.wireType === 2) rs.schemaUrl = decodeUtf8(sub.bytes);
    }
    request.resourceSpans.push(rs);
  }
  return request;
}

export function decodeLogRecord(bytes) {
  const record = { severityNumber: 0, attributes: [], traceId: '', spanId: '', timeUnixNano: 0n };
  for (const entry of decodeFields(bytes)) {
    if (entry.field === 1 && entry.wireType === 1) record.timeUnixNano = entry.fixed64;
    else if (entry.field === 2 && entry.wireType === 0) record.severityNumber = toNumber(entry.varint);
    else if (entry.field === 6 && entry.wireType === 2) record.attributes.push(decodeKeyValue(entry.bytes));
    else if (entry.field === 9 && entry.wireType === 2) record.traceId = bytesToHex(entry.bytes);
    else if (entry.field === 10 && entry.wireType === 2) record.spanId = bytesToHex(entry.bytes);
  }
  return record;
}

export function decodeExportLogsServiceRequest(buffer) {
  const request = { resourceLogs: [] };
  for (const entry of decodeFields(buffer)) {
    if (entry.field !== 1 || entry.wireType !== 2) continue;
    const rl = { resource: { attributes: [], droppedAttributesCount: 0 }, scopeLogs: [], schemaUrl: '' };
    for (const sub of decodeFields(entry.bytes)) {
      if (sub.field === 1 && sub.wireType === 2) rl.resource = decodeResource(sub.bytes);
      else if (sub.field === 2 && sub.wireType === 2) {
        const sl = { scope: { name: '', version: '', attributes: [] }, logRecords: [], schemaUrl: '' };
        for (const part of decodeFields(sub.bytes)) {
          if (part.field === 1 && part.wireType === 2) sl.scope = decodeScope(part.bytes);
          else if (part.field === 2 && part.wireType === 2) sl.logRecords.push(decodeLogRecord(part.bytes));
          else if (part.field === 3 && part.wireType === 2) sl.schemaUrl = decodeUtf8(part.bytes);
        }
        rl.scopeLogs.push(sl);
      } else if (sub.field === 3 && sub.wireType === 2) rl.schemaUrl = decodeUtf8(sub.bytes);
    }
    request.resourceLogs.push(rl);
  }
  return request;
}

/** 仅统计指标载荷的 ResourceMetrics / ScopeMetrics / Metric 数量，不解析任何数据点值。 */
export function summarizeMetricsRequest(buffer) {
  let resourceMetrics = 0;
  let metrics = 0;
  for (const entry of decodeFields(buffer)) {
    if (entry.field !== 1 || entry.wireType !== 2) continue;
    resourceMetrics += 1;
    for (const sub of decodeFields(entry.bytes)) {
      if (sub.field !== 2 || sub.wireType !== 2) continue;
      for (const part of decodeFields(sub.bytes)) {
        if (part.field === 2 && part.wireType === 2) metrics += 1;
      }
    }
  }
  return { resourceMetrics, metrics };
}

/* ------------------------- Encoding helpers ------------------------- */

function encodeVarint(value) {
  let v = BigInt(value);
  if (v < 0n) v += 1n << 64n;
  const bytes = [];
  while (v > 0x7fn) {
    bytes.push(Number((v & 0x7fn) | 0x80n));
    v >>= 7n;
  }
  bytes.push(Number(v));
  return Buffer.from(bytes);
}

function encodeTag(field, wireType) {
  return encodeVarint((field << 3) | wireType);
}

function encodeLengthDelimited(field, payload) {
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  return Buffer.concat([encodeTag(field, 2), encodeVarint(body.length), body]);
}

function encodeStringField(field, text) {
  return encodeLengthDelimited(field, Buffer.from(String(text), 'utf8'));
}

function encodePartialSuccess(field, rejectedField, rejectedCount, errorMessage) {
  const parts = [];
  if (rejectedCount > 0) parts.push(Buffer.concat([encodeTag(rejectedField, 0), encodeVarint(rejectedCount)]));
  if (errorMessage) parts.push(encodeStringField(2, errorMessage));
  if (!parts.length) return Buffer.alloc(0);
  return encodeLengthDelimited(field, Buffer.concat(parts));
}

export function encodeExportTraceServiceResponse({ rejectedSpans = 0, errorMessage = '' } = {}) {
  return encodePartialSuccess(1, 1, rejectedSpans, errorMessage);
}

export function encodeExportLogsServiceResponse({ rejectedLogRecords = 0, errorMessage = '' } = {}) {
  return encodePartialSuccess(1, 1, rejectedLogRecords, errorMessage);
}

export function encodeExportMetricsServiceResponse({ rejectedDataPoints = 0, errorMessage = '' } = {}) {
  return encodePartialSuccess(1, 1, rejectedDataPoints, errorMessage);
}

/* ------------------------- Encoding for tests / synthetic fixtures ------------------------- */

export function encodeAnyValue(type, value) {
  switch (type) {
    case 'string':
      return encodeStringField(1, value);
    case 'bool':
      return Buffer.concat([encodeTag(2, 0), encodeVarint(value ? 1 : 0)]);
    case 'int':
      return Buffer.concat([encodeTag(3, 0), encodeVarint(value)]);
    case 'double': {
      const raw = Buffer.alloc(8);
      raw.writeDoubleLE(Number(value), 0);
      return Buffer.concat([encodeTag(4, 1), raw]);
    }
    case 'array': {
      const items = Array.isArray(value) ? value : [];
      const encoded = items.map((item) => {
        const type = typeof item === 'string' ? 'string' : typeof item === 'boolean' ? 'bool' : Number.isInteger(item) ? 'int' : 'double';
        return encodeLengthDelimited(1, encodeAnyValue(type, item));
      });
      return encodeLengthDelimited(5, Buffer.concat(encoded));
    }
    case 'kvlist':
      return encodeLengthDelimited(6, Buffer.alloc(0));
    case 'bytes':
      return encodeLengthDelimited(7, Buffer.from(value || []));
    default:
      throw new ProtoError(`unknown AnyValue type ${type}`);
  }
}

export function encodeKeyValue(key, type, value) {
  return Buffer.concat([encodeStringField(1, key), encodeLengthDelimited(2, encodeAnyValue(type, value))]);
}

export function encodeSpan(span) {
  const parts = [];
  if (span.traceId) parts.push(encodeLengthDelimited(1, Buffer.from(span.traceId, 'hex')));
  if (span.spanId) parts.push(encodeLengthDelimited(2, Buffer.from(span.spanId, 'hex')));
  if (span.parentSpanId) parts.push(encodeLengthDelimited(4, Buffer.from(span.parentSpanId, 'hex')));
  if (span.name) parts.push(encodeStringField(5, span.name));
  parts.push(Buffer.concat([encodeTag(6, 0), encodeVarint(span.kind ?? SPAN_KIND.INTERNAL)]));
  const start = Buffer.alloc(8);
  start.writeBigUInt64LE(BigInt(span.startTimeUnixNano ?? 0n));
  parts.push(Buffer.concat([encodeTag(7, 1), start]));
  const end = Buffer.alloc(8);
  end.writeBigUInt64LE(BigInt(span.endTimeUnixNano ?? 0n));
  parts.push(Buffer.concat([encodeTag(8, 1), end]));
  for (const attr of span.attributes || []) {
    parts.push(encodeLengthDelimited(9, encodeKeyValue(attr.key, attr.type, attr.value)));
  }
  const statusParts = [];
  if (span.statusCode) statusParts.push(Buffer.concat([encodeTag(3, 0), encodeVarint(span.statusCode)]));
  if (statusParts.length) parts.push(encodeLengthDelimited(15, Buffer.concat(statusParts)));
  return Buffer.concat(parts);
}

export function encodeExportTraceServiceRequest({ resourceAttributes = [], spans = [], scopeName = 'guanwei-test', scopeVersion = '1.0.0' } = {}) {
  const scope = Buffer.concat([encodeStringField(1, scopeName), encodeStringField(2, scopeVersion)]);
  const spanBytes = spans.map((span) => encodeLengthDelimited(2, encodeSpan(span)));
  const scopeSpans = encodeLengthDelimited(2, Buffer.concat([encodeLengthDelimited(1, scope), ...spanBytes]));
  const resourceAttrs = resourceAttributes.map((attr) => encodeLengthDelimited(1, encodeKeyValue(attr.key, attr.type, attr.value)));
  const resource = encodeLengthDelimited(1, Buffer.concat(resourceAttrs));
  return encodeLengthDelimited(1, Buffer.concat([resource, scopeSpans]));
}

export function encodeLogRecord({ timeUnixNano = 0n, severityNumber = 9, attributes = [], traceId = '', spanId = '' } = {}) {
  const parts = [];
  const time = Buffer.alloc(8);
  time.writeBigUInt64LE(BigInt(timeUnixNano));
  parts.push(Buffer.concat([encodeTag(1, 1), time]));
  parts.push(Buffer.concat([encodeTag(2, 0), encodeVarint(severityNumber)]));
  for (const attr of attributes) parts.push(encodeLengthDelimited(6, encodeKeyValue(attr.key, attr.type, attr.value)));
  if (traceId) parts.push(encodeLengthDelimited(9, Buffer.from(traceId, 'hex')));
  if (spanId) parts.push(encodeLengthDelimited(10, Buffer.from(spanId, 'hex')));
  return Buffer.concat(parts);
}

export function encodeExportLogsServiceRequest({ resourceAttributes = [], logRecords = [], scopeName = 'guanwei-test' } = {}) {
  const scope = encodeLengthDelimited(1, encodeStringField(1, scopeName));
  const records = logRecords.map((record) => encodeLengthDelimited(2, encodeLogRecord(record)));
  const scopeLogs = encodeLengthDelimited(2, Buffer.concat([scope, ...records]));
  const resource = encodeLengthDelimited(1, Buffer.concat(resourceAttributes.map((attr) => encodeLengthDelimited(1, encodeKeyValue(attr.key, attr.type, attr.value)))));
  return encodeLengthDelimited(1, Buffer.concat([resource, scopeLogs]));
}

export function encodeExportMetricsServiceRequest({ metricCount = 1 } = {}) {
  const metrics = [];
  for (let i = 0; i < metricCount; i += 1) metrics.push(encodeLengthDelimited(2, encodeStringField(1, `metric_${i}`)));
  const scopeMetrics = encodeLengthDelimited(2, Buffer.concat([encodeLengthDelimited(1, encodeStringField(1, 'guanwei-test')), ...metrics]));
  return encodeLengthDelimited(1, scopeMetrics);
}
