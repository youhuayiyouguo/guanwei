/**
 * 观微（Guanwei）M1 Ground Truth — 合成正/负对照样本生成器（YOU-6）。
 *
 * 30 条确定性合成样本，覆盖 3 条内置规则：
 * - 正例：各规则强正例、边界命中、推断命中与多规则叠加；
 * - 负例：阈值/窗口/等值边界内的「易误报」近失例与健康轨迹。
 * 所有样本均为 100% 抽象合成数据（无任何真实文本/源码/路径/身份信息）。
 */

export const RULE_IDS = Object.freeze(['REPEAT_FAILURE_LOOP', 'FINISH_REASON_LENGTH', 'REPEATED_FILE_OR_FANOUT']);
const T0 = Date.UTC(2026, 0, 1, 0, 0, 0);

function iso(offsetMs) {
  return new Date(T0 + offsetMs).toISOString();
}

function emptyTokens() {
  return { input: null, output: null, cache_read: null, cache_write: null, reasoning: null };
}

function noLabels(labels = {}) {
  return {
    REPEAT_FAILURE_LOOP: Boolean(labels.REPEAT_FAILURE_LOOP),
    FINISH_REASON_LENGTH: Boolean(labels.FINISH_REASON_LENGTH),
    REPEATED_FILE_OR_FANOUT: Boolean(labels.REPEATED_FILE_OR_FANOUT)
  };
}

/**
 * 构造一组确定性合成样本。span_id 固定为 16 位十六进制，便于审计与测试。
 */
export function buildSyntheticSamples() {
  const samples = [];
  let seq = 0;
  const nextId = () => (0x5a00000000000000n + BigInt((seq += 1))).toString(16).padStart(16, '0');

  const mk = (overrides = {}) => ({
    span_id: overrides.span_id || nextId(),
    parent_span_id: overrides.parent_span_id ?? null,
    kind: overrides.kind || 'tool',
    name: overrides.name || `synth.${overrides.kind || 'tool'}`,
    tool_name: overrides.tool_name ?? null,
    status: overrides.status || 'ok',
    error_category: overrides.error_category ?? null,
    finish_reason: overrides.finish_reason ?? null,
    started_at: iso(overrides.offsetMs || 0),
    duration_ms: overrides.duration_ms ?? 100,
    tokens: overrides.tokens || emptyTokens(),
    attributes: overrides.attributes || {},
    field_sources: { kind: 'heuristic_inferred' }
  });

  const add = (id, spans, labels, expectedEvidence = {}) => {
    samples.push({
      id,
      source_group: 'synthetic',
      labels: noLabels(labels),
      expected_evidence: expectedEvidence,
      spans
    });
  };

  // s01 R1 强正例：同一工具同错误连续 3 次
  {
    const spans = [0, 1000, 2000].map((offsetMs) => mk({ tool_name: 'edit_file', status: 'error', error_category: 'TS2345', offsetMs }));
    add('synth-01', spans, { REPEAT_FAILURE_LOOP: true }, { REPEAT_FAILURE_LOOP: spans.map((s) => s.span_id) });
  }
  // s02 R1 强正例：5 次失败夹杂成功步骤
  {
    const e1 = mk({ tool_name: 'bash', status: 'error', error_category: 'COMMAND_FAILED', offsetMs: 0 });
    const ok = mk({ tool_name: 'read_file', status: 'ok', offsetMs: 500 });
    const e2 = mk({ tool_name: 'bash', status: 'error', error_category: 'COMMAND_FAILED', offsetMs: 1000 });
    const e3 = mk({ tool_name: 'bash', status: 'error', error_category: 'COMMAND_FAILED', offsetMs: 1500 });
    const e4 = mk({ tool_name: 'bash', status: 'error', error_category: 'COMMAND_FAILED', offsetMs: 2000 });
    const e5 = mk({ tool_name: 'bash', status: 'error', error_category: 'COMMAND_FAILED', offsetMs: 2500 });
    add('synth-02', [e1, ok, e2, e3, e4, e5], { REPEAT_FAILURE_LOOP: true }, { REPEAT_FAILURE_LOOP: [e1.span_id, e2.span_id, e3.span_id] });
  }
  // s03 R1 正例：单次工具参数异常（INVALID_ARGUMENT）
  {
    const anomaly = mk({ tool_name: 'edit_file', status: 'error', error_category: 'INVALID_ARGUMENT', offsetMs: 0 });
    add('synth-03', [anomaly], { REPEAT_FAILURE_LOOP: true }, { REPEAT_FAILURE_LOOP: [anomaly.span_id] });
  }
  // s04 R1 近失负例：2 次相同失败（低于阈值 3）
  {
    const spans = [0, 1000].map((offsetMs) => mk({ tool_name: 'edit_file', status: 'error', error_category: 'TS2345', offsetMs }));
    add('synth-04', spans, {});
  }
  // s05 R2 正例：显式 finish_reason=length
  {
    const llm = mk({ kind: 'llm', status: 'ok', finish_reason: 'length', offsetMs: 0, duration_ms: 800 });
    add('synth-05', [llm], { FINISH_REASON_LENGTH: true }, { FINISH_REASON_LENGTH: [llm.span_id] });
  }
  // s06 R2 正例：finish_reason=max_tokens 变体
  {
    const llm = mk({ kind: 'llm', status: 'ok', finish_reason: 'max_tokens', offsetMs: 0 });
    add('synth-06', [llm], { FINISH_REASON_LENGTH: true }, { FINISH_REASON_LENGTH: [llm.span_id] });
  }
  // s07 R2 推理正例：缺失 finish_reason，但 output == max_tokens
  {
    const llm = mk({ kind: 'llm', status: 'ok', finish_reason: null, tokens: { ...emptyTokens(), input: 100, output: 1024 }, attributes: { 'gen_ai.request.max_tokens': 1024 }, offsetMs: 0 });
    add('synth-07', [llm], { FINISH_REASON_LENGTH: true }, { FINISH_REASON_LENGTH: [llm.span_id] });
  }
  // s08 R2 近失负例：output == max_tokens - 1
  {
    const llm = mk({ kind: 'llm', status: 'ok', finish_reason: null, tokens: { ...emptyTokens(), input: 100, output: 1023 }, attributes: { 'gen_ai.request.max_tokens': 1024 }, offsetMs: 0 });
    add('synth-08', [llm], {});
  }
  // s09 R3 正例：同文件 3 次读取落在窗口内
  {
    const spans = [0, 10000, 20000].map((offsetMs) => mk({ tool_name: 'read_file', status: 'ok', offsetMs, attributes: { anonymous_file_id: 'f_aaa111' } }));
    add('synth-09', spans, { REPEATED_FILE_OR_FANOUT: true }, { REPEATED_FILE_OR_FANOUT: spans.map((s) => s.span_id) });
  }
  // s10 R3 正例：同文件 4 次编辑
  {
    const spans = [0, 5000, 10000, 15000].map((offsetMs) => mk({ tool_name: 'edit_file', status: 'ok', offsetMs, attributes: { anonymous_file_id: 'f_bbb222' } }));
    add('synth-10', spans, { REPEATED_FILE_OR_FANOUT: true }, { REPEATED_FILE_OR_FANOUT: spans.slice(0, 3).map((s) => s.span_id) });
  }
  // s11 R3 正例：子调用扇出（6 个 subagent 子 Span）
  {
    const parent = mk({ kind: 'subagent', name: 'agent.orchestrator', offsetMs: 0 });
    const children = Array.from({ length: 6 }, (_, i) => mk({ kind: 'subagent', name: `agent.child_${i + 1}`, parent_span_id: parent.span_id, offsetMs: 100 + i * 10 }));
    add('synth-11', [parent, ...children], { REPEATED_FILE_OR_FANOUT: true }, { REPEATED_FILE_OR_FANOUT: [parent.span_id, ...children.map((c) => c.span_id)] });
  }
  // s12 R1 近失负例：3 次失败但工具/错误类别各不相同
  {
    const spans = [
      mk({ tool_name: 'edit_file', status: 'error', error_category: 'TS2345', offsetMs: 0 }),
      mk({ tool_name: 'bash', status: 'error', error_category: 'COMMAND_FAILED', offsetMs: 1000 }),
      mk({ tool_name: 'read_file', status: 'error', error_category: 'FILE_NOT_FOUND', offsetMs: 2000 })
    ];
    add('synth-12', spans, {});
  }
  // s13 R2 健康负例：finish_reason=stop
  {
    const llm = mk({ kind: 'llm', status: 'ok', finish_reason: 'stop', offsetMs: 0 });
    add('synth-13', [llm], {});
  }
  // s14 R2 缺失证据负例：无 finish_reason 且无 max_tokens 属性
  {
    const llm = mk({ kind: 'llm', status: 'ok', finish_reason: null, tokens: { ...emptyTokens(), output: 500 }, offsetMs: 0 });
    add('synth-14', [llm], {});
  }
  // s15 R3 近失负例：同文件 3 次但超出 60s 窗口
  {
    const spans = [0, 70000, 140000].map((offsetMs) => mk({ tool_name: 'read_file', status: 'ok', offsetMs, attributes: { anonymous_file_id: 'f_ccc333' } }));
    add('synth-15', spans, {});
  }
  // s16 R3 近失负例：同文件仅 2 次 + 另一文件 1 次
  {
    const spans = [
      mk({ tool_name: 'read_file', status: 'ok', offsetMs: 0, attributes: { anonymous_file_id: 'f_ddd444' } }),
      mk({ tool_name: 'read_file', status: 'ok', offsetMs: 1000, attributes: { anonymous_file_id: 'f_eee555' } }),
      mk({ tool_name: 'read_file', status: 'ok', offsetMs: 2000, attributes: { anonymous_file_id: 'f_ddd444' } })
    ];
    add('synth-16', spans, {});
  }
  // s17 R3 边界负例：恰好 5 个子 Span（不超过阈值 5）
  {
    const parent = mk({ kind: 'subagent', name: 'agent.orchestrator', offsetMs: 0 });
    const children = Array.from({ length: 5 }, (_, i) => mk({ kind: 'subagent', name: `agent.child_${i + 1}`, parent_span_id: parent.span_id, offsetMs: 100 + i * 10 }));
    add('synth-17', [parent, ...children], {});
  }
  // s18 健康负例：正常多步工具调用
  {
    const spans = [
      mk({ kind: 'llm', status: 'ok', finish_reason: 'stop', offsetMs: 0 }),
      mk({ tool_name: 'read_file', status: 'ok', offsetMs: 1000, attributes: { anonymous_file_id: 'f_ok1' } }),
      mk({ tool_name: 'bash', status: 'ok', offsetMs: 2000 }),
      mk({ tool_name: 'edit_file', status: 'ok', offsetMs: 3000, attributes: { anonymous_file_id: 'f_ok2' } }),
      mk({ kind: 'llm', status: 'ok', finish_reason: 'stop', offsetMs: 4000 })
    ];
    add('synth-18', spans, {});
  }
  // s19 健康负例：大返回体但成功（不应误报）
  {
    const spans = [mk({ tool_name: 'bash', status: 'ok', offsetMs: 0, attributes: { tool_result_size_bytes: 256000 } })];
    add('synth-19', spans, {});
  }
  // s20 R1 近失负例：单次未知错误类别
  {
    const spans = [mk({ tool_name: 'bash', status: 'error', error_category: 'UNKNOWN_CATEGORY', offsetMs: 0 })];
    add('synth-20', spans, {});
  }
  // s21 R2 推理正例：output 超过 max_tokens
  {
    const llm = mk({ kind: 'llm', status: 'ok', finish_reason: null, tokens: { ...emptyTokens(), output: 2000 }, attributes: { 'gen_ai.request.max_tokens': 1024 }, offsetMs: 0 });
    add('synth-21', [llm], { FINISH_REASON_LENGTH: true }, { FINISH_REASON_LENGTH: [llm.span_id] });
  }
  // s22 R1 近失负例：两工具交替各失败 2 次
  {
    const spans = [
      mk({ tool_name: 'tool_a', status: 'error', error_category: 'TS2345', offsetMs: 0 }),
      mk({ tool_name: 'tool_b', status: 'error', error_category: 'TS2345', offsetMs: 1000 }),
      mk({ tool_name: 'tool_a', status: 'error', error_category: 'TS2345', offsetMs: 2000 }),
      mk({ tool_name: 'tool_b', status: 'error', error_category: 'TS2345', offsetMs: 3000 })
    ];
    add('synth-22', spans, {});
  }
  // s23 R3 正例：6 个子调用含 1 个 subagent（混合扇出）
  {
    const parent = mk({ kind: 'subagent', name: 'agent.orchestrator', offsetMs: 0 });
    const children = [
      ...Array.from({ length: 5 }, (_, i) => mk({ tool_name: 'read_file', parent_span_id: parent.span_id, offsetMs: 100 + i * 10 })),
      mk({ kind: 'subagent', name: 'agent.child_final', parent_span_id: parent.span_id, offsetMs: 200 })
    ];
    add('synth-23', [parent, ...children], { REPEATED_FILE_OR_FANOUT: true }, { REPEATED_FILE_OR_FANOUT: [parent.span_id, ...children.map((c) => c.span_id)] });
  }
  // s24 R1 正例：SCHEMA_MISMATCH 工具参数异常
  {
    const anomaly = mk({ tool_name: 'call_api', status: 'error', error_category: 'SCHEMA_MISMATCH', offsetMs: 0 });
    add('synth-24', [anomaly], { REPEAT_FAILURE_LOOP: true }, { REPEAT_FAILURE_LOOP: [anomaly.span_id] });
  }
  // s25 R2 正例：长度截断 + 一次无关工具错误
  {
    const llm = mk({ kind: 'llm', status: 'ok', finish_reason: 'length', offsetMs: 0 });
    const tool = mk({ tool_name: 'bash', status: 'error', error_category: 'COMMAND_FAILED', offsetMs: 1000 });
    add('synth-25', [llm, tool], { FINISH_REASON_LENGTH: true }, { FINISH_REASON_LENGTH: [llm.span_id] });
  }
  // s26 健康负例：同文件仅 2 次读取
  {
    const spans = [0, 1000].map((offsetMs) => mk({ tool_name: 'read_file', status: 'ok', offsetMs, attributes: { anonymous_file_id: 'f_fff666' } }));
    add('synth-26', spans, {});
  }
  // s27 多规则叠加正例：截断 + 重复失败循环 + 同文件重复
  {
    const llm = mk({ kind: 'llm', status: 'ok', finish_reason: 'length', offsetMs: 0 });
    const tools = [1000, 2000, 3000].map((offsetMs) => mk({ tool_name: 'edit_file', status: 'error', error_category: 'TS2345', offsetMs, attributes: { anonymous_file_id: 'f_ggg777' } }));
    add(
      'synth-27',
      [llm, ...tools],
      { REPEAT_FAILURE_LOOP: true, FINISH_REASON_LENGTH: true, REPEATED_FILE_OR_FANOUT: true },
      {
        REPEAT_FAILURE_LOOP: tools.map((s) => s.span_id),
        FINISH_REASON_LENGTH: [llm.span_id],
        REPEATED_FILE_OR_FANOUT: tools.map((s) => s.span_id)
      }
    );
  }

  // s28 R1 正例（新触发 C）：连续 4 次完全相同的匿名工具动作（action_hash 相同）
  {
    const spans = [0, 1000, 2000, 3000].map((offsetMs) => mk({ tool_name: 'bash', status: 'ok', offsetMs, attributes: { action_hash: 'a_same0001' } }));
    add('synth-28', spans, { REPEAT_FAILURE_LOOP: true }, { REPEAT_FAILURE_LOOP: spans.map((s) => s.span_id) });
  }
  // s29 R1 近失负例：连续相同动作仅 3 次（低于阈值 4）
  {
    const spans = [0, 1000, 2000].map((offsetMs) => mk({ tool_name: 'bash', status: 'ok', offsetMs, attributes: { action_hash: 'a_same0002' } }));
    add('synth-29', spans, {});
  }
  // s30 健康负例：同一工具动作各不相同（action_hash 互异，即使成功间隔也可能失败类别不同）
  {
    const spans = [0, 1000, 2000].map((offsetMs, i) => mk({ tool_name: 'bash', status: 'ok', offsetMs, attributes: { action_hash: `a_diff000${i}` } }));
    add('synth-30', spans, {});
  }

  return samples;
}

export function buildSyntheticFixture() {
  const samples = buildSyntheticSamples();
  return {
    schema_version: '1.0',
    source_group: 'synthetic',
    provenance: {
      generator: 'src/eval/synthetic-samples.mjs',
      sample_count: samples.length,
      notes: ['100% 抽象合成对照样本，无任何真实文本/源码/路径/身份信息；覆盖 3 条内置规则的正例、边界近失例与健康负例']
    },
    samples
  };
}
