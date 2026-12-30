import test from 'node:test';
import assert from 'node:assert/strict';
import {
  redactUnknown,
  UNPARSED_META_FIELDS,
  DEFAULT_REDACTION_LIMITS
} from '../web/src/core/redaction.mjs';

const ALLOWLIST = ['kind', 'tool_name', 'status', 'duration_ms', 'tokens.in', 'tokens.out', 'error_code'];

function hostileInput() {
  return {
    kind: 'tool',
    tool_name: 'edit_file',
    status: 'error',
    duration_ms: 430,
    error_code: 'TS2345',
    tokens: { in: 1200, out: 300, secret_extra: 'TOKEN_SECRET_NEVER_COPY' },
    prompt: 'SYNTHETIC_PROMPT_BODY_SECRET_XYZ',
    source_code: 'function leak() { return "SOURCE_SECRET_XYZ"; }',
    local_path: '/Users/synthetic-user/private/repo/file.ts',
    credential: 'Bearer SYNTHETIC_CREDENTIAL_XYZ',
    host_ext: {
      experimental_blob_v9: 'UNKNOWN_RAW_VALUE_XYZ',
      nested: { deep_field: 'DEEP_SECRET_XYZ', deeper: { deepest: 'TOO_DEEP_XYZ' } }
    }
  };
}

test('[AC-002.1] safe 仅包含 allowlist 字段，未知字段原值零出现', () => {
  const result = redactUnknown(hostileInput(), ALLOWLIST);
  assert.equal(result.safe.kind, 'tool');
  assert.equal(result.safe.tool_name, 'edit_file');
  assert.equal(result.safe.duration_ms, 430);
  assert.deepEqual(result.safe.tokens, { in: 1200, out: 300 });
  assert.equal(Object.keys(result.safe).includes('prompt'), false);
  assert.equal(Object.keys(result.safe).includes('host_ext'), false);
  const serialized = JSON.stringify(result);
  for (const raw of [
    'SYNTHETIC_PROMPT_BODY_SECRET_XYZ',
    'SOURCE_SECRET_XYZ',
    '/Users/synthetic-user/private/repo/file.ts',
    'SYNTHETIC_CREDENTIAL_XYZ',
    'UNKNOWN_RAW_VALUE_XYZ',
    'DEEP_SECRET_XYZ',
    'TOO_DEEP_XYZ',
    'TOKEN_SECRET_NEVER_COPY'
  ]) {
    assert.equal(serialized.includes(raw), false, `原值泄漏: ${raw}`);
  }
});

test('[AC-002.2] unparsedMeta 仅含六字段且深度/大小超限被剥离标记', () => {
  const result = redactUnknown(hostileInput(), ALLOWLIST, { maxDepth: 3, maxBytes: 4096 });
  assert.ok(result.unparsedMeta.length > 0);
  for (const entry of result.unparsedMeta) {
    assert.deepEqual(Object.keys(entry), [...UNPARSED_META_FIELDS]);
    assert.equal(typeof entry.key_path, 'string');
    assert.equal(typeof entry.value_type, 'string');
    assert.equal(typeof entry.byte_size, 'number');
    assert.equal(typeof entry.location, 'string');
    assert.equal(typeof entry.parse_error_code, 'string');
    assert.equal(typeof entry.adapter_version, 'string');
  }
  const deepEntry = result.unparsedMeta.find((entry) => entry.parse_error_code === 'DEPTH_EXCEEDED');
  assert.ok(deepEntry, '期望存在 DEPTH_EXCEEDED 记录');
  assert.ok(deepEntry.key_path.startsWith('host_ext.'));

  const huge = redactUnknown(
    { allowed: 1, giant: 'X'.repeat(500) },
    ['allowed'],
    { maxBytes: 100, adapterVersion: 'test-adapter@9.9.9' }
  );
  const sizeEntry = huge.unparsedMeta.find((entry) => entry.parse_error_code === 'SIZE_EXCEEDED');
  assert.ok(sizeEntry, '期望存在 SIZE_EXCEEDED 记录');
  assert.equal(sizeEntry.byte_size, 500);
  assert.equal(sizeEntry.adapter_version, 'test-adapter@9.9.9');
  assert.equal(JSON.stringify(huge).includes('X'.repeat(50)), false);
});

test('[AC-002.3] 嵌套 key_path 使用点分路径且 maxEntries 截断追加 TRUNCATED', () => {
  const nested = redactUnknown(
    {
      ok: true,
      host_ext: {
        experimental_blob_v9: 'RAW_BLOB_VALUE',
        nested: { leaf: 'RAW_LEAF_VALUE' }
      }
    },
    ['ok']
  );
  const paths = nested.unparsedMeta.map((entry) => entry.key_path);
  assert.ok(paths.includes('host_ext'));
  assert.ok(paths.includes('host_ext.experimental_blob_v9'));
  assert.ok(paths.includes('host_ext.nested.leaf'));
  assert.equal(JSON.stringify(nested).includes('RAW_BLOB_VALUE'), false);
  assert.equal(JSON.stringify(nested).includes('RAW_LEAF_VALUE'), false);

  const many = {};
  for (let i = 0; i < 8; i += 1) many[`unknown_field_${i}`] = `value-${i}`;
  const truncated = redactUnknown(many, [], { maxEntries: 4 });
  assert.equal(truncated.unparsedMeta.length, 4);
  assert.equal(truncated.unparsedMeta[3].parse_error_code, 'TRUNCATED');
  assert.equal(truncated.unparsedMeta[3].key_path, '*');
  assert.equal(JSON.stringify(truncated).includes('value-7'), false);

  const zero = redactUnknown(many, [], { maxEntries: 0 });
  assert.deepEqual(zero.unparsedMeta, []);
});

test('[AC-002.4] 恶意输入原值 0 命中、重复调用幂等且不修改入参', () => {
  const input = hostileInput();
  const snapshot = JSON.stringify(input);
  const first = redactUnknown(input, ALLOWLIST, DEFAULT_REDACTION_LIMITS);
  const second = redactUnknown(input, ALLOWLIST, DEFAULT_REDACTION_LIMITS);
  assert.deepEqual(first, second);
  assert.equal(JSON.stringify(input), snapshot);
  const combined = JSON.stringify(first);
  assert.equal(combined.includes('SYNTHETIC'), false);
  assert.equal(combined.includes('RAW_'), false);
  assert.equal(combined.includes('SECRET'), false);
  assert.equal(combined.includes('/Users/'), false);
});

test('[AC-002.1] 非对象输入与原型污染键被安全处理', () => {
  const fromArray = redactUnknown([1, 2, 3], ['kind']);
  assert.deepEqual(fromArray.safe, {});
  assert.equal(fromArray.unparsedMeta.length, 1);
  assert.equal(fromArray.unparsedMeta[0].key_path, '$root');

  const polluted = JSON.parse('{"kind":"tool","__proto__":{"polluted":true},"constructor":{"x":1}}');
  const result = redactUnknown(polluted, ['kind', '__proto__', 'constructor']);
  assert.equal(result.safe.kind, 'tool');
  assert.equal(Object.getPrototypeOf(result.safe), Object.prototype);
  assert.equal({}.polluted, undefined);
  assert.equal(Object.prototype.hasOwnProperty.call(result.safe, '__proto__'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(result.safe, 'constructor'), false);
});

test('[AC-002.1] 嵌套白名单保留声明子字段的同时，将同级未知子字段记入 unparsedMeta', () => {
  const input = {
    kind: 'llm',
    tokens: {
      in: 1200,
      out: 300,
      secret_extra: 'TOKEN_RAW_LEAK_999',
      vendor_meta: { trace_hint: 'VENDOR_RAW_LEAK_999' }
    }
  };
  const dotResult = redactUnknown(input, ['kind', 'tokens.in', 'tokens.out']);
  assert.deepEqual(dotResult.safe, { kind: 'llm', tokens: { in: 1200, out: 300 } });
  const dotPaths = dotResult.unparsedMeta.map((entry) => entry.key_path);
  assert.ok(dotPaths.includes('tokens.secret_extra'), '点分嵌套白名单应将同级未知字段 tokens.secret_extra 记入 unparsedMeta');
  assert.ok(dotPaths.includes('tokens.vendor_meta'), '嵌套未知容器应记入 unparsedMeta');
  assert.ok(dotPaths.includes('tokens.vendor_meta.trace_hint'), '嵌套未知叶子应记入 unparsedMeta');
  const secretEntry = dotResult.unparsedMeta.find((entry) => entry.key_path === 'tokens.secret_extra');
  assert.equal(secretEntry.location, 'root.tokens.secret_extra');
  assert.equal(secretEntry.parse_error_code, 'UNKNOWN_FIELD_DROPPED');
  assert.equal(JSON.stringify(dotResult).includes('TOKEN_RAW_LEAK_999'), false);
  assert.equal(JSON.stringify(dotResult).includes('VENDOR_RAW_LEAK_999'), false);

  const objResult = redactUnknown(input, { kind: true, tokens: { fields: ['in', 'out'] } });
  assert.deepEqual(objResult.safe, { kind: 'llm', tokens: { in: 1200, out: 300 } });
  assert.ok(objResult.unparsedMeta.some((entry) => entry.key_path === 'tokens.secret_extra'));
});
