/**
 * 观微（Guanwei）总览视图：非等权指标条 + 诊断收件箱（视觉第一主角）+ 最近运行。
 * 渲染函数为纯字符串（全部经 esc 转义、无内联事件/样式），便于 Node 单测与浏览器共用。
 */

import { filterRuns, summarizeMetrics, runCostAmount, runTokens, runStartMs } from '../core/metrics.mjs';
import { runDiagnostics, RULE_IDS } from '../core/diagnostics.mjs';
import { fmtNum, fmtMs, fmtTokens, fmtMoney, fmtBytes, formatClock } from './format.mjs';
import { esc, escAttr } from './dom.mjs';
import { icon } from './icons.mjs';

export const RANGE_HOURS = Object.freeze({ today: 12, '7d': 168, '30d': 720 });

export const RULE_LABELS = Object.freeze({
  [RULE_IDS.REPEAT_FAILURE_LOOP]: '重复失败循环',
  [RULE_IDS.SLOW_BOTTLENECK]: '长耗时瓶颈',
  [RULE_IDS.LARGE_PAYLOAD]: '返回体超限',
  [RULE_IDS.TRACE_INCOMPLETE]: '不完整 Trace'
});

const SEVERITY_RANK = { danger: 0, warn: 1, info: 2 };
const SEVERITY_LABEL = { danger: '严重', warn: '预警', info: '提示' };
const STATUS_LABEL = { ok: '正常', warn: '预警', error: '失败' };

function compareStr(a, b) {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

export function getRangeCutoff(project, range = 'today') {
  const starts = (project?.runs || []).map(runStartMs).filter((v) => typeof v === 'number');
  const anchor = starts.length > 0 ? Math.max(...starts) : 0;
  const hours = RANGE_HOURS[range] ?? RANGE_HOURS.today;
  return anchor - hours * 3600 * 1000;
}

export function getRangeRuns(project, range = 'today') {
  const runs = Array.isArray(project?.runs) ? project.runs : [];
  const cutoff = getRangeCutoff(project, range);
  return filterRuns(runs, { from: cutoff });
}

export function buildEvidenceChips(diag) {
  const observed = diag?.observed || {};
  const chips = [];
  if (diag?.ruleId === RULE_IDS.REPEAT_FAILURE_LOOP) {
    chips.push(`工具 ${observed.toolName}`);
    chips.push(`连续失败 ${observed.consecutiveFailures} 次`);
    chips.push(`阈值 ${diag.threshold} 次`);
  } else if (diag?.ruleId === RULE_IDS.SLOW_BOTTLENECK) {
    chips.push(`耗时 ${fmtMs(observed.durationMs)}`);
    chips.push(`阈值 ${fmtMs(diag.threshold)}`);
  } else if (diag?.ruleId === RULE_IDS.LARGE_PAYLOAD) {
    chips.push(`返回体 ${fmtBytes(observed.payloadBytes)}`);
    chips.push(`阈值 ${fmtBytes(diag.threshold)}`);
  } else if (diag?.ruleId === RULE_IDS.TRACE_INCOMPLETE) {
    if (observed.issue === 'MISSING_PARENT_SPAN') chips.push(`缺失父 Span ${observed.parentSpanId}`);
    if (observed.issue === 'LATE_CHILD_SPAN') chips.push(`子步骤早于父步骤 ${fmtMs(observed.parentStartMs - observed.childStartMs)}`);
    if (observed.issue === 'CYCLE_REFERENCE') chips.push(`引用成环 ${(observed.cycleIds || []).length} 个 Span`);
    chips.push('按启发推断标注');
  }
  if (Array.isArray(diag?.spanIds) && diag.spanIds.length > 0) {
    chips.push(`证据 Span ${diag.spanIds.join(' · ')}`);
  }
  return chips;
}

export function computeDiagnosticModel(project, state = {}) {
  const range = state.range || 'today';
  const rangeRuns = getRangeRuns(project, range);
  const mutedSet = state.mutedDiagIds instanceof Set ? state.mutedDiagIds : new Set();
  const entries = [];
  const ruleStats = new Map();

  for (const run of rangeRuns) {
    const spans = (run.spans || []).map((span) => ({ ...span, traceId: run.id }));
    const diagnostics = runDiagnostics({ spans }).filter((diag) => diag.hit !== false);
    for (const diag of diagnostics) {
      const key = `${project.id}::${run.id}::${diag.id}`;
      entries.push({
        key,
        diag,
        run,
        ruleName: RULE_LABELS[diag.ruleId] || diag.ruleId,
        risk: SEVERITY_RANK[diag.severity] ?? 9
      });
      if (!ruleStats.has(diag.ruleId)) {
        ruleStats.set(diag.ruleId, { runIds: new Set(), pricedCost: 0, pricedCount: 0, unpricedCount: 0 });
      }
      const stat = ruleStats.get(diag.ruleId);
      if (!stat.runIds.has(run.id)) {
        stat.runIds.add(run.id);
        const cost = runCostAmount(run);
        if (cost === null) stat.unpricedCount += 1;
        else {
          stat.pricedCost += cost;
          stat.pricedCount += 1;
        }
      }
    }
  }

  entries.sort((a, b) => {
    if (a.risk !== b.risk) return a.risk - b.risk;
    if (b.diag.impact !== a.diag.impact) return b.diag.impact - a.diag.impact;
    const runDiff = (runStartMs(b.run) || 0) - (runStartMs(a.run) || 0);
    if (runDiff !== 0) return runDiff;
    const ruleDiff = compareStr(a.diag.ruleId, b.diag.ruleId);
    if (ruleDiff !== 0) return ruleDiff;
    return compareStr(a.diag.id, b.diag.id);
  });

  const activeEntries = entries.filter((entry) => !mutedSet.has(entry.key));
  const mutedEntries = entries.filter((entry) => mutedSet.has(entry.key));
  return { rangeRuns, entries, activeEntries, mutedEntries, ruleStats };
}

export function buildSparkline(values, { width = 180, height = 48, pad = 4 } = {}) {
  const clean = (Array.isArray(values) ? values : [])
    .map((v) => (typeof v === 'number' && Number.isFinite(v) ? v : null))
    .filter((v) => v !== null);
  let series = clean.length >= 2 ? clean : clean.length === 1 ? [clean[0], clean[0]] : [0, 0];
  if (series.length > 28) series = series.slice(-28);
  const min = Math.min(...series);
  const max = Math.max(...series);
  const span = max - min || 1;
  const innerW = width - pad * 2;
  const innerH = height - pad * 2;
  const points = series.map((v, index) => {
    const x = pad + (index / (series.length - 1)) * innerW;
    const y = pad + innerH - ((v - min) / span) * innerH;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const first = points[0];
  const last = points[points.length - 1];
  const area = `${first} ${points.join(' ')} ${last.split(',')[0]},${height - 1} ${first.split(',')[0]},${height - 1}`;
  return `<svg class="spark" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" aria-hidden="true" focusable="false">
    <polygon class="spark-fill" points="${area}"></polygon>
    <polyline class="spark-line" points="${points.join(' ')}"></polyline>
  </svg>`;
}

function severityBadge(severity) {
  const cls = severity === 'danger' ? 'badge-danger' : severity === 'warn' ? 'badge-warn' : 'badge-info';
  const ic = severity === 'danger' ? 'alert' : severity === 'warn' ? 'alert' : 'info';
  return `<span class="badge ${cls}">${icon(ic, 12)}${SEVERITY_LABEL[severity] || '提示'}</span>`;
}

function evidenceBadge(evidenceKind) {
  const inferred = evidenceKind !== '观测事实';
  return `<span class="badge ${inferred ? 'badge-infer' : 'badge-fact'}">${icon(inferred ? 'sparkle' : 'check', 12)}${esc(evidenceKind)}</span>`;
}

function runHasSpan(run, spanId) {
  if (!spanId) return false;
  return (run.spans || []).some((span) => span && span.id === spanId);
}

function resolveEvidenceTarget(entry) {
  const { diag, run } = entry;
  const spanIds = Array.isArray(diag.spanIds) ? diag.spanIds.filter(Boolean) : [];
  const existing = spanIds.filter((id) => runHasSpan(run, id));
  const missing = spanIds.filter((id) => !runHasSpan(run, id));
  const primarySpan = existing[0] || '';
  const evidenceMissing = spanIds.length === 0 || existing.length === 0;
  return { spanIds, existing, missing, primarySpan, evidenceMissing };
}

function evidenceMissingNote(target, diag) {
  const parts = [];
  if (diag.missingEvidenceReason) parts.push(esc(diag.missingEvidenceReason));
  if (target.evidenceMissing) {
    const missingId = target.spanIds[0] || '（未提供）';
    parts.push(`证据步骤 ${esc(missingId)} 不在本次运行中：仅可查看原轨迹，不会自动定位或标记其他步骤。`);
  } else if (target.missing.length > 0) {
    parts.push(`证据步骤 ${esc(target.missing.join('、'))} 未在本运行中上报，已定位到可用的首条证据。`);
  }
  if (parts.length === 0) return '';
  return `<p class="diag-missing">${icon('info', 13)}<span>${parts.join('；')}</span></p>`;
}

function renderDiagCard(entry, stat, currency, { primary = false } = {}) {
  const { diag, run, ruleName } = entry;
  const target = resolveEvidenceTarget(entry);
  const runCount = stat ? stat.runIds.size : 1;
  const costText = stat && stat.pricedCount > 0 ? fmtMoney(stat.pricedCost, currency) : stat && stat.unpricedCount > 0 ? '未定价' : fmtMoney(null, currency);
  const missing = evidenceMissingNote(target, diag);
  const actionLabel = target.evidenceMissing ? '查看原轨迹' : '直达现场';
  const actionAttrs = `data-action="open-evidence" data-run="${escAttr(run.id)}" data-span="${escAttr(target.primarySpan)}" data-key="${escAttr(entry.key)}"${target.evidenceMissing ? ' data-missing="1"' : ''}`;
  const jumpClass = primary ? 'btn btn-sm btn-primary diag-jump-btn' : 'btn btn-sm diag-jump-btn';
  const actions = `<span class="diag-actions">
        <button class="btn btn-sm btn-ghost" type="button" data-action="mute-diag" data-key="${escAttr(entry.key)}" title="静音仅隐藏展示，不删除证据">${icon('bell-off', 13)}静音</button>
        <button class="btn btn-sm btn-ghost" type="button" data-action="to-eval" data-key="${escAttr(entry.key)}">${icon('flag', 13)}转为回归</button>
        <button class="${jumpClass}" type="button" ${actionAttrs}>${actionLabel}${icon('arrow-right', 13)}</button>
      </span>`;

  if (!primary) {
    return `<article class="diag-card is-${esc(diag.severity)} is-compact" data-diag-key="${escAttr(entry.key)}" data-rule="${escAttr(diag.ruleId)}">
      <div class="diag-compact-body">
        <div class="diag-compact-top">
          <span class="badge badge-${diag.severity === 'danger' ? 'danger' : diag.severity === 'warn' ? 'warn' : 'info'} badge-xs">${SEVERITY_LABEL[diag.severity] || '提示'}</span>
          <span class="diag-rule-name">${esc(ruleName)}</span>
          <span class="diag-run-inline">${icon('play', 11)}<strong>${esc(run.title)}</strong></span>
          <span class="diag-time mono" title="${escAttr(run.title)}">${formatClock(runStartMs(run))}</span>
        </div>
        <h3 class="diag-title">${esc(diag.title)}</h3>
        <p class="diag-summary">${esc(diag.summary)}</p>
        ${missing}
        <div class="diag-impact">${icon('activity', 13)}影响 <strong class="num">${runCount}</strong> 次运行<span class="dot-sep" aria-hidden="true">·</span>关联运行费用 <strong class="num">${esc(costText)}</strong></div>
        ${actions}
      </div>
    </article>`;
  }

  const evidenceChips = buildEvidenceChips(diag)
    .map((chip) => `<span class="chip mono">${esc(chip)}</span>`)
    .join('');
  const runMeta = [run.host, run.model, fmtMs(run.durationMs)].filter(Boolean).join(' · ');
  return `<article class="diag-card is-${esc(diag.severity)} is-primary" data-diag-key="${escAttr(entry.key)}" data-rule="${escAttr(diag.ruleId)}">
    <div class="diag-top">
      ${severityBadge(diag.severity)}
      ${evidenceBadge(diag.evidenceKind)}
      <span class="diag-rule"><span class="diag-rule-name">${esc(ruleName)}</span><code class="mono">${esc(diag.ruleId)}</code><span class="ver mono">v${esc(diag.ruleVersion)}</span></span>
      <span class="diag-time mono" title="${escAttr(run.title)}">${formatClock(runStartMs(run))}</span>
    </div>
    <h3 class="diag-title">${esc(diag.title)}</h3>
    <p class="diag-summary">${esc(diag.summary)}</p>
    <div class="diag-run-context">
      <span class="diag-run-label">${icon('play', 12)}所属运行</span>
      <strong class="diag-run-title">${esc(run.title)}</strong>
      <span class="diag-run-meta mono">${esc(runMeta)}</span>
    </div>
    <div class="diag-evidence">${evidenceChips}</div>
    ${missing}
    <div class="diag-foot">
      <span class="diag-impact">${icon('activity', 13)}影响 <strong class="num">${runCount}</strong> 次运行<span class="dot-sep" aria-hidden="true">·</span>关联运行费用 <strong class="num">${esc(costText)}</strong></span>
      ${actions}
    </div>
  </article>`;
}

function renderDiagnosticsEmpty(mutedCount, rangeRuns = [], range = 'today') {
  if (mutedCount > 0) {
    return `<div class="empty-state" data-empty="no-diagnostics">
      <span class="empty-icon is-ok">${icon('check', 22)}</span>
      <h3 class="empty-title">无待处理诊断</h3>
      <p class="empty-desc">当前时间窗口内的 ${mutedCount} 条诊断已全部静音。静音仅隐藏展示，证据、规则结果与运行数据都完整保留。</p>
      <div class="empty-actions">
        <button class="btn btn-primary" type="button" data-action="unmute-all">${icon('rotate-ccw', 14)}一键恢复已静音诊断</button>
      </div>
    </div>`;
  }
  if (Array.isArray(rangeRuns) && rangeRuns.length === 0) {
    const fallbackRange = range === 'today' ? '7d' : '30d';
    const fallbackLabel = fallbackRange === '7d' ? '近 7 天' : '近 30 天';
    return `<div class="empty-state" data-empty="no-runs">
    <span class="empty-icon">${icon('activity', 22)}</span>
    <h3 class="empty-title">当前时间窗口暂无运行数据</h3>
    <p class="empty-desc">这个时间窗口内还没有上报的运行记录，因此无法产生诊断。可以扩大时间窗口查看，或前往「接入与治理」检查采集器。</p>
    <div class="empty-actions">
      <button class="btn btn-primary" type="button" data-action="set-range" data-range="${fallbackRange}">${icon('rotate-ccw', 14)}切换到${fallbackLabel}</button>
      <button class="btn" type="button" data-action="nav" data-view="connect">${icon('terminal', 14)}检查采集器</button>
    </div>
  </div>`;
  }
  return `<div class="empty-state" data-empty="no-diagnostics">
    <span class="empty-icon is-ok">${icon('shield', 22)}</span>
    <h3 class="empty-title">暂无待处理诊断</h3>
    <p class="empty-desc">当前时间窗口内 ${rangeRuns.length} 次运行均未命中 4 类确定性规则：没有重复失败循环、长耗时瓶颈、返回体超限或不完整 Trace。可切换时间窗口或查看最近运行。</p>
    <div class="empty-actions">
      <button class="btn" type="button" data-action="nav" data-view="traces">${icon('eye', 14)}查看轨迹调试</button>
    </div>
  </div>`;
}

function metricDelta(metrics) {
  if (!metrics.total) return { text: '暂无运行', cls: 'badge-neutral' };
  if (metrics.errorCount > 0) return { text: `${metrics.errorCount} 次失败待排查`, cls: 'badge-danger' };
  if (metrics.warnCount > 0) return { text: `${metrics.warnCount} 次预警待关注`, cls: 'badge-warn' };
  return { text: '当前窗口运行平稳', cls: 'badge-ok' };
}

export function renderOverview({ project, state = {}, projects = [] } = {}) {
  if (state.demoEmpty) return renderFirstRunEmpty(projects);

  const currency = state.currency || 'CNY';
  const model = computeDiagnosticModel(project, state);
  const { rangeRuns, activeEntries, mutedEntries, ruleStats } = model;
  const metrics = summarizeMetrics(rangeRuns);
  const chronoRuns = [...rangeRuns].sort((a, b) => (runStartMs(a) || 0) - (runStartMs(b) || 0));
  const healthSeries = chronoRuns.map((run) => (run.status === 'ok' ? 100 : run.status === 'warn' ? 64 : 28));
  const durationSeries = chronoRuns.map((run) => run.durationMs || 0);
  const costSeries = chronoRuns.map((run) => runCostAmount(run) ?? 0);
  const delta = metricDelta(metrics);
  const mutedCount = mutedEntries.length;

  const [primaryEntry, ...restEntries] = activeEntries;
  const primaryCard = primaryEntry ? renderDiagCard(primaryEntry, ruleStats.get(primaryEntry.diag.ruleId), currency, { primary: true }) : '';
  const compactCards = restEntries.map((entry) => renderDiagCard(entry, ruleStats.get(entry.diag.ruleId), currency)).join('');
  const mutedBanner =
    mutedCount > 0
      ? `<div class="diag-banner" data-testid="muted-banner">
          <span class="diag-banner-text">${icon('bell-off', 14)}已静音 <strong class="num">${mutedCount}</strong> 条诊断（仅隐藏展示，证据未删除）</span>
          <button class="btn btn-sm" type="button" data-action="unmute-all">${icon('rotate-ccw', 13)}一键恢复</button>
        </div>`
      : '';

  const inboxBody =
    activeEntries.length === 0
      ? renderDiagnosticsEmpty(mutedCount, rangeRuns, state.range || 'today')
      : `<div class="diag-list">${primaryCard}${compactCards ? `<div class="diag-compact-list" aria-label="其余待处理诊断">${compactCards}</div>` : ''}</div>`;

  const rangeButtons = [
    ['today', '今天'],
    ['7d', '近 7 天'],
    ['30d', '近 30 天']
  ]
    .map(
      ([range, label]) =>
        `<button type="button" class="${model.rangeRuns && (state.range || 'today') === range ? 'is-active' : ''}" data-action="set-range" data-range="${range}" aria-pressed="${(state.range || 'today') === range}">${label}</button>`
    )
    .join('');

  const costValue = metrics.totalCost === null && metrics.total === 0 ? '—' : metrics.totalCost === null ? '未定价' : fmtMoney(metrics.totalCost, currency);

  return `<div class="page" data-page="overview">
    <header class="page-head overview-head">
      <div class="page-head-text">
        <h1 class="page-title">${esc(project.name)}<span class="page-title-sep" aria-hidden="true">·</span><span class="page-title-sub">运行总览</span></h1>
        <p class="page-desc">${esc(project.subtitle || '仅采集结构化元数据，默认零正文；先看诊断收件箱，再进入现场核对 Span 证据。')}</p>
      </div>
      <div class="head-actions">
        <div class="seg" role="group" aria-label="时间窗口">${rangeButtons}</div>
        <button class="btn" type="button" data-action="nav" data-view="connect">${icon('terminal', 14)}接入采集器</button>
      </div>
    </header>

    <section class="metric-strip panel is-compact" aria-label="核心运行指标">
      <div class="metric-cell metric-main">
        <div class="metric-label">运行健康趋势<span class="metric-window">最近 ${metrics.total} 次运行</span></div>
        <div class="metric-main-row">
          <div class="metric-main-num">
            <span class="metric-value num" data-metric="success-rate">${metrics.successRate}<span class="metric-unit">%</span></span>
            <span class="badge ${delta.cls}">${esc(delta.text)}</span>
          </div>
          ${buildSparkline(healthSeries, { width: 200, height: 54 })}
        </div>
        <div class="metric-foot">
          <span>运行 <strong class="num">${fmtNum(metrics.total)}</strong> 次</span>
          <span class="dot-sep" aria-hidden="true">·</span>
          <span>失败 <strong class="num">${metrics.errorCount}</strong> / 预警 <strong class="num">${metrics.warnCount}</strong></span>
          <span class="dot-sep" aria-hidden="true">·</span>
          <span>覆盖 ${esc(project.hosts?.length || 4)} 类宿主与协议</span>
        </div>
      </div>
      <div class="metric-cell">
        <div class="metric-label">端到端耗时</div>
        <div class="metric-row">
          <span class="metric-value-sm num" data-metric="avg-duration">${fmtMs(metrics.avgDurationMs)}</span>
          ${buildSparkline(durationSeries, { width: 86, height: 30 })}
        </div>
        <div class="metric-foot"><span>平均耗时 · P95 <strong class="num">${fmtMs(metrics.p95DurationMs)}</strong></span></div>
      </div>
      <div class="metric-cell">
        <div class="metric-label">估算费用 <span class="metric-cur mono">${currency === 'USD' ? '$ USD' : '¥ CNY'}</span></div>
        <div class="metric-row">
          <span class="metric-value-sm num" data-metric="total-cost">${esc(costValue)}</span>
          ${buildSparkline(costSeries, { width: 86, height: 30 })}
        </div>
        <div class="metric-foot"><span>Token <strong class="num">${fmtTokens(metrics.totalTokens)}</strong>${metrics.unpricedCount > 0 ? ` · ${metrics.unpricedCount} 条未定价` : ' · 价目表已覆盖'}</span></div>
      </div>
    </section>

    <div class="overview-grid">
      <section class="panel diag-panel" aria-label="诊断收件箱">
        <div class="panel-head diag-panel-head">
          <div>
            <h2 class="panel-title">${icon('activity', 15)}诊断收件箱<span class="count-pill ${activeEntries.length > 0 ? 'is-danger' : ''}" id="inboxCount">${activeEntries.length} 待处理</span></h2>
            <p class="panel-sub">先处理首条命中异常，可直接定位到失败步骤 · 观测事实与启发推断清晰分级</p>
          </div>
          <span class="panel-meta">${mutedCount > 0 ? `已静音 ${mutedCount}` : '规则引擎 · 零外部模型依赖'}</span>
        </div>
        ${mutedBanner}
        ${inboxBody}
      </section>

      <section class="panel runs-panel" aria-label="最近运行">
        <div class="panel-head">
          <div>
            <h2 class="panel-title">最近运行<span class="count-pill" id="runsCount">${esc(renderRunCount({ project, state }))}</span></h2>
            <p class="panel-sub">支持状态 / 宿主 / 模型 / 关键词组合筛选</p>
          </div>
        </div>
        ${renderRunFilters(project, state)}
        <div class="runs-list" id="runsList">${renderRunRows({ project, state })}</div>
      </section>
    </div>
  </div>`;
}

function renderFirstRunEmpty(projects) {
  const sdkChips = [
    ['claude', 'Claude Code'],
    ['codex', 'Codex'],
    ['orca', 'Orca'],
    ['python', 'Python OTLP/HTTP'],
    ['go', 'Go OTLP/HTTP'],
    ['typescript', 'TypeScript OTLP/HTTP']
  ]
    .map(
      ([id, label]) =>
        `<button class="sdk-chip" type="button" data-action="open-sdk" data-sdk="${id}">${esc(label)}</button>`
    )
    .join('');
  const projectCount = Array.isArray(projects) ? projects.length : 3;
  return `<div class="page" data-page="overview-empty">
    <section class="panel empty-hero" data-empty="first-run">
      <span class="empty-hero-mark" aria-hidden="true">${icon('eye', 28)}</span>
      <h1 class="empty-hero-title">还没有任何运行 Trace</h1>
      <p class="empty-hero-desc">当前为 <code class="mono">DEPLOY_MODE=local</code>（仅 <code class="mono">127.0.0.1</code> · 合成样例）演示模式。先一键加载 ${projectCount} 个 100% 脱敏合成项目，或 30 秒接入你的第一个 Agent。</p>
      <div class="empty-actions">
        <button class="btn btn-primary btn-lg" type="button" data-action="load-demo-data">${icon('refresh', 15)}一键加载脱敏合成样例</button>
        <button class="btn btn-lg" type="button" data-action="nav" data-view="connect">${icon('terminal', 15)}查看 6 宿主接入向导</button>
      </div>
      <div class="empty-hero-divider"><span>或者直接按 SDK 接入</span></div>
      <div class="sdk-quick">${sdkChips}</div>
      <p class="empty-hero-note">${icon('lock', 13)}默认零正文：提示词、源码与工具原始返回不会上送；未知字段只保留路径、类型与字节大小。</p>
    </section>
  </div>`;
}

function renderRunFilters(project, state) {
  const filters = state.runFilters || {};
  const status = filters.status || 'all';
  const host = filters.host || 'all';
  const model = filters.model || 'all';
  const query = filters.query || '';
  const rangeRuns = getRangeRuns(project, state.range || 'today');
  const hosts = Array.from(new Set([...(project.hosts || []).map((h) => h.name), ...rangeRuns.map((r) => r.host)])).filter(Boolean);
  const models = Array.from(new Set(rangeRuns.map((r) => r.model))).filter(Boolean).sort();
  const statusOptions = [
    ['all', '全部'],
    ['ok', '正常'],
    ['warn', '预警'],
    ['error', '失败']
  ];
  return `<div class="run-filters">
    <div class="seg seg-sm filter-status-seg" role="group" aria-label="按状态筛选">
      ${statusOptions
        .map(
          ([value, label]) =>
            `<button type="button" class="${status === value ? 'is-active' : ''}" data-action="set-status" data-status="${value}" aria-pressed="${status === value}">${label}</button>`
        )
        .join('')}
    </div>
    <div class="filter-row">
      <label class="sr-only" for="hostFilter">按宿主筛选</label>
      <div class="select-wrap filter-select-wrap">
        <select id="hostFilter" class="select select-sm filter-select" data-filter="host" aria-label="按宿主筛选">
          <option value="all"${host === 'all' ? ' selected' : ''}>全部宿主</option>
          ${hosts.map((h) => `<option value="${escAttr(h)}"${host === h ? ' selected' : ''}>${esc(h)}</option>`).join('')}
        </select>
      </div>
      <label class="sr-only" for="modelFilter">按模型筛选</label>
      <div class="select-wrap filter-select-wrap">
        <select id="modelFilter" class="select select-sm filter-select" data-filter="model" aria-label="按模型筛选">
          <option value="all"${model === 'all' ? ' selected' : ''}>全部模型</option>
          ${models.map((m) => `<option value="${escAttr(m)}"${model === m ? ' selected' : ''}>${esc(m)}</option>`).join('')}
        </select>
      </div>
    </div>
    <div class="search-box">
      ${icon('search', 14)}
      <input id="runSearchInput" class="input search-input" type="search" placeholder="搜索任务、工具、宿主或模型…" value="${escAttr(query)}" autocomplete="off" spellcheck="false" aria-label="搜索最近运行" />
      <button class="btn btn-sm btn-ghost clear-btn ${status === 'all' && host === 'all' && model === 'all' && !query ? 'hidden' : ''}" type="button" data-action="clear-run-filters" id="clearFiltersBtn">清空筛选</button>
    </div>
  </div>`;
}

export function getFilteredRuns(project, state = {}) {
  const filters = state.runFilters || {};
  const rangeRuns = getRangeRuns(project, state.range || 'today');
  return filterRuns(rangeRuns, {
    status: filters.status && filters.status !== 'all' ? filters.status : undefined,
    host: filters.host && filters.host !== 'all' ? filters.host : undefined,
    model: filters.model && filters.model !== 'all' ? filters.model : undefined,
    query: filters.query || undefined
  });
}

export function renderRunRows({ project, state = {} } = {}) {
  const currency = state.currency || 'CNY';
  const rangeRuns = getRangeRuns(project, state.range || 'today');
  const filtered = getFilteredRuns(project, state);
  if (filtered.length === 0) {
    return `<div class="empty-state empty-compact" data-empty="filter">
      <span class="empty-icon">${icon('search', 20)}</span>
      <h3 class="empty-title">筛选结果为空</h3>
      <p class="empty-desc">${rangeRuns.length === 0 ? '当前时间窗口内没有运行记录。' : '没有符合当前状态、宿主、模型与关键词组合的运行记录。'}</p>
      <div class="empty-actions">
        <button class="btn btn-sm btn-primary" type="button" data-action="clear-run-filters">${icon('rotate-ccw', 13)}清空筛选条件</button>
      </div>
    </div>`;
  }
  return filtered
    .map((run) => {
      const status = run.status === 'error' ? 'danger' : run.status === 'warn' ? 'warn' : 'ok';
      const tokens = runTokens(run);
      const cost = runCostAmount(run);
      const hasUnparsed = (run.spans || []).some((span) => span.unparsedMeta);
      const spanCount = (run.spans || []).length;
      return `<button class="run-row" type="button" data-action="open-run" data-run="${escAttr(run.id)}">
        <span class="run-main">
          <span class="run-title-line"><span class="status-dot ${status}" aria-hidden="true"></span><span class="run-title">${esc(run.title)}</span></span>
          <span class="run-meta">
            <span class="run-tag">${esc(run.host)}</span>
            <span class="mono">${esc(run.model)}</span>
            <span>${spanCount} 步</span>
            ${hasUnparsed ? `<span class="badge badge-warn badge-xs">${icon('braces', 10)}未解析元信息</span>` : ''}
          </span>
        </span>
        <span class="run-side">
          <span class="run-cost num">${esc(fmtMoney(cost, currency))}</span>
          <span class="run-sub mono">${fmtMs(run.durationMs)} · ${fmtTokens(tokens)} tok</span>
          <span class="run-time mono">${formatClock(runStartMs(run))}</span>
        </span>
      </button>`;
    })
    .join('');
}

export function renderRunCount({ project, state = {} } = {}) {
  const rangeRuns = getRangeRuns(project, state.range || 'today');
  const filtered = getFilteredRuns(project, state);
  return `${filtered.length} / ${rangeRuns.length}`;
}

export { STATUS_LABEL };
