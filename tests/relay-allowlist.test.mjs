import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ALLOWED_RESOURCE_ATTRIBUTE_KEYS,
  ALLOWED_SPAN_ATTRIBUTE_KEYS,
  IDENTITY_KEYS,
  RELAY_ADAPTER_VERSION,
  RELAY_UNPARSED_META_FIELDS,
  SENSITIVE_CONTENT_KEYS,
  sanitizeAttributes,
  sanitizeResource,
  sanitizeSpan
} from '../src/relay/allowlist.mjs';
import { UNPARSED_META_FIELDS as CORE_UNPARSED_META_FIELDS } from '../web/src/core/redaction.mjs';
import { SPAN_KIND } from '../src/relay/otlp-proto.mjs';

function attr(key, valueType, value, byteSize) {
  return { key, valueType, value, byteSize: byteSize ?? Buffer.byteLength(JSON.stringify(value ?? '')) };
}

function sampleSpan() {
  return {
    traceId: 'a'.repeat(32),
    spanId: 'b'.repeat(16),
    parentSpanId: null,
    name: 'claude_code.interaction',
    kind: SPAN_KIND.INTERNAL,
    startTimeUnixNano: 1n,
    endTimeUnixNano: 2n,
    statusCode: 0,
    attributes: [
      attr('gen_ai.conversation.id', 'string', 'conv_123'),
      attr('gen_ai.request.model', 'string', 'claude-sonnet-4'),
      attr('user_prompt', 'string', 'SECRET_PROMPT_BODY'),
      attr('response', 'string', 'SECRET_RESPONSE_BODY'),
      attr('user.email', 'string', 'alice@example.com'),
      attr('user.account_id', 'string', 'acct_998877'),
      attr('user.id', 'string', 'user_12345'),
      attr('prompt_text', 'string', 'SECRET_PROMPT_TEXT'),
      attr('experimental_blob_v9', 'string', 'UNKNOWN_RAW_VALUE'),
      attr('nested_obj', 'kvlist', undefined, 42)
    ],
    droppedAttributesCount: 0,
    events: [{ name: 'gen_ai.request.attempt', attributesCount: 2 }],
    linksCount: 0
  };
}

test('[AC-003.2] 入口硬白名单：正文与身份键原值 0 落盘，未知键降级为 unparsed_meta 六字段', () => {
  const sanitized = sanitizeSpan(sampleSpan());
  const serialized = JSON.stringify(sanitized, (key, value) => (typeof value === 'bigint' ? value.toString() : value));
  for (const secret of ['SECRET_PROMPT_BODY', 'SECRET_RESPONSE_BODY', 'alice@example.com', 'acct_998877', 'user_12345', 'SECRET_PROMPT_TEXT', 'UNKNOWN_RAW_VALUE']) {
    assert.equal(serialized.includes(secret), false, `裁切结果不得包含原始值片段 ${secret}`);
  }
  assert.deepEqual(sanitized.attributes, {
    'gen_ai.conversation.id': 'conv_123',
    'gen_ai.request.model': 'claude-sonnet-4'
  });
  assert.equal(sanitized.unparsedMeta.adapter_version, RELAY_ADAPTER_VERSION);
  assert.equal(sanitized.unparsedMeta.parse_error_code, 'UNKNOWN_FIELDS_DROPPED');
  const entries = sanitized.unparsedMeta.entries;
  for (const entry of entries) {
    assert.deepEqual(Object.keys(entry).sort(), [...RELAY_UNPARSED_META_FIELDS].sort());
    assert.equal(typeof entry.byte_size, 'number');
    if (entry.location !== 'span.events') assert.ok(entry.byte_size > 0);
  }
  const byKey = Object.fromEntries(entries.filter((e) => e.location === 'span.attributes').map((e) => [e.key_path, e]));
  assert.equal(byKey.user_prompt.parse_error_code, 'SENSITIVE_KEY_STRIPPED');
  assert.equal(byKey.response.parse_error_code, 'SENSITIVE_KEY_STRIPPED');
  assert.equal(byKey['user.email'].parse_error_code, 'IDENTITY_KEY_STRIPPED');
  assert.equal(byKey['user.account_id'].parse_error_code, 'IDENTITY_KEY_STRIPPED');
  assert.equal(byKey['user.id'].parse_error_code, 'IDENTITY_KEY_STRIPPED');
  assert.equal(byKey.experimental_blob_v9.parse_error_code, 'UNKNOWN_FIELD_DROPPED');
  assert.equal(byKey.experimental_blob_v9.value_type, 'string');
  assert.equal(byKey.nested_obj.value_type, 'kvlist');
  assert.equal(byKey.nested_obj.byte_size, 42);
  assert.equal(entries.some((e) => e.location === 'span.events' && e.parse_error_code === 'EVENT_ATTRIBUTES_DROPPED'), true);
  assert.deepEqual(sanitized.events, [{ name: 'gen_ai.request.attempt', attributesCount: 2 }]);
});

test('[AC-003.2] unparsed_meta 六字段契约与核心引擎保持一致，白名单不含正文/身份键', () => {
  assert.deepEqual([...RELAY_UNPARSED_META_FIELDS], [...CORE_UNPARSED_META_FIELDS]);
  for (const key of SENSITIVE_CONTENT_KEYS) {
    assert.equal(ALLOWED_SPAN_ATTRIBUTE_KEYS.has(key), false, `正文键 ${key} 不得进入白名单`);
  }
  for (const key of IDENTITY_KEYS) {
    assert.equal(ALLOWED_SPAN_ATTRIBUTE_KEYS.has(key), false, `身份键 ${key} 不得进入白名单`);
    assert.equal(ALLOWED_RESOURCE_ATTRIBUTE_KEYS.has(key), false);
  }
  assert.equal(ALLOWED_SPAN_ATTRIBUTE_KEYS.has('user_prompt'), false);
  assert.equal(ALLOWED_SPAN_ATTRIBUTE_KEYS.has('response'), false);
  assert.equal(ALLOWED_SPAN_ATTRIBUTE_KEYS.has('gen_ai.usage.cache_read.input_tokens'), true);
});

test('[AC-003.2] 白名单属性仅接受基础标量类型，非标量或超量未知键被截断并记 TRUNCATED', () => {
  const { kept, entries } = sanitizeAttributes(
    [
      attr('gen_ai.request.model', 'string', 'claude-sonnet-4'),
      attr('gen_ai.request.max_tokens', 'int', 8192),
      attr('gen_ai.usage.input_tokens', 'kvlist', undefined, 12),
      ...Array.from({ length: 5 }, (_, i) => attr(`unknown_${i}`, 'string', `VALUE_${i}`, 7))
    ],
    ALLOWED_SPAN_ATTRIBUTE_KEYS,
    { maxEntries: 3 }
  );
  assert.deepEqual(kept, { 'gen_ai.request.model': 'claude-sonnet-4', 'gen_ai.request.max_tokens': 8192 });
  assert.equal(entries.length, 4);
  assert.equal(entries[0].key_path, 'gen_ai.usage.input_tokens');
  assert.equal(entries[0].parse_error_code, 'UNKNOWN_FIELD_DROPPED');
  assert.equal(entries[3].parse_error_code, 'TRUNCATED');
  assert.equal(JSON.stringify({ kept, entries }).includes('VALUE_'), false);
});

test('[AC-003.2] Resource 属性白名单只保留运行环境元信息，未知与敏感资源属性被剥离', () => {
  const resource = {
    attributes: [
      attr('service.name', 'string', 'claude-code'),
      attr('os.type', 'string', 'darwin'),
      attr('host.arch', 'string', 'arm64'),
      attr('user.email', 'string', 'bob@example.com'),
      attr('custom.host.secret', 'string', 'RESOURCE_SECRET')
    ]
  };
  const sanitized = sanitizeResource(resource);
  assert.deepEqual(sanitized.attributes, { 'service.name': 'claude-code', 'os.type': 'darwin', 'host.arch': 'arm64' });
  const text = JSON.stringify(sanitized);
  assert.equal(text.includes('bob@example.com'), false);
  assert.equal(text.includes('RESOURCE_SECRET'), false);
  assert.equal(sanitized.unparsedMeta.entries.some((e) => e.key_path === 'custom.host.secret' && e.location === 'resource.attributes'), true);
});
