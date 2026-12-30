import test from 'node:test';
import assert from 'node:assert/strict';
import {
  runDiagnostics,
  RULE_IDS,
  DEFAULT_RULES,
  DEFAULT_THRESHOLDS,
  EVIDENCE_KIND
} from '../web/src/core/diagnostics.mjs';

function span(overrides = {}) {
  return {
    id: 'sp_01',
    parentId: null,
    name: 'tool step',
    kind: 'tool',
    toolName: 'edit_file',
    startMs: 0,
    durationMs: 100,
    status: 'ok',
    ...overrides
  };
}

function failSpan(id, startMs, toolName = 'edit_file', overrides = {}) {
  return span({
    id,
    name: `${toolName} (${id})`,
    toolName,
    startMs,
    durationMs: 300,
    status: 'error',
    errorCategory: 'TS2345',
    ...overrides
  });
}

test('[AC-003.1] 重复失败循环在阈值等值边界命中，少 1 次不命中', () => {
  const three = runDiagnostics({
    spans: [failSpan('a1', 0), failSpan('a2', 500), failSpan('a3', 1000)]
  });
  const loop = three.find((d) => d.ruleId === RULE_IDS.REPEAT_FAILURE_LOOP);
  assert.ok(loop, '3 次连续失败应命中');
  assert.equal(loop.severity, 'danger');
  assert.equal(loop.evidenceKind, EVIDENCE_KIND.OBSERVED);
  assert.equal(loop.threshold, DEFAULT_THRESHOLDS.repeatFailureCount);
  assert.deepEqual(loop.spanIds, ['a1', 'a2', 'a3']);
  assert.equal(loop.observed.toolName, 'edit_file');
  assert.equal(loop.observed.consecutiveFailures, 3);
  assert.equal(loop.missingEvidenceReason, null);
  assert.match(loop.ruleVersion, /^\d+\.\d+\.\d+$/);

  const two = runDiagnostics({ spans: [failSpan('b1', 0), failSpan('b2', 500)] });
  assert.equal(two.some((d) => d.ruleId === RULE_IDS.REPEAT_FAILURE_LOOP), false);

  const customThreshold = runDiagnostics({
    spans: [failSpan('c1', 0), failSpan('c2', 500)],
    thresholds: { repeatFailureCount: 2 }
  });
  assert.equal(customThreshold.filter((d) => d.ruleId === RULE_IDS.REPEAT_FAILURE_LOOP).length, 1);
});

test('[AC-003.1] 成功步骤打断连续失败序列', () => {
  const spans = [
    failSpan('d1', 0),
    failSpan('d2', 400),
    span({ id: 'd3', name: 'edit_file ok', toolName: 'edit_file', startMs: 800, durationMs: 200, status: 'ok' }),
    failSpan('d4', 1200)
  ];
  const diagnostics = runDiagnostics({ spans });
  assert.equal(diagnostics.some((d) => d.ruleId === RULE_IDS.REPEAT_FAILURE_LOOP), false);
});

test('[AC-003.2] 长耗时瓶颈在阈值等值边界命中，少 1ms 不命中', () => {
  const hit = runDiagnostics({ spans: [span({ id: 'slow1', startMs: 0, durationMs: 8000 })] });
  const slow = hit.find((d) => d.ruleId === RULE_IDS.SLOW_BOTTLENECK);
  assert.ok(slow);
  assert.equal(slow.severity, 'warn');
  assert.equal(slow.evidenceKind, EVIDENCE_KIND.OBSERVED);
  assert.deepEqual(slow.spanIds, ['slow1']);
  assert.equal(slow.observed.durationMs, 8000);
  assert.equal(slow.threshold, 8000);

  const miss = runDiagnostics({ spans: [span({ id: 'slow2', startMs: 0, durationMs: 7999 })] });
  assert.equal(miss.some((d) => d.ruleId === RULE_IDS.SLOW_BOTTLENECK), false);
});

test('[AC-003.3] 返回体超限阈值命中，缺值不误判并给出缺失证据原因', () => {
  const hit = runDiagnostics({ spans: [span({ id: 'big1', payloadBytes: 20000 })] });
  const large = hit.find((d) => d.ruleId === RULE_IDS.LARGE_PAYLOAD);
  assert.ok(large);
  assert.equal(large.evidenceKind, EVIDENCE_KIND.OBSERVED);
  assert.equal(large.observed.payloadBytes, 20000);
  assert.equal(large.threshold, 20000);
  assert.equal(large.missingEvidenceReason, null);

  const miss = runDiagnostics({ spans: [span({ id: 'big2', payloadBytes: 19999 })] });
  assert.equal(miss.some((d) => d.ruleId === RULE_IDS.LARGE_PAYLOAD), false);

  const missing = runDiagnostics({ spans: [span({ id: 'tool_no_payload', payloadBytes: undefined })] });
  const missingEntries = missing.filter((d) => d.ruleId === RULE_IDS.LARGE_PAYLOAD);
  assert.equal(missingEntries.length, 1);
  assert.equal(missingEntries[0].hit, false);
  assert.equal(missingEntries[0].severity, 'info');
  assert.equal(typeof missingEntries[0].missingEvidenceReason, 'string');
  assert.ok(missingEntries[0].missingEvidenceReason.length > 0);

  const llmNoPayload = runDiagnostics({ spans: [span({ id: 'llm1', kind: 'llm', toolName: null, payloadBytes: undefined })] });
  assert.equal(llmNoPayload.some((d) => d.ruleId === RULE_IDS.LARGE_PAYLOAD), false);
});

test('[AC-003.4] 不完整 Trace 分别报告缺父、迟到与成环，且不伪造父节点', () => {
  const spans = [
    span({ id: 'root1', parentId: null, name: 'root', startMs: 1000, durationMs: 500, kind: 'llm', toolName: null }),
    span({ id: 'orphan1', parentId: 'ghost_parent', name: 'orphan', startMs: 1200, durationMs: 200 }),
    span({ id: 'late1', parentId: 'root1', name: 'late child', startMs: 900, durationMs: 100 }),
    span({ id: 'cyc_a', parentId: 'cyc_b', name: 'cycle a', startMs: 0, durationMs: 50 }),
    span({ id: 'cyc_b', parentId: 'cyc_a', name: 'cycle b', startMs: 10, durationMs: 50 })
  ];
  const snapshot = JSON.stringify(spans);
  const diagnostics = runDiagnostics({ spans });
  const incomplete = diagnostics.filter((d) => d.ruleId === RULE_IDS.TRACE_INCOMPLETE);
  const missingParent = incomplete.find((d) => d.observed.issue === 'MISSING_PARENT_SPAN');
  const late = incomplete.find((d) => d.observed.issue === 'LATE_CHILD_SPAN');
  const cycle = incomplete.find((d) => d.observed.issue === 'CYCLE_REFERENCE');

  assert.ok(missingParent, '应报告缺失父节点');
  assert.deepEqual(missingParent.spanIds, ['orphan1']);
  assert.equal(missingParent.observed.parentSpanId, 'ghost_parent');
  assert.ok(missingParent.missingEvidenceReason.includes('ghost_parent'));
  assert.equal(missingParent.evidenceKind, EVIDENCE_KIND.INFERRED);

  assert.ok(late, '应报告迟到乱序');
  assert.deepEqual(late.spanIds, ['late1']);
  assert.equal(late.observed.issue, 'LATE_CHILD_SPAN');
  assert.ok(late.missingEvidenceReason.length > 0);

  assert.ok(cycle, '应报告循环引用');
  assert.deepEqual(cycle.spanIds, ['cyc_a', 'cyc_b']);
  assert.equal(cycle.observed.issue, 'CYCLE_REFERENCE');
  assert.ok(cycle.missingEvidenceReason.length > 0);

  assert.equal(JSON.stringify(spans), snapshot, '诊断不得改写原始 Span 父引用');
  assert.equal(spans.find((s) => s.id === 'orphan1').parentId, 'ghost_parent');
});

test('[AC-003.5] 输出稳定排序、字段完整且不修改入参', () => {
  const spans = Object.freeze([
    Object.freeze(span({ id: 's_slow', startMs: 0, durationMs: 12000 })),
    Object.freeze(span({ id: 's_big', startMs: 0, durationMs: 500, payloadBytes: 90000 })),
    Object.freeze(failSpan('f1', 2000)),
    Object.freeze(failSpan('f2', 2500)),
    Object.freeze(failSpan('f3', 3000)),
    Object.freeze(span({ id: 'late_x', parentId: 's_slow', startMs: 0, durationMs: 10 }))
  ]);
  const first = runDiagnostics({ spans });
  const second = runDiagnostics({ spans });
  assert.deepEqual(first, second);

  const requiredFields = [
    'ruleId',
    'ruleVersion',
    'severity',
    'evidenceKind',
    'spanIds',
    'observed',
    'threshold',
    'missingEvidenceReason'
  ];
  for (const diag of first) {
    for (const field of requiredFields) {
      assert.ok(Object.prototype.hasOwnProperty.call(diag, field), `缺少字段 ${field}`);
    }
  }
  const rank = { danger: 0, warn: 1, info: 2 };
  for (let i = 1; i < first.length; i += 1) {
    const prev = first[i - 1];
    const cur = first[i];
    const prevRank = rank[prev.severity];
    const curRank = rank[cur.severity];
    assert.ok(prevRank <= curRank, '严重级别应升序稳定排列');
    if (prevRank === curRank && prev.ruleId === cur.ruleId) {
      assert.ok(prev.impact >= cur.impact, '同规则内影响量应降序');
    }
  }
  assert.equal(first[0].ruleId, RULE_IDS.REPEAT_FAILURE_LOOP);
  assert.equal(first[0].severity, 'danger');
});

test('[AC-003.5] 支持通过 rules 覆盖规则版本与禁用规则', () => {
  const spans = [failSpan('r1', 0), failSpan('r2', 100), failSpan('r3', 200), span({ id: 'r4', toolName: 'other_tool', startMs: 5000, durationMs: 9000 })];
  const custom = runDiagnostics({
    spans,
    rules: [
      { ruleId: RULE_IDS.REPEAT_FAILURE_LOOP, ruleVersion: '2.1.0' },
      { ruleId: RULE_IDS.SLOW_BOTTLENECK, enabled: false }
    ]
  });
  const loop = custom.find((d) => d.ruleId === RULE_IDS.REPEAT_FAILURE_LOOP);
  assert.equal(loop.ruleVersion, '2.1.0');
  assert.equal(custom.some((d) => d.ruleId === RULE_IDS.SLOW_BOTTLENECK), false);
  assert.equal(DEFAULT_RULES.length, 4);
});
