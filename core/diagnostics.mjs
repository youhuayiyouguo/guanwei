/**
 * 观微（Guanwei）确定性诊断引擎（ADR-002）。
 * 零外部模型依赖，纯函数、无副作用、稳定排序。
 *
 * 4 类规则：
 * 1. REPEAT_FAILURE_LOOP — 重复失败循环（观测事实）
 * 2. SLOW_BOTTLENECK     — 长耗时瓶颈（观测事实）
 * 3. LARGE_PAYLOAD       — 返回体超限（观测事实）
 * 4. TRACE_INCOMPLETE    — 不完整 Trace：缺失父节点 / 迟到乱序 / 循环引用（启发推断）
 */

export const RULE_IDS = Object.freeze({
  REPEAT_FAILURE_LOOP: 'REPEAT_FAILURE_LOOP',
  SLOW_BOTTLENECK: 'SLOW_BOTTLENECK',
  LARGE_PAYLOAD: 'LARGE_PAYLOAD',
  TRACE_INCOMPLETE: 'TRACE_INCOMPLETE'
});

export const EVIDENCE_KIND = Object.freeze({
  OBSERVED: '观测事实',
  INFERRED: '启发推断'
});

export const DEFAULT_RULES = Object.freeze([
  {
    ruleId: RULE_IDS.REPEAT_FAILURE_LOOP,
    ruleVersion: '1.0.0',
    severity: 'danger',
    evidenceKind: EVIDENCE_KIND.OBSERVED,
    enabled: true
  },
  {
    ruleId: RULE_IDS.SLOW_BOTTLENECK,
    ruleVersion: '1.0.0',
    severity: 'warn',
    evidenceKind: EVIDENCE_KIND.OBSERVED,
    enabled: true
  },
  {
    ruleId: RULE_IDS.LARGE_PAYLOAD,
    ruleVersion: '1.0.0',
    severity: 'warn',
    evidenceKind: EVIDENCE_KIND.OBSERVED,
    enabled: true
  },
  {
    ruleId: RULE_IDS.TRACE_INCOMPLETE,
    ruleVersion: '1.0.0',
    severity: 'warn',
    evidenceKind: EVIDENCE_KIND.INFERRED,
    enabled: true
  }
]);

export const DEFAULT_THRESHOLDS = Object.freeze({
  repeatFailureCount: 3,
  slowSpanMs: 8000,
  largePayloadBytes: 20000
});

const RULE_ALIASES = Object.freeze({
  repeatFailureLoop: RULE_IDS.REPEAT_FAILURE_LOOP,
  slowBottleneck: RULE_IDS.SLOW_BOTTLENECK,
  largePayload: RULE_IDS.LARGE_PAYLOAD,
  traceIncomplete: RULE_IDS.TRACE_INCOMPLETE
});

const SEVERITY_RANK = Object.freeze({ danger: 0, warn: 1, info: 2 });

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function compareStr(a, b) {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function spanIdOf(span) {
  return span && typeof span === 'object' ? span.id ?? span.span_id ?? '' : '';
}

function parentIdOf(span) {
  if (!span || typeof span !== 'object') return null;
  const raw = span.parentId ?? span.parent_span_id ?? span.parent_id ?? null;
  return raw === undefined || raw === '' ? null : raw;
}

function startMsOf(span) {
  if (!span || typeof span !== 'object') return null;
  if (typeof span.startMs === 'number' && Number.isFinite(span.startMs)) return span.startMs;
  if (typeof span.startedAtMs === 'number' && Number.isFinite(span.startedAtMs)) return span.startedAtMs;
  if (typeof span.started_at === 'string') {
    const parsed = Date.parse(span.started_at);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function durationMsOf(span) {
  if (!span || typeof span !== 'object') return 0;
  const raw = span.durationMs ?? span.duration_ms;
  return typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 ? raw : 0;
}

function toolNameOf(span) {
  if (!span || typeof span !== 'object') return null;
  const direct = span.toolName ?? span.tool_name;
  if (typeof direct === 'string' && direct.trim()) return direct.trim();
  const kind = span.kind;
  if ((kind === 'tool' || kind === 'skill_load') && typeof span.name === 'string' && span.name.trim()) {
    return span.name.trim();
  }
  return null;
}

function payloadBytesOf(span) {
  if (!span || typeof span !== 'object') return null;
  const raw = span.payloadBytes ?? span.payload_bytes ?? span.outputBytes;
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
}

function traceIdOf(span) {
  if (!span || typeof span !== 'object') return null;
  return span.traceId ?? span.trace_id ?? null;
}

function normalizeThresholds(thresholds) {
  const input = isPlainObject(thresholds) ? thresholds : {};
  const n = (value, fallback, min) =>
    typeof value === 'number' && Number.isFinite(value) ? Math.max(min, value) : fallback;
  return {
    repeatFailureCount: Math.floor(n(input.repeatFailureCount, DEFAULT_THRESHOLDS.repeatFailureCount, 1)),
    slowSpanMs: n(input.slowSpanMs, DEFAULT_THRESHOLDS.slowSpanMs, 0),
    largePayloadBytes: n(input.largePayloadBytes, DEFAULT_THRESHOLDS.largePayloadBytes, 0)
  };
}

function resolveRules(rules) {
  const map = new Map(DEFAULT_RULES.map((rule) => [rule.ruleId, { ...rule }]));
  const apply = (override) => {
    if (!isPlainObject(override)) return;
    const candidateId = override.ruleId || RULE_ALIASES[override.key] || override.key;
    const targetId = map.has(candidateId) ? candidateId : RULE_ALIASES[candidateId];
    if (!targetId || !map.has(targetId)) return;
    const current = map.get(targetId);
    const next = { ...current };
    if (typeof override.ruleVersion === 'string' && override.ruleVersion.trim()) next.ruleVersion = override.ruleVersion.trim();
    if (override.severity === 'danger' || override.severity === 'warn' || override.severity === 'info') next.severity = override.severity;
    if (override.evidenceKind === EVIDENCE_KIND.OBSERVED || override.evidenceKind === EVIDENCE_KIND.INFERRED) {
      next.evidenceKind = override.evidenceKind;
    }
    if (typeof override.enabled === 'boolean') next.enabled = override.enabled;
    map.set(targetId, next);
  };

  if (Array.isArray(rules)) {
    for (const override of rules) apply(override);
  } else if (isPlainObject(rules)) {
    for (const [key, override] of Object.entries(rules)) {
      apply(isPlainObject(override) ? { ...override, key } : { key, enabled: Boolean(override) });
    }
  }
  return map;
}

function makeDiagnostic(rule, payload) {
  const spanIds = [...payload.spanIds];
  const hit = payload.hit !== false;
  return {
    id: payload.id || `${rule.ruleId}:${spanIds.join('+')}`,
    ruleId: rule.ruleId,
    ruleVersion: rule.ruleVersion,
    severity: hit ? rule.severity : 'info',
    evidenceKind: rule.evidenceKind,
    title: payload.title,
    summary: payload.summary,
    spanIds,
    observed: payload.observed,
    threshold: payload.threshold,
    missingEvidenceReason: payload.missingEvidenceReason ?? null,
    hit,
    impact: typeof payload.impact === 'number' && Number.isFinite(payload.impact) ? payload.impact : 0,
    traceId: payload.traceId ?? null
  };
}

function detectRepeatFailureLoop(spans, rule, threshold) {
  const byTool = new Map();
  spans.forEach((span, index) => {
    const tool = toolNameOf(span);
    if (!tool) return;
    if (!byTool.has(tool)) byTool.set(tool, []);
    byTool.get(tool).push({ span, index, start: startMsOf(span) });
  });

  const diagnostics = [];
  for (const [tool, list] of byTool.entries()) {
    list.sort((a, b) => {
      const sa = a.start === null ? Number.POSITIVE_INFINITY : a.start;
      const sb = b.start === null ? Number.POSITIVE_INFINITY : b.start;
      if (sa !== sb) return sa - sb;
      return a.index - b.index;
    });
    let run = [];
    const flush = () => {
      if (run.length >= threshold) {
        const ids = run.map((item) => spanIdOf(item.span));
        const errorCategories = Array.from(
          new Set(run.map((item) => item.span.errorCategory ?? item.span.error_category ?? item.span.errorCode ?? null).filter(Boolean))
        );
        diagnostics.push(
          makeDiagnostic(rule, {
            spanIds: ids,
            observed: {
              toolName: tool,
              consecutiveFailures: run.length,
              errorCategories
            },
            threshold,
            impact: run.length,
            traceId: traceIdOf(run[0].span),
            title: `${tool} 连续失败 ${run.length} 次`,
            summary: `工具 ${tool} 在短时间内连续失败 ${run.length} 次（阈值 ${threshold}），形成重复失败循环。`
          })
        );
      }
      run = [];
    };
    for (const item of list) {
      if (item.span.status === 'error') {
        if (run.length > 0 && run[0].tool !== tool) flush();
        run.push({ ...item, tool });
      } else {
        flush();
      }
    }
    flush();
  }
  return diagnostics;
}

function detectSlowBottleneck(spans, rule, thresholdMs) {
  const diagnostics = [];
  for (const span of spans) {
    const durationMs = durationMsOf(span);
    if (durationMs < thresholdMs) continue;
    diagnostics.push(
      makeDiagnostic(rule, {
        spanIds: [spanIdOf(span)],
        observed: {
          durationMs,
          spanName: span.name ?? span.tool_name ?? spanIdOf(span),
          kind: span.kind ?? null
        },
        threshold: thresholdMs,
        impact: durationMs,
        traceId: traceIdOf(span),
        title: `${span.name ?? spanIdOf(span)} 耗时 ${durationMs}ms`,
        summary: `步骤「${span.name ?? spanIdOf(span)}」耗时 ${durationMs}ms，达到阈值 ${thresholdMs}ms 的长耗时瓶颈标准。`
      })
    );
  }
  return diagnostics;
}

function detectLargePayload(spans, rule, thresholdBytes) {
  const diagnostics = [];
  for (const span of spans) {
    const payloadBytes = payloadBytesOf(span);
    const id = spanIdOf(span);
    if (payloadBytes === null) {
      const kind = span.kind;
      if (kind !== 'tool' && kind !== 'skill_load' && kind !== 'unparsed_meta') continue;
      diagnostics.push(
        makeDiagnostic(rule, {
          id: `${rule.ruleId}:missing:${id}`,
          spanIds: [id],
          observed: { payloadBytes: null, issue: 'MISSING_PAYLOAD_BYTES' },
          threshold: thresholdBytes,
          missingEvidenceReason: 'MISSING_PAYLOAD_BYTES：该工具步骤未上报返回体字节数，不足以判定是否超限',
          hit: false,
          impact: 0,
          traceId: traceIdOf(span),
          title: `${span.name ?? id} 缺少返回体字节数`,
          summary: `步骤「${span.name ?? id}」未上报 payloadBytes，按证据不足处理而非判定超限。`
        })
      );
      continue;
    }
    if (payloadBytes < thresholdBytes) continue;
    diagnostics.push(
      makeDiagnostic(rule, {
        spanIds: [id],
        observed: {
          payloadBytes,
          spanName: span.name ?? id,
          kind: span.kind ?? null
        },
        threshold: thresholdBytes,
        impact: payloadBytes,
        traceId: traceIdOf(span),
        title: `${span.name ?? id} 返回体 ${payloadBytes} 字节`,
        summary: `步骤「${span.name ?? id}」返回体 ${payloadBytes} 字节，达到阈值 ${thresholdBytes} 字节，可能挤爆后续上下文。`
      })
    );
  }
  return diagnostics;
}

function detectTraceIncomplete(spans, rule) {
  const diagnostics = [];
  const idMap = new Map();
  for (const span of spans) {
    const id = spanIdOf(span);
    if (id && !idMap.has(id)) idMap.set(id, span);
  }

  // 先检测循环引用：环内节点只报告 CYCLE_REFERENCE，不再触发迟到/缺失分支
  const inCycle = new Set();
  const color = new Map();
  const seenCycles = new Set();
  for (const startId of idMap.keys()) {
    if (color.has(startId)) continue;
    const stack = [];
    const localIndex = new Map();
    let cursor = startId;
    while (cursor && idMap.has(cursor)) {
      if (color.get(cursor) === 2) break;
      if (localIndex.has(cursor)) {
        const cycleIds = stack.slice(localIndex.get(cursor)).sort(compareStr);
        const key = cycleIds.join(',');
        if (!seenCycles.has(key)) {
          seenCycles.add(key);
          for (const id of cycleIds) inCycle.add(id);
          const firstSpan = idMap.get(cycleIds[0]);
          diagnostics.push(
            makeDiagnostic(rule, {
              id: `${rule.ruleId}:cycle:${key}`,
              spanIds: cycleIds,
              observed: { issue: 'CYCLE_REFERENCE', cycleIds, cycleLength: cycleIds.length },
              threshold: 0,
              missingEvidenceReason: `父子引用成环（${cycleIds.join('、')}），已中断遍历以避免无限递归`,
              impact: cycleIds.length,
              traceId: traceIdOf(firstSpan),
              title: `循环引用：涉及 ${cycleIds.length} 个 Span`,
              summary: `检测到父子引用成环：${cycleIds.join(' → ')}，已安全中断遍历。`
            })
          );
        }
        break;
      }
      localIndex.set(cursor, stack.length);
      stack.push(cursor);
      const nextParent = parentIdOf(idMap.get(cursor));
      cursor = nextParent && idMap.has(nextParent) ? nextParent : null;
    }
    for (const id of stack) color.set(id, 2);
  }

  for (const span of spans) {
    const id = spanIdOf(span);
    const parentId = parentIdOf(span);
    if (!id || !parentId || parentId === id || inCycle.has(id)) continue;
    if (!idMap.has(parentId)) {
      diagnostics.push(
        makeDiagnostic(rule, {
          id: `${rule.ruleId}:missing_parent:${id}`,
          spanIds: [id],
          observed: { issue: 'MISSING_PARENT_SPAN', parentSpanId: parentId, spanId: id },
          threshold: 0,
          missingEvidenceReason: `父节点 ${parentId} 不在本次 Trace 中（缺失 parent_span_id 对应 Span），不伪造父节点`,
          impact: 0,
          traceId: traceIdOf(span),
          title: `断链缺口：${span.name ?? id} 缺少父 Span`,
          summary: `步骤「${span.name ?? id}」引用的父 Span ${parentId} 不存在，按断链缺口呈现，绝不伪造父节点。`
        })
      );
      continue;
    }
    const parentSpan = idMap.get(parentId);
    const childStart = startMsOf(span);
    const parentStart = startMsOf(parentSpan);
    if (childStart !== null && parentStart !== null && childStart < parentStart) {
      diagnostics.push(
        makeDiagnostic(rule, {
          id: `${rule.ruleId}:late_child:${id}`,
          spanIds: [id],
          observed: {
            issue: 'LATE_CHILD_SPAN',
            childStartMs: childStart,
            parentStartMs: parentStart,
            parentSpanId: parentId
          },
          threshold: 0,
          missingEvidenceReason: `子 Span 开始时间（${childStart}ms）早于父 Span（${parentStart}ms），属于迟到/乱序上报`,
          impact: 0,
          traceId: traceIdOf(span),
          title: `迟到乱序：${span.name ?? id} 早于父 Span 开始`,
          summary: `步骤「${span.name ?? id}」的开始时间早于其父 Span，可能存在迟到或时钟偏差。`
        })
      );
    }
  }

  return diagnostics;
}

/**
 * 运行全部确定性诊断规则。
 * @param {{ spans?: object[], rules?: object[] | object, thresholds?: object }} [input]
 * @returns {object[]} 稳定排序的诊断条目
 */
export function runDiagnostics(input = {}) {
  const spans = Array.isArray(input?.spans) ? input.spans.filter((s) => s && typeof s === 'object') : [];
  const thresholds = normalizeThresholds(input?.thresholds);
  const ruleMap = resolveRules(input?.rules ?? []);

  const diagnostics = [];

  const repeatRule = ruleMap.get(RULE_IDS.REPEAT_FAILURE_LOOP);
  if (repeatRule?.enabled) {
    diagnostics.push(...detectRepeatFailureLoop(spans, repeatRule, thresholds.repeatFailureCount));
  }
  const slowRule = ruleMap.get(RULE_IDS.SLOW_BOTTLENECK);
  if (slowRule?.enabled) {
    diagnostics.push(...detectSlowBottleneck(spans, slowRule, thresholds.slowSpanMs));
  }
  const payloadRule = ruleMap.get(RULE_IDS.LARGE_PAYLOAD);
  if (payloadRule?.enabled) {
    diagnostics.push(...detectLargePayload(spans, payloadRule, thresholds.largePayloadBytes));
  }
  const traceRule = ruleMap.get(RULE_IDS.TRACE_INCOMPLETE);
  if (traceRule?.enabled) {
    diagnostics.push(...detectTraceIncomplete(spans, traceRule));
  }

  diagnostics.sort((a, b) => {
    const sa = SEVERITY_RANK[a.severity] ?? 9;
    const sb = SEVERITY_RANK[b.severity] ?? 9;
    if (sa !== sb) return sa - sb;
    if (b.impact !== a.impact) return b.impact - a.impact;
    const ruleCmp = compareStr(a.ruleId, b.ruleId);
    if (ruleCmp !== 0) return ruleCmp;
    const spanCmp = compareStr(a.spanIds.join(','), b.spanIds.join(','));
    if (spanCmp !== 0) return spanCmp;
    return compareStr(a.id, b.id);
  });

  return diagnostics;
}
