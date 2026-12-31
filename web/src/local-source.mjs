/**
 * 观微（Guanwei）M1 — 工作台「真实本机」只读数据源适配器（零第三方依赖，纯函数可单测）。
 *
 * 仅在 index.html 的 <meta name="guanwei-local-api" content="available"> 时视为本机 API 可用；
 * 静态预览 / GitHub Pages 下标记为 auto，工作台不发任何 API 请求，零 404 优雅降级为内置示例。
 * 所有请求均为同源相对路径 ./api/*（无外部 URL，受严格 CSP connect-src 'self' 约束）。
 */

export const LOCAL_API_META_NAME = 'guanwei-local-api';
export const DEVICE_POLICY_LABEL = '按采集设备统计（非跨设备自然人归并）';

export function isLocalApiAvailable(doc) {
  if (!doc || typeof doc.querySelector !== 'function') return false;
  const meta = doc.querySelector(`meta[name="${LOCAL_API_META_NAME}"]`);
  return Boolean(meta && String(meta.getAttribute('content') || '').trim() === 'available');
}

export async function fetchJson(url, { fetchImpl = globalThis.fetch, timeoutMs = 4000 } = {}) {
  if (typeof fetchImpl !== 'function') throw new Error('fetch 不可用');
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const response = await fetchImpl(url, { method: 'GET', headers: { accept: 'application/json' }, cache: 'no-store', ...(controller ? { signal: controller.signal } : {}) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json();
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function fetchLocalTraces({ limit = 50, cursor = null, fetchImpl } = {}) {
  const query = cursor ? `?limit=${limit}&cursor=${encodeURIComponent(cursor)}` : `?limit=${limit}`;
  return fetchJson(`./api/traces${query}`, { fetchImpl });
}

export function fetchLocalTrace(traceId, { fetchImpl } = {}) {
  return fetchJson(`./api/traces/${encodeURIComponent(traceId)}`, { fetchImpl });
}

export function fetchLocalRegressions({ fetchImpl } = {}) {
  return fetchJson('./api/regressions', { fetchImpl }).then((data) => (Array.isArray(data?.items) ? data.items : []));
}

function fmtMsLocal(ms) {
  if (ms >= 1000) return `${(ms / 1000).toFixed(2)}s`;
  return `${Math.round(ms)}ms`;
}

function toMs(value) {
  const t = Date.parse(value);
  return Number.isFinite(t) ? t : 0;
}

function formatRelative(iso) {
  const t = toMs(iso);
  if (!t) return '—';
  const diffSec = Math.max(0, Math.round((Date.now() - t) / 1000));
  if (diffSec < 60) return `${diffSec} 秒前`;
  if (diffSec < 3600) return `${Math.round(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.round(diffSec / 3600)} 小时前`;
  return `${Math.round(diffSec / 86400)} 天前`;
}

function formatClock(iso) {
  const t = toMs(iso);
  if (!t) return '—';
  const d = new Date(t);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function mapUnparsedMeta(meta) {
  if (!meta || typeof meta !== 'object') return null;
  const entries = Array.isArray(meta.entries) ? meta.entries : [];
  return {
    adapter_version: meta.adapter_version || 'unknown',
    parse_error_code: meta.parse_error_code || 'UNKNOWN_FIELDS_DROPPED',
    unknown_fields: entries.map((entry) => ({
      key_path: entry.key_path,
      value_type: entry.value_type,
      byte_size: entry.byte_size,
      location: entry.location,
      parse_error_code: entry.parse_error_code
    }))
  };
}

export function buildRedactionStats(span) {
  const entries = Array.isArray(span?.unparsed_meta?.entries) ? span.unparsed_meta.entries : [];
  const stripped = entries.filter((entry) => String(entry.parse_error_code || '').includes('STRIPPED'));
  const droppedFields = stripped.map((entry) => entry.key_path);
  const rawBytesBlocked = stripped.reduce((sum, entry) => sum + (Number(entry.byte_size) || 0), 0);
  return {
    droppedFields: droppedFields.length ? droppedFields : ['（本步未发现被拦截正文键）'],
    keptMetaKeys: Object.keys(span?.attributes || {}).length,
    rawBytesBlocked
  };
}

function buildSpanSummary(span) {
  const parts = [`真实 OTLP Span（${span.kind || 'unknown'}）`, `状态 ${span.status || 'ok'}`];
  if (span.tool_name) parts.push(`工具 ${span.tool_name}`);
  if (span.error_category) parts.push(`错误 ${span.error_category}`);
  if (span.finish_reason) parts.push(`finish_reason=${span.finish_reason}`);
  parts.push(`耗时 ${fmtMsLocal(Number(span.duration_ms) || 0)}`);
  parts.push('默认无正文（metadata-only）');
  return parts.join(' · ');
}

function normalizeKind(kind) {
  if (kind === 'llm' || kind === 'tool' || kind === 'subagent' || kind === 'skill_load') return kind;
  return 'tool';
}

export function computeSpanDepths(spans) {
  const byId = new Map(spans.map((span) => [span.span_id, span]));
  const depthCache = new Map();
  const depthOf = (span, guard = 0) => {
    if (!span) return 0;
    if (depthCache.has(span.span_id)) return depthCache.get(span.span_id);
    const parent = span.parent_span_id ? byId.get(span.parent_span_id) : null;
    const depth = parent && guard < 32 ? depthOf(parent, guard + 1) + 1 : 0;
    depthCache.set(span.span_id, depth);
    return depth;
  };
  const map = new Map();
  for (const span of spans) map.set(span.span_id, depthOf(span));
  return map;
}

export function mapSpansToWorkbench(spans = [], diagnostics = []) {
  const list = Array.isArray(spans) ? spans : [];
  const sorted = [...list].sort((a, b) => {
    const ta = toMs(a.started_at);
    const tb = toMs(b.started_at);
    if (ta !== tb) return ta - tb;
    return String(a.span_id).localeCompare(String(b.span_id));
  });
  const depths = computeSpanDepths(sorted);
  const evidenceIds = new Set();
  for (const diag of Array.isArray(diagnostics) ? diagnostics : []) {
    for (const id of diag.span_ids || []) evidenceIds.add(id);
  }
  const traceStart = sorted.length ? toMs(sorted[0].started_at) : 0;
  return sorted.map((span) => ({
    id: span.span_id,
    parentId: span.parent_span_id || null,
    depth: depths.get(span.span_id) || 0,
    kind: normalizeKind(span.kind),
    name: span.name || span.tool_name || span.kind || span.span_id,
    startMs: Math.max(0, toMs(span.started_at) - traceStart),
    durationMs: Number(span.duration_ms) || 0,
    status: span.status === 'warn' || span.status === 'error' ? span.status : 'ok',
    tokensIn: span.tokens && typeof span.tokens.input === 'number' ? span.tokens.input : null,
    tokensOut: span.tokens && typeof span.tokens.output === 'number' ? span.tokens.output : null,
    costCny: null,
    model: span.model || null,
    isEvidence: evidenceIds.has(span.span_id),
    timeInconsistencyMs: Number(span.time_inconsistency_ms) > 0 ? Number(span.time_inconsistency_ms) : 0,
    summary: buildSpanSummary(span),
    errorCode: span.error_category || null,
    fieldSources: span.field_sources || null,
    unparsedMeta: mapUnparsedMeta(span.unparsed_meta),
    redactionStats: buildRedactionStats(span)
  }));
}

function totalTokens(spans = []) {
  const totals = { input: 0, output: 0, cache_read: 0, cache_write: 0, reasoning: 0 };
  for (const span of spans) {
    for (const key of Object.keys(totals)) {
      const value = span.tokens ? span.tokens[key] : null;
      if (typeof value === 'number' && Number.isFinite(value) && value > 0) totals[key] += value;
    }
  }
  return totals.input + totals.output + totals.cache_read + totals.cache_write + totals.reasoning;
}

function traceDurationMs(spans = []) {
  let minStart = null;
  let maxEnd = null;
  for (const span of spans) {
    const start = toMs(span.started_at);
    if (!start) continue;
    const end = start + (Number(span.duration_ms) || 0);
    if (minStart === null || start < minStart) minStart = start;
    if (maxEnd === null || end > maxEnd) maxEnd = end;
  }
  return minStart !== null && maxEnd !== null ? Math.max(0, maxEnd - minStart) : 0;
}

function issueTagFor(item, diagnostics = []) {
  const blocking = diagnostics.filter((d) => d.severity === 'high');
  if (blocking.length) return `阻断规则 ${blocking[0].rule_id}`;
  if (item.status === 'error' || (item.error_count || 0) > 0) return `${item.error_count || 1} 个错误步骤`;
  if (diagnostics.length) return `告警 ${diagnostics[0].rule_id}`;
  if ((item.time_inconsistency_ms || 0) > 0) return '时间倒挂告警';
  return '运行平稳';
}

function mapCostFields(cost) {
  const amount = cost && typeof cost.amount === 'number' ? cost.amount : null;
  return {
    costCny: amount,
    costCurrency: cost?.currency || 'CNY',
    costCompleteness: cost?.completeness ?? null,
    cost: cost || null
  };
}

export function mapTraceListItemToRun(item) {
  const status = item.status === 'error' || (item.error_count || 0) > 0 ? 'error' : (item.diagnostics_count || 0) > 0 || (item.time_inconsistency_ms || 0) > 0 || item.git_dirty === true ? 'warn' : 'ok';
  return {
    id: item.trace_id,
    traceShortId: `tr_${String(item.trace_id).slice(0, 8)}`,
    title: item.root_name || `Trace ${String(item.trace_id).slice(0, 8)}`,
    host: 'Claude Code（本机 OTLP）',
    protocol: 'otlp-http/protobuf',
    model: '—',
    status,
    issueTag: issueTagFor(item, []),
    startedAt: item.started_at || '—',
    relativeTime: formatRelative(item.started_at),
    durationMs: Number(item.duration_ms) || 0,
    tokens: totalTokens([{ tokens: item.total_tokens || {} }]),
    ...mapCostFields(item.cost),
    hasUnparsedMeta: Boolean(item.has_unparsed_meta),
    evalBadges: [{ name: 'metadata-only', score: 'PASS', pass: true }],
    baselineCompare: null,
    clusterId: null,
    spans: [],
    diagnostics: [],
    gitDirty: item.git_dirty === true,
    actorHash: item.actor_hash || null,
    codeCommit: item.code_commit || null,
    sessionId: item.session_id || null,
    timeInconsistencyMs: Number(item.time_inconsistency_ms) || 0,
    truncationCount: Number(item.truncation_count) || 0,
    devicePolicyLabel: DEVICE_POLICY_LABEL,
    isLocal: true,
    detailLoaded: false
  };
}

export function applyTraceDetailToRun(run, detail) {
  const spans = Array.isArray(detail?.spans) ? detail.spans : [];
  const diagnostics = Array.isArray(detail?.diagnostics) ? detail.diagnostics : [];
  const mappedSpans = mapSpansToWorkbench(spans, diagnostics);
  const summary = detail?.summary || {};
  const firstModel = spans.find((span) => span.model)?.model || '—';
  const tokenTotal = totalTokens(spans);
  const durationMs = traceDurationMs(spans);
  const costFields = mapCostFields(detail?.cost);
  const maxInversion = Number(detail?.time_inconsistency?.max_ms) || 0;
  const diagBlocking = diagnostics.filter((d) => d.severity === 'high').length;
  const status = summary.status === 'error' || (summary.error_count || 0) > 0 ? 'error' : diagBlocking > 0 || diagnostics.length > 0 || maxInversion > 0 || summary.git_dirty === true ? 'warn' : 'ok';
  Object.assign(run, {
    title: summary.root_name || run.title,
    model: firstModel,
    status,
    issueTag: issueTagFor({ ...summary, time_inconsistency_ms: maxInversion }, diagnostics),
    durationMs,
    tokens: tokenTotal,
    ...costFields,
    hasUnparsedMeta: spans.some((span) => span.unparsed_meta),
    evalBadges: [
      { name: 'metadata-only', score: 'PASS', pass: true },
      { name: '五类计价', score: costFields.costCompleteness === 'complete' ? '已定价' : '未定价/部分', pass: costFields.costCompleteness === 'complete' }
    ],
    spans: mappedSpans,
    diagnostics,
    missingEvidence: Array.isArray(detail?.missing_evidence) ? detail.missing_evidence : [],
    gitDirty: summary.git_dirty === true,
    actorHash: summary.actor_hash || detail?.device_policy?.actor_hash || run.actorHash,
    codeCommit: summary.code_commit || run.codeCommit,
    sessionId: summary.session_id || run.sessionId,
    timeInconsistencyMs: maxInversion,
    truncationCount: Number(detail?.truncation_count) || 0,
    devicePolicyLabel: detail?.device_policy?.label || DEVICE_POLICY_LABEL,
    fingerprints: detail?.fingerprints || {},
    detailLoaded: true
  });
  return run;
}

export function mapRegressionsToCases(regressions = []) {
  return (Array.isArray(regressions) ? regressions : []).map((record, index) => {
    const passed = record.exit_code === 0 || record.exitCode === 0 || record.passed === true;
    const assertions = Array.isArray(record.assertions) && record.assertions.length
      ? record.assertions.map((assertion, aIdx) => ({
          name: assertion.name || assertion.id || `断言 ${aIdx + 1}`,
          passed: assertion.passed !== false,
          evidence: assertion.evidence || assertion.detail || '本地 CI 记录'
        }))
      : [{ name: 'CI 退出码', passed, evidence: `exit_code=${record.exit_code ?? record.exitCode ?? 'unknown'} · 纯本地离线执行` }];
    return {
      id: String(record.id || `ci_record_${index + 1}`),
      title: record.name || record.case_id || '纯本地 CI 回归记录',
      sourceRunId: record.trace_id || null,
      networkMode: 'strict_offline',
      stability: passed ? 'CI 通过' : 'CI 失败',
      status: passed ? 'pass' : 'warn',
      baselineDurationMs: 1,
      durationMs: 0,
      baselineTokens: 0,
      tokens: 0,
      deltaText: record.summary || (passed ? '多响应 Stub / Cassette 断言通过（确定性，未调用真实模型）' : '断言失败或命中阻断级规则'),
      assertions
    };
  });
}

export function buildLocalProject({ projectId, items = [], regressions = [] } = {}) {
  const runs = (Array.isArray(items) ? items : []).map(mapTraceListItemToRun);
  const cases = mapRegressionsToCases(regressions);
  const passRate = cases.length ? Math.round((cases.filter((c) => c.status === 'pass').length / cases.length) * 100) : 0;
  return {
    id: 'local',
    name: `真实本机 · ${projectId || 'guanwei-local'}`,
    collectorsOnline: 0,
    clusters: [],
    runs,
    evals: {
      baselineRef: '本地回归记录',
      candidateRef: `ci check（${cases.length}）`,
      passRateBefore: 0,
      passRateAfter: passRate,
      avgDurationBeforeMs: 0,
      avgDurationAfterMs: 0,
      avgCostBeforeCny: 0,
      avgCostAfterCny: 0,
      cases
    }
  };
}

export { formatClock };
