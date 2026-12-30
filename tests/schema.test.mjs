import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseEvent,
  EVENT_FIELDS,
  KIND_ENUM,
  UNPARSED_META_FIELDS
} from '../web/src/core/schema.mjs';

function validRaw(overrides = {}) {
  return {
    trace_id: '0123456789abcdef0123456789abcdef',
    span_id: '0123456789abcdef',
    parent_span_id: null,
    started_at: '2026-12-30T06:00:00.000Z',
    duration_ms: 430,
    status: 'ok',
    kind: 'tool',
    tool_name: 'read_file',
    model: 'gw-sonnet-4.5',
    tokens: { in: 100, out: 20, cache_read: 10, cache_write: 0, reasoning: 0 },
    payload_bytes: 1024,
    ...overrides
  };
}

test('[AC-001.1] 合法原始事件仅输出白名单字段且不透传未知字段', () => {
  const raw = validRaw({
    prompt_body: 'SYNTHETIC_PROMPT_SHOULD_NOT_LEAK',
    source_code: 'const secret = true;',
    experimental_blob: { raw: 'nested-secret' }
  });
  const result = parseEvent(raw, { source: { type: 'host', name: 'claude-code', version: '1.2.0' } });
  assert.equal(result.ok, true);
  const keys = Object.keys(result.value);
  for (const key of keys) {
    assert.ok(EVENT_FIELDS.includes(key), `非白名单字段: ${key}`);
  }
  assert.equal(result.value.trace_id, '0123456789abcdef0123456789abcdef');
  assert.equal(result.value.span_id, '0123456789abcdef');
  assert.equal(result.value.schema_version, '1.0');
  assert.equal(result.value.adapter_name, 'claude-code');
  assert.equal(result.value.adapter_version, '1.2.0');
  assert.equal(result.value.parse_error_code, 'UNKNOWN_FIELDS_DROPPED');
  const serialized = JSON.stringify(result.value);
  assert.equal(serialized.includes('SYNTHETIC_PROMPT_SHOULD_NOT_LEAK'), false);
  assert.equal(serialized.includes('nested-secret'), false);
  assert.equal(serialized.includes('prompt_body'), false);
});

test('[AC-001.2] null 与非对象输入返回结构化 INVALID_INPUT 而非抛错', () => {
  for (const bad of [null, undefined, [], 'text', 42, true]) {
    const result = parseEvent(bad);
    assert.equal(result.ok, false);
    assert.equal(result.error.code, 'INVALID_INPUT');
    assert.equal(result.error.field, 'input');
    assert.equal(typeof result.error.message, 'string');
    assert.ok(result.error.message.length > 0);
  }
});

test('[AC-001.3] 非法 ID、非法时间与负耗时返回字段级结构化错误', () => {
  const badTrace = parseEvent(validRaw({ trace_id: 'not-a-hex-trace' }));
  assert.equal(badTrace.ok, false);
  assert.equal(badTrace.error.code, 'INVALID_ID');
  assert.equal(badTrace.error.field, 'trace_id');

  const badSpan = parseEvent(validRaw({ span_id: '1234' }));
  assert.equal(badSpan.ok, false);
  assert.equal(badSpan.error.code, 'INVALID_ID');
  assert.equal(badSpan.error.field, 'span_id');

  const badParent = parseEvent(validRaw({ parent_span_id: 'zzzzzzzzzzzzzzzz' }));
  assert.equal(badParent.ok, false);
  assert.equal(badParent.error.code, 'INVALID_ID');
  assert.equal(badParent.error.field, 'parent_span_id');

  const badTime = parseEvent(validRaw({ started_at: 'yesterday' }));
  assert.equal(badTime.ok, false);
  assert.equal(badTime.error.code, 'INVALID_TIME');
  assert.equal(badTime.error.field, 'started_at');

  const nanTime = parseEvent(validRaw({ started_at: '2026-13-45T99:99:99Z' }));
  assert.equal(nanTime.ok, false);
  assert.equal(nanTime.error.code, 'INVALID_TIME');

  const negative = parseEvent(validRaw({ duration_ms: -1 }));
  assert.equal(negative.ok, false);
  assert.equal(negative.error.code, 'INVALID_DURATION');
  assert.equal(negative.error.field, 'duration_ms');

  const nanDuration = parseEvent(validRaw({ duration_ms: Number.NaN }));
  assert.equal(nanDuration.ok, false);
  assert.equal(nanDuration.error.code, 'INVALID_DURATION');
});

test('[AC-001.4] 枚举与类型归一化：非法 kind/status 降级并记录错误码，tokens 非负整数', () => {
  const raw = validRaw({
    kind: 'mystery_kind',
    status: 'weird',
    tokens: { in: 12.9, out: -5, cache_read: 'oops', cache_write: 7.2, reasoning: -1 },
    parent_span_id: undefined
  });
  const parsed = parseEvent(raw);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.value.kind, 'error');
  assert.ok(KIND_ENUM.includes(parsed.value.kind));
  assert.equal(parsed.value.status, 'error');
  assert.equal(parsed.value.parse_error_code, 'INVALID_KIND');
  assert.deepEqual(parsed.value.tokens, { in: 12, out: 0, cache_read: 0, cache_write: 7, reasoning: 0 });
  for (const value of Object.values(parsed.value.tokens)) {
    assert.equal(Number.isInteger(value), true);
    assert.ok(value >= 0);
  }
  assert.equal(parsed.value.parent_span_id, null);
  assert.equal(parsed.value.error_category, null);
  assert.equal(parsed.value.cost_estimate, null);
});

test('[AC-001.4] unparsed_meta 仅保留六类元信息并剥除任何原值字段', () => {
  const raw = validRaw({
    unparsed_meta: {
      entries: [
        {
          key_path: 'host_ext.experimental_blob_v9',
          value_type: 'string',
          byte_size: 40,
          location: 'root.host_ext.experimental_blob_v9',
          parse_error_code: 'UNKNOWN_FIELD_DROPPED',
          adapter_version: 'claude-code@1.2.0',
          raw_value: 'SYNTHETIC_RAW_VALUE_SHOULD_DROP',
          sample_text: 'SYNTHETIC_SAMPLE_SHOULD_DROP'
        }
      ]
    }
  });
  const parsed = parseEvent(raw);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.value.unparsed_meta.length, 1);
  const entry = parsed.value.unparsed_meta[0];
  assert.deepEqual(Object.keys(entry), [...UNPARSED_META_FIELDS]);
  assert.equal(entry.key_path, 'host_ext.experimental_blob_v9');
  const serialized = JSON.stringify(parsed.value);
  assert.equal(serialized.includes('SYNTHETIC_RAW_VALUE_SHOULD_DROP'), false);
  assert.equal(serialized.includes('SYNTHETIC_SAMPLE_SHOULD_DROP'), false);
});

test('[AC-001.1] parseEvent 为纯函数，不修改入参', () => {
  const raw = validRaw();
  const snapshot = JSON.stringify(raw);
  const first = parseEvent(raw);
  const second = parseEvent(raw);
  assert.deepEqual(first, second);
  assert.equal(JSON.stringify(raw), snapshot);
});
