import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SPAN_KIND,
  STATUS_CODE,
  decodeAnyValue,
  decodeExportLogsServiceRequest,
  decodeExportTraceServiceRequest,
  decodeFields,
  decodeKeyValue,
  decodeSpan,
  encodeAnyValue,
  encodeExportLogsServiceRequest,
  encodeExportMetricsServiceRequest,
  encodeExportTraceServiceRequest,
  encodeExportTraceServiceResponse,
  encodeKeyValue,
  encodeSpan,
  summarizeMetricsRequest
} from '../src/relay/otlp-proto.mjs';

function sampleSpan(overrides = {}) {
  return {
    traceId: 'a'.repeat(32),
    spanId: 'b'.repeat(16),
    parentSpanId: null,
    name: 'claude_code.interaction',
    kind: SPAN_KIND.INTERNAL,
    startTimeUnixNano: 1700000000000000000n,
    endTimeUnixNano: 1700000001234000000n,
    statusCode: STATUS_CODE.OK,
    attributes: [
      { key: 'gen_ai.request.model', type: 'string', value: 'claude-sonnet-4' },
      { key: 'gen_ai.usage.input_tokens', type: 'int', value: 120 },
      { key: 'success', type: 'bool', value: true },
      { key: 'gen_ai.response.time_to_first_chunk', type: 'double', value: 0.25 }
    ],
    ...overrides
  };
}

test('[AC-003.1] OTLP Protobuf 编解码：Span 树、ID、状态、基础属性类型完整往返', () => {
  const payload = encodeExportTraceServiceRequest({
    resourceAttributes: [
      { key: 'service.name', type: 'string', value: 'claude-code' },
      { key: 'os.type', type: 'string', value: 'darwin' }
    ],
    spans: [
      sampleSpan(),
      sampleSpan({ spanId: 'c'.repeat(16), parentSpanId: 'b'.repeat(16), name: 'claude_code.llm_request', kind: SPAN_KIND.CLIENT, statusCode: STATUS_CODE.ERROR })
    ],
    scopeName: 'com.anthropic.claude_code.tracing',
    scopeVersion: '1.0.0'
  });
  const decoded = decodeExportTraceServiceRequest(payload);
  assert.equal(decoded.resourceSpans.length, 1);
  const rs = decoded.resourceSpans[0];
  assert.equal(rs.resource.attributes.length, 2);
  assert.equal(rs.resource.attributes[0].key, 'service.name');
  assert.equal(rs.resource.attributes[0].value, 'claude-code');
  assert.equal(rs.scopeSpans[0].scope.name, 'com.anthropic.claude_code.tracing');
  assert.equal(rs.scopeSpans[0].spans.length, 2);
  const root = rs.scopeSpans[0].spans[0];
  assert.equal(root.traceId, 'a'.repeat(32));
  assert.equal(root.spanId, 'b'.repeat(16));
  assert.equal(root.parentSpanId, null);
  assert.equal(root.name, 'claude_code.interaction');
  assert.equal(root.kind, SPAN_KIND.INTERNAL);
  assert.equal(root.startTimeUnixNano, 1700000000000000000n);
  assert.equal(root.endTimeUnixNano, 1700000001234000000n);
  assert.equal(root.status.code, STATUS_CODE.OK);
  const attrs = Object.fromEntries(root.attributes.map((a) => [a.key, a]));
  assert.equal(attrs['gen_ai.request.model'].value, 'claude-sonnet-4');
  assert.equal(attrs['gen_ai.usage.input_tokens'].value, 120);
  assert.equal(attrs.success.value, true);
  assert.equal(attrs['gen_ai.response.time_to_first_chunk'].value, 0.25);
  const child = rs.scopeSpans[0].spans[1];
  assert.equal(child.parentSpanId, 'b'.repeat(16));
  assert.equal(child.kind, SPAN_KIND.CLIENT);
  assert.equal(child.status.code, STATUS_CODE.ERROR);
});

test('[AC-003.2] 复杂 AnyValue（array/kvlist/bytes）只保留类型与字节大小，不暴露内部值', () => {
  const arrayInfo = decodeAnyValue(encodeAnyValue('array', ['finish-a', 'finish-b']));
  assert.equal(arrayInfo.type, 'array');
  assert.deepEqual(arrayInfo.value, ['finish-a', 'finish-b']);
  assert.ok(arrayInfo.byteSize > 0);
  const kvlistInfo = decodeAnyValue(encodeAnyValue('kvlist', []));
  assert.equal(kvlistInfo.type, 'kvlist');
  assert.equal(kvlistInfo.value, undefined);
  assert.ok(kvlistInfo.byteSize > 0);
  const bytesInfo = decodeAnyValue(encodeAnyValue('bytes', Buffer.from('BINARY_SECRET')));
  assert.equal(bytesInfo.type, 'bytes');
  assert.equal(bytesInfo.value, undefined, 'bytes 不得产出可读值');
  assert.ok(bytesInfo.byteSize > 0);
  const kv = decodeKeyValue(encodeKeyValue('nested_secret', 'kvlist', []));
  assert.equal(kv.key, 'nested_secret');
  assert.equal(kv.valueType, 'kvlist');
  assert.equal(kv.value, undefined);
  assert.equal(JSON.stringify(kv).includes('BINARY_SECRET'), false);
});

test('[AC-003.1] 非法/截断 Protobuf 返回 INVALID_PROTOBUF 错误码', () => {
  const truncated = Buffer.from([0x0a, 0x7f, 0x01]);
  assert.throws(() => decodeExportTraceServiceRequest(truncated), (error) => error.code === 'INVALID_PROTOBUF');
  assert.throws(() => decodeFields(Buffer.from([0x00])), (error) => error.code === 'INVALID_PROTOBUF');
  assert.throws(() => decodeFields(Buffer.from([0x0d, 0x01])), (error) => error.code === 'INVALID_PROTOBUF');
  assert.throws(() => decodeSpan(Buffer.from([0x3a, 0x80])), (error) => error.code === 'INVALID_PROTOBUF');
  assert.throws(() => decodeFields('not-a-buffer'), (error) => error.code === 'INVALID_PROTOBUF');
});

test('[AC-003.4] Logs 解码可统计记录与属性键类型、Metrics 仅统计数量、Trace 响应 PartialSuccess 正确编码', () => {
  const logsPayload = encodeExportLogsServiceRequest({
    resourceAttributes: [{ key: 'service.name', type: 'string', value: 'claude-code' }],
    logRecords: [
      { timeUnixNano: 1700000000000000000n, attributes: [{ key: 'user_prompt', type: 'string', value: 'SECRET' }, { key: 'input_tokens', type: 'int', value: 5 }], traceId: 'a'.repeat(32), spanId: 'b'.repeat(16) },
      { timeUnixNano: 1700000001000000000n, attributes: [{ key: 'response', type: 'string', value: 'SECRET2' }] }
    ]
  });
  const logs = decodeExportLogsServiceRequest(logsPayload);
  const records = logs.resourceLogs[0].scopeLogs[0].logRecords;
  assert.equal(records.length, 2);
  assert.deepEqual(records[0].attributes.map((a) => `${a.key}:${a.valueType}`), ['user_prompt:string', 'input_tokens:int']);
  assert.equal(records[1].attributes[0].key, 'response');

  const metricsPayload = encodeExportMetricsServiceRequest({ metricCount: 4 });
  assert.deepEqual(summarizeMetricsRequest(metricsPayload), { resourceMetrics: 1, metrics: 4 });

  const rejected = encodeExportTraceServiceResponse({ rejectedSpans: 3, errorMessage: 'partial' });
  const outer = decodeFields(rejected);
  assert.equal(outer.length, 1);
  assert.equal(outer[0].field, 1);
  const inner = decodeFields(outer[0].bytes);
  assert.equal(inner.find((f) => f.field === 1).varint, 3n);
  assert.equal(Buffer.from(inner.find((f) => f.field === 2).bytes).toString('utf8'), 'partial');
  assert.equal(encodeExportTraceServiceResponse({ rejectedSpans: 0 }).length, 0, '无拒绝时返回空响应体');
});

test('[AC-003.1] Span events 只暴露事件名与属性计数，不展开事件属性内容', () => {
  const eventName = Buffer.from('gen_ai.request.attempt', 'utf8');
  const eventAttr = encodeKeyValue('secret_event_attr', 'string', 'EVENT_SECRET');
  const eventMsg = Buffer.concat([
    Buffer.from([0x12, eventName.length]), eventName,
    Buffer.from([0x1a, eventAttr.length]), eventAttr
  ]);
  const spanBytes = Buffer.concat([
    Buffer.from([0x2a, 0x04]), Buffer.from('root'),
    Buffer.from([0x5a, eventMsg.length]), eventMsg
  ]);
  const span = decodeSpan(spanBytes);
  assert.equal(span.events.length, 1);
  assert.equal(span.events[0].name, 'gen_ai.request.attempt');
  assert.equal(span.events[0].attributesCount, 1);
  assert.equal(JSON.stringify(span, (key, value) => (typeof value === 'bigint' ? value.toString() : value)).includes('EVENT_SECRET'), false);
  const encodedSpan = encodeSpan({ traceId: 'a'.repeat(32), spanId: 'b'.repeat(16), name: 'x', kind: 1, attributes: [] });
  assert.equal(decodeSpan(encodedSpan).name, 'x');
});

test('[AC-003.1] OTLP Status 字段号遵循官方 proto：message=2(string)、code=3(enum)，原生错误状态不丢失', () => {
  // 手工按 opentelemetry/proto/trace/v1/trace.proto 编码 Status{code=ERROR(2), message="boom"}：
  // message 为 field 2 (length-delimited, tag 0x12)，code 为 field 3 (varint, tag 0x18)。
  const statusMsg = Buffer.concat([
    Buffer.from([0x12, 0x04]), Buffer.from('boom'),
    Buffer.from([0x18, 0x02])
  ]);
  const spanBytes = Buffer.concat([
    Buffer.from([0x2a, 0x08]), Buffer.from('err_span'),
    Buffer.from([0x7a, statusMsg.length]), statusMsg
  ]);
  const decoded = decodeSpan(spanBytes);
  assert.equal(decoded.status.code, STATUS_CODE.ERROR, 'field 3 enum 应解析为 ERROR');
  assert.equal(decoded.status.messageDropped, true, 'field 2 message 仅标记已丢弃不读取原文');
  assert.equal(JSON.stringify(decoded, (key, value) => (typeof value === 'bigint' ? value.toString() : value)).includes('boom'), false);

  const okStatus = Buffer.concat([Buffer.from([0x18, 0x01])]);
  const okSpan = Buffer.concat([Buffer.from([0x2a, 0x02]), Buffer.from('ok'), Buffer.from([0x7a, okStatus.length]), okStatus]);
  assert.equal(decodeSpan(okSpan).status.code, STATUS_CODE.OK);

  const encoded = encodeSpan({ traceId: 'a'.repeat(32), spanId: 'b'.repeat(16), name: 'x', kind: 1, statusCode: STATUS_CODE.ERROR, attributes: [] });
  const fields = decodeFields(encoded);
  const statusField = fields.find((f) => f.field === 15);
  assert.ok(statusField, '编码应写出 Span.status（field 15）');
  const inner = decodeFields(statusField.bytes);
  assert.equal(inner.length, 1);
  assert.equal(inner[0].field, 3, 'Status.code 必须写在 field 3，而非 field 2');
  assert.equal(inner[0].wireType, 0);
  assert.equal(inner[0].varint, 2n);
  assert.equal(decodeSpan(encoded).status.code, STATUS_CODE.ERROR);
});
