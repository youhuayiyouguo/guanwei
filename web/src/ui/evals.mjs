/**
 * 观微（Guanwei）回归验证中心：Baseline vs Candidate 并排对比、采样点阵与模拟执行状态。
 */

import { summarizeEvalSamples } from '../core/metrics.mjs';
import { fmtMs, fmtTokens, fmtMoney, formatClock } from './format.mjs';
import { esc, escAttr } from './dom.mjs';
import { icon } from './icons.mjs';

export function getEvalCases(project, state = {}) {
  const baseCases = project?.evals?.cases || [];
  const extra = state.extraEvalCases && state.extraEvalCases[project?.id] ? state.extraEvalCases[project.id] : [];
  return [...extra, ...baseCases];
}

function dotMatrix(samples, kind) {
  if (!Array.isArray(samples) || samples.length === 0) {
    return '<span class="sample-empty">无采样数据</span>';
  }
  return samples
    .map((value, index) => {
      const safe = typeof value === 'number' && Number.isFinite(value) ? value : 0;
      return `<span class="sample-dot is-${esc(kind)}" title="第 ${index + 1} 次采样：${esc(fmtMs(safe))}" aria-hidden="true"></span>`;
    })
    .join('');
}

function renderEvalSide(kind, side, currency) {
  const isCandidate = kind === 'candidate';
  const durationStats = summarizeEvalSamples(side?.durationSamplesMs || []);
  const tokenStats = summarizeEvalSamples(side?.tokenSamples || []);
  const prefixText = isCandidate ? '候选 Candidate' : '基线 Baseline';
  const durationStatText =
    durationStats.n > 0
      ? `mean ${fmtMs(durationStats.mean)} · σ ${fmtMs(durationStats.stdDev)}`
      : 'mean — · σ —';
  const durationRangeText =
    durationStats.n > 0 ? `波动区间 ${fmtMs(durationStats.lower)} ~ ${fmtMs(durationStats.upper)}（n=${durationStats.n}）` : '无采样样本';
  const tokenStatText = tokenStats.n > 0 ? `mean ${fmtTokens(tokenStats.mean)} · σ ${fmtTokens(tokenStats.stdDev)}` : 'mean — · σ —';
  return `<div class="eval-side ${isCandidate ? 'is-candidate' : 'is-baseline'}" data-eval-side="${kind}">
    <div class="eval-side-head">
      <span class="eval-prefix ${isCandidate ? 'is-candidate' : 'is-baseline'}">${prefixText}</span>
      <span class="eval-ref mono">${esc(side?.ref || '—')}</span>
    </div>
    <div class="eval-rate-row">
      <span class="eval-rate num">${esc(side?.passRate ?? '—')}<span class="eval-rate-unit">%</span></span>
      <span class="eval-rate-note">通过率 · ${esc(durationStats.n || 0)} 次重复采样</span>
    </div>
    <div class="sample-row">
      <span class="sample-label">耗时采样</span>
      <span class="dot-matrix" aria-hidden="true">${dotMatrix(side?.durationSamplesMs || [], kind)}</span>
      <span class="sample-stats mono">${esc(durationStatText)}</span>
    </div>
    <div class="sample-range mono">${esc(durationRangeText)}</div>
    <div class="sample-row">
      <span class="sample-label">Token 采样</span>
      <span class="dot-matrix" aria-hidden="true">${dotMatrix(side?.tokenSamples || [], kind)}</span>
      <span class="sample-stats mono">${esc(tokenStatText)}</span>
    </div>
    ${side?.costEstimate !== undefined ? `<div class="sample-range mono">费用参考：${esc(side.costEstimate === null ? '未定价' : fmtMoney(side.costEstimate, currency))}</div>` : ''}
  </div>`;
}

function renderSimulatedState(caseId, state) {
  const result = state.evalRunResults && state.evalRunResults[caseId];
  if (!result) return '';
  if (result.status === 'running') {
    return `<div class="sim-banner is-running" data-sim-state="running" role="status">
      <span class="spinner" aria-hidden="true"></span>
      <span>正在模拟执行：准备脱敏夹具 → 校验执行边界 → 回传结构化结果…</span>
    </div>`;
  }
  return `<div class="sim-banner" data-sim-state="simulated" role="status">
    <span class="badge badge-violet">SIMULATED · 模拟演示态</span>
    <span class="sim-text">当前为静态前端演示模式，无真实受限容器执行器；本次仅模拟流程与反馈，不代表真实 pass / succeeded 生产通过。</span>
    <span class="mono sim-time">${formatClock(result.finishedAt)}</span>
  </div>`;
}

function networkLabel(mode) {
  return mode === 'egress_allowlist' ? '独立 Egress Proxy 白名单' : '纯断网确定性执行';
}

function renderAssertions(evalCase) {
  const assertions = evalCase.assertions || [];
  const passedCount = assertions.filter((item) => item.passed === true).length;
  const rows = assertions
    .map((item) => {
      const link =
        item.spanId && item.runId
          ? `<button class="btn btn-sm btn-ghost assert-link" type="button" data-action="open-evidence" data-run="${escAttr(item.runId)}" data-span="${escAttr(item.spanId)}">${icon('arrow-right', 13)}直达源 Span</button>`
          : `<span class="assert-nolink">${icon('info', 13)}无关联 Span 证据</span>`;
      const stateKey = item.passed === true ? 'pass' : item.passed === false ? 'fail' : 'pending';
      const stateLabel = stateKey === 'pass' ? '通过' : stateKey === 'fail' ? '未通过' : '待验证';
      const stateIcon = stateKey === 'pass' ? 'check' : stateKey === 'fail' ? 'x' : 'clock';
      const passedAttr = stateKey === 'pass' ? 'true' : stateKey === 'fail' ? 'false' : 'pending';
      return `<div class="assert-row is-${stateKey}" data-assert-passed="${passedAttr}">
        <span class="assert-icon is-${stateKey}">${icon(stateIcon, 13)}</span>
        <span class="assert-main">
          <span class="assert-name">${stateLabel} · ${esc(item.name)}</span>
          <span class="assert-evidence">${esc(item.evidence)}</span>
        </span>
        ${link}
      </div>`;
    })
    .join('');
  return `<div class="assertions">
    <div class="assertions-head"><span>逐条断言证据</span><span class="assertions-count"><strong class="num">${passedCount}</strong> / ${assertions.length} 通过</span></div>
    ${rows}
  </div>`;
}

function renderEvalCard(evalCase, state, currency) {
  const result = state.evalRunResults && state.evalRunResults[evalCase.id];
  const running = result && result.status === 'running';
  const quotas = evalCase.quotas || { timeoutSec: 60, memoryMb: 512, cpuCores: 1, pidsMax: 64 };
  const badges = [];
  if (evalCase.simulated || evalCase.source === 'from-diagnostic') {
    badges.push('<span class="badge badge-violet badge-xs">simulated 草稿用例</span>');
  }
  if (evalCase.networkMode === 'egress_allowlist') {
    badges.push(`<span class="badge badge-warn badge-xs">${icon('shield', 10)}${networkLabel(evalCase.networkMode)}</span>`);
  } else {
    badges.push(`<span class="badge badge-ok badge-xs">${icon('shield', 10)}${networkLabel(evalCase.networkMode)}</span>`);
  }
  return `<article class="panel eval-card" data-case-id="${escAttr(evalCase.id)}">
    <div class="eval-head">
      <div class="eval-head-main">
        <h3 class="eval-title">${esc(evalCase.title)}</h3>
        <div class="eval-meta">
          ${badges.join('')}
          <span class="mono meta-text">配额 超时 ${esc(quotas.timeoutSec)}s · 内存 ${esc(quotas.memoryMb)}MB · CPU ${esc(quotas.cpuCores)} 核</span>
        </div>
      </div>
      <div class="eval-actions">
        ${evalCase.runId ? `<button class="btn btn-sm" type="button" data-action="open-run" data-run="${escAttr(evalCase.runId)}">${icon('eye', 13)}关联运行</button>` : ''}
        <button class="btn btn-sm btn-primary" type="button" data-action="run-eval" data-case="${escAttr(evalCase.id)}" ${running ? 'disabled aria-busy="true"' : ''}>${icon('play', 13)}${running ? '模拟运行中…' : '运行验证'}</button>
      </div>
    </div>
    ${renderSimulatedState(evalCase.id, state)}
    <div class="eval-compare">
      ${renderEvalSide('baseline', evalCase.baseline, currency)}
      ${renderEvalSide('candidate', evalCase.candidate, currency)}
    </div>
    ${renderAssertions(evalCase)}
  </article>`;
}

export function renderEvals({ project, state = {} } = {}) {
  const evals = project?.evals || { cases: [], summary: {} };
  const summary = evals.summary || {};
  const cases = getEvalCases(project, state);
  const currency = state.currency || 'CNY';

  const passDelta = (summary.passRateAfter ?? 0) - (summary.passRateBefore ?? 0);
  const durDelta =
    summary.avgDurationBeforeMs > 0
      ? Math.round(((summary.avgDurationAfterMs - summary.avgDurationBeforeMs) / summary.avgDurationBeforeMs) * 100)
      : null;
  const costDelta =
    summary.avgCostBefore > 0 && summary.avgCostAfter !== null
      ? Math.round(((summary.avgCostAfter - summary.avgCostBefore) / summary.avgCostBefore) * 100)
      : null;

  const cards = cases.length
    ? cases.map((item) => renderEvalCard(item, state, currency)).join('')
    : `<div class="panel empty-state"><span class="empty-icon">${icon('flag', 22)}</span><h3 class="empty-title">还没有回归用例</h3><p class="empty-desc">在总览诊断收件箱点击「转为回归」或从轨迹调试器保存，即可生成回归验证骨架。</p></div>`;

  return `<div class="page" data-page="evals">
    <header class="page-head">
      <div class="page-head-text">
        <h1 class="page-title">回归验证<span class="page-title-sep" aria-hidden="true">·</span><span class="page-title-sub">Baseline vs Candidate</span></h1>
        <p class="page-desc">改动 Prompt、Skill 或工具后，在零 DB 凭证的受限容器边界内对比基线与候选；重复采样统计波动，断言证据可直达源 Span。</p>
      </div>
      <div class="head-actions">
        <span class="badge badge-neutral mono">${esc(evals.baselineRef || 'baseline')}</span>
        <span class="compare-vs" aria-hidden="true">vs</span>
        <span class="badge badge-accent mono">${esc(evals.candidateRef || 'candidate')}</span>
        <button class="btn btn-primary" type="button" data-action="run-all-evals">${icon('play', 14)}运行全部回归验证</button>
      </div>
    </header>

    <section class="metric-strip panel eval-summary" aria-label="回归对比摘要">
      <div class="metric-cell metric-main">
        <div class="metric-label">回归通过率变化<span class="metric-window">${cases.length} 条用例 · 3 次重复采样</span></div>
        <div class="metric-main-row">
          <div class="metric-main-num">
            <span class="metric-value num">${esc(summary.passRateBefore ?? '—')}<span class="metric-unit">%</span></span>
            <span class="compare-arrow" aria-hidden="true">→</span>
            <span class="metric-value num is-accent">${esc(summary.passRateAfter ?? '—')}<span class="metric-unit">%</span></span>
            <span class="badge ${passDelta >= 0 ? 'badge-ok' : 'badge-danger'}">${passDelta >= 0 ? '+' : ''}${esc(passDelta)} pt</span>
          </div>
        </div>
        <div class="metric-foot"><span>基线 <strong class="mono">${esc(evals.baselineRef || '—')}</strong> 对比候选 <strong class="mono">${esc(evals.candidateRef || '—')}</strong></span></div>
      </div>
      <div class="metric-cell">
        <div class="metric-label">平均端到端耗时</div>
        <div class="metric-row"><span class="metric-value-sm num">${fmtMs(summary.avgDurationBeforeMs)} → ${fmtMs(summary.avgDurationAfterMs)}</span></div>
        <div class="metric-foot"><span>${durDelta === null ? '无基线数据' : `耗时 ${durDelta >= 0 ? '+' : ''}${durDelta}%`}</span></div>
      </div>
      <div class="metric-cell">
        <div class="metric-label">平均单次费用</div>
        <div class="metric-row"><span class="metric-value-sm num">${esc(fmtMoney(summary.avgCostBefore, currency))} → ${esc(fmtMoney(summary.avgCostAfter, currency))}</span></div>
        <div class="metric-foot"><span>${costDelta === null ? '含未定价基线' : `费用 ${costDelta >= 0 ? '+' : ''}${costDelta}%`} · 价目表 ${esc(project?.pricing?.version || '—')}</span></div>
      </div>
    </section>

    <div class="eval-list">${cards}</div>
  </div>`;
}
