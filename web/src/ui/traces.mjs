/**
 * 观微（Guanwei）轨迹调试器：嵌套调用树 + 并行泳道 + 断链缺口 + 三视图详情抽屉。
 */

import { buildTraceTree } from '../core/trace-tree.mjs';
import { runDiagnostics, RULE_IDS } from '../core/diagnostics.mjs';
import { fmtMs, fmtTokens, fmtMoney, fmtBytes, formatDayClock } from './format.mjs';
import { esc, escAttr } from './dom.mjs';
import { icon } from './icons.mjs';

const KIND_META = {
  llm: { label: '模型推理', icon: 'brain' },
  tool: { label: '工具 / MCP', icon: 'terminal' },
  skill_load: { label: 'Skill 加载', icon: 'layers' },
  subagent: { label: '并行子智能体', icon: 'sparkle' },
  error: { label: '错误', icon: 'alert' },
  unparsed_meta: { label: '未解析元信息', icon: 'braces' },
  gap: { label: '断链缺口', icon: 'alert' }
};

const RULE_SHORT = {
  [RULE_IDS.REPEAT_FAILURE_LOOP]: '重复失败循环',
  [RULE_IDS.SLOW_BOTTLENECK]: '长耗时瓶颈',
  [RULE_IDS.LARGE_PAYLOAD]: '返回体超限',
  [RULE_IDS.TRACE_INCOMPLETE]: '不完整 Trace'
};

function compareStr(a, b) {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

export function flattenTraceTree(tree) {
  const laneMap = new Map();
  const parentLanes = new Map();
  for (const lane of tree.lanes || []) {
    const parentKey = lane.parentId || 'root';
    if (!parentLanes.has(parentKey)) parentLanes.set(parentKey, []);
    parentLanes.get(parentKey).push(lane);
  }
  for (const [parentKey, lanes] of parentLanes.entries()) {
    const total = lanes.length;
    for (const lane of lanes) {
      laneMap.set(lane.laneId, { laneIndex: lane.laneIndex, total, parallel: total > 1, parentKey });
    }
  }
  const flat = [];
  const visit = (node, ancestorParallel) => {
    const laneMeta = node.laneId ? laneMap.get(node.laneId) : null;
    const parallel = laneMeta ? laneMeta.parallel : false;
    flat.push({
      node,
      depth: node.depth,
      laneIndex: laneMeta ? laneMeta.laneIndex : null,
      laneTotal: laneMeta ? laneMeta.total : 1,
      parallel,
      parentParallel: ancestorParallel
    });
    const children = node.children || [];
    for (const child of children) visit(child, parallel);
  };
  for (const root of tree.roots || []) visit(root, false);
  return flat;
}

function evidenceLabel(diag, index, total) {
  if (total <= 1) return null;
  if (diag.ruleId === RULE_IDS.REPEAT_FAILURE_LOOP) return `第 ${index + 1} 次，共 ${total} 次`;
  return `证据 ${index + 1}/${total}`;
}

function evidenceButtonLabel(diag, index, total) {
  if (total <= 1) return null;
  if (diag.ruleId === RULE_IDS.REPEAT_FAILURE_LOOP) return `第 ${index + 1} 次`;
  return `证据 ${index + 1}/${total}`;
}

export function getTraceModel({ project, state = {} } = {}) {
  const runs = project?.runs || [];
  const run = runs.find((item) => item.id === state.selectedRunId) || runs[0] || null;
  if (!run) {
    return {
      run: null,
      flat: [],
      tree: null,
      diagnostics: [],
      nonHitDiagnostics: [],
      diagGroups: [],
      selected: null,
      evidenceIds: new Set(),
      evidenceMeta: new Map(),
      missingEvidence: null,
      rawView: false
    };
  }
  const spans = (run.spans || []).map((span) => ({ ...span, traceId: run.id }));
  const tree = buildTraceTree(spans);
  const flat = flattenTraceTree(tree);
  const allDiagnostics = runDiagnostics({ spans });
  // 两页一致：只有命中项（hit !== false）才列为待处理；证据不足项单列提示。
  const diagnostics = allDiagnostics.filter((diag) => diag.hit !== false);
  const nonHitDiagnostics = allDiagnostics.filter((diag) => diag.hit === false);
  const findEntry = (spanId) => flat.find((entry) => entry.node.id === spanId || entry.node.spanId === spanId) || null;
  const evidenceIds = new Set();
  const evidenceMeta = new Map();
  const diagGroups = diagnostics.map((diag) => {
    const total = diag.spanIds.length;
    const items = diag.spanIds.map((spanId, index) => {
      const match = findEntry(spanId);
      const nodeId = match ? match.node.id : null;
      const label = evidenceLabel(diag, index, total);
      const buttonLabel = evidenceButtonLabel(diag, index, total);
      if (nodeId) {
        evidenceIds.add(nodeId);
        if (!evidenceMeta.has(nodeId)) evidenceMeta.set(nodeId, []);
        evidenceMeta.get(nodeId).push({
          diagId: diag.id,
          ruleId: diag.ruleId,
          severity: diag.severity,
          title: diag.title,
          ruleName: RULE_SHORT[diag.ruleId] || diag.ruleId,
          index,
          total,
          label,
          buttonLabel
        });
      }
      return { spanId, nodeId, exists: Boolean(nodeId), index, total, label, buttonLabel };
    });
    return { diag, items, hasMissing: items.some((item) => !item.exists) };
  });

  const requested = state.selectedSpanId;
  const hasMissingFlag = state.locateMissingSpanId !== null && state.locateMissingSpanId !== undefined;
  let missingEvidence = null;
  let rawView = Boolean(state.rawTraceView);
  let selected = null;
  if (hasMissingFlag) {
    missingEvidence = { runId: run.id, spanId: state.locateMissingSpanId };
    rawView = true;
  } else if (requested) {
    const match = findEntry(requested);
    if (match) selected = match;
    else {
      missingEvidence = { runId: run.id, spanId: requested };
      rawView = true;
    }
  } else if (!rawView) {
    const firstEvidence = flat.find((entry) => evidenceIds.has(entry.node.id)) || flat[0];
    selected = firstEvidence || null;
  }
  return { run, tree, flat, diagnostics, nonHitDiagnostics, diagGroups, selected, evidenceIds, evidenceMeta, missingEvidence, rawView };
}

function trackSvg(node, totalMs) {
  const start = typeof node.startMs === 'number' ? node.startMs : 0;
  const duration = Math.max(0, node.durationMs || 0);
  const total = Math.max(1, totalMs || 0);
  const x = Math.max(0, Math.min(98, (start / total) * 100));
  const width = Math.max(2, Math.min(100 - x, (duration / total) * 100));
  const statusCls = node.isGap ? 'is-gap' : node.status === 'error' ? 'is-error' : node.status === 'warn' ? 'is-warn' : `is-${node.kind}`;
  return `<svg class="wf-svg" viewBox="0 0 100 6" preserveAspectRatio="none" aria-hidden="true" focusable="false"><rect class="wf-rect ${esc(statusCls)}" x="${x.toFixed(2)}" y="1" width="${width.toFixed(2)}" height="4" rx="2"></rect></svg>`;
}

function rowTags(entry, evidenceIds, highlightId, evidenceMeta) {
  const { node } = entry;
  const tags = [];
  if (node.isGap) {
    tags.push(`<span class="badge badge-warn badge-xs">${icon('alert', 10)}断链缺口</span>`);
    tags.push(`<span class="mono tag-mono">${esc(node.missingParentId || '')}</span>`);
  }
  if (node.span && node.status === 'error') {
    const err = node.span.errorCategory || node.span.errorCode || 'ERROR';
    tags.push(`<span class="badge badge-danger badge-xs">${icon('alert', 10)}${esc(err)}</span>`);
  }
  if (node.span && typeof node.span.payloadBytes === 'number' && node.span.payloadBytes >= 20000) {
    tags.push(`<span class="badge badge-warn badge-xs">${fmtBytes(node.span.payloadBytes)}</span>`);
  }
  if (node.span && node.span.unparsedMeta && (node.span.unparsedMeta.entries || []).length > 0) {
    tags.push(`<span class="badge badge-info badge-xs">${icon('braces', 10)}未解析元信息 · 仅元数据</span>`);
  }
  if (entry.parallel) {
    tags.push(`<span class="badge badge-accent badge-xs">${icon('layers', 10)}并行泳道 ${entry.laneIndex + 1}/${entry.laneTotal}</span>`);
  }
  if (evidenceIds.has(node.id)) {
    const metas = evidenceMeta?.get(node.id) || [];
    const ordinal = metas.find((meta) => meta.label);
    tags.push(`<span class="badge badge-evidence badge-xs">${icon('shield', 10)}${esc(ordinal ? ordinal.label : '诊断证据')}</span>`);
  }
  if (highlightId && highlightId === node.id) {
    tags.push(`<span class="badge badge-accent badge-xs">${icon('eye', 10)}已定位</span>`);
  }
  return tags.join('');
}

function renderSpanRow(entry, { selectedId, highlightId, evidenceIds, evidenceMeta, totalMs }) {
  const { node } = entry;
  const kindMeta = node.isGap ? KIND_META.gap : KIND_META[node.kind] || KIND_META.tool;
  const isSelected = node.id === selectedId;
  const isHighlight = highlightId && highlightId === node.id;
  const isEvidence = evidenceIds.has(node.id);
  const indents = Array.from({ length: Math.max(0, Math.min(6, entry.depth || 0)) }, () => '<span class="tree-indent" aria-hidden="true"></span>').join('');
  const laneAttrs = entry.parallel ? ` data-lane-index="${Number(entry.laneIndex) || 0}" data-parallel="true"` : '';
  const classes = ['trace-row'];
  if (isSelected) classes.push('is-selected');
  if (isHighlight) classes.push('is-highlight');
  if (isEvidence) classes.push('is-evidence');
  if (node.isGap) classes.push('is-gap');
  if (entry.parallel) classes.push('is-parallel');
  const durationText = node.isGap ? '缺口' : fmtMs(node.durationMs);
  return `<button type="button" class="${classes.join(' ')}" role="option" aria-selected="${isSelected}" tabindex="${isSelected ? '0' : '-1'}" data-action="select-span" data-span-id="${escAttr(node.id)}"${laneAttrs}>
    <span class="trace-left">
      ${indents}
      ${entry.parallel ? '<span class="lane-rail" aria-hidden="true"></span>' : ''}
      <span class="trace-kind is-${esc(node.isGap ? 'gap' : node.kind)}" title="${esc(kindMeta.label)}">${icon(kindMeta.icon, 13)}</span>
      <span class="trace-name-wrap">
        <span class="trace-name">${esc(node.name)}</span>
        <span class="trace-tags">${rowTags(entry, evidenceIds, highlightId, evidenceMeta)}</span>
      </span>
    </span>
    <span class="wf-track" aria-hidden="true">${trackSvg(node, totalMs)}</span>
    <span class="trace-dur num">${esc(durationText)}</span>
  </button>`;
}

function renderUnparsedMeta(span) {
  const entries = span?.unparsedMeta?.entries || [];
  if (entries.length === 0) return '';
  const rows = entries
    .map(
      (entry) => `<tr>
        <td class="mono">${esc(entry.key_path)}</td>
        <td class="mono">${esc(entry.value_type)}</td>
        <td class="mono num">${esc(entry.byte_size)} B</td>
        <td class="mono">${esc(entry.location)}</td>
        <td><span class="badge badge-info badge-xs">${esc(entry.parse_error_code)}</span></td>
        <td class="mono">${esc(entry.adapter_version)}</td>
      </tr>`
    )
    .join('');
  return `<div class="degraded-card">
    <div class="degraded-head">${icon('braces', 14)}<strong>未解析未知字段（原值已丢弃）</strong></div>
    <p class="degraded-note">宿主升级新增字段已按无正文策略剥离原值，仅保留六类元信息，原值在输出、日志与 UI 中 0 出现。</p>
    <div class="table-wrap"><table class="table table-compact">
      <thead><tr><th>字段路径</th><th>类型</th><th>字节</th><th>位置</th><th>解析码</th><th>适配器</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>
  </div>`;
}

function kvRow(key, valueHtml) {
  return `<div class="kv-row"><span class="kv-key">${esc(key)}</span><span class="kv-val">${valueHtml}</span></div>`;
}

function barCompareSvg(baseValue, currentValue) {
  const max = Math.max(baseValue || 0, currentValue || 0, 1);
  const baseW = Math.max(3, ((baseValue || 0) / max) * 100);
  const curW = Math.max(3, ((currentValue || 0) / max) * 100);
  return `<svg class="bar-svg" viewBox="0 0 100 22" preserveAspectRatio="none" aria-hidden="true" focusable="false">
    <rect class="bar-base" x="0" y="2" width="${baseW.toFixed(1)}" height="6" rx="3"></rect>
    <rect class="bar-cur" x="0" y="13" width="${curW.toFixed(1)}" height="6" rx="3"></rect>
  </svg>`;
}

function renderSummaryTab(run, entry, evidenceMetaList = []) {
  const { node } = entry;
  const ordinalMeta = evidenceMetaList.find((meta) => meta.label) || null;
  if (node.isGap) {
    return `<div class="callout callout-warn">
        <p class="callout-title">${icon('alert', 14)}断链缺口 · 缺失父 Span <code class="mono">${esc(node.missingParentId)}</code></p>
        <p class="callout-desc">${esc(node.reason)}。系统按断链缺口显式呈现，不伪造父节点，也不改写原始 <code class="mono">parent_span_id</code>。</p>
      </div>
      <div class="kv-grid">
        ${kvRow('节点类型', '断链缺口占位（kind: gap）')}
        ${kvRow('缺失的 parent_span_id', `<code class="mono">${esc(node.missingParentId)}</code>`)}
        ${kvRow('挂载子步骤', `<span class="num">${node.children.length}</span> 个`)}
        ${kvRow('可能原因', '采集器批次游标中断、父 Span 迟到或上游未上报')}
        ${kvRow('建议动作', '检查采集器断点续传与批次完整性，再结合子步骤证据判断')}
      </div>`;
  }
  const span = node.span;
  const kindLabel = KIND_META[span.kind]?.label || span.kind;
  const statusText = span.status === 'ok' ? '正常' : span.status === 'warn' ? '预警' : `错误${span.errorCategory ? `（${span.errorCategory}）` : ''}`;
  const tokenText = span.tokens
    ? `输入 ${fmtTokens(span.tokens.in)} / 输出 ${fmtTokens(span.tokens.out)}${span.tokens.cache_read ? ` / 缓存命中 ${fmtTokens(span.tokens.cache_read)}` : ''}`
    : '未上报';
  return `<div class="callout">
      <div class="callout-head">
        <p class="callout-title">${esc(span.name)}</p>
        ${ordinalMeta ? `<span class="badge badge-evidence badge-xs">${icon('shield', 10)}${esc(ordinalMeta.label)}</span>` : ''}
      </div>
      <p class="callout-desc">${esc(span.summary || '该步骤未提供人话摘要。')}</p>
    </div>
    <div class="kv-grid">
      ${kvRow('步骤类型', esc(kindLabel))}
      ${kvRow('执行状态', esc(statusText))}
      ${ordinalMeta ? kvRow('证据位置', `<span class="badge badge-evidence badge-xs">${esc(ordinalMeta.label)}</span>`) : ''}
      ${kvRow('单步耗时', `<span class="num">${fmtMs(span.durationMs)}</span>`)}
      ${span.model ? kvRow('调用模型', `<span class="mono">${esc(span.model)}</span>`) : ''}
      ${span.tokens ? kvRow('Token 用量', `<span class="num">${tokenText}</span>`) : ''}
      ${typeof span.payloadBytes === 'number' ? kvRow('返回体大小', `<span class="num">${fmtBytes(span.payloadBytes)}</span>（仅元数据，无原文）`) : ''}
      ${span.errorCategory ? kvRow('错误类别', `<span class="badge badge-danger badge-xs">${esc(span.errorCategory)}</span>`) : ''}
      ${kvRow('parent_span_id', span.parentId ? `<code class="mono">${esc(span.parentId)}</code>` : '根步骤（null）')}
      ${kvRow('开始偏移', `<span class="num">${fmtMs(span.startMs)}</span>`)}
    </div>
    ${renderUnparsedMeta(span)}`;
}

function renderCompareTab(run, entry, currency = 'CNY') {
  const base = run.baseline || {};
  const duration = typeof run.durationMs === 'number' ? run.durationMs : 0;
  const baseDuration = base.avgDurationMs || 0;
  const durDelta = baseDuration > 0 ? ((duration - baseDuration) / baseDuration) * 100 : null;
  const tokensTotal = entry.node.span?.tokens
    ? (entry.node.span.tokens.in || 0) + (entry.node.span.tokens.out || 0)
    : null;
  const baseTokens = base.avgTokens || 0;
  const tokDelta = tokensTotal !== null && baseTokens > 0 ? ((tokensTotal - baseTokens) / baseTokens) * 100 : null;
  const cost = run.cost?.amount ?? null;
  const baseCost = base.avgCostCny ?? null;
  const costDelta = cost !== null && baseCost ? ((cost - baseCost) / baseCost) * 100 : null;
  const fmtDelta = (value) => {
    if (value === null) return '<span class="badge badge-neutral badge-xs">无可比基线</span>';
    const cls = Math.abs(value) <= 10 ? 'badge-ok' : value > 10 ? 'badge-danger' : 'badge-ok';
    return `<span class="badge ${cls} badge-xs">${value >= 0 ? '+' : ''}${Math.round(value)}%</span>`;
  };
  const sigma = base.stdDurationMs || 0;
  const lower = Math.max(0, baseDuration - sigma);
  const upper = baseDuration + sigma;
  return `<div class="callout">
      <p class="callout-title">${icon('gauge', 14)}对比同任务历史正常基线</p>
      <p class="callout-desc">${esc(base.ref || '历史基线')} · 样本数 <strong class="num">n = ${base.sampleCount || 0}</strong> · 耗时波动区间 <span class="num">${fmtMs(lower)} ~ ${fmtMs(upper)}</span>（σ = <span class="num">${fmtMs(sigma)}</span>）。用于判断本次是偶发抖动还是明显退化。</p>
    </div>
    <div class="compare-block">
      <div class="compare-head"><span>端到端耗时</span>${fmtDelta(durDelta)}</div>
      <div class="compare-values"><span class="num">${fmtMs(baseDuration)}</span><span class="compare-arrow" aria-hidden="true">→</span><span class="num strong">${fmtMs(run.durationMs)}</span></div>
      ${barCompareSvg(baseDuration, run.durationMs)}
    </div>
    <div class="compare-block">
      <div class="compare-head"><span>本步骤 / 基线 Token</span>${fmtDelta(tokDelta)}</div>
      <div class="compare-values"><span class="num">${fmtTokens(baseTokens)}</span><span class="compare-arrow" aria-hidden="true">→</span><span class="num strong">${tokensTotal === null ? '未上报' : fmtTokens(tokensTotal)}</span></div>
      ${barCompareSvg(baseTokens, tokensTotal || 0)}
    </div>
    <div class="kv-grid">
      ${kvRow('基线样本数 n', `<span class="num">${base.sampleCount || 0}</span>`)}
      ${kvRow('基线耗时波动区间', `<span class="num">${fmtMs(lower)} ~ ${fmtMs(upper)}</span>`)}
      ${kvRow('单次估算费用', baseCost === null || cost === null ? '未定价' : `<span class="num">${esc(fmtMoney(baseCost, currency))} → ${esc(fmtMoney(cost, currency))}</span>`)}
      ${kvRow('费用变化', costDelta === null ? '未定价（无同模型基线）' : fmtDelta(costDelta))}
    </div>`;
}

function renderProtocolTab(run, entry) {
  const { node } = entry;
  const span = node.span;
  const startedMs = (run.startedAtMs || 0) + (typeof node.startMs === 'number' ? node.startMs : 0);
  const payload = node.isGap
    ? {
        schema_version: '1.0',
        trace_id: run.id,
        span_id: node.id,
        kind: 'gap',
        status: 'warn',
        missing_parent_span_id: node.missingParentId,
        reason: node.reason,
        note: '断链缺口占位节点，不伪造父节点'
      }
    : {
        schema_version: '1.0',
        trace_id: run.id,
        span_id: span.id,
        parent_span_id: span.parentId ?? null,
        kind: span.kind,
        status: span.status,
        started_at: new Date(startedMs).toISOString(),
        duration_ms: span.durationMs,
        tool_name: span.toolName ?? null,
        model: span.model ?? null,
        tokens: span.tokens ?? null,
        payload_bytes: typeof span.payloadBytes === 'number' ? span.payloadBytes : null,
        error_category: span.errorCategory ?? null,
        unparsed_meta: span.unparsedMeta?.entries ?? [],
        adapter: run.protocol || 'unknown',
        adapter_version: '1.0.0'
      };
  return `<p class="insp-note">OTLP 结构化字段视图 · 仅展示协议元数据，默认不含提示词与源码正文。</p>
    <pre class="code-block" tabindex="0" aria-label="协议元数据 JSON">${esc(JSON.stringify(payload, null, 2))}</pre>`;
}

export function renderTracesInspector({ project, state = {} } = {}) {
  const model = getTraceModel({ project, state });
  const { run, selected, missingEvidence, rawView, evidenceMeta } = model;
  if (!run || !selected) {
    if (run && missingEvidence) {
      return `<div class="insp-tabs" role="tablist" aria-label="Span 详情视图"></div><div class="inspector-body"><div class="callout callout-warn" data-testid="inspector-missing"><p class="callout-title">${icon('alert', 14)}证据步骤缺失</p><p class="callout-desc">未找到证据步骤 <code class="mono">${esc(missingEvidence.spanId || '（未提供）')}</code>，未自动选中或标记其他步骤。请在时间轴中手动查看原轨迹。</p></div></div>`;
    }
    if (run && rawView) {
      return `<div class="insp-tabs" role="tablist" aria-label="Span 详情视图"></div><div class="inspector-body"><p class="insp-note" data-testid="inspector-raw">原轨迹视图：未自动定位证据步骤，请在时间轴中自行选择要查看的步骤。</p></div>`;
    }
    return `<div class="insp-tabs" role="tablist" aria-label="Span 详情视图"></div><div class="inspector-body"><p class="insp-note">请选择一个 Span 查看详情。</p></div>`;
  }
  const tab = state.inspectorTab || 'summary';
  const currency = state.currency || 'CNY';
  const tabs = [
    ['summary', '步骤摘要'],
    ['compare', '基线对比'],
    ['protocol', '协议元数据']
  ]
    .map(
      ([id, label]) =>
        `<button class="insp-tab ${tab === id ? 'is-active' : ''}" type="button" role="tab" aria-selected="${tab === id}" data-action="set-insp-tab" data-tab="${id}">${label}</button>`
    )
    .join('');
  let body = '';
  if (tab === 'compare') body = renderCompareTab(run, selected, currency);
  else if (tab === 'protocol') body = renderProtocolTab(run, selected);
  else body = renderSummaryTab(run, selected, evidenceMeta?.get(selected.node.id) || []);
  return `<div class="insp-tabs" role="tablist" aria-label="Span 详情视图">${tabs}</div>
    <div class="inspector-body" role="tabpanel">${body}</div>`;
}

function renderTraceDiagBar({ run, diagGroups, nonHitDiagnostics, selectedId }) {
  const groupsHtml = diagGroups
    .map((group) => {
      const { diag, items, hasMissing } = group;
      const cls = diag.severity === 'danger' ? 'badge-danger' : diag.severity === 'warn' ? 'badge-warn' : 'badge-info';
      const ruleName = RULE_SHORT[diag.ruleId] || diag.ruleId;
      const badge = `<span class="badge ${cls} badge-xs">${esc(ruleName)}</span>`;
      const rawBtn = hasMissing || items.length === 0
        ? `<button type="button" class="btn btn-sm btn-ghost raw-trace-btn" data-action="view-raw-trace" data-run="${escAttr(run.id)}">${icon('eye', 13)}查看原轨迹</button>`
        : '';
      if (items.length > 1 || hasMissing) {
        const navItems = items.length > 0
          ? items.map((item) => {
              if (!item.exists) {
                return `<span class="evidence-missing" data-missing-span="${escAttr(item.spanId)}">${esc(item.buttonLabel || '证据')} · 缺失</span>`;
              }
              const active = item.nodeId === selectedId;
              return `<button type="button" class="evidence-btn${active ? ' is-current' : ''}" data-action="select-span" data-span-id="${escAttr(item.nodeId)}" aria-pressed="${active}" title="${escAttr(diag.title)} · ${escAttr(item.label || item.buttonLabel || '证据')}">${esc(item.buttonLabel || item.label || '证据')}</button>`;
            }).join('')
          : '<span class="evidence-missing">证据步骤缺失</span>';
        return `<div class="diag-group" data-rule="${escAttr(diag.ruleId)}" role="group" aria-label="${escAttr(`${ruleName}：${diag.title}`)}">${badge}<span class="diag-group-title">${esc(diag.title)}</span><span class="evidence-nav" role="group" aria-label="证据步骤">${navItems}</span>${rawBtn}</div>`;
      }
      const item = items[0];
      const active = item && item.exists && item.nodeId === selectedId;
      return `<button type="button" class="diag-chip${active ? ' is-current' : ''}" data-action="select-span" data-span-id="${escAttr(item ? item.nodeId || item.spanId : '')}" aria-pressed="${active}">${badge}<span>${esc(diag.title)}</span></button>`;
    })
    .join('');
  const nonHitNote = nonHitDiagnostics.length > 0
    ? `<p class="trace-nonhit-note" data-testid="non-hit-note">${icon('info', 13)}<span>证据不足、未计入待处理 ${nonHitDiagnostics.length} 条：${esc(nonHitDiagnostics.map((diag) => diag.title).join('；'))}</span></p>`
    : '';
  if (diagGroups.length === 0) {
    const base = `<div class="trace-diag-bar ${nonHitDiagnostics.length > 0 ? 'is-muted' : 'is-ok'}">${icon(nonHitDiagnostics.length > 0 ? 'info' : 'shield', 14)}<span>本次运行未命中待处理诊断规则${nonHitDiagnostics.length > 0 ? '' : '，耗时与 Token 处于正常基线区间'}。</span></div>`;
    return `${base}${nonHitNote}`;
  }
  const rawBtn = diagGroups.some((group) => group.hasMissing)
    ? `<button type="button" class="btn btn-sm btn-ghost raw-trace-btn" data-action="view-raw-trace" data-run="${escAttr(run.id)}">${icon('eye', 13)}查看原轨迹</button>`
    : '';
  return `<div class="trace-diag-bar is-pending" role="region" aria-label="命中诊断与证据步骤">${groupsHtml}${rawBtn}</div>${nonHitNote}`;
}

function renderMobileFocusCard(model) {
  const { selected, evidenceMeta, missingEvidence } = model;
  if (!selected) {
    const text = missingEvidence
      ? `未找到证据步骤 ${missingEvidence.spanId || '（未提供）'}，不会自动标记其他步骤；请在下方时间轴中查看原轨迹。`
      : '尚未选中步骤，请在下方时间轴中点选要查看的步骤。';
    return `<div class="mobile-focus-card is-empty" data-testid="mobile-focus-card">
      <div class="mobile-focus-top"><span class="mobile-focus-label">当前选中步骤</span><span class="badge badge-warn badge-xs">未定位</span></div>
      <p class="mobile-focus-summary">${esc(text)}</p>
    </div>`;
  }
  const { node } = selected;
  let title = node.name;
  let statusBadge = '';
  let summary = '';
  let metaLine = '';
  if (node.isGap) {
    statusBadge = `<span class="badge badge-warn badge-xs">${icon('alert', 10)}断链缺口</span>`;
    summary = node.reason;
  } else {
    const span = node.span || {};
    if (span.status === 'error') {
      statusBadge = `<span class="badge badge-danger badge-xs">${icon('alert', 10)}${esc(span.errorCategory || span.errorCode || '错误')}</span>`;
    } else if (span.status === 'warn') {
      statusBadge = `<span class="badge badge-warn badge-xs">预警</span>`;
    } else {
      statusBadge = `<span class="badge badge-ok badge-xs">正常</span>`;
    }
    summary = span.summary || '该步骤未提供人话摘要。';
    const kindLabel = KIND_META[span.kind]?.label || span.kind || '';
    metaLine = `单步耗时 ${fmtMs(span.durationMs)}${kindLabel ? ` · ${kindLabel}` : ''}${span.errorCategory ? ` · 错误 ${span.errorCategory}` : ''}`;
  }
  const ordinal = (evidenceMeta?.get(node.id) || []).find((meta) => meta.label);
  return `<div class="mobile-focus-card" data-testid="mobile-focus-card">
    <div class="mobile-focus-top">
      <span class="mobile-focus-label">当前选中步骤</span>
      ${ordinal ? `<span class="badge badge-evidence badge-xs">${icon('shield', 10)}${esc(ordinal.label)}</span>` : ''}
      ${statusBadge}
    </div>
    <p class="mobile-focus-title">${esc(title)}</p>
    <p class="mobile-focus-summary">${esc(summary)}</p>
    ${metaLine ? `<p class="mobile-focus-meta mono">${esc(metaLine)}</p>` : ''}
  </div>`;
}

export function renderTraces({ project, state = {}, projects = [] } = {}) {
  const model = getTraceModel({ project, state });
  const { run, flat, selected, evidenceIds, evidenceMeta, diagGroups, nonHitDiagnostics, missingEvidence, rawView } = model;
  if (!run) {
    return `<div class="page" data-page="traces"><div class="panel empty-state"><span class="empty-icon">${icon('eye', 22)}</span><h2 class="empty-title">暂无运行记录</h2><p class="empty-desc">前往总览加载合成样例或接入采集器后再查看轨迹。</p><div class="empty-actions"><button class="btn btn-primary" type="button" data-action="nav" data-view="overview">返回总览</button></div></div></div>`;
  }
  const runOptions = (project.runs || [])
    .map((item) => `<option value="${escAttr(item.id)}"${item.id === run.id ? ' selected' : ''}>${esc(item.title)}</option>`)
    .join('');
  const currency = state.currency || 'CNY';
  const cost = run.cost?.amount ?? null;
  const traceHeader = `<header class="page-head trace-head">
      <div class="page-head-text">
        <div class="crumb-row">
          <button class="btn btn-sm btn-ghost back-btn" type="button" data-action="nav" data-view="overview">${icon('chevron-right', 13, 'flip-x')}返回总览</button>
          <span class="crumb-sep" aria-hidden="true">/</span>
          <span class="crumb-current">轨迹调试</span>
        </div>
        <h1 class="page-title">${esc(run.title)}</h1>
        <div class="meta-row">
          <span class="badge badge-neutral">${esc(run.host)}</span>
          <span class="badge badge-neutral mono">${esc(run.model)}</span>
          <span class="meta-item">${icon('clock', 13)}<span class="num">${fmtMs(run.durationMs)}</span></span>
          <span class="meta-item">${icon('activity', 13)}<span class="num">${fmtTokens((run.tokens?.in || 0) + (run.tokens?.out || 0) + (run.tokens?.cache_read || 0) + (run.tokens?.cache_write || 0) + (run.tokens?.reasoning || 0))}</span> tokens</span>
          <span class="meta-item">${icon('coins', 13)}<span class="num">${esc(fmtMoney(cost, currency))}</span></span>
          <span class="meta-item mono">${formatDayClock(run.startedAtMs)}</span>
        </div>
      </div>
      <div class="head-actions trace-head-actions">
        <label class="sr-only" for="traceRunSelect">切换运行记录</label>
        <div class="select-wrap trace-select-wrap">
          <select id="traceRunSelect" class="select" aria-label="切换运行记录">${runOptions}</select>
        </div>
        <button class="btn btn-primary" type="button" data-action="to-eval-run" data-run="${escAttr(run.id)}">${icon('flag', 14)}转为回归测试</button>
      </div>
    </header>`;

  if (flat.length === 0) {
    return `<div class="page" data-page="traces">
    ${traceHeader}
    <div class="panel empty-state" data-empty="trace-empty">
      <span class="empty-icon">${icon('layers', 22)}</span>
      <h2 class="empty-title">本次运行没有任何步骤</h2>
      <p class="empty-desc">运行「${esc(run.title)}」没有上报可展示的 Span，可能仍在采集或该批次为空。切换其他运行或返回总览查看诊断。</p>
      <div class="empty-actions"><button class="btn btn-primary" type="button" data-action="nav" data-view="overview">返回总览</button></div>
    </div>
  </div>`;
  }

  const totalMs = Math.max(run.durationMs || 1, ...flat.map((entry) => (entry.node.startMs || 0) + (entry.node.durationMs || 0)));
  const selectedId = selected ? selected.node.id : null;
  // 只有当前选中项可以标为「已定位」，切换后旧行不再残留。
  const highlightId = state.highlightSpanId && state.highlightSpanId === selectedId ? state.highlightSpanId : null;
  const rows = flat
    .map((entry) => renderSpanRow(entry, { selectedId, highlightId, evidenceIds, evidenceMeta, totalMs }))
    .join('');
  const diagBanner = renderTraceDiagBar({ run, diagGroups, nonHitDiagnostics, selectedId });
  const alerts = missingEvidence
    ? `<div class="trace-alert is-warn" role="alert" data-testid="missing-evidence-alert">${icon('alert', 15)}<div><strong>未找到证据步骤 ${esc(missingEvidence.spanId || '（未提供）')}</strong><p>该步骤不在本次运行的上报结果中。已打开原轨迹，且不会自动选中或标记其他步骤；请在下方时间轴中手动查看。</p><button class="btn btn-sm raw-trace-btn" type="button" data-action="view-raw-trace" data-run="${escAttr(run.id)}">${icon('eye', 13)}查看原轨迹</button></div></div>`
    : rawView
      ? `<div class="trace-alert is-info" role="status" data-testid="raw-trace-notice">${icon('info', 15)}<div><strong>原轨迹视图</strong><p>已清除定位高亮，未自动选中任何步骤；请在下方时间轴中自行选择。</p></div></div>`
      : '';
  const treeSummary = `根步骤 ${model.tree.roots.length} · 并行泳道 ${model.tree.lanes.filter((l) => l.parallel).length} · 断链缺口 ${model.tree.missingParents.length} · 循环引用 ${model.tree.cycles.length}`;

  return `<div class="page" data-page="traces">
    ${traceHeader}

    ${alerts}
    ${diagBanner}
    ${renderMobileFocusCard(model)}

    <div class="trace-layout">
      <section class="panel trace-panel" aria-label="调用树与并行泳道">
        <div class="trace-toolbar">
          <div class="legend" aria-label="图例">
            <span class="legend-item"><span class="kind-dot is-llm" aria-hidden="true"></span>模型推理</span>
            <span class="legend-item"><span class="kind-dot is-tool" aria-hidden="true"></span>工具 / MCP</span>
            <span class="legend-item"><span class="kind-dot is-skill_load" aria-hidden="true"></span>Skill</span>
            <span class="legend-item"><span class="kind-dot is-subagent" aria-hidden="true"></span>子智能体</span>
            <span class="legend-item"><span class="kind-dot is-gap" aria-hidden="true"></span>断链缺口</span>
          </div>
          <span class="trace-hint">${icon('info', 13)}<kbd>↑</kbd><kbd>↓</kbd> 切换 Span · <kbd>Enter</kbd> 聚焦详情</span>
        </div>
        <div class="trace-summary">${icon('layers', 13)}<span>${esc(treeSummary)}</span></div>
        <div class="trace-list" id="traceList" role="listbox" aria-label="调用树与并行泳道">${rows}</div>
      </section>

      <aside class="panel inspector-panel" id="inspectorPanel" tabindex="-1" aria-label="Span 详情">${renderTracesInspector({ project, state })}</aside>
    </div>
  </div>`;
}
