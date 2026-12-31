/**
 * 观微（Guanwei）M1 — 内置高价值编程 Agent 故障规则（3 条）与时间倒挂检测。
 *
 * 稳定签名（纯函数、确定性、不修改入参）：
 * - detectRepeatFailureLoop(spans, options)      → { diagnostics, missing_evidence_reason }
 * - detectFinishReasonLength(spans)              → { diagnostics, missing_evidence_reason }
 * - detectRepeatedFileOrFanout(spans, options)   → { diagnostics, missing_evidence_reason }
 * - runM1Diagnostics({ traceId, spans }, options) → { trace_id, diagnostics, missing_evidence }
 * - computeTimeInconsistency(spans, options)      → { items, warnings, max_ms }
 * - annotateTimeInconsistency(spans, options)     → 新数组（附加 time_inconsistency_ms，不改原始时间戳）
 *
 * 每条诊断输出 Span 证据与事实/推断分级（evidence_kind: 观测事实 | 推断；confidence: fact | inferred）。
 */

export const M1_RULE_IDS = Object.freeze({
  REPEAT_FAILURE_LOOP: 'REPEAT_FAILURE_LOOP',
  FINISH_REASON_LENGTH: 'FINISH_REASON_LENGTH',
  REPEATED_FILE_OR_FANOUT: 'REPEATED_FILE_OR_FANOUT'
});

export const TIME_INCONSISTENCY_THRESHOLD_MS = 100;

const ARGUMENT_ERROR_RE = /^(INVALID_ARGUMENT|ARGUMENT|SCHEMA|TOOL_ARGS|TOOL_PARAMS|PARAMS?)/i;

function toTime(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const t = Date.parse(value);
    return Number.isFinite(t) ? t : null;
  }
  return null;
}

function spanLabel(span) {
  return String(span?.name || span?.tool_name || span?.span_id || 'unknown');
}

function sortSpanIds(spans) {
  return [...spans]
    .sort((a, b) => {
      const ta = toTime(a.started_at) ?? 0;
      const tb = toTime(b.started_at) ?? 0;
      if (ta !== tb) return ta - tb;
      return String(a.span_id).localeCompare(String(b.span_id));
    })
    .map((s) => s.span_id);
}

function baseDiagnostic(ruleId, trigger, severity, spans, observed, threshold, summary) {
  return {
    rule_id: ruleId,
    trigger,
    severity,
    span_ids: sortSpanIds(spans),
    evidence_kind: '观测事实',
    confidence: 'fact',
    observed,
    threshold,
    summary
  };
}

function sortDiagnostics(list) {
  return [...list].sort((a, b) => {
    const rank = { high: 0, medium: 1, low: 2 };
    const r = (rank[a.severity] ?? 9) - (rank[b.severity] ?? 9);
    if (r !== 0) return r;
    if (a.rule_id !== b.rule_id) return a.rule_id < b.rule_id ? -1 : 1;
    return String(a.span_ids[0] || '').localeCompare(String(b.span_ids[0] || ''));
  });
}

/**
 * 规则 ①：工具/参数异常或重复失败循环（YOU-6 Red-to-Green 修复后语义）。
 * - 触发 A（tool_argument_anomaly）：工具 Span 状态为 error 且 error_category 属于参数/Schema 校验类异常；
 * - 触发 B（repeat_failure_loop）：同一工具 + 同一 error_category 在该工具自身的调用序列中**连续**失败达到阈值
 *   （默认 3）；同工具一旦出现成功调用或错误类别变化即打断连续计数——正常迭代调试（失败→修改→再失败）不误报；
 *   其他工具的成功/失败不打断本工具的连续失败序列；
 * - 触发 C（repeated_identical_action）：同一工具携带相同的匿名动作指纹（attributes.action_hash）在工具调用序列中
 *   连续重复达到阈值（默认 4）；动作变化即打断——用于识别"反复执行同一动作"的循环，即使宿主未上报错误分类。
 */
export function detectRepeatFailureLoop(spans = [], { threshold = 3, identicalThreshold = 4 } = {}) {
  const list = (Array.isArray(spans) ? spans : []).filter((s) => s && typeof s === 'object');
  const toolSpans = list.filter((s) => s.kind === 'tool');
  if (!toolSpans.length) {
    return { diagnostics: [], missing_evidence_reason: 'no_tool_spans' };
  }
  const ordered = [...toolSpans].sort((a, b) => {
    const ta = toTime(a.started_at) ?? 0;
    const tb = toTime(b.started_at) ?? 0;
    if (ta !== tb) return ta - tb;
    return String(a.span_id).localeCompare(String(b.span_id));
  });
  const diagnostics = [];
  const errored = ordered.filter((s) => s.status === 'error');
  let missingReason = null;
  if (errored.length && errored.every((s) => !s.error_category)) {
    missingReason = 'error_category_missing';
  }
  for (const span of errored) {
    const category = String(span.error_category || '');
    if (category && ARGUMENT_ERROR_RE.test(category)) {
      diagnostics.push(
        baseDiagnostic(
          M1_RULE_IDS.REPEAT_FAILURE_LOOP,
          'tool_argument_anomaly',
          'high',
          [span],
          { tool_name: span.tool_name || spanLabel(span), error_category: category },
          { argument_error_patterns: ['INVALID_ARGUMENT', 'ARGUMENT_*', 'SCHEMA_*', 'TOOL_ARGS_*', 'TOOL_PARAMS_*'] },
          `工具「${span.tool_name || spanLabel(span)}」出现参数/Schema 异常：${category}`
        )
      );
    }
  }

  // 触发 B：按工具分别维护连续失败游程（成功调用或错误类别变化即重置）
  const failureRuns = new Map(); // tool -> { category, spans }
  for (const span of ordered) {
    const tool = span.tool_name || spanLabel(span);
    const isFailure = span.status === 'error';
    const category = isFailure ? String(span.error_category || 'UNKNOWN_ERROR') : null;
    const current = failureRuns.get(tool) || null;
    let next = current;
    if (!isFailure) {
      next = null;
    } else if (current && current.category === category) {
      next = { category, spans: [...current.spans, span] };
    } else {
      next = { category, spans: [span] };
    }
    if (next && next.spans.length >= threshold) {
      diagnostics.push(
        baseDiagnostic(
          M1_RULE_IDS.REPEAT_FAILURE_LOOP,
          'repeat_failure_loop',
          'high',
          next.spans,
          { tool_name: tool, error_category: next.category, consecutive_failures: next.spans.length },
          { consecutive_failures: threshold },
          `工具「${tool}」连续 ${next.spans.length} 次以相同错误 ${next.category} 失败且未取得进展，疑似重复失败循环`
        )
      );
      failureRuns.set(tool, null);
    } else {
      failureRuns.set(tool, next);
    }
  }

  // 触发 C：同一工具 + 相同匿名动作指纹连续重复（全局工具调用序列）
  let prevAction = null;
  let actionRun = [];
  for (const span of ordered) {
    const attrs = span.attributes || {};
    const actionHash = span.action_hash || attrs.action_hash || attrs.file_id_hash ? span.action_hash || attrs.action_hash : null;
    if (!actionHash) {
      prevAction = null;
      actionRun = [];
      continue;
    }
    const tool = span.tool_name || spanLabel(span);
    const key = `${tool}|${actionHash}`;
    if (prevAction === key) {
      actionRun.push(span);
    } else {
      prevAction = key;
      actionRun = [span];
    }
    if (actionRun.length === identicalThreshold) {
      diagnostics.push(
        baseDiagnostic(
          M1_RULE_IDS.REPEAT_FAILURE_LOOP,
          'repeated_identical_action',
          'high',
          actionRun,
          { tool_name: tool, action_hash: actionHash, repeat_count: actionRun.length },
          { consecutive_identical: identicalThreshold },
          `工具「${tool}」连续 ${actionRun.length} 次执行完全相同的动作（匿名指纹 ${actionHash}），疑似陷入重复动作循环`
        )
      );
      actionRun = [];
      prevAction = null;
    }
  }

  return { diagnostics: sortDiagnostics(diagnostics), missing_evidence_reason: diagnostics.length ? null : missingReason };
}

/**
 * 规则 ②：LLM 输出被 max_tokens 截断（finish_reason === 'length'）。
 */
export function detectFinishReasonLength(spans = []) {
  const list = (Array.isArray(spans) ? spans : []).filter((s) => s && typeof s === 'object');
  const llmSpans = list.filter((s) => s.kind === 'llm');
  if (!llmSpans.length) return { diagnostics: [], missing_evidence_reason: 'no_llm_spans' };
  const diagnostics = [];
  for (const span of llmSpans) {
    const finish = typeof span.finish_reason === 'string' ? span.finish_reason.toLowerCase() : '';
    if (finish === 'length' || finish === 'max_tokens') {
      diagnostics.push(
        baseDiagnostic(
          M1_RULE_IDS.FINISH_REASON_LENGTH,
          'finish_reason_length',
          'high',
          [span],
          { finish_reason: span.finish_reason, model: span.model || null, output_tokens: span.tokens?.output ?? null },
          { finish_reason: ['length'] },
          `模型响应被长度上限截断（finish_reason=${span.finish_reason}），输出可能不完整`
        )
      );
      continue;
    }
    if (!finish) {
      const attrs = span.attributes || {};
      const maxTokens = Number(attrs['gen_ai.request.max_tokens'] ?? attrs.max_tokens);
      const outputTokens = span.tokens && typeof span.tokens.output === 'number' ? span.tokens.output : null;
      if (Number.isFinite(maxTokens) && maxTokens > 0 && outputTokens !== null && outputTokens >= maxTokens) {
        diagnostics.push({
          rule_id: M1_RULE_IDS.FINISH_REASON_LENGTH,
          trigger: 'token_limit_heuristic',
          severity: 'medium',
          span_ids: [span.span_id],
          evidence_kind: '推断',
          confidence: 'inferred',
          observed: { finish_reason: null, output_tokens: outputTokens, max_tokens: maxTokens, model: span.model || null },
          threshold: { output_tokens_at_least_max_tokens: maxTokens },
          summary: `未上报 finish_reason，但输出 Token（${outputTokens}）已达到 max_tokens（${maxTokens}），推断可能发生长度截断`
        });
      }
    }
  }
  const missing = diagnostics.length ? null : llmSpans.every((s) => !s.finish_reason) ? 'finish_reason_missing' : null;
  return { diagnostics: sortDiagnostics(diagnostics), missing_evidence_reason: missing };
}

function anonymousFileId(span) {
  const attrs = span.attributes || {};
  return span.anonymous_file_id || attrs.anonymous_file_id || attrs.file_id_hash || null;
}

/**
 * 规则 ③：短时间反复读同一匿名文件标识（默认窗口 60s 内 ≥3 次）或子调用扇出异常（单个父节点直接子 Span 数 > 5）。
 * 仅使用匿名文件标识（哈希/代号），不读取任何真实路径或文件内容。
 */
export function detectRepeatedFileOrFanout(spans = [], { fileThreshold = 3, windowMs = 60000, fanoutThreshold = 5 } = {}) {
  const list = (Array.isArray(spans) ? spans : []).filter((s) => s && typeof s === 'object');
  const diagnostics = [];
  const toolSpans = list.filter((s) => s.kind === 'tool');
  if (!toolSpans.length) {
    const fan = detectFanout(list, fanoutThreshold);
    return {
      diagnostics: sortDiagnostics(fan),
      missing_evidence_reason: fan.length ? null : 'no_tool_spans'
    };
  }
  const withFileId = toolSpans.filter((s) => anonymousFileId(s));
  if (!withFileId.length) {
    const fan = detectFanout(list, fanoutThreshold);
    return {
      diagnostics: sortDiagnostics(fan),
      missing_evidence_reason: fan.length ? null : 'file_identifier_missing'
    };
  }
  const byFile = new Map();
  for (const span of withFileId) {
    const id = String(anonymousFileId(span));
    if (!byFile.has(id)) byFile.set(id, []);
    byFile.get(id).push(span);
  }
  for (const [fileId, group] of byFile) {
    const timed = group
      .map((span) => ({ span, t: toTime(span.started_at) }))
      .filter((item) => item.t !== null)
      .sort((a, b) => a.t - b.t);
    if (timed.length < fileThreshold) continue;
    for (let i = 0; i + fileThreshold - 1 < timed.length; i += 1) {
      const windowItems = timed.slice(i, i + fileThreshold);
      const spanMs = windowItems[windowItems.length - 1].t - windowItems[0].t;
      if (spanMs <= windowMs) {
        diagnostics.push(
          baseDiagnostic(
            M1_RULE_IDS.REPEATED_FILE_OR_FANOUT,
            'repeated_file_read',
            'medium',
            windowItems.map((item) => item.span),
            { anonymous_file_id: fileId, read_count: fileThreshold, window_ms: spanMs },
            { read_count: fileThreshold, window_ms: windowMs },
            `短时间（${spanMs}ms）内反复读取同一匿名文件标识 ${fileId} 共 ${fileThreshold} 次，疑似循环重复读文件`
          )
        );
        break;
      }
    }
  }
  diagnostics.push(...detectFanout(list, fanoutThreshold));
  return { diagnostics: sortDiagnostics(diagnostics), missing_evidence_reason: null };
}

function detectFanout(list, fanoutThreshold) {
  const byParent = new Map();
  for (const span of list) {
    if (!span.parent_span_id) continue;
    if (!byParent.has(span.parent_span_id)) byParent.set(span.parent_span_id, []);
    byParent.get(span.parent_span_id).push(span);
  }
  const out = [];
  for (const [parentId, children] of byParent) {
    if (children.length > fanoutThreshold && children.some((c) => c.kind === 'subagent')) {
      const parent = list.find((s) => s.span_id === parentId) || { span_id: parentId, name: parentId };
      out.push(
        baseDiagnostic(
          M1_RULE_IDS.REPEATED_FILE_OR_FANOUT,
          'subagent_fanout',
          'medium',
          [parent, ...children],
          { parent_span_id: parentId, parent_name: spanLabel(parent), child_count: children.length, subagent_child_count: children.filter((c) => c.kind === 'subagent').length },
          { max_children: fanoutThreshold },
          `子调用扇出异常：${spanLabel(parent)} 直接派发 ${children.length} 个子 Span（含子 Agent），超过阈值 ${fanoutThreshold}`
        )
      );
    }
  }
  return out;
}

/**
 * 聚合运行全部内置规则。返回 { trace_id, diagnostics, missing_evidence }。
 */
export function runM1Diagnostics(input = {}, options = {}) {
  const spans = Array.isArray(input?.spans) ? input.spans : [];
  const traceId = input?.trace_id || input?.traceId || null;
  const results = [
    detectRepeatFailureLoop(spans, options.repeat || {}),
    detectFinishReasonLength(spans),
    detectRepeatedFileOrFanout(spans, options.fileOrFanout || {})
  ];
  const ruleIds = [M1_RULE_IDS.REPEAT_FAILURE_LOOP, M1_RULE_IDS.FINISH_REASON_LENGTH, M1_RULE_IDS.REPEATED_FILE_OR_FANOUT];
  const diagnostics = sortDiagnostics(results.flatMap((r) => r.diagnostics));
  const missing_evidence = results
    .map((r, idx) => (r.missing_evidence_reason ? { rule_id: ruleIds[idx], reason: r.missing_evidence_reason } : null))
    .filter(Boolean);
  return { trace_id: traceId, diagnostics, missing_evidence };
}

/**
 * 时间倒挂检测：子 Span 起始时间早于父 Span 超过 thresholdMs（默认 100ms，严格大于）时记录 time_inconsistency_ms。
 * 绝不修改原始时间戳。
 */
export function computeTimeInconsistency(spans = [], { thresholdMs = TIME_INCONSISTENCY_THRESHOLD_MS } = {}) {
  const list = (Array.isArray(spans) ? spans : []).filter((s) => s && typeof s === 'object');
  const byId = new Map(list.map((s) => [s.span_id, s]));
  const items = [];
  const warnings = [];
  let maxMs = 0;
  for (const span of list) {
    const parentId = span.parent_span_id;
    const parent = parentId ? byId.get(parentId) : null;
    const childStart = toTime(span.started_at);
    const parentStart = parent ? toTime(parent.started_at) : null;
    if (!parent || childStart === null || parentStart === null) {
      items.push({ span_id: span.span_id, parent_span_id: parentId || null, time_inconsistency_ms: null, warning: false });
      continue;
    }
    const inversion = parentStart - childStart;
    const warning = inversion > thresholdMs;
    const value = inversion > 0 ? inversion : 0;
    items.push({ span_id: span.span_id, parent_span_id: parentId, time_inconsistency_ms: warning ? value : 0, warning });
    if (warning) {
      warnings.push({ span_id: span.span_id, parent_span_id: parentId, time_inconsistency_ms: value, parent_name: parent.name || null, span_name: span.name || null });
      if (value > maxMs) maxMs = value;
    }
  }
  warnings.sort((a, b) => b.time_inconsistency_ms - a.time_inconsistency_ms);
  return { items, warnings, max_ms: maxMs, threshold_ms: thresholdMs };
}

export function annotateTimeInconsistency(spans = [], options = {}) {
  const { items } = computeTimeInconsistency(spans, options);
  const byId = new Map(items.map((item) => [item.span_id, item]));
  return (Array.isArray(spans) ? spans : []).map((span) => {
    const info = byId.get(span.span_id);
    return {
      ...span,
      time_inconsistency_ms: info ? info.time_inconsistency_ms : null,
      time_inconsistency_warning: info ? info.warning : false
    };
  });
}
