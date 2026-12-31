import test from 'node:test';
import assert from 'node:assert/strict';

import {
  M1_RULE_IDS,
  annotateTimeInconsistency,
  computeTimeInconsistency,
  detectFinishReasonLength,
  detectRepeatFailureLoop,
  detectRepeatedFileOrFanout,
  runM1Diagnostics
} from '../src/diagnostics/diagnostics.mjs';

let spanSeq = 0;
function sid() {
  spanSeq += 1;
  return spanSeq.toString(16).padStart(16, '0');
}

function makeSpan(overrides = {}) {
  const base = Date.UTC(2026, 11, 31, 10, 0, 0);
  return {
    trace_id: 'a'.repeat(32),
    span_id: sid(),
    parent_span_id: null,
    name: 'claude_code.tool',
    kind: 'tool',
    status: 'ok',
    started_at: new Date(base + (overrides.offsetMs || 0)).toISOString(),
    duration_ms: 100,
    ...overrides
  };
}

function toolError(toolName, errorCategory, offsetMs, attrs = {}) {
  return makeSpan({ kind: 'tool', status: 'error', tool_name: toolName, error_category: errorCategory, offsetMs, attributes: attrs });
}

test('[AC-005.1] 规则①：工具参数异常与重复失败循环输出结构化诊断、Span 证据与事实分级', () => {
  const argSpan = toolError('edit_file', 'INVALID_ARGUMENT', 0);
  const argResult = detectRepeatFailureLoop([argSpan]);
  assert.equal(argResult.diagnostics.length, 1);
  const diag = argResult.diagnostics[0];
  assert.equal(diag.rule_id, M1_RULE_IDS.REPEAT_FAILURE_LOOP);
  assert.equal(diag.trigger, 'tool_argument_anomaly');
  assert.equal(diag.severity, 'high');
  assert.deepEqual(diag.span_ids, [argSpan.span_id]);
  assert.equal(diag.evidence_kind, '观测事实');
  assert.equal(diag.confidence, 'fact');
  assert.equal(diag.observed.tool_name, 'edit_file');
  assert.equal(diag.observed.error_category, 'INVALID_ARGUMENT');
  assert.ok(diag.threshold.argument_error_patterns.length >= 3);
  assert.ok(diag.summary.includes('edit_file'));

  const loopSpans = [toolError('edit_file', 'TS2345', 0), toolError('edit_file', 'TS2345', 1000), toolError('edit_file', 'TS2345', 2000)];
  const loopResult = detectRepeatFailureLoop(loopSpans);
  assert.equal(loopResult.diagnostics.length, 1);
  const loopDiag = loopResult.diagnostics[0];
  assert.equal(loopDiag.trigger, 'repeat_failure_loop');
  assert.equal(loopDiag.severity, 'high');
  assert.deepEqual(loopDiag.span_ids, loopSpans.map((s) => s.span_id));
  assert.deepEqual(loopDiag.observed, { tool_name: 'edit_file', error_category: 'TS2345', consecutive_failures: 3 });
  assert.deepEqual(loopDiag.threshold, { consecutive_failures: 3 });
  assert.equal(loopDiag.evidence_kind, '观测事实');
});

test('[AC-005.1] 规则②：finish_reason=length 截断命中并携带模型与输出 Token 证据', () => {
  const truncated = makeSpan({ kind: 'llm', name: 'claude_code.llm_request', model: 'claude-sonnet-4', finish_reason: 'length', tokens: { input: 100, output: 4096 } });
  const stopSpan = makeSpan({ kind: 'llm', name: 'claude_code.llm_request', model: 'claude-sonnet-4', finish_reason: 'stop' });
  const result = detectFinishReasonLength([truncated, stopSpan]);
  assert.equal(result.diagnostics.length, 1);
  const diag = result.diagnostics[0];
  assert.equal(diag.rule_id, M1_RULE_IDS.FINISH_REASON_LENGTH);
  assert.equal(diag.trigger, 'finish_reason_length');
  assert.equal(diag.severity, 'high');
  assert.deepEqual(diag.span_ids, [truncated.span_id]);
  assert.equal(diag.evidence_kind, '观测事实');
  assert.equal(diag.confidence, 'fact');
  assert.deepEqual(diag.observed, { finish_reason: 'length', model: 'claude-sonnet-4', output_tokens: 4096 });
  assert.deepEqual(diag.threshold, { finish_reason: ['length'] });
  assert.ok(diag.summary.includes('length'));
  const upper = detectFinishReasonLength([makeSpan({ kind: 'llm', finish_reason: 'LENGTH' })]);
  assert.equal(upper.diagnostics.length, 1, 'finish_reason 判断应大小写不敏感');
  const maxTokens = detectFinishReasonLength([makeSpan({ kind: 'llm', finish_reason: 'max_tokens' })]);
  assert.equal(maxTokens.diagnostics[0].rule_id, M1_RULE_IDS.FINISH_REASON_LENGTH);
});

test('[AC-005.1] 规则③：短时间反复读同一匿名文件标识与子调用扇出异常', () => {
  const reads = [
    toolError('read_file', '', 0, { anonymous_file_id: 'filehash_abc' }),
    toolError('read_file', '', 10000, { anonymous_file_id: 'filehash_abc' }),
    toolError('read_file', '', 20000, { anonymous_file_id: 'filehash_abc' })
  ].map((s) => ({ ...s, status: 'ok', error_category: null }));
  const readResult = detectRepeatedFileOrFanout(reads);
  const fileDiag = readResult.diagnostics.find((d) => d.trigger === 'repeated_file_read');
  assert.ok(fileDiag, '应命中 repeated_file_read');
  assert.equal(fileDiag.rule_id, M1_RULE_IDS.REPEATED_FILE_OR_FANOUT);
  assert.equal(fileDiag.severity, 'medium');
  assert.deepEqual(fileDiag.span_ids, reads.map((s) => s.span_id));
  assert.equal(fileDiag.observed.anonymous_file_id, 'filehash_abc');
  assert.equal(fileDiag.observed.read_count, 3);
  assert.equal(fileDiag.threshold.window_ms, 60000);
  assert.equal(fileDiag.evidence_kind, '观测事实');

  const parent = makeSpan({ kind: 'subagent', name: 'claude_code.interaction', offsetMs: 0 });
  const children = Array.from({ length: 6 }, (_, i) => makeSpan({ kind: 'subagent', name: `sub-${i}`, parent_span_id: parent.span_id, offsetMs: 100 + i }));
  const fanResult = detectRepeatedFileOrFanout([parent, ...children]);
  const fanDiag = fanResult.diagnostics.find((d) => d.trigger === 'subagent_fanout');
  assert.ok(fanDiag, '应命中 subagent_fanout');
  assert.equal(fanDiag.observed.child_count, 6);
  assert.equal(fanDiag.threshold.max_children, 5);
  assert.ok(fanDiag.span_ids.includes(parent.span_id));
  assert.equal(fanDiag.span_ids.length, 7);

  const fewChildren = children.slice(0, 5);
  assert.equal(detectRepeatedFileOrFanout([parent, ...fewChildren]).diagnostics.some((d) => d.trigger === 'subagent_fanout'), false, '5 个子调用不应判定扇出异常');
});

test('[AC-005.1] 规则②推断分级：缺失 finish_reason 但输出 Token 触达 max_tokens 时输出推断型诊断', () => {
  const hit = makeSpan({ kind: 'llm', name: 'claude_code.llm_request', model: 'claude-sonnet-4', finish_reason: null, tokens: { input: 100, output: 1024 }, attributes: { 'gen_ai.request.max_tokens': 1024 } });
  const result = detectFinishReasonLength([hit]);
  assert.equal(result.diagnostics.length, 1);
  const diag = result.diagnostics[0];
  assert.equal(diag.rule_id, M1_RULE_IDS.FINISH_REASON_LENGTH);
  assert.equal(diag.trigger, 'token_limit_heuristic');
  assert.equal(diag.severity, 'medium', '推断型诊断不直接作为阻断级');
  assert.equal(diag.evidence_kind, '推断');
  assert.equal(diag.confidence, 'inferred');
  assert.deepEqual(diag.observed, { finish_reason: null, output_tokens: 1024, max_tokens: 1024, model: 'claude-sonnet-4' });
  assert.ok(diag.summary.includes('推断'));
  const below = makeSpan({ kind: 'llm', name: 'claude_code.llm_request', finish_reason: null, tokens: { input: 100, output: 512 }, attributes: { 'gen_ai.request.max_tokens': 1024 } });
  const belowResult = detectFinishReasonLength([below]);
  assert.equal(belowResult.diagnostics.length, 0, '输出 Token 未达上限时不得推断截断');
  assert.equal(belowResult.missing_evidence_reason, 'finish_reason_missing');
});

test('[AC-005.2] 诊断边界与缺失证据：空输入不误判、缺失字段输出 missing_evidence、等值/窗口边界与幂等', () => {
  const empty = runM1Diagnostics({ trace_id: 't0', spans: [] });
  assert.deepEqual(empty.diagnostics, []);
  const reasons = Object.fromEntries(empty.missing_evidence.map((m) => [m.rule_id, m.reason]));
  assert.equal(reasons[M1_RULE_IDS.REPEAT_FAILURE_LOOP], 'no_tool_spans');
  assert.equal(reasons[M1_RULE_IDS.FINISH_REASON_LENGTH], 'no_llm_spans');
  assert.equal(reasons[M1_RULE_IDS.REPEATED_FILE_OR_FANOUT], 'no_tool_spans');

  const missingFields = runM1Diagnostics({
    trace_id: 't1',
    spans: [makeSpan({ kind: 'llm', name: 'claude_code.llm_request', finish_reason: null }), makeSpan({ kind: 'tool', name: 'claude_code.tool' })]
  });
  assert.deepEqual(missingFields.diagnostics, []);
  const missingMap = Object.fromEntries(missingFields.missing_evidence.map((m) => [m.rule_id, m.reason]));
  assert.equal(missingMap[M1_RULE_IDS.FINISH_REASON_LENGTH], 'finish_reason_missing');
  assert.equal(missingMap[M1_RULE_IDS.REPEATED_FILE_OR_FANOUT], 'file_identifier_missing');
  assert.equal(missingMap[M1_RULE_IDS.REPEAT_FAILURE_LOOP], undefined, '无错误工具 Span 时不应误报缺失');

  const belowThreshold = runM1Diagnostics({
    trace_id: 't2',
    spans: [toolError('edit_file', 'TS2345', 0), toolError('edit_file', 'TS2345', 1000), makeSpan({ kind: 'llm', finish_reason: 'stop', tokens: { input: 1 } })]
  });
  assert.equal(belowThreshold.diagnostics.length, 0, '2 次相同失败低于阈值 3 不应命中重复失败循环');

  const spreadReads = [0, 40000, 80000].map((offset, i) => makeSpan({ span_id: `${i}`.repeat(16), kind: 'tool', status: 'ok', name: 'read_file', offsetMs: offset, attributes: { anonymous_file_id: 'same_hash' } }));
  const spreadResult = detectRepeatedFileOrFanout(spreadReads);
  assert.equal(spreadResult.diagnostics.some((d) => d.trigger === 'repeated_file_read'), false, '跨越 60s 窗口的 3 次读取不应命中');

  const spansWithErrors = [0, 1000, 2000].map((offset) => toolError('edit_file', 'TS2345', offset));
  const three = spansWithErrors.map((s) => s.span_id);
  const snapshot = JSON.stringify(spansWithErrors);
  const first = runM1Diagnostics({ trace_id: 't3', spans: spansWithErrors });
  const second = runM1Diagnostics({ trace_id: 't3', spans: spansWithErrors });
  assert.deepEqual(first, second, '重复调用结果应深度相等');
  assert.equal(JSON.stringify(spansWithErrors), snapshot, '不得修改输入 Span');
  assert.deepEqual(first.diagnostics[0].span_ids, three);
  const annotated = annotateTimeInconsistency(spansWithErrors);
  assert.equal(annotated[0].started_at, spansWithErrors[0].started_at);
  assert.equal(typeof computeTimeInconsistency(spansWithErrors).max_ms, 'number');
});

test('[AC-002.2] 重复失败循环连续语义：同工具成功调用或不同错误类别会打断连续计数，不把正常迭代调试误报为循环', () => {
  const base = Date.UTC(2026, 11, 31, 10, 0, 0);
  const at = (offsetMs, overrides = {}) => makeSpan({ span_id: sid(), started_at: new Date(base + offsetMs).toISOString(), offsetMs: 0, ...overrides });
  const separatedBySuccess = [
    at(0, { tool_name: 'shell', status: 'error', error_category: 'COMMAND_FAILED' }),
    at(100, { tool_name: 'shell', status: 'ok' }),
    at(200, { tool_name: 'shell', status: 'error', error_category: 'COMMAND_FAILED' }),
    at(300, { tool_name: 'shell', status: 'ok' }),
    at(400, { tool_name: 'shell', status: 'error', error_category: 'COMMAND_FAILED' }),
    at(500, { tool_name: 'shell', status: 'ok' }),
    at(600, { tool_name: 'shell', status: 'error', error_category: 'COMMAND_FAILED' })
  ];
  const separated = detectRepeatFailureLoop(separatedBySuccess);
  assert.equal(separated.diagnostics.some((d) => d.trigger === 'repeat_failure_loop'), false, '每次失败后同工具成功调用已取得进展，不得判定为重复失败循环');
  assert.equal(separated.diagnostics.length, 0);

  const alternatingCategories = [
    at(0, { tool_name: 'edit_file', status: 'error', error_category: 'TS2345' }),
    at(1000, { tool_name: 'edit_file', status: 'error', error_category: 'TS2322' }),
    at(2000, { tool_name: 'edit_file', status: 'error', error_category: 'TS2345' })
  ];
  assert.equal(detectRepeatFailureLoop(alternatingCategories).diagnostics.length, 0, '不同错误类别交替且同类未连续达阈值不得命中');

  const consecutiveSameTool = [
    at(0, { tool_name: 'shell', status: 'error', error_category: 'COMMAND_FAILED' }),
    at(500, { tool_name: 'read_file', status: 'ok' }),
    at(1000, { tool_name: 'shell', status: 'error', error_category: 'COMMAND_FAILED' }),
    at(2000, { tool_name: 'shell', status: 'error', error_category: 'COMMAND_FAILED' })
  ];
  const consecutive = detectRepeatFailureLoop(consecutiveSameTool);
  assert.equal(consecutive.diagnostics.length, 1);
  assert.equal(consecutive.diagnostics[0].trigger, 'repeat_failure_loop');
  assert.equal(consecutive.diagnostics[0].observed.consecutive_failures, 3);
  assert.deepEqual(consecutive.diagnostics[0].span_ids, [consecutiveSameTool[0].span_id, consecutiveSameTool[2].span_id, consecutiveSameTool[3].span_id]);

  const crossTool = [
    at(0, { tool_name: 'shell', status: 'error', error_category: 'COMMAND_FAILED' }),
    at(1000, { tool_name: 'editor', status: 'error', error_category: 'COMMAND_FAILED' }),
    at(2000, { tool_name: 'shell', status: 'error', error_category: 'COMMAND_FAILED' })
  ];
  assert.equal(detectRepeatFailureLoop(crossTool).diagnostics.length, 0, '不同工具的失败不得合并计数');
});

test('[AC-002.2] 重复相同匿名动作：同一工具 action_hash 连续 ≥4 次命中 repeated_identical_action，3 次或动作变化不命中', () => {
  const base = Date.UTC(2026, 11, 31, 10, 0, 0);
  let n = 0;
  const actionSpan = (offsetMs, hash, tool = 'shell', status = 'ok') => {
    n += 1;
    return makeSpan({ span_id: (0x6b00000000000000n + BigInt(n)).toString(16), tool_name: tool, name: `derived.tool.${tool}`, status, kind: 'tool', started_at: new Date(base + offsetMs).toISOString(), offsetMs: 0, attributes: { action_hash: hash } });
  };
  const fourIdentical = [0, 1000, 2000, 3000].map((t) => actionSpan(t, 'a_same0001'));
  const hit = detectRepeatFailureLoop(fourIdentical);
  const diag = hit.diagnostics.find((d) => d.trigger === 'repeated_identical_action');
  assert.ok(diag, '连续 4 次相同动作应命中');
  assert.equal(diag.rule_id, M1_RULE_IDS.REPEAT_FAILURE_LOOP);
  assert.equal(diag.evidence_kind, '观测事实');
  assert.equal(diag.confidence, 'fact');
  assert.equal(diag.observed.tool_name, 'shell');
  assert.equal(diag.observed.repeat_count, 4);
  assert.equal(diag.threshold.consecutive_identical, 4);
  assert.deepEqual(diag.span_ids, fourIdentical.map((s) => s.span_id));

  const threeIdentical = [0, 1000, 2000].map((t) => actionSpan(t, 'a_same0002'));
  assert.equal(detectRepeatFailureLoop(threeIdentical).diagnostics.some((d) => d.trigger === 'repeated_identical_action'), false, '仅 3 次不达到阈值 4');

  const varying = [0, 1000, 2000, 3000].map((t, i) => actionSpan(t, `a_diff000${i}`));
  assert.equal(detectRepeatFailureLoop(varying).diagnostics.some((d) => d.trigger === 'repeated_identical_action'), false, '动作指纹变化不命中');

  const interleaved = [actionSpan(0, 'a_same0003'), actionSpan(1000, 'a_same0003'), actionSpan(1500, 'a_other001'), actionSpan(2000, 'a_same0003'), actionSpan(3000, 'a_same0003')];
  assert.equal(detectRepeatFailureLoop(interleaved).diagnostics.some((d) => d.trigger === 'repeated_identical_action'), false, '中间插入不同动作会打断连续计数');

  const differentTool = [actionSpan(0, 'a_same0004', 'shell'), actionSpan(1000, 'a_same0004', 'editor'), actionSpan(2000, 'a_same0004', 'shell'), actionSpan(3000, 'a_same0004', 'editor')];
  assert.equal(detectRepeatFailureLoop(differentTool).diagnostics.some((d) => d.trigger === 'repeated_identical_action'), false, '不同工具即使动作指纹相同也不合并');
});
