import { PROJECTS, ASSET_INVENTORY, SDK_SNIPPETS, REDACTION_PRESETS } from './data.mjs';
import {
  isLocalApiAvailable,
  fetchLocalTraces,
  fetchLocalTrace,
  fetchLocalRegressions,
  buildLocalProject,
  applyTraceDetailToRun
} from './local-source.mjs';

const ALLOWED_META_KEYS = new Set([
  'span_id',
  'trace_id',
  'host',
  'model',
  'tool_name',
  'duration_ms',
  'tokens_in',
  'tokens_out',
  'status',
  'error_code'
]);

const SENSITIVE_CONTENT_KEYS = new Set([
  'prompt',
  'source_code',
  'tool_output',
  'gen_ai.prompt',
  'gen_ai.completion',
  'system_instructions',
  'completion'
]);

const state = {
  view: 'traces',
  projectId: 'code-copilot',
  theme: 'light',
  searchQuery: '',
  statusFilter: 'all',
  clusterFilter: null,
  drawerOpen: true,
  drawerMaximized: false,
  selectedRunId: 'run_pay_lock_01',
  selectedSpanId: 'sp_07',
  spanMode: 'tree', // 'tree' | 'waterfall'
  spanSearch: '',
  inspectorTab: 'summary', // 'summary' | 'privacy' | 'raw'
  replayPlaying: false,
  replaySpeed: 2,
  replayProgress: 1, // 0..1
  replayRafId: null,
  replayLastTs: 0,
  liveCounter: 0,
  freshRunId: null,
  selectedEvalCaseId: 'case_01',
  evalRunning: false,
  evalProgressMap: {},
  sdkTab: 'cli',
  dataSource: 'demo', // 'demo' | 'local'
  localProject: null,
  localLoading: false
};

const $ = (id) => document.getElementById(id);

function getProject() {
  if (state.dataSource === 'local' && state.localProject) return state.localProject;
  return PROJECTS[state.projectId];
}

export function filterRuns(runs, { statusFilter = 'all', clusterFilter = null, searchQuery = '' } = {}) {
  const list = Array.isArray(runs) ? runs : [];
  const q = String(searchQuery || '').trim().toLowerCase();
  return list.filter((run) => {
    if (statusFilter === 'issue' && run.status === 'ok') return false;
    if (statusFilter === 'ok' && run.status !== 'ok') return false;
    if (clusterFilter && run.clusterId !== clusterFilter) return false;
    if (!q) return true;
    const hay = `${run.title} ${run.host} ${run.model} ${run.issueTag} ${run.traceShortId} ${run.protocol}`.toLowerCase();
    return hay.includes(q);
  });
}

function getFilteredRuns() {
  const proj = getProject();
  return filterRuns(proj.runs, {
    statusFilter: state.statusFilter,
    clusterFilter: state.clusterFilter,
    searchQuery: state.searchQuery
  });
}

function getSelectedRun() {
  const proj = getProject();
  return proj.runs.find((r) => r.id === state.selectedRunId) || proj.runs[0] || null;
}

export function pickDefaultSpan(run) {
  if (!run || !Array.isArray(run.spans) || !run.spans.length) return null;
  return run.spans.find((s) => s.isEvidence) || run.spans.find((s) => s.status !== 'ok') || run.spans[0];
}

function getDefaultSpanForRun(run) {
  return pickDefaultSpan(run);
}

function getSelectedSpan(run) {
  if (!run) return null;
  return run.spans.find((s) => s.id === state.selectedSpanId) || getDefaultSpanForRun(run);
}

export function fmtMs(ms) {
  if (ms >= 1000) return `${(ms / 1000).toFixed(2)}s`;
  return `${Math.round(ms)}ms`;
}

export function fmtTokens(n) {
  if (!n) return '0';
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

export function fmtCost(run) {
  if (!run || run.costCny === null || run.costCny === undefined || !Number.isFinite(Number(run.costCny))) return '未定价';
  const symbol = run.costCurrency === 'USD' ? '$' : '¥';
  return `${symbol}${Number(run.costCny).toFixed(2)}`;
}

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * 严格 CSP（style-src 'self'）兼容：禁止在 innerHTML 中写入内联 style 属性，
 * 动态几何量通过 data-* 传递后在 DOM 挂载完成时经 CSSOM（style.setProperty）写入。
 */
function applyDynamicGeometry(root) {
  if (!root || typeof root.querySelectorAll !== 'function') return;
  root.querySelectorAll('[data-indent]').forEach((el) => {
    el.style.setProperty('--indent', `${Number(el.dataset.indent) || 0}px`);
  });
  root.querySelectorAll('[data-wf-left]').forEach((el) => {
    el.style.setProperty('--wf-left', `${Number(el.dataset.wfLeft) || 0}%`);
    el.style.setProperty('--wf-width', `${Number(el.dataset.wfWidth) || 0}%`);
  });
  root.querySelectorAll('[data-eval-width]').forEach((el) => {
    el.style.setProperty('--eval-width', `${Number(el.dataset.evalWidth) || 0}%`);
  });
}

function showToast(msg) {
  const region = $('toastRegion');
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  region.appendChild(el);
  window.setTimeout(() => {
    el.remove();
  }, 2600);
}

/* ---------- Project & Navigation ---------- */
function renderProjectSelect() {
  const sel = $('projectSelect');
  const source = state.dataSource === 'local' && state.localProject ? [state.localProject] : Object.values(PROJECTS);
  sel.innerHTML = source
    .map((p) => `<option value="${p.id}" ${p.id === state.projectId ? 'selected' : ''}>${escapeHtml(p.name)}</option>`)
    .join('');
}

function syncSourceUI() {
  const btn = $('sourceToggleBtn');
  if (!btn) return;
  const isLocal = state.dataSource === 'local';
  btn.textContent = isLocal ? '数据源：真实本机' : '数据源：内置示例';
  btn.classList.toggle('is-local', isLocal);
  btn.setAttribute('aria-pressed', String(isLocal));
  btn.title = isLocal ? '当前展示本机只读 API 的真实脱敏轨迹，点击切回内置示例' : '当前展示内置合成示例，点击切换到真实本机（只读本机 API）';
}

function setView(viewName) {
  state.view = viewName;
  stopReplay();
  const labels = { traces: '追踪与排障', evals: '回归评测', ingest: '接入与脱敏' };
  $('currentViewLabel').textContent = labels[viewName] || '';

  document.querySelectorAll('.rail-btn[data-view]').forEach((btn) => {
    const active = btn.dataset.view === viewName;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', String(active));
  });

  ['traces', 'evals', 'ingest'].forEach((v) => {
    const panel = $(`view-${v}`);
    panel.hidden = v !== viewName;
    panel.classList.toggle('is-active', v === viewName);
  });

  if (viewName === 'traces') renderTracesView();
  if (viewName === 'evals') renderEvalsView();
  if (viewName === 'ingest') renderIngestView();
}

/* ---------- Data source: built-in demo vs. local read-only API ---------- */
async function ensureLocalRunDetail(runId) {
  if (state.dataSource !== 'local' || !state.localProject) return;
  const run = state.localProject.runs.find((item) => item.id === runId);
  if (!run || run.detailLoaded) return;
  try {
    const detail = await fetchLocalTrace(runId);
    applyTraceDetailToRun(run, detail);
  } catch (error) {
    run.detailLoaded = true;
    run.spans = run.spans || [];
    run.issueTag = `详情加载失败：${error && error.message ? error.message : '未知错误'}`;
  }
}

async function switchDataSource(nextSource) {
  if (nextSource === 'local') {
    if (state.dataSource === 'local') return;
    if (!isLocalApiAvailable(document)) {
      showToast('当前离线托管环境未检测到本机 API，继续使用内置示例（零网络请求）');
      return;
    }
    state.localLoading = true;
    try {
      const [list, regressions] = await Promise.all([fetchLocalTraces(), fetchLocalRegressions().catch(() => [])]);
      const projectId = list?.project_id || 'guanwei-local';
      state.localProject = buildLocalProject({ projectId, items: list?.items || [], regressions });
      state.dataSource = 'local';
      state.localLoading = false;
      state.projectId = 'local';
      state.clusterFilter = null;
      state.statusFilter = 'all';
      state.searchQuery = '';
      state.spanSearch = '';
      $('searchInput').value = '';
      state.evalRunning = false;
      state.evalProgressMap = {};
      state.selectedEvalCaseId = state.localProject.evals.cases[0]?.id || null;
      const firstRun = state.localProject.runs[0];
      state.selectedRunId = firstRun ? firstRun.id : null;
      if (firstRun) await ensureLocalRunDetail(firstRun.id);
      state.selectedSpanId = firstRun ? getDefaultSpanForRun(firstRun)?.id || null : null;
      stopReplay();
      state.replayProgress = 1;
      state.drawerOpen = true;
      renderProjectSelect();
      syncSourceUI();
      setView('traces');
      showToast(`已切换真实本机数据源：${state.localProject.runs.length} 条脱敏轨迹（只读）`);
    } catch (error) {
      state.localLoading = false;
      state.dataSource = 'demo';
      state.localProject = null;
      syncSourceUI();
      showToast(`本机 API 不可用，已回退内置示例：${error && error.message ? error.message : '请求失败'}`);
    }
    return;
  }
  if (state.dataSource === 'demo') return;
  state.dataSource = 'demo';
  state.localProject = null;
  state.projectId = 'code-copilot';
  state.clusterFilter = null;
  state.statusFilter = 'all';
  state.searchQuery = '';
  $('searchInput').value = '';
  state.selectedRunId = 'run_pay_lock_01';
  state.selectedSpanId = 'sp_07';
  state.selectedEvalCaseId = 'case_01';
  state.replayProgress = 1;
  stopReplay();
  renderProjectSelect();
  syncSourceUI();
  renderAll();
  showToast('已切回内置合成示例数据源');
}

async function selectLocalOrDemoRun(runId) {
  state.selectedRunId = runId;
  if (state.dataSource === 'local') await ensureLocalRunDetail(runId);
  const run = getSelectedRun();
  state.selectedSpanId = getDefaultSpanForRun(run)?.id || null;
  state.drawerOpen = true;
  stopReplay();
  state.replayProgress = 1;
  renderTracesView();
}

function switchProject(projectId) {
  if (state.dataSource === 'local') return;
  state.projectId = projectId;
  state.clusterFilter = null;
  state.statusFilter = 'all';
  state.searchQuery = '';
  $('searchInput').value = '';
  const proj = getProject();
  const firstRun = proj.runs[0];
  state.selectedRunId = firstRun ? firstRun.id : null;
  const defSpan = getDefaultSpanForRun(firstRun);
  state.selectedSpanId = defSpan ? defSpan.id : null;
  state.selectedEvalCaseId = proj.evals.cases[0]?.id || null;
  stopReplay();
  state.replayProgress = 1;
  renderAll();
}

/* ---------- VIEW 1: TRACES MASTER-DETAIL ---------- */
function syncDrawerLayoutClasses() {
  const wb = $('tracesWorkbench');
  const isMobile = window.matchMedia('(max-width: 820px)').matches;
  wb.classList.toggle('is-drawer-open', state.drawerOpen);
  wb.classList.toggle('is-drawer-maximized', !isMobile && state.drawerOpen && state.drawerMaximized);
}

function renderClusterStrip() {
  const proj = getProject();
  const container = $('clusterStrip');
  const pills = [
    `<button class="cluster-chip ${state.clusterFilter === null ? 'is-active' : ''}" data-cluster="" type="button">全部聚簇 <span class="cluster-count">${proj.runs.length}</span></button>`
  ];

  proj.clusters.forEach((clu) => {
    const dotClass = clu.severity === 'danger' ? 'dot-error' : 'dot-warn';
    const active = state.clusterFilter === clu.id ? 'is-active' : '';
    pills.push(
      `<button class="cluster-chip ${active}" data-cluster="${clu.id}" type="button" title="${escapeHtml(clu.title)}">
        <span class="status-dot ${dotClass}"></span>
        <span>${escapeHtml(clu.shortLabel)}</span>
        <span class="cluster-count">${clu.affectedRuns}次</span>
      </button>`
    );
  });

  container.innerHTML = pills.join('');
}

function renderTracesTable() {
  const runs = getFilteredRuns();
  const tbody = $('tracesTableBody');

  if (!runs.length) {
    const emptyText =
      state.dataSource === 'local' && getProject().runs.length === 0
        ? '暂无本机追踪数据：请启动 collector serve 并上报 OTLP Trace，或切回内置示例。'
        : '当前筛选条件下没有匹配的追踪记录。';
    tbody.innerHTML = `<tr><td colspan="6" class="empty-state">${emptyText}</td></tr>`;
    $('traceCountText').textContent = '共 0 条匹配记录';
    return;
  }

  tbody.innerHTML = runs
    .map((run) => {
      const selected = run.id === state.selectedRunId && state.drawerOpen ? 'is-selected' : '';
      const fresh = run.id === state.freshRunId ? 'is-fresh' : '';
      const dotClass = run.status === 'error' ? 'dot-error' : run.status === 'warn' ? 'dot-warn' : 'dot-ok';
      const diagBadgeClass =
        run.status === 'error' ? 'badge-danger' : run.status === 'warn' ? 'badge-warn' : 'badge-ok';

      return `<tr class="trace-row ${selected} ${fresh}" data-run-id="${run.id}">
        <td>
          <div class="trace-cell-main">
            <div class="trace-cell-title">
              <span class="status-dot ${dotClass}" aria-hidden="true"></span>
              <span>${escapeHtml(run.title)}</span>
            </div>
            <div class="trace-cell-meta">
              <span class="host-tag">${escapeHtml(run.host)}</span>
              <span class="trace-model-name">${escapeHtml(run.model)}</span>
              ${run.hasUnparsedMeta ? '<span class="badge badge-teal">已脱敏</span>' : ''}
            </div>
          </div>
        </td>
        <td><span class="badge ${diagBadgeClass}">${escapeHtml(run.issueTag)}</span></td>
        <td class="col-num">${fmtMs(run.durationMs)}</td>
        <td class="col-num col-hide-narrow">${fmtTokens(run.tokens)}</td>
        <td class="col-num col-hide-narrow">${fmtCost(run)}</td>
        <td class="col-time col-hide-narrow">${escapeHtml(run.relativeTime)}</td>
      </tr>`;
    })
    .join('');

  $('traceCountText').textContent = `显示 ${runs.length} / ${getProject().runs.length} 条${state.dataSource === 'local' ? '本机脱敏追踪' : '合成追踪'}`;
}

function renderTraceDrawer() {
  syncDrawerLayoutClasses();
  if (!state.drawerOpen) return;

  const run = getSelectedRun();
  if (!run) {
    $('drawerTitle').textContent = '—';
    $('drawerTraceId').textContent = '—';
    $('drawerSummaryBar').innerHTML = '';
    $('inspectorHeader').innerHTML = '';
    $('spanTreeContainer').innerHTML = '<div class="empty-state">暂无本机追踪数据：请通过本机 Relay 上报 OTLP，或切回内置示例。</div>';
    $('spanDetailBody').innerHTML = '<div class="empty-state">暂无数据可选择</div>';
    return;
  }
  const span = getSelectedSpan(run);
  if (span) state.selectedSpanId = span.id;

  $('drawerTitle').textContent = run.title;
  $('drawerTraceId').textContent = run.traceShortId;

  const proj = getProject();
  const alreadyInEval = proj.evals.cases.some((c) => c.sourceRunId === run.id);
  const addBtn = $('addEvalBtn');
  addBtn.textContent = alreadyInEval ? '已在回归集中' : '+ 加入回归集';
  addBtn.disabled = false;

  // Compact Arize Phoenix style summary strip
  const durRatio = run.baselineCompare
    ? Math.round(((run.durationMs - run.baselineCompare.avgDurationMs) / run.baselineCompare.avgDurationMs) * 100)
    : 0;
  const durDeltaHtml = run.isLocal
    ? `<span class="s-delta">本机实测</span>`
    : durRatio > 15
    ? `<span class="s-delta is-bad">+${durRatio}% 基线</span>`
    : durRatio < -10
    ? `<span class="s-delta is-good">${durRatio}% 基线</span>`
    : `<span class="s-delta">贴近基线</span>`;
  const localBadges = run.isLocal
    ? [
        run.gitDirty ? '<span class="badge badge-warn" title="采集时工作区存在未提交改动，归因时需区分代码变更">git_dirty 未提交改动</span>' : '',
        run.timeInconsistencyMs > 0 ? `<span class="badge badge-danger" title="子 Span 起始时间早于父 Span 超过 100ms，原始时间戳未被修改">时间倒挂告警 +${run.timeInconsistencyMs}ms</span>` : '',
        `<span class="badge badge-teal" title="${escapeHtml(run.devicePolicyLabel || '')}">${escapeHtml(run.devicePolicyLabel || '按采集设备统计（非跨设备自然人归并）')}</span>`,
        run.actorHash ? `<span class="badge mono" title="设备 HMAC actor_hash">${escapeHtml(String(run.actorHash).slice(0, 18))}…</span>` : '',
        run.truncationCount > 0 ? `<span class="badge badge-warn">已截断 ${run.truncationCount} Span</span>` : ''
      ].join('')
    : '';

  const statusText = run.status === 'error' ? '异常中断' : run.status === 'warn' ? '存在瓶颈' : '正常完成';
  const statusDot = run.status === 'error' ? 'dot-error' : run.status === 'warn' ? 'dot-warn' : 'dot-ok';

  $('drawerSummaryBar').innerHTML = `
    <div class="summary-metrics">
      <div class="s-metric">
        <span class="s-label">状态</span>
        <span class="s-val"><span class="status-dot ${statusDot}"></span>${statusText}</span>
      </div>
      <div class="s-metric">
        <span class="s-label">总耗时</span>
        <span class="s-val">${fmtMs(run.durationMs)} ${durDeltaHtml}</span>
      </div>
      <div class="s-metric">
        <span class="s-label">Token</span>
        <span class="s-val">${run.tokens.toLocaleString()}</span>
      </div>
      <div class="s-metric">
        <span class="s-label">估算费用</span>
        <span class="s-val">${fmtCost(run)}</span>
      </div>
      <div class="s-metric">
        <span class="s-label">接入协议</span>
        <span class="s-val mono s-val-protocol">${escapeHtml(run.protocol)}</span>
      </div>
    </div>
    <div class="summary-evals">
      ${localBadges}
      ${(run.evalBadges || [])
        .map(
          (b) =>
            `<span class="badge ${b.pass ? 'badge-ok' : 'badge-danger'}">${escapeHtml(b.name)} ${escapeHtml(b.score)}</span>`
        )
        .join('')}
    </div>
  `;

  // Sync segmented buttons & replay controls
  document.querySelectorAll('.seg-btn[data-span-mode]').forEach((btn) => {
    const active = btn.dataset.spanMode === state.spanMode;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  $('replayStrip').hidden = state.spanMode !== 'waterfall';
  if (state.spanMode === 'waterfall') {
    $('replayScrubInput').value = String(Math.round(state.replayProgress * 1000));
    $('replayTimeText').textContent = fmtMs(run.durationMs * state.replayProgress);
    $('replayPlayBtn').textContent = state.replayPlaying ? '暂停' : '播放';
    $('replaySpeedBtn').textContent = `${state.replaySpeed}x`;
  }

  renderSpanList(run);
  renderSpanInspector(run, span);
}

function renderSpanList(run) {
  const container = $('spanTreeContainer');
  const q = state.spanSearch.trim().toLowerCase();
  const spans = run.spans.filter((s) => !q || `${s.name} ${s.kind} ${s.errorCode || ''}`.toLowerCase().includes(q));

  if (!spans.length) {
    container.innerHTML = `<div class="empty-state">未找到匹配节点</div>`;
    return;
  }

  if (state.spanMode === 'tree') {
    container.innerHTML = spans
      .map((sp) => {
        const selected = sp.id === state.selectedSpanId ? 'is-selected' : '';
        const evidence = sp.isEvidence ? 'is-evidence' : '';
        const indent = sp.depth * 16;
        const kindLabel = sp.kind === 'llm' ? 'LLM' : sp.kind === 'subagent' ? 'AGENT' : 'TOOL';
        const kindClass = `kind-${sp.kind}`;
        const tokenPart =
          sp.tokensIn != null ? `<span>${fmtTokens(sp.tokensIn)} → ${fmtTokens(sp.tokensOut)} tok</span>` : '';
        const bytesPart =
          sp.outputBytes != null ? `<span>返回 ${(sp.outputBytes / 1024).toFixed(1)} KB</span>` : '';
        const errPart = sp.errorCode ? `<span class="badge badge-danger">× ${escapeHtml(sp.errorCode)}</span>` : '';
        const unparsedPart = sp.unparsedMeta ? `<span class="badge badge-teal">unparsed_meta</span>` : '';
        const inversionPart =
          sp.timeInconsistencyMs > 0
            ? `<span class="badge badge-danger" title="子 Span 起始时间早于父 Span 超过 100ms">时间倒挂 +${sp.timeInconsistencyMs}ms</span>`
            : '';

        return `<div class="span-node ${selected} ${evidence}" data-span-id="${sp.id}" data-indent="${indent}">
          <div class="span-node-top">
            <div class="span-name-wrap">
              <span class="kind-tag ${kindClass}">${kindLabel}</span>
              <span class="span-name" title="${escapeHtml(sp.name)}">${escapeHtml(sp.name)}</span>
            </div>
            <span class="span-dur">${fmtMs(sp.durationMs)}</span>
          </div>
          <div class="span-node-meta">
            ${tokenPart}
            ${bytesPart}
            ${sp.costCny ? `<span>¥${sp.costCny.toFixed(2)}</span>` : ''}
            ${errPart}
            ${unparsedPart}
            ${inversionPart}
          </div>
        </div>`;
      })
      .join('');
    applyDynamicGeometry(container);
    return;
  }

  // Waterfall Mode with Mathematically Aligned Playhead
  const total = Math.max(run.durationMs, 1);
  const currentMs = total * state.replayProgress;

  const rowsHtml = spans
    .map((sp) => {
      const leftPct = Math.min(98, (sp.startMs / total) * 100);
      const widthPct = Math.max(2, Math.min(100 - leftPct, (sp.durationMs / total) * 100));
      const barClass =
        sp.status === 'error'
          ? 'bar-error'
          : sp.status === 'warn'
          ? 'bar-warn'
          : sp.kind === 'subagent'
          ? 'bar-subagent'
          : sp.kind === 'tool'
          ? 'bar-tool'
          : '';
      const selected = sp.id === state.selectedSpanId ? 'is-selected' : '';
      const isFuture = sp.startMs > currentMs ? 'is-future' : '';

      return `<div class="wf-row ${selected} ${isFuture}" data-span-id="${sp.id}" data-start-ms="${sp.startMs}">
        <div class="wf-label" title="${escapeHtml(sp.name)}">${escapeHtml(sp.name)}</div>
        <div class="wf-track">
          <div class="wf-bar ${barClass}" data-wf-left="${leftPct.toFixed(2)}" data-wf-width="${widthPct.toFixed(2)}"></div>
          <span class="wf-bar-time">${fmtMs(sp.durationMs)}</span>
        </div>
      </div>`;
    })
    .join('');

  container.innerHTML = `
    <div class="wf-wrap">
      <div class="wf-ruler">
        <span>节点</span>
        <div class="wf-ticks" id="wfTicksRef">
          <span>0s</span>
          <span>${fmtMs(total * 0.25)}</span>
          <span>${fmtMs(total * 0.5)}</span>
          <span>${fmtMs(total * 0.75)}</span>
          <span>${fmtMs(total)}</span>
        </div>
      </div>
      <div class="wf-rows" id="wfRowsContainer">
        <div class="wf-playhead" id="wfPlayhead"></div>
        ${rowsHtml}
      </div>
    </div>
  `;
  applyDynamicGeometry(container);

  positionPlayhead();
  requestAnimationFrame(positionPlayhead);
}

function updateWaterfallReplayDom(run) {
  const total = Math.max(run.durationMs, 1);
  const currentMs = total * state.replayProgress;
  const rows = $('wfRowsContainer');
  if (!rows) {
    renderSpanList(run);
    return;
  }
  rows.querySelectorAll('.wf-row').forEach((row) => {
    const startMs = Number(row.dataset.startMs || 0);
    row.classList.toggle('is-future', startMs > currentMs);
  });
  positionPlayhead();
}

function positionPlayhead() {
  const ticks = $('wfTicksRef');
  const rows = $('wfRowsContainer');
  const head = $('wfPlayhead');
  if (!ticks || !rows || !head) return;
  const rowsRect = rows.getBoundingClientRect();
  const ticksRect = ticks.getBoundingClientRect();
  const leftOffset = ticksRect.left - rowsRect.left;
  const x = leftOffset + ticksRect.width * state.replayProgress;
  head.style.left = `${x.toFixed(1)}px`;
}

function renderLocalDiagnosticsCard(run) {
  if (!run || !run.isLocal) return '';
  const diags = Array.isArray(run.diagnostics) ? run.diagnostics : [];
  const blocking = diags.some((d) => d.severity === 'high');
  const rows = diags.length
    ? diags
        .map((d) => {
          const badges = (d.span_ids || [])
            .slice(0, 3)
            .map((id) => `<button class="btn-secondary btn-xs" data-jump-span="${escapeHtml(id)}" type="button">定位证据 ${escapeHtml(String(id).slice(0, 8))}</button>`)
            .join('');
          return `<div class="local-diag-row"><span class="badge ${d.severity === 'high' ? 'badge-danger' : 'badge-warn'}">${escapeHtml(d.rule_id)}</span><span class="badge badge-teal">${escapeHtml(d.evidence_kind || '观测事实')}</span><span class="local-diag-summary">${escapeHtml(d.summary || '')}</span>${badges}</div>`;
        })
        .join('')
    : '<p class="local-diag-empty">未命中内置规则（REPEAT_FAILURE_LOOP / FINISH_REASON_LENGTH / REPEATED_FILE_OR_FANOUT）。</p>';
  const gitWarn = run.gitDirty ? '<p class="local-git-warn">git_dirty：采集时工作区存在未提交改动，归因时需区分代码变更。</p>' : '';
  return `<div class="info-card ${blocking ? 'info-card-danger' : 'info-card-warn'}">
    <div class="info-card-head">
      <span>本机诊断证据（${diags.length}）</span>
      <span class="badge badge-teal">${escapeHtml(run.devicePolicyLabel || '按采集设备统计（非跨设备自然人归并）')}</span>
    </div>
    <div class="info-card-body">
      ${rows}
      ${gitWarn}
    </div>
  </div>`;
}

function renderSpanInspector(run, span) {
  if (!span) return;
  const proj = getProject();
  const cluster = run.clusterId ? proj.clusters.find((c) => c.id === run.clusterId) : null;

  const statusBadge =
    span.status === 'error'
      ? `<span class="badge badge-danger">报错 · ${escapeHtml(span.errorCode || 'ERROR')}</span>`
      : span.status === 'warn'
      ? `<span class="badge badge-warn">性能 / 体积告警</span>`
      : `<span class="badge badge-ok">正常</span>`;
  const inversionBadge = span.timeInconsistencyMs > 0 ? `<span class="badge badge-danger">时间倒挂 +${span.timeInconsistencyMs}ms</span>` : '';

  $('inspectorHeader').innerHTML = `
    <div class="insp-title-row">
      <h2 class="insp-title">${escapeHtml(span.name)}</h2>
      ${statusBadge}
      ${inversionBadge}
    </div>
    <div class="insp-meta-row">
      <span class="mono">${escapeHtml(span.id)}</span>
      <span>起止 ${fmtMs(span.startMs)} → ${fmtMs(span.startMs + span.durationMs)}</span>
      <span>耗时 ${fmtMs(span.durationMs)}</span>
      ${span.model ? `<span>模型 ${escapeHtml(span.model)}</span>` : ''}
    </div>
  `;

  document.querySelectorAll('.insp-tab[data-insp-tab]').forEach((btn) => {
    const active = btn.dataset.inspTab === state.inspectorTab;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', String(active));
  });

  const body = $('spanDetailBody');

  if (state.inspectorTab === 'summary') {
    const evidenceSpans = run.spans.filter((s) => s.isEvidence);
    const localDiagnosticsHtml = renderLocalDiagnosticsCard(run);
    const clusterCard = cluster
      ? `<div class="info-card ${cluster.severity === 'danger' ? 'info-card-danger' : 'info-card-warn'}">
          <div class="info-card-head">
            <span>自动诊断 · ${escapeHtml(cluster.ruleId)}</span>
            <span class="badge ${cluster.severity === 'danger' ? 'badge-danger' : 'badge-warn'}">${escapeHtml(cluster.evidenceKind)}</span>
          </div>
          <div class="info-card-body">
            <p><strong>${escapeHtml(cluster.title)}</strong></p>
            <p>${escapeHtml(cluster.hint)}</p>
            ${
              evidenceSpans.length
                ? `<div class="evidence-jump-row">
                    ${evidenceSpans
                      .map(
                        (es) =>
                          `<button class="btn-secondary btn-xs" data-jump-span="${es.id}" type="button">定位证据：${escapeHtml(es.name)}</button>`
                      )
                      .join('')}
                  </div>`
                : ''
            }
          </div>
        </div>`
      : '';

    body.innerHTML = `
      ${localDiagnosticsHtml}
      ${clusterCard}
      <div class="info-card">
        <div class="info-card-head">
          <span>当前步骤发生了什么（人话摘要）</span>
          <span class="badge badge-teal">默认无正文</span>
        </div>
        <div class="info-card-body">
          <p>${escapeHtml(span.summary)}</p>
          <div class="kv-grid kv-grid-spaced">
            <div class="kv-item">
              <span class="kv-k">节点类型</span>
              <span class="kv-v">${span.kind.toUpperCase()}</span>
            </div>
            <div class="kv-item">
              <span class="kv-k">持续耗时</span>
              <span class="kv-v">${fmtMs(span.durationMs)}</span>
            </div>
            ${
              span.tokensIn != null
                ? `<div class="kv-item">
                    <span class="kv-k">输入 / 输出 Token</span>
                    <span class="kv-v">${span.tokensIn.toLocaleString()} / ${span.tokensOut.toLocaleString()}</span>
                  </div>`
                : ''
            }
            ${
              span.outputBytes != null
                ? `<div class="kv-item">
                    <span class="kv-k">返回体大小（未落库原文）</span>
                    <span class="kv-v">${(span.outputBytes / 1024).toFixed(1)} KB</span>
                  </div>`
                : ''
            }
          </div>
        </div>
      </div>

      ${
        span.unparsedMeta
          ? `<div class="info-card info-card-teal">
              <div class="info-card-head">
                <span>检测到宿主新增未知字段 · 已阻断原值落库</span>
                <span class="badge badge-teal">unparsed_meta</span>
              </div>
              <div class="info-card-body">
                <p>适配器 <code>${escapeHtml(span.unparsedMeta.adapter_version)}</code> 发现 ${span.unparsedMeta.unknown_fields.length} 个未声明字段，已丢弃原始值，仅保留键路径与字节大小用于兼容排查。</p>
                <pre class="code-block">${escapeHtml(JSON.stringify(span.unparsedMeta, null, 2))}</pre>
              </div>
            </div>`
          : ''
      }
    `;
    return;
  }

  if (state.inspectorTab === 'privacy') {
    const rs = span.redactionStats || { droppedFields: ['prompt.messages'], keptMetaKeys: 7, rawBytesBlocked: 3200 };
    body.innerHTML = `
      <div class="info-card info-card-teal">
        <div class="info-card-head">
          <span>企业内网隐私防线 · 采集端已执行零正文裁剪</span>
          <span class="badge badge-teal">metadata-only</span>
        </div>
        <div class="info-card-body">
          <div class="kv-grid">
            <div class="kv-item">
              <span class="kv-k">本步本地阻断正文字节</span>
              <span class="kv-v">${(rs.rawBytesBlocked / 1024).toFixed(1)} KB（0 字节入库）</span>
            </div>
            <div class="kv-item">
              <span class="kv-k">保留结构化元数据字段</span>
              <span class="kv-v">${rs.keptMetaKeys} 项</span>
            </div>
          </div>
          <p class="info-card-note"><strong>已拦截字段：</strong>${rs.droppedFields.map((f) => `<code>${escapeHtml(f)}</code>`).join('、')}</p>
          <p>如需针对本故障构造回归用例夹具，请通过本机采集器执行脱敏打包并经人工勾选确认。</p>
          <button class="btn-secondary btn-xs insp-sandbox-btn" id="openSandboxFromInspBtn" type="button">打开 Dry-Run 脱敏沙盒验证</button>
        </div>
      </div>

      ${
        span.unparsedMeta
          ? `<div class="info-card">
              <div class="info-card-head"><span>未知字段元数据降级记录</span></div>
              <div class="info-card-body">
                <pre class="code-block">${escapeHtml(JSON.stringify(span.unparsedMeta, null, 2))}</pre>
              </div>
            </div>`
          : ''
      }
    `;
    return;
  }

  // Raw protocol metadata fields (strictly metadata-only JSON)
  const rawMeta = buildTraceRawMeta(run, span);

  body.innerHTML = `
    <div class="info-card">
      <div class="info-card-head">
        <span>归一化 OTLP / 适配器元数据（零正文）</span>
        <span class="mono protocol-inline">${escapeHtml(run.protocol)}</span>
      </div>
      <div class="info-card-body">
        <pre class="code-block">${escapeHtml(JSON.stringify(rawMeta, null, 2))}</pre>
      </div>
    </div>
  `;
}

function renderTracesView() {
  renderClusterStrip();
  renderTracesTable();
  renderTraceDrawer();
}

/* ---------- Replay Loop ---------- */
function stopReplay() {
  state.replayPlaying = false;
  if (state.replayRafId) {
    cancelAnimationFrame(state.replayRafId);
    state.replayRafId = null;
  }
}

function toggleReplay() {
  const run = getSelectedRun();
  if (!run) return;
  if (state.replayPlaying) {
    stopReplay();
    renderTraceDrawer();
    return;
  }
  if (state.replayProgress >= 0.995) {
    state.replayProgress = 0;
  }
  state.replayPlaying = true;
  state.replayLastTs = performance.now();
  $('replayPlayBtn').textContent = '暂停';

  const step = (now) => {
    if (!state.replayPlaying) return;
    const dt = now - state.replayLastTs;
    state.replayLastTs = now;
    const virtualTotalMs = Math.max(2500, Math.min(7000, run.durationMs / 2));
    state.replayProgress = Math.min(1, state.replayProgress + (dt * state.replaySpeed) / virtualTotalMs);
    $('replayScrubInput').value = String(Math.round(state.replayProgress * 1000));
    $('replayTimeText').textContent = fmtMs(run.durationMs * state.replayProgress);
    updateWaterfallReplayDom(run);

    if (state.replayProgress >= 1) {
      stopReplay();
      $('replayPlayBtn').textContent = '播放';
      return;
    }
    state.replayRafId = requestAnimationFrame(step);
  };
  state.replayRafId = requestAnimationFrame(step);
}

/* ---------- Add Trace to Eval Set ---------- */
function addCurrentRunToEval() {
  const proj = getProject();
  const run = getSelectedRun();
  if (!run) return;
  if (state.dataSource === 'local') {
    showToast('真实本机数据源为只读展示，暂不支持加入回归集');
    return;
  }
  const existing = proj.evals.cases.find((c) => c.sourceRunId === run.id);
  if (existing) {
    state.selectedEvalCaseId = existing.id;
    showToast('该追踪已在回归集中，已为你定位到对应评测用例');
    setView('evals');
    return;
  }

  const cluster = run.clusterId ? proj.clusters.find((c) => c.id === run.clusterId) : null;
  const newCase = {
    id: `case_gen_${Date.now().toString().slice(-4)}`,
    title: cluster ? cluster.suggestedEval.title : `防回归：${run.title}`,
    sourceRunId: run.id,
    networkMode: 'strict_offline',
    timeoutSec: 60,
    memoryMb: 512,
    stability: '待运行 (0 / 3)',
    status: 'warn',
    baselineDurationMs: run.durationMs,
    durationMs: Math.round(run.durationMs * 0.72),
    baselineTokens: run.tokens,
    tokens: Math.round(run.tokens * 0.78),
    deltaText: '新建骨架 · 等待隔离沙盒首跑',
    assertions: (cluster?.suggestedEval.assertions || ['端到端耗时不高于基线', '零未授权正文泄露']).map((name) => ({
      name,
      passed: true,
      evidence: '已从追踪元数据自动生成断言骨架，点击「运行隔离回归」执行实测'
    }))
  };

  proj.evals.cases.unshift(newCase);
  state.selectedEvalCaseId = newCase.id;
  renderTraceDrawer();
  showToast(`已生成回归用例「${newCase.title}」，可切到「评测」运行验证`);
}

/* ---------- Live Tail Injection ---------- */
function injectLiveTrace() {
  if (state.dataSource === 'local') {
    showToast('真实本机数据源下不支持模拟注入');
    return;
  }
  const proj = getProject();
  state.liveCounter += 1;
  const id = `run_live_${state.liveCounter}`;
  const isWarn = state.liveCounter % 2 === 1;
  const newRun = {
    id,
    traceShortId: `tr_live${String(state.liveCounter).padStart(3, '0')}`,
    title: isWarn
      ? `热修复账单对账重试策略 (#${state.liveCounter})`
      : `自动校验 API Schema 兼容性 (#${state.liveCounter})`,
    host: isWarn ? 'Codex' : 'Claude Code',
    protocol: isWarn ? 'codex-jsonl' : 'claude-code-jsonl',
    model: isWarn ? 'codex-5.2' : 'claude-sonnet-4',
    status: isWarn ? 'warn' : 'ok',
    issueTag: isWarn ? '返回体 28KB' : '运行平稳',
    startedAt: '刚刚',
    relativeTime: '刚刚',
    durationMs: isWarn ? 8640 : 3120,
    tokens: isWarn ? 19400 : 5820,
    costCny: isWarn ? 0.24 : 0.09,
    hasUnparsedMeta: isWarn,
    evalBadges: [
      { name: 'metadata-only', score: 'PASS', pass: true },
      { name: 'payload-under-20kb', score: isWarn ? '0.00' : '1.00', pass: !isWarn }
    ],
    baselineCompare: { avgDurationMs: 4800, avgTokens: 11200, avgCostCny: 0.14 },
    clusterId: isWarn ? proj.clusters[0]?.id || null : null,
    spans: [
      {
        id: `${id}_s1`,
        parentId: null,
        depth: 0,
        kind: 'llm',
        name: '读取上下文与变更范围',
        startMs: 0,
        durationMs: 1240,
        status: 'ok',
        tokensIn: 3600,
        tokensOut: 490,
        costCny: 0.05,
        model: isWarn ? 'codex-5.2' : 'claude-sonnet-4',
        summary: '实时采集器增量捕获的合成追踪事件，默认零正文落库。',
        redactionStats: { droppedFields: ['prompt.messages'], keptMetaKeys: 9, rawBytesBlocked: 6400 }
      },
      {
        id: `${id}_s2`,
        parentId: `${id}_s1`,
        depth: 1,
        kind: 'tool',
        name: isWarn ? 'mcp:query_billing_diff' : 'run_command: npm run check',
        startMs: 1320,
        durationMs: isWarn ? 5480 : 1800,
        status: isWarn ? 'warn' : 'ok',
        isEvidence: isWarn,
        outputBytes: isWarn ? 28700 : 2100,
        summary: isWarn
          ? '单步返回 28.0 KB 触发体积预警；新增未知字段已剥离。'
          : '工具执行平稳返回，无报错。',
        redactionStats: { droppedFields: ['tool.output'], keptMetaKeys: 7, rawBytesBlocked: isWarn ? 28700 : 2100 },
        unparsedMeta: isWarn
          ? {
              adapter_version: 'codex-jsonl@1.1.0',
              parse_error_code: 'UNKNOWN_FIELDS_DROPPED',
              unknown_fields: [{ key_path: 'live_preview_raw_buf', value_type: 'string', byte_size: 128 }]
            }
          : null
      }
    ]
  };

  proj.runs.unshift(newRun);
  state.freshRunId = id;
  if (state.view !== 'traces') {
    setView('traces');
  } else {
    renderTracesView();
  }
  showToast(`Live Tail 收到新追踪：${newRun.title}`);
}

/* ---------- VIEW 2: EVALS DIFF MATRIX ---------- */
export function computeEvalDeltas(ev = {}) {
  const passDelta = (ev.passRateAfter || 0) - (ev.passRateBefore || 0);
  const durBefore = Number(ev.avgDurationBeforeMs) || 0;
  const costBefore = Number(ev.avgCostBeforeCny) || 0;
  const durDeltaPct = durBefore > 0 ? Math.round((((ev.avgDurationAfterMs || 0) - durBefore) / durBefore) * 100) : 0;
  const costDeltaPct = costBefore > 0 ? Math.round((((ev.avgCostAfterCny || 0) - costBefore) / costBefore) * 100) : 0;
  return { passDelta, durDeltaPct, costDeltaPct };
}

export function buildTraceRawMeta(run = {}, span = {}) {
  return {
    trace_id: run.traceShortId,
    span_id: span.id,
    parent_span_id: span.parentId,
    host: run.host,
    protocol: run.protocol,
    kind: span.kind,
    name: span.name,
    start_offset_ms: span.startMs,
    duration_ms: span.durationMs,
    status: span.status,
    error_code: span.errorCode || null,
    model: span.model || run.model,
    tokens_in: span.tokensIn ?? null,
    tokens_out: span.tokensOut ?? null,
    output_bytes: span.outputBytes ?? null,
    content_policy: 'metadata-only',
    unparsed_meta: span.unparsedMeta || null
  };
}

function renderEvalsView() {
  const proj = getProject();
  const ev = proj.evals;

  $('evalBaselineRef').textContent = ev.baselineRef;
  $('evalCandidateRef').textContent = ev.candidateRef;
  const runBtn = $('runEvalBtn');
  runBtn.disabled = state.evalRunning;
  runBtn.textContent = state.evalRunning ? '受限容器运行中…' : '运行隔离回归';

  const { passDelta, durDeltaPct, costDeltaPct } = computeEvalDeltas(ev);

  $('evalMetricStrip').innerHTML = `
    <div class="metric-cell">
      <span class="m-label">回归通过率</span>
      <div class="m-main">${ev.passRateAfter}% <span class="badge badge-ok">+${passDelta}%</span></div>
      <span class="m-sub">基线 ${ev.passRateBefore}%</span>
    </div>
    <div class="metric-cell">
      <span class="m-label">平均端到端耗时</span>
      <div class="m-main">${fmtMs(ev.avgDurationAfterMs)} <span class="badge badge-ok">${durDeltaPct}%</span></div>
      <span class="m-sub">基线 ${fmtMs(ev.avgDurationBeforeMs)}</span>
    </div>
    <div class="metric-cell">
      <span class="m-label">单任务平均费用</span>
      <div class="m-main">¥${ev.avgCostAfterCny.toFixed(2)} <span class="badge badge-ok">${costDeltaPct}%</span></div>
      <span class="m-sub">基线 ¥${ev.avgCostBeforeCny.toFixed(2)}</span>
    </div>
    <div class="metric-cell">
      <span class="m-label">执行安全边界</span>
      <div class="m-main m-main-sm">0 越权请求 <span class="badge badge-teal">受限容器</span></div>
      <span class="m-sub">只读根文件系统 · 无 DB 凭证</span>
    </div>
  `;

  if (!ev.cases.some((c) => c.id === state.selectedEvalCaseId)) {
    state.selectedEvalCaseId = ev.cases[0]?.id || null;
  }

  $('evalMatrixBody').innerHTML = ev.cases
    .map((c) => {
      const selected = c.id === state.selectedEvalCaseId ? 'is-selected' : '';
      const netLabel = c.networkMode === 'strict_offline' ? '纯断网' : '内网代理白名单';
      const netBadge = c.networkMode === 'strict_offline' ? 'badge-teal' : 'badge-accent';
      const statusBadge =
        c.status === 'pass'
          ? '<span class="badge badge-ok">通过</span>'
          : '<span class="badge badge-warn">波动</span>';
      const durDiff = Math.round(((c.durationMs - c.baselineDurationMs) / Math.max(c.baselineDurationMs, 1)) * 100);
      const tokDiff = Math.round(((c.tokens - c.baselineTokens) / Math.max(c.baselineTokens, 1)) * 100);
      const pct = state.evalProgressMap[c.id];

      return `<tr class="eval-row ${selected}" data-eval-id="${c.id}">
        <td>
          <div class="eval-case-title">${escapeHtml(c.title)}</div>
          <div class="eval-case-delta">${escapeHtml(c.deltaText)}</div>
          ${
            pct != null
              ? `<div class="eval-progress-bar"><div class="eval-progress-fill" data-eval-width="${pct}"></div></div>`
              : ''
          }
        </td>
        <td><span class="badge ${netBadge}">${netLabel}</span></td>
        <td class="tabular">${escapeHtml(c.stability)}</td>
        <td class="col-num">${fmtMs(c.durationMs)} <span class="s-delta ${durDiff <= 0 ? 'is-good' : 'is-bad'}">${durDiff > 0 ? '+' : ''}${durDiff}%</span></td>
        <td class="col-num">${fmtTokens(c.tokens)} <span class="s-delta ${tokDiff <= 0 ? 'is-good' : 'is-bad'}">${tokDiff > 0 ? '+' : ''}${tokDiff}%</span></td>
        <td>${statusBadge}</td>
      </tr>`;
    })
    .join('');
  applyDynamicGeometry($('evalMatrixBody'));

  const selectedCase = ev.cases.find((c) => c.id === state.selectedEvalCaseId) || ev.cases[0];
  renderEvalInspector(selectedCase);
}

function renderEvalInspector(c) {
  const pane = $('evalCaseInspector');
  if (!c) {
    pane.innerHTML = `<div class="empty-state">请选择左侧回归用例查看断言证据</div>`;
    return;
  }

  const netText =
    c.networkMode === 'strict_offline'
      ? 'strict_offline（无默认公网路由，纯确定性离线运行）'
      : 'allowlisted_internal_gateway（强制经独立 Egress Proxy 审计放行）';

  pane.innerHTML = `
    <div class="eval-insp-head">
      <div>
        <h2 class="panel-title">${escapeHtml(c.title)}</h2>
        <p class="panel-desc">${escapeHtml(c.deltaText)}</p>
      </div>
      <span class="badge ${c.status === 'pass' ? 'badge-ok' : 'badge-warn'}">${escapeHtml(c.stability)}</span>
    </div>

    <div class="info-card info-card-teal">
      <div class="info-card-head">
        <span>受限容器执行边界</span>
        <span class="mono mono-sm">UID 65532 · ro-rootfs</span>
      </div>
      <div class="info-card-body">
        <div class="kv-grid">
          <div class="kv-item">
            <span class="kv-k">网络隔离策略</span>
            <span class="kv-v kv-v-sm">${escapeHtml(netText)}</span>
          </div>
          <div class="kv-item">
            <span class="kv-k">资源配额</span>
            <span class="kv-v">内存 ${c.memoryMb} MB · 超时 ${c.timeoutSec}s</span>
          </div>
        </div>
      </div>
    </div>

    <div class="assertion-list">
      <div class="sandbox-label">确定性断言证据（${c.assertions.length} 项）</div>
      ${c.assertions
        .map(
          (a) => `<div class="assertion-item">
            <div class="assertion-head">
              <span>${escapeHtml(a.name)}</span>
              <span class="badge ${a.passed ? 'badge-ok' : 'badge-danger'}">${a.passed ? 'PASS' : 'FAIL'}</span>
            </div>
            <div class="assertion-ev">${escapeHtml(a.evidence)}</div>
          </div>`
        )
        .join('')}
    </div>

    ${
      c.sourceRunId
        ? `<div>
            <button class="btn-secondary btn-xs" data-open-run="${c.sourceRunId}" type="button">跳转查看原始故障追踪</button>
          </div>`
        : ''
    }
  `;
}

function runIsolatedEvalDemo() {
  if (state.evalRunning) return;
  const proj = getProject();
  state.evalRunning = true;
  state.evalProgressMap = {};
  proj.evals.cases.forEach((c) => {
    state.evalProgressMap[c.id] = 12;
  });
  renderEvalsView();

  const steps = [38, 72, 100];
  steps.forEach((val, idx) => {
    window.setTimeout(() => {
      proj.evals.cases.forEach((c) => {
        state.evalProgressMap[c.id] = val;
      });
      if (idx === steps.length - 1) {
        state.evalRunning = false;
        proj.evals.cases.forEach((c) => {
          if (c.stability.startsWith('待运行')) {
            c.stability = '3 / 3 通过';
            c.status = 'pass';
            c.deltaText = '离线验证通过 · 耗时 -28%';
          }
        });
        renderEvalsView();
        showToast('受限容器隔离回归运行完成（0 越权外网请求）');
        window.setTimeout(() => {
          state.evalProgressMap = {};
          if (state.view === 'evals') renderEvalsView();
        }, 1200);
      } else {
        renderEvalsView();
      }
    }, (idx + 1) * 420);
  });
}

/* ---------- VIEW 3: INGEST & REDACTION SANDBOX ---------- */
function renderSdkSnippet() {
  const item = SDK_SNIPPETS[state.sdkTab] || SDK_SNIPPETS.cli;
  document.querySelectorAll('.sdk-tab[data-sdk]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.sdk === state.sdkTab);
  });
  $('sdkNoteText').textContent = item.note;
  $('sdkCodeBlock').textContent = item.code;
}

function renderAssetBudget() {
  $('assetBudgetBody').innerHTML = ASSET_INVENTORY.map((a) => {
    const over = a.tokens > a.limit;
    return `<tr>
      <td><code class="code-sm">${escapeHtml(a.name)}</code></td>
      <td>${escapeHtml(a.kind)}</td>
      <td class="col-num">${a.tokens.toLocaleString()} / ${a.limit.toLocaleString()}</td>
      <td><span class="badge ${over ? 'badge-warn' : 'badge-ok'}">${over ? '偏胖' : '健康'}</span></td>
    </tr>`;
  }).join('');
}

export function redactPayloadObject(obj) {
  const kept = {};
  const droppedSensitive = [];
  const unknownFields = [];

  for (const [k, v] of Object.entries(obj)) {
    const rawSize = new TextEncoder().encode(typeof v === 'string' ? v : JSON.stringify(v)).length;
    if (ALLOWED_META_KEYS.has(k)) {
      kept[k] = v;
    } else if (SENSITIVE_CONTENT_KEYS.has(k)) {
      droppedSensitive.push({ key: k, bytes: rawSize });
    } else {
      unknownFields.push({
        key_path: k,
        value_type: Array.isArray(v) ? 'array' : typeof v,
        byte_size: rawSize
      });
    }
  }

  kept.content_policy = 'metadata-only';
  if (unknownFields.length) {
    kept.unparsed_meta = {
      adapter_version: 'guanwei-collector@1.2.0',
      parse_error_code: 'UNKNOWN_FIELDS_DROPPED',
      unknown_fields: unknownFields
    };
  }

  return { kept, droppedSensitive, unknownFields };
}

function updateRedactionSandbox() {
  const rawText = $('rawPayloadInput').value;
  const auditBar = $('redactionAuditBar');
  const outEl = $('redactedOutput');

  try {
    const parsed = JSON.parse(rawText);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('请输入 JSON 对象');
    }
    const { kept, droppedSensitive, unknownFields } = redactPayloadObject(parsed);
    const totalBlocked =
      droppedSensitive.reduce((acc, x) => acc + x.bytes, 0) +
      unknownFields.reduce((acc, x) => acc + x.byte_size, 0);

    auditBar.innerHTML = `
      <span class="badge badge-teal">零正文策略生效</span>
      <span class="badge badge-danger">已拦截敏感正文 ${droppedSensitive.length} 项</span>
      <span class="badge badge-warn">未知字段降级 unparsed_meta ${unknownFields.length} 项</span>
      <span class="badge">共阻断 ${totalBlocked} Bytes 原值</span>
    `;
    outEl.textContent = JSON.stringify(kept, null, 2);
  } catch (err) {
    auditBar.innerHTML = `<span class="badge badge-danger">JSON 语法错误：${escapeHtml(err.message)}</span>`;
    outEl.textContent = '// 修正左侧 JSON 语法后实时生成脱敏预览';
  }
}

function loadRedactionPreset(key) {
  const preset = REDACTION_PRESETS[key] || REDACTION_PRESETS.claudeUnknown;
  $('rawPayloadInput').value = JSON.stringify(preset.payload, null, 2);
  updateRedactionSandbox();
}

function renderIngestView() {
  renderSdkSnippet();
  renderAssetBudget();
  if (!$('rawPayloadInput').value.trim()) {
    loadRedactionPreset('claudeUnknown');
  } else {
    updateRedactionSandbox();
  }
}

/* ---------- Global Event Wiring ---------- */
async function stepSelectedTrace(delta) {
  const runs = getFilteredRuns();
  if (!runs.length) return;
  const idx = runs.findIndex((r) => r.id === state.selectedRunId);
  const nextIdx = idx === -1 ? 0 : Math.max(0, Math.min(runs.length - 1, idx + delta));
  const target = runs[nextIdx];
  if (!target) return;
  state.selectedRunId = target.id;
  if (state.dataSource === 'local') await ensureLocalRunDetail(target.id);
  const defSpan = getDefaultSpanForRun(target);
  state.selectedSpanId = defSpan ? defSpan.id : null;
  state.drawerOpen = true;
  stopReplay();
  state.replayProgress = 1;
  renderTracesView();
}

function bindEvents() {
  // Rail navigation
  document.querySelectorAll('.rail-btn[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => setView(btn.dataset.view));
  });

  $('brandResetBtn').addEventListener('click', () => setView('traces'));

  // Data source toggle: built-in demo <-> local read-only API
  const sourceBtn = $('sourceToggleBtn');
  if (sourceBtn) {
    sourceBtn.addEventListener('click', () => {
      switchDataSource(state.dataSource === 'demo' ? 'local' : 'demo');
    });
  }

  // Theme toggle
  $('themeToggleBtn').addEventListener('click', () => {
    state.theme = state.theme === 'light' ? 'dark' : 'light';
    document.documentElement.dataset.theme = state.theme;
  });

  // Project switch
  $('projectSelect').addEventListener('change', (e) => switchProject(e.target.value));

  // Live tail
  $('liveTailBtn').addEventListener('click', injectLiveTrace);

  // Trace search & filters
  $('searchInput').addEventListener('input', (e) => {
    state.searchQuery = e.target.value;
    renderTracesTable();
  });

  $('statusFilterPills').addEventListener('click', (e) => {
    const btn = e.target.closest('.filter-pill');
    if (!btn) return;
    state.statusFilter = btn.dataset.status;
    document.querySelectorAll('.filter-pill').forEach((b) => b.classList.toggle('is-active', b === btn));
    renderTracesTable();
  });

  $('clusterStrip').addEventListener('click', (e) => {
    const btn = e.target.closest('.cluster-chip');
    if (!btn) return;
    state.clusterFilter = btn.dataset.cluster || null;
    renderClusterStrip();
    renderTracesTable();
    const runs = getFilteredRuns();
    if (runs.length && !runs.some((r) => r.id === state.selectedRunId)) {
      state.selectedRunId = runs[0].id;
      state.selectedSpanId = getDefaultSpanForRun(runs[0])?.id || null;
      renderTraceDrawer();
    }
  });

  // Click trace row
  $('tracesTableBody').addEventListener('click', (e) => {
    const row = e.target.closest('.trace-row');
    if (!row) return;
    selectLocalOrDemoRun(row.dataset.runId);
  });

  // Drawer top controls
  $('prevTraceBtn').addEventListener('click', () => stepSelectedTrace(-1));
  $('nextTraceBtn').addEventListener('click', () => stepSelectedTrace(1));
  $('addEvalBtn').addEventListener('click', addCurrentRunToEval);
  $('drawerExpandBtn').addEventListener('click', () => {
    state.drawerMaximized = !state.drawerMaximized;
    syncDrawerLayoutClasses();
    if (state.spanMode === 'waterfall') requestAnimationFrame(positionPlayhead);
  });
  $('drawerCloseBtn').addEventListener('click', () => {
    state.drawerOpen = false;
    state.drawerMaximized = false;
    stopReplay();
    renderTracesView();
  });
  $('drawerMobileBackBtn').addEventListener('click', () => {
    state.drawerOpen = false;
    stopReplay();
    renderTracesView();
  });

  // Span mode toggle (Tree vs Waterfall)
  document.querySelectorAll('.seg-btn[data-span-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.spanMode = btn.dataset.spanMode;
      stopReplay();
      state.replayProgress = 1;
      renderTraceDrawer();
    });
  });

  $('spanSearchInput').addEventListener('input', (e) => {
    state.spanSearch = e.target.value;
    const run = getSelectedRun();
    if (run) renderSpanList(run);
  });

  // Replay controls
  $('replayPlayBtn').addEventListener('click', toggleReplay);
  $('replaySpeedBtn').addEventListener('click', () => {
    state.replaySpeed = state.replaySpeed === 1 ? 2 : state.replaySpeed === 2 ? 4 : 1;
    $('replaySpeedBtn').textContent = `${state.replaySpeed}x`;
  });
  $('replayScrubInput').addEventListener('input', (e) => {
    stopReplay();
    const run = getSelectedRun();
    if (!run) return;
    state.replayProgress = Number(e.target.value) / 1000;
    $('replayTimeText').textContent = fmtMs(run.durationMs * state.replayProgress);
    $('replayPlayBtn').textContent = '播放';
    updateWaterfallReplayDom(run);
  });

  // Click span node in tree or waterfall
  $('spanTreeContainer').addEventListener('click', (e) => {
    const node = e.target.closest('[data-span-id]');
    if (!node) return;
    state.selectedSpanId = node.dataset.spanId;
    const run = getSelectedRun();
    if (run) {
      renderSpanList(run);
      renderSpanInspector(run, getSelectedSpan(run));
    }
  });

  // Inspector tabs & internal actions
  document.querySelectorAll('.insp-tab[data-insp-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.inspectorTab = btn.dataset.inspTab;
      const run = getSelectedRun();
      if (run) renderSpanInspector(run, getSelectedSpan(run));
    });
  });

  $('spanDetailBody').addEventListener('click', (e) => {
    const jump = e.target.closest('[data-jump-span]');
    if (jump) {
      state.selectedSpanId = jump.dataset.jumpSpan;
      const run = getSelectedRun();
      if (run) {
        renderSpanList(run);
        renderSpanInspector(run, getSelectedSpan(run));
      }
      return;
    }
    if (e.target.closest('#openSandboxFromInspBtn')) {
      setView('ingest');
    }
  });

  // Evals interactions
  $('runEvalBtn').addEventListener('click', runIsolatedEvalDemo);
  $('evalMatrixBody').addEventListener('click', (e) => {
    const row = e.target.closest('.eval-row');
    if (!row) return;
    state.selectedEvalCaseId = row.dataset.evalId;
    renderEvalsView();
  });
  $('evalCaseInspector').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-open-run]');
    if (!btn) return;
    state.selectedRunId = btn.dataset.openRun;
    const run = getSelectedRun();
    state.selectedSpanId = getDefaultSpanForRun(run)?.id || null;
    state.drawerOpen = true;
    setView('traces');
  });

  // Ingest interactions
  $('sdkTabs').addEventListener('click', (e) => {
    const btn = e.target.closest('.sdk-tab');
    if (!btn) return;
    state.sdkTab = btn.dataset.sdk;
    renderSdkSnippet();
  });

  $('copySnippetBtn').addEventListener('click', async () => {
    const text = $('sdkCodeBlock').textContent;
    try {
      await navigator.clipboard.writeText(text);
      showToast('已复制接入配置到剪贴板');
    } catch {
      showToast('请手动选中代码块复制');
    }
  });

  document.querySelectorAll('[data-preset]').forEach((btn) => {
    btn.addEventListener('click', () => loadRedactionPreset(btn.dataset.preset));
  });

  $('rawPayloadInput').addEventListener('input', updateRedactionSandbox);

  // Keyboard shortcuts (Braintrust style ↑/↓ navigation & Esc close drawer)
  window.addEventListener('keydown', (e) => {
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (state.view !== 'traces') return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      stepSelectedTrace(1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      stepSelectedTrace(-1);
    } else if (e.key === 'Escape' && state.drawerOpen) {
      state.drawerOpen = false;
      state.drawerMaximized = false;
      stopReplay();
      renderTracesView();
    }
  });

  window.addEventListener('resize', () => {
    syncDrawerLayoutClasses();
    if (state.view === 'traces' && state.spanMode === 'waterfall') {
      requestAnimationFrame(positionPlayhead);
    }
  });
}

function renderAll() {
  renderProjectSelect();
  syncSourceUI();
  setView(state.view);
}

// Default mobile view starts on list so user sees traces cleanly first
function initApp() {
  if (window.matchMedia('(max-width: 820px)').matches) {
    state.drawerOpen = false;
  }
  bindEvents();
  renderAll();
}

if (typeof document !== 'undefined' && typeof window !== 'undefined') {
  initApp();
}
