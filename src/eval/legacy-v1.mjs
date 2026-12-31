/**
 * 观微（Guanwei）M1 Ground Truth — 规则修复前基线（v1）预测器，仅用于报告中「修复前 vs 修复后」对比。
 *
 * v1 REPEAT_FAILURE_LOOP 语义：同一工具 + 同一 error_category 在整条 Trace 内**累计**失败次数 ≥ 3（不要求连续）；
 * 不做连续相同匿名动作（action_hash）检测。规则②③与当前实现一致。
 * 该预测器不用于生产诊断，仅供离线评测复现修复前指标。
 */

import { detectFinishReasonLength, detectRepeatedFileOrFanout } from '../diagnostics/diagnostics.mjs';

const ARG_RE = /^(INVALID_ARGUMENT|ARGUMENT|SCHEMA|TOOL_ARGS|TOOL_PARAMS|PARAMS?)/i;

function detectRepeatFailureLoopV1(spans = [], { threshold = 3 } = {}) {
  const toolSpans = (Array.isArray(spans) ? spans : []).filter((s) => s && s.kind === 'tool');
  if (!toolSpans.length) return { diagnostics: [], missing_evidence_reason: 'no_tool_spans' };
  const diagnostics = [];
  const errored = toolSpans.filter((s) => s.status === 'error');
  for (const span of errored) {
    const category = String(span.error_category || '');
    if (category && ARG_RE.test(category)) {
      diagnostics.push({ rule_id: 'REPEAT_FAILURE_LOOP', trigger: 'tool_argument_anomaly', severity: 'high', span_ids: [span.span_id], evidence_kind: '观测事实', confidence: 'fact' });
    }
  }
  const groups = new Map();
  for (const span of errored) {
    const key = `${span.tool_name || span.name || 'unknown'}::${span.error_category || 'UNKNOWN_ERROR'}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(span);
  }
  for (const ids of groups.values()) {
    if (ids.length >= threshold) {
      diagnostics.push({ rule_id: 'REPEAT_FAILURE_LOOP', trigger: 'repeat_failure_loop', severity: 'high', span_ids: ids.map((s) => s.span_id), evidence_kind: '观测事实', confidence: 'fact' });
    }
  }
  return { diagnostics, missing_evidence_reason: diagnostics.length ? null : errored.every((s) => !s.error_category) ? 'error_category_missing' : null };
}

export function predictWithLegacyV1(sample) {
  const spans = sample.spans || [];
  const results = [detectRepeatFailureLoopV1(spans), detectFinishReasonLength(spans), detectRepeatedFileOrFanout(spans)];
  const diagnostics = results.flatMap((result) => result.diagnostics);
  return {
    diagnostics,
    ruleIds: new Set(diagnostics.map((diag) => diag.rule_id)),
    missing_evidence: []
  };
}
