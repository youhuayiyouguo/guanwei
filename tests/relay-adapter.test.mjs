import test from 'node:test';
import assert from 'node:assert/strict';

import { sanitizeResource, sanitizeSpan } from '../src/relay/allowlist.mjs';
import {
  ADAPTER_NAME,
  ADAPTER_VERSION,
  applyEnrichment,
  buildIdempotencyKey,
  normalizeClaudeSpan,
  normalizeClaudeSpans
} from '../src/relay/claude-adapter.mjs';
import { SPAN_KIND } from '../src/relay/otlp-proto.mjs';

function rawSpan({ name, spanId, parentSpanId = null, start = 1700000000000000000n, end = 1700000000500000000n, statusCode = 0, attributes = [] }) {
  return {
    traceId: 'a'.repeat(32),
    spanId,
    parentSpanId,
    name,
    kind: SPAN_KIND.INTERNAL,
    startTimeUnixNano: start,
    endTimeUnixNano: end,
    statusCode,
    status: { code: statusCode, messageDropped: false },
    attributes: attributes.map(([key, valueType, value, byteSize]) => ({ key, valueType, value, byteSize: byteSize ?? 16 })),
    droppedAttributesCount: 0,
    events: [],
    linksCount: 0
  };
}

test('[AC-003.3] Claude Code llm_request 归一化：五类 Token、模型、finish_reason 与 field_sources 标注', () => {
  const sanitized = sanitizeSpan(
    rawSpan({
      name: 'claude_code.llm_request',
      spanId: '1'.repeat(16),
      parentSpanId: '2'.repeat(16),
      end: 1700000000999000000n,
      attributes: [
        ['gen_ai.conversation.id', 'string', 'conv_abc'],
        ['gen_ai.request.model', 'string', 'claude-sonnet-4'],
        ['gen_ai.response.finish_reasons', 'array', ['end_turn'], 20],
        ['gen_ai.usage.input_tokens', 'int', 1200],
        ['gen_ai.usage.output_tokens', 'int', 300],
        ['gen_ai.usage.cache_read.input_tokens', 'int', 800],
        ['gen_ai.usage.cache_write.input_tokens', 'int', 40],
        ['gen_ai.usage.reasoning.output_tokens', 'int', 128],
        ['stop_reason', 'string', 'end_turn']
      ]
    })
  );
  const event = normalizeClaudeSpan(sanitized);
  assert.equal(event.adapter_name, ADAPTER_NAME);
  assert.equal(event.adapter_version, ADAPTER_VERSION);
  assert.equal(event.schema_version, '1.0');
  assert.equal(event.source_type, 'otlp');
  assert.equal(event.kind, 'llm');
  assert.equal(event.status, 'ok');
  assert.equal(event.model, 'claude-sonnet-4');
  assert.equal(event.session_id, 'conv_abc');
  assert.equal(event.tool_name, null);
  assert.equal(event.started_at, '2023-11-14T22:13:20.000Z');
  assert.equal(event.duration_ms, 999);
  assert.deepEqual(event.tokens, { input: 1200, output: 300, cache_read: 800, cache_write: 40, reasoning: 128 });
  assert.equal(event.field_sources.kind, 'relay_enriched');
  assert.equal(event.field_sources.model, 'native_otel');
  assert.equal(event.field_sources.session_id, 'native_otel');
  assert.equal(event.field_sources.tokens.input, 'native_otel');
  assert.equal(event.field_sources.tokens.reasoning, 'native_otel');
  assert.equal(event.field_sources.finish_reason, 'native_otel');
  assert.equal(event.field_sources.parent_span_id, 'native_otel');
  assert.equal(event.unparsed_meta, null);
});

test('[AC-003.3] Claude Code tool 与 interaction Span：工具名、载荷字节、会话与父子链映射正确', () => {
  const tool = normalizeClaudeSpan(
    sanitizeSpan(
      rawSpan({
        name: 'claude_code.tool',
        spanId: '3'.repeat(16),
        parentSpanId: '4'.repeat(16),
        end: 1700000000054000000n,
        attributes: [
          ['gen_ai.tool.name', 'string', 'Bash'],
          ['tool_name', 'string', 'Bash'],
          ['tool_use_id', 'string', 'toolu_1'],
          ['tool_result_size_bytes', 'int', 2048],
          ['gen_ai.conversation.id', 'string', 'conv_abc'],
          ['user.id', 'string', 'USER_SECRET_ID'],
          ['user_prompt', 'string', 'PROMPT_SECRET_VALUE']
        ]
      })
    )
  );
  assert.equal(tool.kind, 'tool');
  assert.equal(tool.tool_name, 'Bash');
  assert.equal(tool.payload_bytes, 2048);
  assert.equal(tool.tokens.input, null);
  assert.equal(tool.field_sources.tokens.input, 'missing');
  assert.equal(tool.field_sources.tool_name, 'native_otel');
  assert.equal(tool.field_sources.payload_bytes, 'native_otel');
  assert.equal(tool.field_sources.parent_span_id, 'native_otel');
  assert.equal(JSON.stringify(tool).includes('USER_SECRET_ID'), false);
  assert.equal(JSON.stringify(tool).includes('PROMPT_SECRET_VALUE'), false);
  assert.equal(tool.unparsed_meta.entries.some((e) => e.key_path === 'user_prompt'), true);

  const interaction = normalizeClaudeSpan(
    sanitizeSpan(
      rawSpan({
        name: 'claude_code.interaction',
        spanId: '4'.repeat(16),
        parentSpanId: null,
        end: 1700000002826000000n,
        attributes: [
          ['session.id', 'string', 'sess_1'],
          ['gen_ai.conversation.id', 'string', 'conv_abc'],
          ['user_prompt', 'string', 'INTERACTION_PROMPT_SECRET']
        ]
      })
    )
  );
  assert.equal(interaction.kind, 'subagent');
  assert.equal(interaction.parent_span_id, null);
  assert.equal(interaction.session_id, 'conv_abc');
  assert.equal(interaction.duration_ms, 2826);
  assert.equal(interaction.field_sources.parent_span_id, 'missing');
  assert.equal(JSON.stringify(interaction).includes('INTERACTION_PROMPT_SECRET'), false);
});

test('[AC-003.3] 缺失 reasoning、短名 Token 回退、错误状态与启发式类型识别均带来源标注', () => {
  const fallback = normalizeClaudeSpan(
    sanitizeSpan(
      rawSpan({
        name: 'claude_code.llm_request',
        spanId: '5'.repeat(16),
        attributes: [
          ['input_tokens', 'int', 50],
          ['output_tokens', 'int', 12],
          ['cache_read_tokens', 'int', 0],
          ['cache_creation_tokens', 'int', 0],
          ['model', 'string', 'claude-haiku']
        ]
      })
    )
  );
  assert.deepEqual(fallback.tokens, { input: 50, output: 12, cache_read: 0, cache_write: 0, reasoning: null });
  assert.equal(fallback.field_sources.tokens.reasoning, 'missing');
  assert.equal(fallback.field_sources.tokens.cache_read, 'native_otel');
  assert.equal(fallback.model, 'claude-haiku');
  assert.equal(fallback.session_id, null);
  assert.equal(fallback.field_sources.session_id, 'missing');

  const errored = normalizeClaudeSpan(
    sanitizeSpan(
      rawSpan({
        name: 'claude_code.tool.execution',
        spanId: '6'.repeat(16),
        statusCode: 0,
        attributes: [
          ['success', 'bool', false],
          ['error_category', 'string', 'TOOL_TIMEOUT']
        ]
      })
    )
  );
  assert.equal(errored.status, 'error');
  assert.equal(errored.field_sources.status, 'relay_enriched');
  assert.equal(errored.error_category, 'TOOL_TIMEOUT');
  assert.equal(errored.field_sources.error_category, 'native_otel');

  const nativeError = normalizeClaudeSpan(sanitizeSpan(rawSpan({ name: 'claude_code.llm_request', spanId: '7'.repeat(16), statusCode: 2 })));
  assert.equal(nativeError.status, 'error');
  assert.equal(nativeError.field_sources.status, 'native_otel');
  assert.equal(nativeError.error_category, 'UNKNOWN_ERROR');
  assert.equal(nativeError.field_sources.error_category, 'relay_enriched');

  const heuristicLlm = normalizeClaudeSpan(sanitizeSpan(rawSpan({ name: 'custom.span', spanId: '8'.repeat(16), attributes: [['gen_ai.request.model', 'string', 'x']] })));
  assert.equal(heuristicLlm.kind, 'llm');
  assert.equal(heuristicLlm.field_sources.kind, 'heuristic_inferred');
  const heuristicTool = normalizeClaudeSpan(sanitizeSpan(rawSpan({ name: 'custom.span2', spanId: '9'.repeat(16), attributes: [['tool_name', 'string', 'Read']] })));
  assert.equal(heuristicTool.kind, 'tool');
  assert.equal(heuristicTool.field_sources.kind, 'heuristic_inferred');
  const unknown = normalizeClaudeSpan(sanitizeSpan(rawSpan({ name: 'mystery', spanId: 'a'.repeat(16) })));
  assert.equal(unknown.kind, 'unparsed_meta');
  assert.equal(unknown.field_sources.kind, 'missing');

  const noDuration = normalizeClaudeSpan(sanitizeSpan(rawSpan({ name: 'claude_code.tool', spanId: 'b'.repeat(16), start: 0n, end: 0n, attributes: [['duration_ms', 'int', 77]] })));
  assert.equal(noDuration.duration_ms, 77);
  assert.equal(noDuration.field_sources.duration_ms, 'relay_enriched');
});

test('[AC-003.4] 富化注入 project/collector/actor_hash/fingerprints 与稳定幂等键', () => {
  const sanitized = [sanitizeSpan(rawSpan({ name: 'claude_code.interaction', spanId: 'c'.repeat(16) }))];
  const resource = sanitizeResource({ attributes: [{ key: 'service.name', valueType: 'string', value: 'claude-code', byteSize: 11 }] });
  const events = normalizeClaudeSpans(sanitized, { resource });
  assert.equal(events.length, 1);
  assert.equal(events[0].resource.attributes['service.name'], 'claude-code');
  const enriched = applyEnrichment(events[0], {
    projectId: 'demo',
    collectorId: 'dev-1',
    actorHash: 'actor_deadbeef',
    fingerprints: {
      prompt_version: 'pt-1234567890ab',
      prompt_template_hash: 'sha256:aaa',
      rendered_prompt_hash: null,
      agent_config_hash: null,
      tool_schema_hash: 'sha256:bbb',
      code_commit: 'e2d38ec',
      git_dirty: true
    },
    ingestedAt: '2026-12-31T10:00:00.000Z'
  });
  assert.equal(enriched.project_id, 'demo');
  assert.equal(enriched.collector_id, 'dev-1');
  assert.equal(enriched.actor_hash, 'actor_deadbeef');
  assert.equal(enriched.ingested_at, '2026-12-31T10:00:00.000Z');
  assert.equal(enriched.fingerprints.prompt_template_hash, 'sha256:aaa');
  assert.equal(enriched.fingerprints.rendered_prompt_hash, null);
  assert.equal(enriched.fingerprints.code_commit, 'e2d38ec');
  assert.equal(enriched.fingerprints.git_dirty, true);
  assert.equal(enriched.idempotency_key, buildIdempotencyKey({ projectId: 'demo', traceId: 'a'.repeat(32), spanId: 'c'.repeat(16) }));
  assert.notEqual(
    buildIdempotencyKey({ projectId: 'demo', traceId: 'a'.repeat(32), spanId: 'c'.repeat(16) }),
    buildIdempotencyKey({ projectId: 'other', traceId: 'a'.repeat(32), spanId: 'c'.repeat(16) })
  );
  assert.notEqual(
    buildIdempotencyKey({ projectId: 'demo', traceId: 'a'.repeat(32), spanId: 'c'.repeat(16) }),
    buildIdempotencyKey({ projectId: 'demo', traceId: 'a'.repeat(32), spanId: 'd'.repeat(16) })
  );
  assert.match(enriched.idempotency_key, /^[0-9a-f]{32}$/);
});
