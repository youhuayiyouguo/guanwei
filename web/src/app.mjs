/**
 * 观微（Guanwei）工作台前端入口（ADR-005）。
 * 严格 CSP：无内联事件 / 无内联样式；所有交互经事件委托与受控 DOM 构建。
 */

import { DATASET } from './data.mjs';
import { createStaticSource } from './sources/static-source.mjs';
import {
  renderOverview,
  renderRunRows,
  renderRunCount,
  computeDiagnosticModel
} from './ui/overview.mjs';
import {
  renderTraces,
  renderTracesInspector
} from './ui/traces.mjs';
import { renderEvals } from './ui/evals.mjs';
import {
  renderConnect,
  renderSdkPanel,
  renderCollectorPanel,
  renderDryRunOutput,
  renderAuditEntries,
  DRY_RUN_DEFAULT_TEXT
} from './ui/connect.mjs';
import { esc, escAttr, el, clear } from './ui/dom.mjs';
import { icon } from './ui/icons.mjs';
import { formatClock, fmtBytes, fmtNum } from './ui/format.mjs';

const STORAGE_KEYS = { theme: 'gw:theme', currency: 'gw:currency', muted: 'gw:mutedDiagnostics' };

const dataSource = createStaticSource(DATASET);

const state = {
  projectId: 'code-copilot',
  view: 'overview',
  range: 'today',
  currency: 'CNY',
  theme: 'light',
  runFilters: { status: 'all', host: 'all', model: 'all', query: '' },
  mutedDiagIds: new Set(),
  selectedRunId: null,
  selectedSpanId: null,
  highlightSpanId: null,
  locateMissingSpanId: null,
  rawTraceView: false,
  inspectorTab: 'summary',
  sdkTab: 'claude',
  dryRunText: DRY_RUN_DEFAULT_TEXT,
  collectorPaused: false,
  demoEmpty: false,
  evalRunResults: {},
  extraEvalCases: {},
  auditEntries: [],
  governanceOpen: false,
  imeComposing: false,
  projectList: []
};

let commandItems = [];

function $(id) {
  return document.getElementById(id);
}

function storageGet(key) {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function storageSet(key, value) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    return false;
  }
  return true;
}

function loadPersistedState() {
  const theme = storageGet(STORAGE_KEYS.theme);
  if (theme === 'dark' || theme === 'light') state.theme = theme;
  const currency = storageGet(STORAGE_KEYS.currency);
  if (currency === 'USD' || currency === 'CNY') state.currency = currency;
  const mutedRaw = storageGet(STORAGE_KEYS.muted);
  if (mutedRaw) {
    try {
      const parsed = JSON.parse(mutedRaw);
      if (Array.isArray(parsed)) {
        state.mutedDiagIds = new Set(parsed.filter((item) => typeof item === 'string').slice(0, 200));
      }
    } catch {
      state.mutedDiagIds = new Set();
    }
  }
}

function persistMuted() {
  storageSet(STORAGE_KEYS.muted, JSON.stringify(Array.from(state.mutedDiagIds)));
}

function getProject(projectId = state.projectId) {
  return DATASET.projects.find((project) => project.id === projectId) || DATASET.projects[0];
}

function hideToast() {
  clearTimeout(window.__gwToastTimer);
  const node = $('toast');
  if (!node) return;
  node.classList.add('hidden');
  node.textContent = '';
}

function toast(message) {
  const node = $('toast');
  if (!node) return;
  node.textContent = message;
  node.classList.remove('hidden');
  clearTimeout(window.__gwToastTimer);
  window.__gwToastTimer = setTimeout(() => node.classList.add('hidden'), 2600);
}

/* ==================== Shell sync ==================== */
function syncShell() {
  const project = getProject();
  document.documentElement.setAttribute('data-theme', state.theme);
  const currencyLabel = $('currencyLabel');
  if (currencyLabel) currencyLabel.textContent = state.currency === 'USD' ? '$ USD' : '¥ CNY';
  const themeLabel = $('themeLabel');
  if (themeLabel) themeLabel.textContent = state.theme === 'light' ? '浅色' : '暗夜';
  const projectSelect = $('projectSelect');
  if (projectSelect) projectSelect.value = state.projectId;
  const topProject = $('topbarProject');
  if (topProject) topProject.textContent = project.name;
  const demoBtn = $('demoEmptyBtn');
  if (demoBtn) demoBtn.setAttribute('aria-pressed', state.demoEmpty ? 'true' : 'false');
  document.querySelectorAll('.nav-item').forEach((item) => {
    const active = item.dataset.view === state.view;
    item.classList.toggle('is-active', active);
    if (active) item.setAttribute('aria-current', 'page');
    else item.removeAttribute('aria-current');
  });
  let activeDiagCount = 0;
  if (!state.demoEmpty) {
    activeDiagCount = computeDiagnosticModel(project, state).activeEntries.length;
  }
  const pill = $('navDiagCount');
  if (pill) {
    pill.textContent = String(activeDiagCount);
    pill.classList.toggle('is-zero', activeDiagCount === 0);
  }
}

/* ==================== Render ==================== */
function render({ keepScroll = false } = {}) {
  const project = getProject();
  syncShell();
  const main = $('mainView');
  if (!main) return;
  let html = '';
  if (state.view === 'overview') html = renderOverview({ project, state, projects: state.projectList });
  else if (state.view === 'traces') html = renderTraces({ project, state, projects: state.projectList });
  else if (state.view === 'evals') html = renderEvals({ project, state });
  else if (state.view === 'connect') html = renderConnect({ project, state });
  main.innerHTML = html;
  bindDynamicControls();
  if (!keepScroll) window.scrollTo(0, 0);
}

function bindDynamicControls() {
  // 动态控件均通过 document 级事件委托处理；无需逐节点绑定。
}

function updateRunListPartial() {
  const project = getProject();
  const list = $('runsList');
  if (list) list.innerHTML = renderRunRows({ project, state });
  const count = $('runsCount');
  if (count) count.textContent = renderRunCount({ project, state });
  syncFilterControls();
}

function syncFilterControls() {
  const filters = state.runFilters;
  document.querySelectorAll('[data-action="set-status"]').forEach((btn) => {
    const active = btn.dataset.status === (filters.status || 'all');
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  });
  const hostSelect = $('hostFilter');
  if (hostSelect && hostSelect.value !== (filters.host || 'all')) hostSelect.value = filters.host || 'all';
  const modelSelect = $('modelFilter');
  if (modelSelect && modelSelect.value !== (filters.model || 'all')) modelSelect.value = filters.model || 'all';
  const input = $('runSearchInput');
  if (input && document.activeElement !== input && input.value !== (filters.query || '')) input.value = filters.query || '';
  const clearBtn = $('clearFiltersBtn');
  if (clearBtn) {
    const active = (filters.status && filters.status !== 'all') || (filters.host && filters.host !== 'all') || (filters.model && filters.model !== 'all') || Boolean(filters.query);
    clearBtn.classList.toggle('hidden', !active);
  }
}

function setView(view, { scroll = true } = {}) {
  if (!['overview', 'traces', 'evals', 'connect'].includes(view)) return;
  state.view = view;
  hideToast();
  closeDrawer();
  if (view === 'traces') {
    const project = getProject();
    if (!state.selectedRunId || !project.runs.some((run) => run.id === state.selectedRunId)) {
      state.selectedRunId = project.runs[0] ? project.runs[0].id : null;
      state.selectedSpanId = null;
      state.highlightSpanId = null;
    }
    state.locateMissingSpanId = null;
    state.rawTraceView = false;
  }
  render({ keepScroll: !scroll });
}

/* ==================== Traces partial updates ==================== */
function selectSpan(spanId, options = {}) {
  if (!spanId) return;
  const project = getProject();
  const main = $('mainView');
  state.selectedSpanId = spanId;
  state.highlightSpanId = spanId;
  state.locateMissingSpanId = null;
  state.rawTraceView = false;
  // 整体重渲染调用树/诊断与证据导航/详情，保证三者同步且只有当前项标为「已定位」。
  if (main) main.innerHTML = renderTraces({ project, state, projects: state.projectList });
  if (options.focusControl) {
    main?.querySelector(`.${options.focusControl}[data-span-id="${CSS.escape(spanId)}"]`)?.focus({ preventScroll: true });
  } else if (options.focusRow) {
    const selectedRow = document.querySelector('.trace-row.is-selected');
    if (selectedRow) selectedRow.focus({ preventScroll: false });
  }
}

function jumpToEvidence(runId, spanId) {
  const project = getProject();
  const run = project.runs.find((item) => item.id === runId);
  if (!run) {
    toast('未找到对应运行记录');
    return;
  }
  const hasSpan = Boolean(spanId) && ((run.spans || []).some((span) => span && span.id === spanId) || String(spanId).startsWith('gap:'));
  state.selectedRunId = run.id;
  state.inspectorTab = 'summary';
  state.view = 'traces';
  state.rawTraceView = false;
  hideToast();
  closeDrawer();
  if (hasSpan) {
    state.selectedSpanId = spanId;
    state.highlightSpanId = spanId;
    state.locateMissingSpanId = null;
    render();
    const selectedRow = document.querySelector('.trace-row.is-selected');
    if (selectedRow) selectedRow.focus({ preventScroll: true });
  } else {
    // 证据缺失：明确提示并允许查看原轨迹，绝不回退选中或标记其他步骤。
    state.selectedSpanId = null;
    state.highlightSpanId = null;
    state.locateMissingSpanId = spanId || '';
    render();
    const alert = document.querySelector('[data-testid="missing-evidence-alert"]');
    if (alert) {
      alert.setAttribute('tabindex', '-1');
      alert.focus({ preventScroll: true });
    }
  }
}

function openRun(runId) {
  const project = getProject();
  const run = project.runs.find((item) => item.id === runId);
  if (!run) return;
  state.selectedRunId = run.id;
  state.selectedSpanId = null;
  state.highlightSpanId = null;
  state.locateMissingSpanId = null;
  state.rawTraceView = false;
  state.inspectorTab = 'summary';
  state.view = 'traces';
  hideToast();
  closeDrawer();
  render();
}

/* ==================== Modal (controlled DOM) ==================== */
function openModal(node) {
  const backdrop = $('modalBackdrop');
  const body = $('modalBody');
  if (!backdrop || !body) return;
  clear(body);
  body.appendChild(node);
  backdrop.classList.remove('hidden');
  const focusable = body.querySelector('button:not([disabled]), input:not([disabled]), select, [tabindex="0"]');
  if (focusable) focusable.focus();
}

function closeModal() {
  const backdrop = $('modalBackdrop');
  const body = $('modalBody');
  if (backdrop) backdrop.classList.add('hidden');
  if (body) clear(body);
}

function modalHeader(title, desc) {
  return el('div', { class: 'modal-head' }, [
    el('div', {}, [
      el('h2', { class: 'modal-title', id: 'modalTitle', text: title }),
      desc ? el('p', { class: 'modal-desc', text: desc }) : null
    ]),
    el('button', { class: 'icon-btn modal-close', type: 'button', 'aria-label': '关闭弹窗', on: { click: closeModal } }, '×')
  ]);
}

function sectionBox(title, items, tone) {
  const cls = tone ? `modal-section is-${tone}` : 'modal-section';
  return el('div', { class: cls }, [
    title ? el('div', { class: 'modal-section-title', text: title }) : null,
    el('ul', { class: 'modal-list' }, items.map((item) => el('li', { text: item })))
  ]);
}

function buildEvalBoundaryModal({ title, cases }) {
  const wrap = el('div', { class: 'modal-stack' });
  wrap.appendChild(
    modalHeader(
      title,
      '回归任务将派发至独立受限容器 Worker 执行；当前为静态前端演示模式，确认后仅展示 simulated（模拟演示态），不代表真实执行结果。'
    )
  );
  wrap.appendChild(
    sectionBox('受限容器边界（零 DB 凭证）', [
      'Worker 不持有服务端 PostgreSQL 凭证，仅领取短生命周期单任务 Token 与脱敏夹具。',
      '非特权用户运行 · 只读根文件系统 · 不挂载宿主机敏感目录。',
      '严格 CPU / 内存 / 进程数（64）/ 超时配额与超时进程树清理；受限容器提供强隔离执行边界，不等同于硬件级物理隔离。'
    ])
  );
  const networkItems = [];
  const hasOffline = cases.some((item) => (item.networkMode || 'strict_offline') === 'strict_offline');
  const hasEgress = cases.some((item) => item.networkMode === 'egress_allowlist');
  if (hasOffline) networkItems.push('纯断网确定性执行：无公网默认路由，Worker 无直连外部网络能力。');
  if (hasEgress) networkItems.push('独立 Egress Proxy：默认全拒，仅放行管理员配置的内网模型网关白名单并记录全量出口审计日志。');
  wrap.appendChild(sectionBox('网络策略', networkItems, hasEgress && !hasOffline ? 'is-warn' : undefined));
  wrap.appendChild(
    sectionBox(
      '验证用例与资源配额',
      cases.map((item) => {
        const quotas = item.quotas || { timeoutSec: 60, memoryMb: 512, cpuCores: 1, pidsMax: 64 };
        const mode = item.networkMode === 'egress_allowlist' ? '独立 Egress Proxy 白名单' : '纯断网确定性执行';
        return `${item.title} · ${mode} · 超时 ${quotas.timeoutSec}s / 内存 ${quotas.memoryMb}MB / CPU ${quotas.cpuCores} 核 / 进程 ${quotas.pidsMax}`;
      })
    )
  );
  const confirmBtn = el('button', { class: 'btn btn-primary', type: 'button', disabled: true, text: '确认并运行（模拟）' });
  const checkbox = el('input', { type: 'checkbox', id: 'evalBoundaryConfirm' });
  checkbox.addEventListener('change', () => {
    confirmBtn.disabled = !checkbox.checked;
  });
  wrap.appendChild(
    el('label', { class: 'check-row', for: 'evalBoundaryConfirm' }, [checkbox, el('span', { text: '我已确认上述受限容器边界、网络策略与资源配额（静态演示模式仅模拟流程）' })])
  );
  wrap.appendChild(
    el('div', { class: 'modal-actions' }, [
      el('button', { class: 'btn', type: 'button', text: '取消', on: { click: closeModal } }),
      confirmBtn
    ])
  );
  confirmBtn.addEventListener('click', () => {
    closeModal();
    startSimulatedEval(cases.map((item) => item.id));
  });
  return wrap;
}

function startSimulatedEval(caseIds) {
  for (const caseId of caseIds) {
    state.evalRunResults[caseId] = { status: 'running', startedAt: Date.now() };
  }
  if (state.view === 'evals') render({ keepScroll: true });
  setTimeout(() => {
    for (const caseId of caseIds) {
      state.evalRunResults[caseId] = { status: 'simulated', simulated: true, finishedAt: Date.now() };
    }
    if (state.view === 'evals') render({ keepScroll: true });
    toast(`模拟运行完成（simulated）：${caseIds.length} 条用例，静态演示模式未执行真实容器`);
  }, 650);
}

function openEvalConfirmModal(cases) {
  if (!cases || cases.length === 0) return;
  const single = cases.length === 1;
  const title = single ? '确认安全执行边界并启动回归验证' : `确认安全执行边界并启动全量回归（${cases.length} 条用例）`;
  openModal(buildEvalBoundaryModal({ title, cases }));
}

function suggestedAssertions(diag) {
  const observed = diag.observed || {};
  if (diag.ruleId === 'REPEAT_FAILURE_LOOP') {
    return [`同一工具连续失败次数 < ${diag.threshold}`, `工具 ${observed.toolName} 报错类别不再连续出现`];
  }
  if (diag.ruleId === 'SLOW_BOTTLENECK') {
    return [`单步耗时 <= ${diag.threshold}ms`, '端到端耗时不超过历史基线 + 10%'];
  }
  if (diag.ruleId === 'LARGE_PAYLOAD') {
    return [`单步返回体 < ${fmtBytes(diag.threshold)}`, '全链路总 Token 不超过历史基线 + 10%'];
  }
  if (diag.ruleId === 'TRACE_INCOMPLETE') {
    return ['所有子 Span 的 parent_span_id 均可在本批次中找到', '子 Span 开始时间不早于父 Span', '父子引用无环'];
  }
  return ['回归断言：无重复失败循环', '端到端耗时与 Token 不超过基线'];
}

function openDraftEvalModal(entry) {
  const diag = entry.diag;
  const assertions = suggestedAssertions(diag);
  const wrap = el('div', { class: 'modal-stack' });
  wrap.appendChild(
    modalHeader(
      '转为回归测试用例（simulated 草稿）',
      '将为该诊断生成结构化回归用例骨架，并绑定受影响运行与证据 Span；静态演示模式下仅生成草稿，不执行真实容器。'
    )
  );
  wrap.appendChild(
    sectionBox('用例骨架', [
      `用例标题：防复发：${diag.title}`,
      `关联运行：${entry.run.title}`,
      `证据 Span：${diag.spanIds.join('、') || '无'}`,
      `执行边界：零 DB 凭证受限容器 · 纯断网确定性执行 · 超时 60s / 内存 512MB / CPU 1 核`
    ])
  );
  wrap.appendChild(sectionBox('建议断言', assertions));
  const confirmBtn = el('button', { class: 'btn btn-primary', type: 'button', disabled: true, text: '确认生成草稿并查看' });
  const checkbox = el('input', { type: 'checkbox', id: 'draftConfirm' });
  checkbox.addEventListener('change', () => {
    confirmBtn.disabled = !checkbox.checked;
  });
  wrap.appendChild(el('label', { class: 'check-row', for: 'draftConfirm' }, [checkbox, el('span', { text: '我已确认上述用例骨架与受限容器执行边界（仅生成 simulated 草稿）' })]));
  wrap.appendChild(
    el('div', { class: 'modal-actions' }, [
      el('button', { class: 'btn', type: 'button', text: '取消', on: { click: closeModal } }),
      confirmBtn
    ])
  );
  confirmBtn.addEventListener('click', () => {
    closeModal();
    createDraftEvalCase(entry, assertions);
  });
  openModal(wrap);
}

function createDraftEvalCase(entry, assertions) {
  const project = getProject();
  const id = `case_draft_${Date.now().toString(36)}`;
  const draft = {
    id,
    title: `防复发：${entry.diag.title}`,
    runId: entry.run.id,
    networkMode: 'strict_offline',
    quotas: { timeoutSec: 60, memoryMb: 512, cpuCores: 1, pidsMax: 64 },
    baseline: { ref: '待采集基线', passRate: null, durationSamplesMs: [], tokenSamples: [] },
    candidate: { ref: '候选草稿（未运行）', passRate: null, durationSamplesMs: [], tokenSamples: [] },
    assertions: assertions.map((name, index) => ({
      id: `as_draft_${index}`,
      name,
      passed: null,
      evidence: '待运行验证（simulated 草稿用例）',
      runId: entry.run.id,
      spanId: entry.diag.spanIds[0] || null
    })),
    source: 'from-diagnostic',
    simulated: true
  };
  if (!state.extraEvalCases[project.id]) state.extraEvalCases[project.id] = [];
  state.extraEvalCases[project.id].unshift(draft);
  state.evalRunResults[id] = { status: 'simulated', simulated: true, finishedAt: Date.now() };
  state.view = 'evals';
  render();
  toast('已生成 simulated 回归草稿用例（静态演示，未执行真实容器）');
}

function openCleanupModal() {
  const project = getProject();
  const retention = project.policies?.retention || {};
  const partitions = retention.partitions || [];
  const expired = partitions.filter((part) => part.status === 'expired');
  const totalMb = expired.reduce((sum, part) => sum + (Number(part.sizeMb) || 0), 0);
  const totalRows = expired.reduce((sum, part) => sum + (Number(part.rows) || 0), 0);

  const wrap = el('div', { class: 'modal-stack' });
  wrap.appendChild(
    modalHeader(
      '受控人工清理确认（Org Admin）',
      '仅 Org Admin 可执行；提交前请核对影响范围并完成二次确认。提交后将自动写入高优先级审计日志（当前为前端模拟记录）。'
    )
  );
  wrap.appendChild(
    sectionBox(
      '影响预览',
      expired.length > 0
        ? expired.map((part) => `分区 ${part.name} · ${part.sizeMb} MB · ${fmtNum(part.rows)} 行 · 到期日 ${part.expiresAt}`)
        : ['当前没有已过期分区需要清理。'],
      expired.length > 0 ? 'is-danger' : undefined
    )
  );
  wrap.appendChild(
    sectionBox(
      '锁影响与销毁边界',
      [
        '分区解绑与分批清理期间可能产生短暂锁等待，不承诺零锁表；真实锁等待影响以阶段 4/5 压测实测为准。',
        `本次预计影响 ${expired.length} 个过期分区（合计 ${totalMb} MB / ${fmtNum(totalRows)} 行）；不会触碰活跃或保留期内分区。`
      ],
      'is-warn'
    )
  );
  const canRun = expired.length > 0;
  const confirmBtn = el('button', { class: 'btn btn-primary', type: 'button', disabled: true, text: '确认提交受控清理' });
  const checkbox = el('input', { type: 'checkbox', id: 'cleanupConfirmCheck', disabled: !canRun });
  const phraseInput = el('input', {
    class: 'modal-input',
    type: 'text',
    id: 'cleanupPhraseInput',
    placeholder: '输入确认短语 CLEANUP',
    autocomplete: 'off',
    disabled: !canRun
  });
  const syncDisabled = () => {
    const ok = canRun && checkbox.checked && phraseInput.value.trim().toUpperCase() === 'CLEANUP';
    confirmBtn.disabled = !ok;
  };
  checkbox.addEventListener('change', syncDisabled);
  phraseInput.addEventListener('input', syncDisabled);
  wrap.appendChild(el('label', { class: 'check-row', for: 'cleanupConfirmCheck' }, [checkbox, el('span', { text: '我已确认影响范围与可能的锁等待风险，并知晓该操作会写入审计日志' })]));
  wrap.appendChild(
    el('div', { class: 'modal-field' }, [
      el('label', { for: 'cleanupPhraseInput', text: '二次确认：请输入确认短语 CLEANUP' }),
      phraseInput
    ])
  );
  wrap.appendChild(
    el('div', { class: 'modal-actions' }, [
      el('button', { class: 'btn', type: 'button', text: '取消', on: { click: closeModal } }),
      confirmBtn
    ])
  );
  confirmBtn.addEventListener('click', () => {
    closeModal();
    const names = expired.map((part) => part.name).join(', ');
    state.auditEntries.unshift({
      at: formatClock(Date.now()),
      role: 'Org Admin',
      action: 'RETENTION_CLEANUP_REQUEST',
      detail: `影响 ${expired.length} 个过期分区（${names}，${totalMb} MB / ${fmtNum(totalRows)} 行）；二次确认短语与风险勾选已通过`,
      mode: 'recorded · simulated'
    });
    const auditList = $('auditList');
    if (auditList) auditList.innerHTML = renderAuditEntries(state);
    toast('已写入模拟审计日志：RETENTION_CLEANUP_REQUEST（未执行真实删除）');
  });
  openModal(wrap);
}

/* ==================== Drawer / Command palette ==================== */
function openDrawer() {
  const sidebar = $('sidebar');
  const scrim = $('drawerScrim');
  const btn = $('mobileMenuBtn');
  if (sidebar) sidebar.classList.add('is-open');
  if (scrim) scrim.classList.remove('hidden');
  if (btn) btn.setAttribute('aria-expanded', 'true');
}

function closeDrawer() {
  const sidebar = $('sidebar');
  const scrim = $('drawerScrim');
  const btn = $('mobileMenuBtn');
  if (sidebar) sidebar.classList.remove('is-open');
  if (scrim) scrim.classList.add('hidden');
  if (btn) btn.setAttribute('aria-expanded', 'false');
}

function buildCommands() {
  const project = getProject();
  const projectCommands = DATASET.projects.map((item) => ({
    label: `切换项目：${item.name} · ${item.owner}`,
    tag: '项目',
    run: () => switchProject(item.id)
  }));
  const navCommands = [
    ['overview', '前往：总览与诊断收件箱'],
    ['traces', '前往：轨迹调试器'],
    ['evals', '前往：回归验证中心'],
    ['connect', '前往：接入与治理']
  ].map(([view, label]) => ({
    label,
    tag: '页面',
    run: () => setView(view)
  }));
  const runCommands = (project.runs || []).map((run) => ({
    label: `打开运行：${run.title}`,
    tag: run.host,
    run: () => openRun(run.id)
  }));
  const actionCommands = [
    {
      label: `切换主题（当前：${state.theme === 'light' ? '浅色' : '暗夜'}）`,
      tag: '外观',
      run: () => toggleTheme()
    },
    {
      label: `切换币种（当前：${state.currency}）`,
      tag: '外观',
      run: () => toggleCurrency()
    },
    {
      label: state.demoEmpty ? '退出演示空态，恢复合成样例' : '进入演示空态（首次上手）',
      tag: '演示',
      run: () => toggleDemoEmpty()
    }
  ];
  return [...navCommands, ...projectCommands, ...runCommands, ...actionCommands];
}

function openCmd() {
  const backdrop = $('cmdBackdrop');
  const input = $('cmdInput');
  if (!backdrop) return;
  backdrop.classList.remove('hidden');
  if (input) {
    input.value = '';
    input.focus();
  }
  renderCmdList('');
}

function closeCmd() {
  const backdrop = $('cmdBackdrop');
  if (backdrop) backdrop.classList.add('hidden');
}

function renderCmdList(query) {
  const q = String(query || '').trim().toLowerCase();
  const all = buildCommands();
  commandItems = all.filter((item) => !q || item.label.toLowerCase().includes(q) || item.tag.toLowerCase().includes(q));
  const box = $('cmdList');
  if (!box) return;
  if (commandItems.length === 0) {
    box.innerHTML = `<div class="cmdk-empty">没有匹配的命令，试试输入页面名或任务关键词</div>`;
    return;
  }
  box.innerHTML = commandItems
    .map(
      (item, index) =>
        `<button class="cmdk-item" type="button" role="option" data-action="cmd-run" data-cmd-index="${index}"><span>${esc(item.label)}</span><span class="cmdk-item-tag">${esc(item.tag)}</span></button>`
    )
    .join('');
}

function runCommand(index) {
  const item = commandItems[index];
  closeCmd();
  if (item && typeof item.run === 'function') item.run();
}

/* ==================== Actions ==================== */
function toggleTheme() {
  state.theme = state.theme === 'light' ? 'dark' : 'light';
  storageSet(STORAGE_KEYS.theme, state.theme);
  syncShell();
}

function toggleCurrency() {
  state.currency = state.currency === 'CNY' ? 'USD' : 'CNY';
  storageSet(STORAGE_KEYS.currency, state.currency);
  render({ keepScroll: true });
}

function toggleDemoEmpty() {
  state.demoEmpty = !state.demoEmpty;
  if (state.demoEmpty) state.view = 'overview';
  render();
  toast(state.demoEmpty ? '已进入演示空态（首次上手）' : '已恢复脱敏合成样例');
}

function switchProject(projectId) {
  if (!DATASET.projects.some((project) => project.id === projectId)) return;
  state.projectId = projectId;
  state.runFilters = { status: 'all', host: 'all', model: 'all', query: '' };
  state.selectedRunId = null;
  state.selectedSpanId = null;
  state.highlightSpanId = null;
  state.locateMissingSpanId = null;
  state.rawTraceView = false;
  state.demoEmpty = false;
  hideToast();
  render();
}

function copyText(text) {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      return navigator.clipboard.writeText(text);
    }
    return Promise.reject(new Error('clipboard unavailable'));
  } catch (error) {
    return Promise.reject(error);
  }
}

function handleAction(action, target) {
  const project = getProject();
  switch (action) {
    case 'nav':
      setView(target.dataset.view);
      break;
    case 'open-nav':
      openDrawer();
      break;
    case 'toggle-theme':
      toggleTheme();
      break;
    case 'toggle-currency':
      toggleCurrency();
      break;
    case 'open-cmd':
      openCmd();
      break;
    case 'cmd-run':
      runCommand(Number(target.dataset.cmdIndex));
      break;
    case 'toggle-demo-empty':
      toggleDemoEmpty();
      break;
    case 'load-demo-data':
      state.demoEmpty = false;
      state.view = 'overview';
      render();
      toast('已加载 3 个 100% 脱敏合成样例项目');
      break;
    case 'set-range':
      state.range = target.dataset.range || 'today';
      state.runFilters = { status: 'all', host: 'all', model: 'all', query: '' };
      render();
      break;
    case 'mute-diag':
      if (target.dataset.key) {
        state.mutedDiagIds.add(target.dataset.key);
        persistMuted();
        render({ keepScroll: true });
        toast('已静音 1 条诊断（仅隐藏展示，证据与数据完整保留）');
      }
      break;
    case 'unmute-all':
      state.mutedDiagIds.clear();
      persistMuted();
      render({ keepScroll: true });
      toast('已恢复全部已静音诊断');
      break;
    case 'to-eval': {
      const model = computeDiagnosticModel(project, state);
      const entry = model.entries.find((item) => item.key === target.dataset.key);
      if (entry) openDraftEvalModal(entry);
      break;
    }
    case 'open-evidence':
      jumpToEvidence(target.dataset.run, target.dataset.span);
      break;
    case 'open-run':
      openRun(target.dataset.run);
      break;
    case 'to-eval-run': {
      const run = project.runs.find((item) => item.id === target.dataset.run);
      if (!run) break;
      const model = computeDiagnosticModel(project, state);
      const existing = model.entries.find((item) => item.run.id === run.id);
      if (existing) {
        openDraftEvalModal(existing);
      } else {
        const evidenceSpan = (run.spans || []).find((span) => span.status === 'error') || (run.spans || [])[0];
        openDraftEvalModal({
          run,
          diag: {
            ruleId: 'RUN_REGRESSION',
            title: `回归防护：${run.title}`,
            spanIds: evidenceSpan ? [evidenceSpan.id] : [],
            observed: {},
            threshold: 0
          }
        });
      }
      break;
    }
    case 'set-status':
      state.runFilters.status = target.dataset.status || 'all';
      updateRunListPartial();
      break;
    case 'clear-run-filters':
      state.runFilters = { status: 'all', host: 'all', model: 'all', query: '' };
      syncFilterControls();
      updateRunListPartial();
      toast('已清空筛选条件');
      break;
    case 'select-span':
      selectSpan(target.dataset.spanId, {
        focusControl: ['evidence-btn', 'diag-chip', 'trace-row'].find(name => target.classList.contains(name))
      });
      break;
    case 'view-raw-trace': {
      state.selectedRunId = target.dataset.run || state.selectedRunId;
      state.selectedSpanId = null;
      state.highlightSpanId = null;
      state.locateMissingSpanId = null;
      state.rawTraceView = true;
      state.inspectorTab = 'summary';
      hideToast();
      render();
      const notice = document.querySelector('[data-testid="raw-trace-notice"]');
      if (notice) {
        notice.setAttribute('tabindex', '-1');
        notice.focus({ preventScroll: true });
      }
      break;
    }
    case 'set-insp-tab':
      state.inspectorTab = target.dataset.tab || 'summary';
      updateInspectorOnly();
      break;
    case 'run-eval': {
      const casesList = project.evals.cases.concat(state.extraEvalCases[project.id] || []);
      const item = casesList.find((evalCase) => evalCase.id === target.dataset.case);
      if (item) openEvalConfirmModal([item]);
      break;
    }
    case 'run-all-evals': {
      const casesList = project.evals.cases.concat(state.extraEvalCases[project.id] || []);
      if (casesList.length > 0) openEvalConfirmModal(casesList);
      break;
    }
    case 'set-sdk': {
      state.sdkTab = target.dataset.sdk || 'claude';
      const panel = $('sdkPanel');
      if (panel) panel.innerHTML = renderSdkPanel({ state });
      break;
    }
    case 'copy-sdk': {
      const codeBlock = $('sdkCodeBlock');
      const text = codeBlock ? codeBlock.textContent : '';
      copyText(text)
        .then(() => toast('已复制接入配置'))
        .catch(() => toast('浏览器未授予剪贴板权限，请手动选中复制'));
      break;
    }
    case 'reset-dry-run':
      state.dryRunText = DRY_RUN_DEFAULT_TEXT;
      {
        const input = $('dryRunInput');
        if (input) input.value = DRY_RUN_DEFAULT_TEXT;
      }
      updateDryRunOutput();
      toast('已重置为合成 Dry-Run 样例');
      break;
    case 'toggle-collector':
      state.collectorPaused = !state.collectorPaused;
      {
        const panel = $('collectorPanel');
        if (panel) panel.innerHTML = renderCollectorPanel({ state });
      }
      toast(state.collectorPaused ? '采集器模拟已暂停（Demo 模拟状态）' : '采集器模拟已恢复缓冲（Demo 模拟状态）');
      break;
    case 'open-cleanup-modal':
      openCleanupModal();
      break;
    case 'open-sdk':
      state.sdkTab = target.dataset.sdk || 'claude';
      state.view = 'connect';
      hideToast();
      render();
      break;
    default:
      break;
  }
}

function updateInspectorOnly() {
  const project = getProject();
  const inspector = $('inspectorPanel');
  if (!inspector) return;
  inspector.innerHTML = renderTracesInspector({ project, state });
}

function updateDryRunOutput() {
  const output = $('dryRunOutput');
  if (output) output.innerHTML = renderDryRunOutput(state.dryRunText);
}

/* ==================== Event wiring ==================== */
function onDocumentClick(event) {
  const target = event.target instanceof Element ? event.target.closest('[data-action]') : null;
  if (target) {
    handleAction(target.dataset.action, target);
    return;
  }
  if (event.target && event.target.id === 'modalBackdrop') closeModal();
  if (event.target && event.target.id === 'cmdBackdrop') closeCmd();
  if (event.target && event.target.id === 'drawerScrim') closeDrawer();
  const summary = event.target instanceof Element ? event.target.closest('.gov-summary') : null;
  if (summary) {
    const fold = summary.closest('details');
    window.requestAnimationFrame(() => {
      if (fold) state.governanceOpen = Boolean(fold.open);
    });
  }
}

function onDocumentInput(event) {
  const target = event.target;
  if (!target) return;
  if (target.id === 'runSearchInput') {
    if (state.imeComposing) return;
    state.runFilters.query = target.value;
    updateRunListPartial();
  } else if (target.id === 'dryRunInput') {
    state.dryRunText = target.value;
    updateDryRunOutput();
  } else if (target.id === 'cmdInput') {
    renderCmdList(target.value);
  }
}

function onDocumentChange(event) {
  const target = event.target;
  if (!target) return;
  if (target.id === 'projectSelect') {
    switchProject(target.value);
  } else if (target.id === 'traceRunSelect') {
    state.selectedRunId = target.value;
    state.selectedSpanId = null;
    state.highlightSpanId = null;
    state.locateMissingSpanId = null;
    state.rawTraceView = false;
    state.inspectorTab = 'summary';
    render({ keepScroll: true });
  } else if (target.dataset && target.dataset.filter === 'host') {
    state.runFilters.host = target.value || 'all';
    updateRunListPartial();
  } else if (target.dataset && target.dataset.filter === 'model') {
    state.runFilters.model = target.value || 'all';
    updateRunListPartial();
  }
}

function onCompositionStart(event) {
  if (event.target && event.target.id === 'runSearchInput') state.imeComposing = true;
}

function onCompositionEnd(event) {
  if (event.target && event.target.id === 'runSearchInput') {
    state.imeComposing = false;
    state.runFilters.query = event.target.value;
    updateRunListPartial();
  }
}

function onDocumentKeydown(event) {
  const modalOpen = !$('modalBackdrop')?.classList.contains('hidden');
  const cmdOpen = !$('cmdBackdrop')?.classList.contains('hidden');

  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    if (cmdOpen) closeCmd();
    else openCmd();
    return;
  }
  if (event.key === 'Escape') {
    if (cmdOpen) {
      closeCmd();
      return;
    }
    if (modalOpen) {
      closeModal();
      return;
    }
    closeDrawer();
    return;
  }
  if (cmdOpen) {
    if (event.key === 'Enter' && document.activeElement && document.activeElement.id === 'cmdInput') {
      event.preventDefault();
      if (commandItems.length > 0) runCommand(0);
    }
    return;
  }
  if (modalOpen) return;
  const active = document.activeElement;
  const tag = active && active.tagName ? active.tagName.toLowerCase() : '';
  if (tag === 'input' || tag === 'select' || tag === 'textarea' || (active && active.isContentEditable)) return;

  if (state.view === 'traces' && (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Enter')) {
    const rows = Array.from(document.querySelectorAll('#traceList .trace-row'));
    if (rows.length === 0) return;
    if (event.key === 'Enter') {
      if (active && active.closest && active.closest('.trace-row')) {
        event.preventDefault();
        const inspector = $('inspectorPanel');
        if (inspector) inspector.focus();
      }
      return;
    }
    event.preventDefault();
    const currentIndex = rows.findIndex((row) => row.dataset.spanId === state.selectedSpanId);
    const baseIndex = currentIndex >= 0 ? currentIndex : 0;
    const nextIndex = event.key === 'ArrowDown' ? Math.min(rows.length - 1, baseIndex + 1) : Math.max(0, baseIndex - 1);
    const nextRow = rows[nextIndex];
    if (nextRow) {
      selectSpan(nextRow.dataset.spanId, { focusRow: true });
    }
  }
}

function onGovernanceToggle(event) {
  const target = event.target;
  if (target && target.id === 'governanceFold') {
    state.governanceOpen = Boolean(target.open);
  }
}

function bindStaticControls() {
  document.addEventListener('click', onDocumentClick);
  document.addEventListener('input', onDocumentInput);
  document.addEventListener('change', onDocumentChange);
  document.addEventListener('compositionstart', onCompositionStart);
  document.addEventListener('compositionend', onCompositionEnd);
  document.addEventListener('keydown', onDocumentKeydown);
  document.addEventListener('toggle', onGovernanceToggle, true);
}

async function boot() {
  loadPersistedState();
  bindStaticControls();
  try {
    state.projectList = await dataSource.listProjects();
  } catch {
    state.projectList = DATASET.projects.map((project) => ({ id: project.id, name: project.name, owner: project.owner }));
  }
  const project = getProject();
  state.selectedRunId = project.runs[0] ? project.runs[0].id : null;
  render();
}

boot();
