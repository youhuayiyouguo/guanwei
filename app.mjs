import { PROJECTS, ASSET_INVENTORY, PRICING_ROWS } from './data.mjs';

const USD_RATE = 7.2;

const state = {
  projectId: 'code-copilot',
  view: 'overview', // 'overview' | 'debugger' | 'evals' | 'connect'
  range: 'today', // 'today' | '7d' | '30d'
  currency: 'CNY',
  theme: 'light',
  runStatusFilter: 'all',
  runHostFilter: 'all',
  runQuery: '',
  selectedRunId: 'run_pay_lock_01',
  selectedSpanId: 'sp_05',
  showAllSteps: false,
  inspectorTab: 'summary', // 'summary' | 'compare' | 'protocol'
  expandedEvalId: 'case_01',
  sdkTab: 'claude',
  mutedClusters: new Set()
};

function esc(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getProject() {
  return PROJECTS[state.projectId] || PROJECTS['code-copilot'];
}

function fmtMoney(cny) {
  const val = state.currency === 'USD' ? cny / USD_RATE : cny;
  const sym = state.currency === 'USD' ? '$' : '¥';
  if (val >= 10) return `${sym}${val.toFixed(1)}`;
  return `${sym}${val.toFixed(2)}`;
}

function fmtMs(ms) {
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)}s` : `${ms}ms`;
}

function fmtNum(n) {
  return Number(n || 0).toLocaleString('zh-CN');
}

function toast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(window.__gwToast);
  window.__gwToast = setTimeout(() => el.classList.add('hidden'), 2400);
}

function closeDrawer() {
  document.getElementById('sidebar').classList.remove('open');
  document.getElementById('drawerScrim').classList.add('hidden');
}

function renderSparkline(values, strokeColor) {
  const max = Math.max(...values);
  const min = Math.min(...values);
  const span = max - min || 1;
  const pts = values
    .map((v, i) => {
      const x = (i / Math.max(1, values.length - 1)) * 68 + 2;
      const y = 23 - ((v - min) / span) * 18;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
  return `<svg class="sparkline" viewBox="0 0 72 26" fill="none" aria-hidden="true">
    <polyline points="${pts}" stroke="${strokeColor}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
  </svg>`;
}

function updateChrome() {
  document.documentElement.setAttribute('data-theme', state.theme);
  document.getElementById('currencyBtn').textContent = state.currency === 'CNY' ? '人民币 ¥' : '美元 $';
  document.getElementById('themeBtn').textContent = state.theme === 'light' ? '暗夜' : '浅色';
  document.getElementById('projectSelect').value = state.projectId;

  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === state.view);
  });

  const proj = getProject();
  const activeClusters = proj.clusters.filter((c) => !state.mutedClusters.has(c.id));
  const pill = document.getElementById('navIssueCount');
  pill.textContent = String(activeClusters.length);
  pill.classList.toggle('hidden', activeClusters.length === 0);
}

/* ==================== VIEW 1: OVERVIEW (运行与异常) ==================== */
function renderOverview() {
  const proj = getProject();
  const mult = state.range === 'today' ? 1 : state.range === '7d' ? 6.4 : 24.8;
  const k = proj.kpis;
  const activeClusters = proj.clusters.filter((c) => !state.mutedClusters.has(c.id));

  const hosts = [...new Set(proj.runs.map((r) => r.host))];
  const filteredRuns = proj.runs.filter((r) => {
    if (state.runStatusFilter !== 'all' && r.status !== state.runStatusFilter) return false;
    if (state.runHostFilter !== 'all' && r.host !== state.runHostFilter) return false;
    if (state.runQuery && !r.title.toLowerCase().includes(state.runQuery.toLowerCase()) && !r.host.toLowerCase().includes(state.runQuery.toLowerCase())) {
      return false;
    }
    return true;
  });

  const clusterRows =
    activeClusters.length === 0
      ? `<div style="padding:28px;text-align:center;color:var(--ink-muted);">当前时间窗口内无待处理的高频异常归因。</div>`
      : activeClusters
          .map(
            (c) => `
          <div class="cluster-row" data-open-run="${esc(c.representativeRunId)}">
            <div>
              <div class="cluster-title-line">
                <span class="status-dot ${c.severity}"></span>
                <span class="cluster-title">${esc(c.title)}</span>
                <span class="tag ${c.severity === 'danger' ? 'tag-danger' : 'tag-warn'}">${esc(c.evidenceKind)}</span>
              </div>
              <p class="cluster-hint">${esc(c.hint)}</p>
              <div class="cluster-stats">
                <span>影响 <strong>${Math.round(c.affectedRuns * mult)}</strong> 次运行</span>
                <span>累计疑似浪费 <strong>${fmtMoney(c.wastedCostCny * mult)}</strong></span>
                <span>规则 <code>${esc(c.ruleId)}</code></span>
              </div>
            </div>
            <div class="cluster-actions">
              <button class="btn btn-primary btn-sm" data-open-run="${esc(c.representativeRunId)}">排查现场</button>
              <button class="btn btn-sm" data-create-eval-cluster="${esc(c.id)}">转为回归</button>
              <button class="btn btn-ghost btn-sm" data-mute-cluster="${esc(c.id)}">忽略</button>
            </div>
          </div>`
          )
          .join('');

  const runRows =
    filteredRuns.length === 0
      ? `<tr><td colspan="6" style="text-align:center;color:var(--ink-muted);padding:28px;">没有符合条件的运行记录</td></tr>`
      : filteredRuns
          .map(
            (r) => `
          <tr data-open-run="${esc(r.id)}">
            <td>
              <div class="run-title-cell">
                <span class="status-dot ${r.status === 'error' ? 'danger' : r.status === 'warn' ? 'warn' : 'ok'}"></span>
                <span>${esc(r.title)}</span>
              </div>
              <div class="run-sub-cell">${esc(r.model)} · ${r.spans.length} 个步骤${r.hasUnparsedMeta ? ' · 含已脱敏未知字段' : ''}</div>
            </td>
            <td><span class="tag tag-neutral">${esc(r.host)}</span></td>
            <td>
              <span class="tag ${r.status === 'error' ? 'tag-danger' : r.status === 'warn' ? 'tag-warn' : 'tag-ok'}">${esc(r.issueTag)}</span>
            </td>
            <td class="mono-cell">${fmtMs(r.durationMs)}</td>
            <td class="mono-cell">${fmtNum(r.tokens)} / ${fmtMoney(r.costCny)}</td>
            <td class="mono-cell" style="text-align:right;">${esc(r.startedAt)}</td>
          </tr>`
          )
          .join('');

  return `
    <div class="page-scroll">
      <div class="container">
        <div class="page-head">
          <div>
            <h1 class="page-title">运行与异常排查</h1>
            <p class="page-desc">${esc(proj.name)}，${proj.collectorsOnline} 台采集器在线，默认不上送提示词与源码正文</p>
          </div>
          <div class="head-actions">
            <div class="seg" role="group" aria-label="时间窗口">
              <button class="${state.range === 'today' ? 'active' : ''}" data-range="today">今天</button>
              <button class="${state.range === '7d' ? 'active' : ''}" data-range="7d">近 7 天</button>
              <button class="${state.range === '30d' ? 'active' : ''}" data-range="30d">近 30 天</button>
            </div>
            <button class="btn btn-sm" data-go-view="connect">接入采集器</button>
          </div>
        </div>

        <!-- 4-Cell Clean KPI Strip with Subtle Sparklines -->
        <section class="kpi-strip" aria-label="核心运行指标">
          <div class="kpi-cell">
            <div class="kpi-top"><span>运行总数</span><span>活跃</span></div>
            <div class="kpi-bottom">
              <div>
                <div class="kpi-num">${fmtNum(Math.round(k.runs * mult))}</div>
                <div class="kpi-note">覆盖 4 类宿主与协议</div>
              </div>
              ${renderSparkline(k.runsTrend, 'var(--primary)')}
            </div>
          </div>
          <div class="kpi-cell">
            <div class="kpi-top"><span>任务成功率</span><span style="color:var(--danger);">${Math.round(k.errorRuns * mult)} 次异常</span></div>
            <div class="kpi-bottom">
              <div>
                <div class="kpi-num">${k.successRate}%</div>
                <div class="kpi-note">自动聚类为 ${activeClusters.length} 类根因</div>
              </div>
              ${renderSparkline(k.successTrend, 'var(--ok)')}
            </div>
          </div>
          <div class="kpi-cell">
            <div class="kpi-top"><span>平均耗时</span><span>P95 ${(k.p95LatencyMs / 1000).toFixed(1)}s</span></div>
            <div class="kpi-bottom">
              <div>
                <div class="kpi-num">${(k.avgLatencyMs / 1000).toFixed(1)}s</div>
                <div class="kpi-note">按全链路端到端统计</div>
              </div>
              ${renderSparkline(k.latencyTrend, 'var(--warn)')}
            </div>
          </div>
          <div class="kpi-cell">
            <div class="kpi-top"><span>估算费用</span><span>${state.currency}</span></div>
            <div class="kpi-bottom">
              <div>
                <div class="kpi-num">${fmtMoney(k.costCny * mult)}</div>
                <div class="kpi-note">按企业内网价目表核算</div>
              </div>
              ${renderSparkline(k.costTrend, 'var(--primary)')}
            </div>
          </div>
        </section>

        <!-- Intelligent Root-Cause Clustering -->
        <div class="section-bar">
          <h2 class="section-title">高频异常归因</h2>
          <span class="section-meta">自动将分散报错聚合并排序，点开直接定位典型现场</span>
        </div>
        <section class="surface-box">${clusterRows}</section>

        <!-- Clean Recent Runs Table -->
        <div class="section-bar">
          <h2 class="section-title">最近运行记录</h2>
          <span class="section-meta">点击任意记录打开轨迹瀑布图</span>
        </div>
        <section class="surface-box">
          <div class="table-toolbar">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <div class="seg">
                <button class="${state.runStatusFilter === 'all' ? 'active' : ''}" data-rstatus="all">全部</button>
                <button class="${state.runStatusFilter === 'error' ? 'active' : ''}" data-rstatus="error">失败</button>
                <button class="${state.runStatusFilter === 'warn' ? 'active' : ''}" data-rstatus="warn">预警</button>
                <button class="${state.runStatusFilter === 'ok' ? 'active' : ''}" data-rstatus="ok">正常</button>
              </div>
              <div class="seg">
                <button class="${state.runHostFilter === 'all' ? 'active' : ''}" data-rhost="all">全部宿主</button>
                ${hosts.map((h) => `<button class="${state.runHostFilter === h ? 'active' : ''}" data-rhost="${esc(h)}">${esc(h)}</button>`).join('')}
              </div>
            </div>
            <input class="filter-input" id="runSearchInput" placeholder="搜索任务名或宿主..." value="${esc(state.runQuery)}" />
          </div>
          <table class="data-table">
            <thead>
              <tr>
                <th>任务与模型</th>
                <th>宿主来源</th>
                <th>诊断状态</th>
                <th>耗时</th>
                <th>Token / 费用</th>
                <th style="text-align:right;">时间</th>
              </tr>
            </thead>
            <tbody>${runRows}</tbody>
          </table>
        </section>
      </div>
    </div>
  `;
}

/* ==================== VIEW 2: IMMERSIVE TRACE DEBUGGER (轨迹调试) ==================== */
function renderDebugger() {
  const proj = getProject();
  const run = proj.runs.find((r) => r.id === state.selectedRunId) || proj.runs[0];
  if (!run) return '<div class="page-scroll"><div class="container">暂无运行记录</div></div>';

  const cluster = proj.clusters.find((c) => c.id === run.clusterId);
  const selectedSpan = run.spans.find((s) => s.id === state.selectedSpanId) || run.spans.find((s) => s.isEvidence) || run.spans[0];
  const totalMs = Math.max(1, run.durationMs);

  // Noise-filtered vs Full waterfall rows
  const displayItems = [];
  if (state.showAllSteps || !run.spans.some((s) => s.isEvidence)) {
    run.spans.forEach((s) => displayItems.push({ type: 'span', span: s }));
  } else {
    let buf = [];
    const flush = () => {
      if (buf.length === 1) displayItems.push({ type: 'span', span: buf[0] });
      else if (buf.length > 1) displayItems.push({ type: 'fold', count: buf.length });
      buf = [];
    };
    for (const sp of run.spans) {
      if (sp.isEvidence || sp.status === 'error' || sp.status === 'warn' || sp.unparsedMeta) {
        flush();
        displayItems.push({ type: 'span', span: sp });
      } else {
        buf.push(sp);
      }
    }
    flush();
  }

  const wfRowsHtml = displayItems
    .map((item) => {
      if (item.type === 'fold') {
        return `<button class="wf-fold-btn" id="expandFoldBtn"><span>已自动折叠 ${item.count} 个正常执行步骤，帮你直奔故障现场</span><span>展开完整调用树</span></button>`;
      }
      const sp = item.span;
      const offsetPct = Math.min(94, Math.max(0, (sp.startMs / totalMs) * 100));
      const widthPct = Math.min(100 - offsetPct, Math.max(3, (sp.durationMs / totalMs) * 100));
      const isSel = selectedSpan.id === sp.id;
      const barType = sp.status === 'error' ? 'error' : sp.status === 'warn' ? 'warn' : sp.kind;
      const indents = Array.from({ length: sp.depth || 0 }, () => '<span class="wf-indent"></span>').join('');

      return `
        <div class="wf-row ${isSel ? 'selected' : ''} ${sp.isEvidence ? 'is-evidence' : ''}" data-select-span="${esc(sp.id)}">
          <div class="wf-name-wrap">
            ${indents}
            <span class="wf-type-dot ${sp.status === 'error' ? 'error' : sp.kind}"></span>
            <span class="wf-name">${esc(sp.name)}</span>
            ${sp.errorCode ? `<span class="tag tag-danger">${esc(sp.errorCode)}</span>` : ''}
            ${sp.outputBytes >= 20000 ? `<span class="tag tag-warn">${(sp.outputBytes / 1024).toFixed(0)}KB</span>` : ''}
          </div>
          <div class="wf-track">
            <div class="wf-bar ${barType}" style="left:${offsetPct}%;width:${widthPct}%;"></div>
          </div>
          <div class="wf-dur">${fmtMs(sp.durationMs)}</div>
        </div>`;
    })
    .join('');

  // Right Inspector Content
  let inspBody = '';
  if (state.inspectorTab === 'summary') {
    inspBody = `
      <div class="callout">
        <p class="callout-title">${esc(selectedSpan.name)}</p>
        <p class="callout-desc">${esc(selectedSpan.summary)}</p>
      </div>
      <div class="kv-grid">
        <div class="kv-row"><span class="kv-key">步骤类型</span><span class="kv-val">${selectedSpan.kind === 'llm' ? '模型推理' : selectedSpan.kind === 'subagent' ? '并行子智能体' : '工具调用'}</span></div>
        <div class="kv-row"><span class="kv-key">执行状态</span><span class="kv-val">${selectedSpan.status === 'ok' ? '正常' : selectedSpan.errorCode || '预警'}</span></div>
        <div class="kv-row"><span class="kv-key">单步耗时</span><span class="kv-val">${fmtMs(selectedSpan.durationMs)}</span></div>
        ${selectedSpan.model ? `<div class="kv-row"><span class="kv-key">调用模型</span><span class="kv-val">${esc(selectedSpan.model)}</span></div>` : ''}
        ${selectedSpan.tokensIn ? `<div class="kv-row"><span class="kv-key">Token 用量</span><span class="kv-val">输入 ${fmtNum(selectedSpan.tokensIn)} / 输出 ${fmtNum(selectedSpan.tokensOut || 0)}${selectedSpan.cacheRead ? ` / 缓存 ${fmtNum(selectedSpan.cacheRead)}` : ''}</span></div>` : ''}
        ${selectedSpan.outputBytes ? `<div class="kv-row"><span class="kv-key">返回体大小</span><span class="kv-val">${(selectedSpan.outputBytes / 1024).toFixed(1)} KB（仅元数据，无原文）</span></div>` : ''}
      </div>
      ${
        selectedSpan.unparsedMeta
          ? `<div class="callout" style="border-color:var(--primary-border);background:var(--primary-soft);">
               <p class="callout-title" style="color:var(--primary);">未知宿主字段已安全脱敏</p>
               <p class="callout-desc">检测到宿主新增字段 <code>${esc(selectedSpan.unparsedMeta.unknown_fields[0].key_path)}</code>（${selectedSpan.unparsedMeta.unknown_fields[0].byte_size} 字节）。遵循默认无正文策略，原始文本已丢弃，仅保留字段路径与大小。</p>
             </div>`
          : ''
      }`;
  } else if (state.inspectorTab === 'compare') {
    const base = run.baselineCompare;
    const durPct = Math.round(((run.durationMs - base.avgDurationMs) / base.avgDurationMs) * 100);
    const tokPct = Math.round(((run.tokens - base.avgTokens) / base.avgTokens) * 100);
    const costPct = Math.round(((run.costCny - base.avgCostCny) / base.avgCostCny) * 100);
    inspBody = `
      <div class="callout">
        <p class="callout-title">对比同任务历史正常基线</p>
        <p class="callout-desc">帮助快速判断本次运行究竟是“偶发抖动”还是“明显退化”。</p>
      </div>
      <div class="kv-grid">
        <div class="kv-row"><span class="kv-key">端到端耗时</span><span class="kv-val" style="color:${durPct > 15 ? 'var(--danger)' : 'var(--ok)'};">${fmtMs(base.avgDurationMs)} → ${fmtMs(run.durationMs)} (${durPct >= 0 ? '+' : ''}${durPct}%)</span></div>
        <div class="kv-row"><span class="kv-key">总 Token 消耗</span><span class="kv-val" style="color:${tokPct > 15 ? 'var(--danger)' : 'var(--ok)'};">${fmtNum(base.avgTokens)} → ${fmtNum(run.tokens)} (${tokPct >= 0 ? '+' : ''}${tokPct}%)</span></div>
        <div class="kv-row"><span class="kv-key">单次估算费用</span><span class="kv-val" style="color:${costPct > 15 ? 'var(--danger)' : 'var(--ok)'};">${fmtMoney(base.avgCostCny)} → ${fmtMoney(run.costCny)} (${costPct >= 0 ? '+' : ''}${costPct}%)</span></div>
      </div>`;
  } else {
    inspBody = `
      <div class="kv-grid">
        <div class="kv-row"><span class="kv-key">trace_id</span><span class="kv-val">${esc(run.id)}</span></div>
        <div class="kv-row"><span class="kv-key">span_id</span><span class="kv-val">${esc(selectedSpan.id)}</span></div>
        <div class="kv-row"><span class="kv-key">parent_span_id</span><span class="kv-val">${esc(selectedSpan.parentId || 'null')}</span></div>
        <div class="kv-row"><span class="kv-key">adapter</span><span class="kv-val">${esc(run.protocol)}@1.0.0</span></div>
      </div>
      <pre class="code-block">${esc(
        JSON.stringify(
          {
            schema_version: '1.0',
            trace_id: run.id,
            span_id: selectedSpan.id,
            kind: selectedSpan.kind,
            status: selectedSpan.status,
            duration_ms: selectedSpan.durationMs,
            unparsed_meta: selectedSpan.unparsedMeta || null
          },
          null,
          2
        )
      )}</pre>`;
  }

  return `
    <div class="debugger-head">
      <div class="debugger-breadcrumb">
        <button class="btn btn-sm" data-go-view="overview">返回列表</button>
        <div>
          <h1 class="debugger-title">${esc(run.title)}</h1>
          <div class="debugger-meta">
            <span>${esc(run.host)}</span>
            <span>${esc(run.model)}</span>
            <span>耗时 ${fmtMs(run.durationMs)}</span>
            <span>${fmtNum(run.tokens)} Tokens</span>
            <span>${fmtMoney(run.costCny)}</span>
          </div>
        </div>
      </div>
      <div class="head-actions">
        <select class="project-select" style="width:auto;" id="switchRunSelect" aria-label="切换运行记录">
          ${proj.runs.map((r) => `<option value="${esc(r.id)}" ${r.id === run.id ? 'selected' : ''}>${esc(r.title)} (${esc(r.issueTag)})</option>`).join('')}
        </select>
        <button class="btn btn-primary btn-sm" id="saveRunEvalBtn">转为回归测试</button>
      </div>
    </div>

    ${
      cluster
        ? `<div class="debugger-diagnosis ${cluster.severity === 'warn' ? 'warn' : ''}">
             <div>
               <strong style="font-size:13.5px;">${esc(cluster.title)}</strong>
               <span style="margin-left:10px;font-size:12.5px;color:var(--ink-secondary);">${esc(cluster.hint)}</span>
             </div>
             <span class="tag ${cluster.severity === 'danger' ? 'tag-danger' : 'tag-warn'}">${esc(cluster.evidenceKind)}</span>
           </div>`
        : `<div class="debugger-diagnosis ok">
             <strong style="font-size:13.5px;">本次运行未触发任何异常诊断规则，耗时与 Token 处于正常基线区间。</strong>
           </div>`
    }

    <div class="debugger-body">
      <section class="waterfall-pane">
        <div class="waterfall-toolbar">
          <div style="display:flex;align-items:center;gap:12px;font-size:12px;color:var(--ink-muted);">
            <span><span class="wf-type-dot llm" style="display:inline-block;margin-right:4px;"></span>模型推理</span>
            <span><span class="wf-type-dot tool" style="display:inline-block;margin-right:4px;"></span>工具 / MCP</span>
            <span><span class="wf-type-dot subagent" style="display:inline-block;margin-right:4px;"></span>并行子智能体</span>
            <span><span class="wf-type-dot error" style="display:inline-block;margin-right:4px;"></span>故障证据</span>
          </div>
          <div class="seg">
            <button class="${!state.showAllSteps ? 'active' : ''}" data-wf-mode="focus">聚焦关键步</button>
            <button class="${state.showAllSteps ? 'active' : ''}" data-wf-mode="all">完整调用树 (${run.spans.length})</button>
          </div>
        </div>
        <div class="waterfall-scroll">
          <div class="wf-header">
            <span>执行步骤</span>
            <div class="wf-ticks"><span>0ms</span><span>${fmtMs(Math.round(totalMs / 2))}</span><span>${fmtMs(totalMs)}</span></div>
            <span style="text-align:right;">耗时</span>
          </div>
          ${wfRowsHtml}
        </div>
      </section>

      <aside class="inspector-pane">
        <div class="inspector-tabs">
          <button class="insp-tab ${state.inspectorTab === 'summary' ? 'active' : ''}" data-insp="summary">步骤摘要</button>
          <button class="insp-tab ${state.inspectorTab === 'compare' ? 'active' : ''}" data-insp="compare">基线对比</button>
          <button class="insp-tab ${state.inspectorTab === 'protocol' ? 'active' : ''}" data-insp="protocol">协议元数据</button>
        </div>
        <div class="inspector-scroll">${inspBody}</div>
      </aside>
    </div>
  `;
}

/* ==================== VIEW 3: REGRESSION EVALS (回归验证) ==================== */
function renderEvals() {
  const proj = getProject();
  const ev = proj.evals;
  const passDelta = ev.passRateAfter - ev.passRateBefore;
  const durDelta = Math.round(((ev.avgDurationAfterMs - ev.avgDurationBeforeMs) / ev.avgDurationBeforeMs) * 100);
  const costDelta = Math.round(((ev.avgCostAfterCny - ev.avgCostBeforeCny) / ev.avgCostBeforeCny) * 100);

  return `
    <div class="page-scroll">
      <div class="container">
        <div class="page-head">
          <div>
            <h1 class="page-title">回归验证</h1>
            <p class="page-desc">改动 Prompt、Skill 或工具后，在受限容器边界内验证是否真正改善且无回归</p>
          </div>
          <div class="head-actions">
            <span class="tag tag-neutral">${esc(ev.baselineRef)} 对比 ${esc(ev.candidateRef)}</span>
            <button class="btn btn-primary btn-sm" id="runAllEvalsBtn">运行全部回归验证</button>
          </div>
        </div>

        <section class="compare-grid">
          <div class="metric-box">
            <div class="metric-box-label">回归通过率（3 次重复采样）</div>
            <div class="metric-box-val metric-good">${ev.passRateBefore}% → ${ev.passRateAfter}% (+${passDelta}%)</div>
            <div class="kpi-note">避免单次偶发分数误判</div>
          </div>
          <div class="metric-box">
            <div class="metric-box-label">平均端到端耗时</div>
            <div class="metric-box-val metric-good">${fmtMs(ev.avgDurationBeforeMs)} → ${fmtMs(ev.avgDurationAfterMs)} (${durDelta}%)</div>
            <div class="kpi-note">消除无效重试后显著提速</div>
          </div>
          <div class="metric-box">
            <div class="metric-box-label">平均单次费用</div>
            <div class="metric-box-val metric-good">${fmtMoney(ev.avgCostBeforeCny)} → ${fmtMoney(ev.avgCostAfterCny)} (${costDelta}%)</div>
            <div class="kpi-note">Worker 零数据库凭证安全执行</div>
          </div>
        </section>

        <div class="section-bar">
          <h2 class="section-title">回归用例清单（${ev.cases.length}）</h2>
          <span class="section-meta">点击任意用例展开逐条确定性断言证据</span>
        </div>

        <section class="surface-box">
          ${ev.cases
            .map((c) => {
              const isOpen = state.expandedEvalId === c.id;
              return `
                <div style="border-bottom:1px solid var(--border);">
                  <div class="cluster-row" style="border-bottom:none;" data-toggle-eval="${esc(c.id)}">
                    <div>
                      <div class="cluster-title-line">
                        <span class="status-dot ${c.status === 'pass' ? 'ok' : 'warn'}"></span>
                        <span class="cluster-title">${esc(c.title)}</span>
                        <span class="tag ${c.status === 'pass' ? 'tag-ok' : 'tag-warn'}">${esc(c.stability)}</span>
                        <span class="tag tag-neutral">${c.networkMode === 'strict_offline' ? '纯断网容器' : '独立出口代理白名单'}</span>
                      </div>
                      <div class="cluster-stats">
                        <span>效果 <strong>${esc(c.deltaText)}</strong></span>
                        <span>耗时 <strong>${fmtMs(c.durationMs)}</strong></span>
                        <span>配额 ${c.timeoutSec}s / ${c.memoryMb}MB</span>
                      </div>
                    </div>
                    <div class="cluster-actions">
                      <button class="btn btn-sm" data-run-single-eval="${esc(c.id)}">重新验证</button>
                    </div>
                  </div>
                  ${
                    isOpen
                      ? `<div style="padding:0 20px 16px 36px;">
                           <div class="kv-grid" style="margin:0;">
                             ${c.assertions
                               .map(
                                 (a) => `<div class="kv-row">
                                           <span style="display:flex;align-items:center;gap:8px;">
                                             <span class="tag ${a.passed ? 'tag-ok' : 'tag-danger'}">${a.passed ? '通过' : '未通过'}</span>
                                             <span>${esc(a.name)}</span>
                                           </span>
                                           <span class="kv-val">${esc(a.evidence)}</span>
                                         </div>`
                               )
                               .join('')}
                           </div>
                         </div>`
                      : ''
                  }
                </div>`;
            })
            .join('')}
        </section>
      </div>
    </div>
  `;
}

/* ==================== VIEW 4: CONNECT & GOVERNANCE (接入与合规) ==================== */
function renderConnect() {
  const snippets = {
    claude: `# 第一步：本机 Dry-Run 预览，亲眼确认仅上送脱敏元数据
guanwei-collector preview ~/.claude/projects/demo.jsonl --adapter claude_code

# 第二步：绑定获批项目并开启增量上送
guanwei-collector send --project code-copilot --endpoint https://guanwei.internal`,
    python: `# Python OpenTelemetry SDK（显式使用 OTLP/HTTP :4318，支持 JSON 与 Protobuf）
export OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf
export OTEL_EXPORTER_OTLP_TRACES_ENDPOINT=https://guanwei.internal:4318/v1/traces
export OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer <project-collector-token>"`,
    go: `// Go SDK 注意：otlptracegrpc 默认走 :4317；首版请使用 otlptracehttp 显式指向 :4318
exp, err := otlptracehttp.New(ctx,
  otlptracehttp.WithEndpointURL("https://guanwei.internal:4318/v1/traces"),
  otlptracehttp.WithHeaders(map[string]string{"Authorization": "Bearer <token>"}),
)`,
    orca: `# Orca 稳定事件导出适配器（可选集成，不绑定单一宿主）
guanwei-collector send ./orca-dispatch-export.json --adapter orca --endpoint https://guanwei.internal`
  };

  const dryRunRaw = `{
  "tool_name": "edit_file",
  "file_path": "/Users/alice/corp-repo/payment_lock.ts",
  "prompt": "请帮我修复支付锁的死锁问题...",
  "error_code": "TS2345",
  "duration_ms": 430,
  "experimental_host_blob_v9": "敏感调试内容"
}`;

  const dryRunSanitized = `{
  "kind": "tool",
  "tool_name": "edit_file",
  "status": "error",
  "error_code": "TS2345",
  "duration_ms": 430,
  "unparsed_meta": {
    "unknown_fields": [
      { "key_path": "experimental_host_blob_v9", "value_type": "string", "byte_size": 18 }
    ]
  }
}`;

  return `
    <div class="page-scroll">
      <div class="container">
        <div class="page-head">
          <div>
            <h1 class="page-title">接入与安全合规</h1>
            <p class="page-desc">按具体 SDK 提供明确接入配置，默认不上送正文，企业认证与执行边界均由部署层硬锁定</p>
          </div>
          <span class="tag tag-ok">OTLP/HTTP JSON & Protobuf 就绪</span>
        </div>

        <!-- SDK Connect Panel -->
        <section class="surface-box" style="padding:20px;">
          <div class="section-bar" style="margin-bottom:14px;">
            <div class="seg">
              <button class="${state.sdkTab === 'claude' ? 'active' : ''}" data-sdk="claude">Claude Code</button>
              <button class="${state.sdkTab === 'python' ? 'active' : ''}" data-sdk="python">Python OTLP/HTTP</button>
              <button class="${state.sdkTab === 'go' ? 'active' : ''}" data-sdk="go">Go OTLP/HTTP</button>
              <button class="${state.sdkTab === 'orca' ? 'active' : ''}" data-sdk="orca">Orca 导出</button>
            </div>
            <button class="btn btn-sm" id="copySdkBtn">复制配置</button>
          </div>
          <pre class="code-block" id="sdkCodePre">${esc(snippets[state.sdkTab])}</pre>
        </section>

        <!-- Transparent Dry-Run Redaction Preview -->
        <div class="section-bar">
          <h2 class="section-title">采集器上送前脱敏对照（透明消除监控顾虑）</h2>
          <span class="section-meta">源码、提示词、绝对路径与未知字段原值在离开工程师电脑前全部剥离</span>
        </div>
        <section class="two-col" style="margin-bottom:28px;">
          <div class="surface-box" style="padding:16px;margin:0;">
            <div style="font-size:12.5px;font-weight:600;color:var(--danger);margin-bottom:8px;">工程师本机原始日志（不会离开本机）</div>
            <pre class="code-block">${esc(dryRunRaw)}</pre>
          </div>
          <div class="surface-box" style="padding:16px;margin:0;">
            <div style="font-size:12.5px;font-weight:600;color:var(--ok);margin-bottom:8px;">实际发送至观微企业服务端的脱敏事件</div>
            <pre class="code-block">${esc(dryRunSanitized)}</pre>
          </div>
        </section>

        <!-- Governance + Read-Only Assets -->
        <section class="two-col">
          <div>
            <div class="section-bar"><h2 class="section-title">企业安全锁与自定义价目表</h2></div>
            <div class="kv-grid">
              <div class="kv-row"><span class="kv-key">认证模式</span><span class="kv-val">OIDC 启动期锁定（不可网页关闭）</span></div>
              <div class="kv-row"><span class="kv-key">默认正文策略</span><span class="kv-val">关闭提示词与源码上送</span></div>
              <div class="kv-row"><span class="kv-key">评测执行边界</span><span class="kv-val">零 DB 凭证容器 + 独立 Egress Proxy</span></div>
              <div class="kv-row"><span class="kv-key">数据保留清理</span><span class="kv-val">PostgreSQL 时间分区（30 天）</span></div>
            </div>
            <div class="surface-box" style="margin:0;">
              <table class="data-table">
                <thead><tr><th>模型</th><th>币种</th><th>输入/1M</th><th>输出/1M</th><th>来源</th></tr></thead>
                <tbody>
                  ${PRICING_ROWS.map((p) => `<tr><td class="mono-cell">${esc(p.model)}</td><td>${esc(p.currency)}</td><td class="mono-cell">${p.input}</td><td class="mono-cell">${p.output}</td><td><span class="tag tag-neutral">${esc(p.source)}</span></td></tr>`).join('')}
                </tbody>
              </table>
            </div>
          </div>

          <div>
            <div class="section-bar"><h2 class="section-title">只读资产体积清点（Skills / MCP）</h2></div>
            <div class="surface-box" style="padding:16px;margin:0;">
              ${ASSET_INVENTORY.map((a) => {
                const pct = Math.min(100, Math.round((a.tokens / 5000) * 100));
                return `
                  <div style="padding:10px 0;border-bottom:1px solid var(--border);">
                    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
                      <span style="font-weight:600;font-family:var(--font-mono);font-size:12.5px;">${esc(a.name)}</span>
                      <span class="tag ${a.status === 'ok' ? 'tag-ok' : 'tag-warn'}">${fmtNum(a.tokens)} Tokens</span>
                    </div>
                    <div class="bar-meter"><div class="bar-meter-fill ${a.status === 'warn' ? 'warn' : ''}" style="width:${pct}%;"></div></div>
                    <div style="font-size:12px;color:var(--ink-muted);margin-top:4px;">${esc(a.kind)} · ${esc(a.note)}</div>
                  </div>`;
              }).join('')}
            </div>
          </div>
        </section>
      </div>
    </div>
  `;
}

/* ==================== MODALS & COMMAND PALETTE ==================== */
function showModal(html) {
  document.getElementById('modalBody').innerHTML = html;
  document.getElementById('modalBackdrop').classList.remove('hidden');
}
function hideModal() {
  document.getElementById('modalBackdrop').classList.add('hidden');
}

function openEvalConfirmModal(title, assertions, networkMode = 'strict_offline') {
  showModal(`
    <h3 style="margin:0 0 6px;font-size:16px;">确认安全执行边界并启动回归验证</h3>
    <p style="margin:0 0 14px;font-size:13px;color:var(--ink-secondary);">
      回归任务将派发至独立受限容器执行：无数据库凭证、只读根文件系统、不挂载宿主敏感目录。
    </p>
    <div class="kv-grid">
      <div class="kv-row"><span class="kv-key">验证用例</span><span class="kv-val">${esc(title)}</span></div>
      <div class="kv-row"><span class="kv-key">网络策略</span><span class="kv-val">${networkMode === 'strict_offline' ? '纯断网确定性执行' : '仅允许经独立出口代理访问内网网关'}</span></div>
      <div class="kv-row"><span class="kv-key">资源上限</span><span class="kv-val">超时 60s / 内存 512MB / 64 进程</span></div>
    </div>
    <div style="margin-bottom:14px;font-size:12.5px;color:var(--ink-secondary);">
      ${assertions.map((a) => `<div style="margin-bottom:4px;">• ${esc(a)}</div>`).join('')}
    </div>
    <label style="display:flex;align-items:center;gap:8px;font-size:13px;cursor:pointer;margin-bottom:18px;">
      <input type="checkbox" id="confirmBoundaryChk" checked />
      <span>我已确认上述执行范围与资源配额</span>
    </label>
    <div style="display:flex;justify-content:flex-end;gap:8px;">
      <button class="btn" id="cancelDlgBtn">取消</button>
      <button class="btn btn-primary" id="submitDlgBtn">确认并运行</button>
    </div>
  `);

  document.getElementById('cancelDlgBtn').onclick = hideModal;
  document.getElementById('submitDlgBtn').onclick = () => {
    if (!document.getElementById('confirmBoundaryChk').checked) {
      toast('请先勾选确认安全边界');
      return;
    }
    const proj = getProject();
    if (!proj.evals.cases.some((c) => c.title === title)) {
      const newId = 'case_' + Date.now().toString(36);
      proj.evals.cases.unshift({
        id: newId,
        title,
        networkMode,
        timeoutSec: 60,
        memoryMb: 512,
        stability: '3 / 3 通过',
        status: 'pass',
        durationMs: 5840,
        deltaText: '刚刚验证通过',
        assertions: assertions.map((txt) => ({ name: txt, passed: true, evidence: '受限 Worker 确定性断言通过（原型预览）' }))
      });
      state.expandedEvalId = newId;
    }
    hideModal();
    state.view = 'evals';
    toast('已提交受限回归验证（原型交互演示）');
    render();
  };
}

function openCmd() {
  document.getElementById('cmdBackdrop').classList.remove('hidden');
  const inp = document.getElementById('cmdInput');
  inp.value = '';
  renderCmdList('');
  inp.focus();
}
function closeCmd() {
  document.getElementById('cmdBackdrop').classList.add('hidden');
}

function renderCmdList(q) {
  const proj = getProject();
  const low = q.trim().toLowerCase();
  const items = [
    ...proj.runs.map((r) => ({
      label: r.title,
      tag: r.host,
      action: () => {
        state.selectedRunId = r.id;
        state.selectedSpanId = null;
        state.view = 'debugger';
        render();
      }
    })),
    { label: '前往：运行与异常总览', tag: '页面', action: () => { state.view = 'overview'; render(); } },
    { label: '前往：回归验证中心', tag: '页面', action: () => { state.view = 'evals'; render(); } },
    { label: '前往：接入与安全合规', tag: '页面', action: () => { state.view = 'connect'; render(); } },
    { label: `切换外观（当前：${state.theme === 'light' ? '浅色' : '暗夜'}）`, tag: '主题', action: () => { state.theme = state.theme === 'light' ? 'dark' : 'light'; updateChrome(); } }
  ].filter((x) => !low || x.label.toLowerCase().includes(low) || x.tag.toLowerCase().includes(low));

  const box = document.getElementById('cmdList');
  box.innerHTML = items
    .map((x, idx) => `<button class="cmd-row" data-ci="${idx}"><span>${esc(x.label)}</span><span class="tag tag-neutral">${esc(x.tag)}</span></button>`)
    .join('');
  box.querySelectorAll('.cmd-row').forEach((b) => {
    b.onclick = () => {
      closeCmd();
      items[Number(b.dataset.ci)].action();
    };
  });
}

/* ==================== BINDINGS & RENDER ==================== */
function bindEvents() {
  document.querySelectorAll('[data-range]').forEach((b) => {
    b.onclick = () => {
      state.range = b.dataset.range;
      render();
    };
  });
  document.querySelectorAll('[data-go-view]').forEach((b) => {
    b.onclick = () => {
      state.view = b.dataset.goView;
      render();
    };
  });
  document.querySelectorAll('[data-open-run]').forEach((el) => {
    el.onclick = (e) => {
      if (e.target.closest('[data-create-eval-cluster]') || e.target.closest('[data-mute-cluster]')) return;
      state.selectedRunId = el.dataset.openRun;
      state.selectedSpanId = null;
      state.showAllSteps = false;
      state.view = 'debugger';
      render();
    };
  });
  document.querySelectorAll('[data-mute-cluster]').forEach((b) => {
    b.onclick = (e) => {
      e.stopPropagation();
      state.mutedClusters.add(b.dataset.muteCluster);
      toast('已忽略该类异常归因');
      render();
    };
  });
  document.querySelectorAll('[data-create-eval-cluster]').forEach((b) => {
    b.onclick = (e) => {
      e.stopPropagation();
      const c = getProject().clusters.find((x) => x.id === b.dataset.createEvalCluster);
      if (c) openEvalConfirmModal(c.suggestedEval.title, c.suggestedEval.assertions);
    };
  });
  document.querySelectorAll('[data-rstatus]').forEach((b) => {
    b.onclick = () => {
      state.runStatusFilter = b.dataset.rstatus;
      render();
    };
  });
  document.querySelectorAll('[data-rhost]').forEach((b) => {
    b.onclick = () => {
      state.runHostFilter = b.dataset.rhost;
      render();
    };
  });
  const qInp = document.getElementById('runSearchInput');
  if (qInp) {
    qInp.oninput = () => {
      state.runQuery = qInp.value;
      render();
      const next = document.getElementById('runSearchInput');
      if (next) {
        next.focus();
        next.setSelectionRange(next.value.length, next.value.length);
      }
    };
  }
  const swSel = document.getElementById('switchRunSelect');
  if (swSel) {
    swSel.onchange = () => {
      state.selectedRunId = swSel.value;
      state.selectedSpanId = null;
      state.showAllSteps = false;
      render();
    };
  }
  const saveRunBtn = document.getElementById('saveRunEvalBtn');
  if (saveRunBtn) {
    saveRunBtn.onclick = () => {
      const proj = getProject();
      const run = proj.runs.find((r) => r.id === state.selectedRunId) || proj.runs[0];
      const clu = proj.clusters.find((c) => c.id === run.clusterId);
      openEvalConfirmModal(
        clu?.suggestedEval?.title || `回归防护：${run.title}`,
        clu?.suggestedEval?.assertions || ['端到端耗时 <= 10s', '无连续工具报错循环']
      );
    };
  }
  document.querySelectorAll('[data-wf-mode]').forEach((b) => {
    b.onclick = () => {
      state.showAllSteps = b.dataset.wfMode === 'all';
      render();
    };
  });
  const expFold = document.getElementById('expandFoldBtn');
  if (expFold) {
    expFold.onclick = () => {
      state.showAllSteps = true;
      render();
    };
  }
  document.querySelectorAll('[data-select-span]').forEach((el) => {
    el.onclick = () => {
      state.selectedSpanId = el.dataset.selectSpan;
      render();
    };
  });
  document.querySelectorAll('[data-insp]').forEach((b) => {
    b.onclick = () => {
      state.inspectorTab = b.dataset.insp;
      render();
    };
  });
  document.querySelectorAll('[data-toggle-eval]').forEach((el) => {
    el.onclick = (e) => {
      if (e.target.closest('[data-run-single-eval]')) return;
      state.expandedEvalId = state.expandedEvalId === el.dataset.toggleEval ? null : el.dataset.toggleEval;
      render();
    };
  });
  document.querySelectorAll('[data-run-single-eval]').forEach((b) => {
    b.onclick = (e) => {
      e.stopPropagation();
      const c = getProject().evals.cases.find((x) => x.id === b.dataset.runSingleEval);
      if (c) openEvalConfirmModal(c.title, c.assertions.map((a) => a.name), c.networkMode);
    };
  });
  const runAllBtn = document.getElementById('runAllEvalsBtn');
  if (runAllBtn) {
    runAllBtn.onclick = () => {
      const proj = getProject();
      openEvalConfirmModal(
        `全量回归套件（${proj.evals.cases.length} 条用例）`,
        proj.evals.cases.map((c) => c.title)
      );
    };
  }
  document.querySelectorAll('[data-sdk]').forEach((b) => {
    b.onclick = () => {
      state.sdkTab = b.dataset.sdk;
      render();
    };
  });
  const cpBtn = document.getElementById('copySdkBtn');
  if (cpBtn) {
    cpBtn.onclick = async () => {
      try {
        await navigator.clipboard.writeText(document.getElementById('sdkCodePre').textContent);
        toast('已复制接入配置');
      } catch {
        toast('请手动复制代码块');
      }
    };
  }
}

function render() {
  updateChrome();
  const main = document.getElementById('mainView');
  if (state.view === 'overview') main.innerHTML = renderOverview();
  else if (state.view === 'debugger') main.innerHTML = renderDebugger();
  else if (state.view === 'evals') main.innerHTML = renderEvals();
  else if (state.view === 'connect') main.innerHTML = renderConnect();
  bindEvents();
}

// Static shell bindings
document.querySelectorAll('.nav-item').forEach((btn) => {
  btn.onclick = () => {
    state.view = btn.dataset.view;
    closeDrawer();
    render();
  };
});
document.getElementById('brandBtn').onclick = () => {
  state.view = 'overview';
  closeDrawer();
  render();
};
document.getElementById('projectSelect').onchange = (e) => {
  state.projectId = e.target.value;
  const proj = getProject();
  state.selectedRunId = proj.runs[0]?.id || null;
  state.selectedSpanId = null;
  state.runHostFilter = 'all';
  state.runStatusFilter = 'all';
  render();
};
document.getElementById('currencyBtn').onclick = () => {
  state.currency = state.currency === 'CNY' ? 'USD' : 'CNY';
  render();
};
document.getElementById('themeBtn').onclick = () => {
  state.theme = state.theme === 'light' ? 'dark' : 'light';
  updateChrome();
};
document.getElementById('mobileMenuBtn').onclick = () => {
  document.getElementById('sidebar').classList.add('open');
  document.getElementById('drawerScrim').classList.remove('hidden');
};
document.getElementById('drawerScrim').onclick = closeDrawer;
document.getElementById('cmdBtn').onclick = openCmd;
document.getElementById('mobileSearchBtn').onclick = openCmd;
document.getElementById('cmdBackdrop').onclick = (e) => {
  if (e.target.id === 'cmdBackdrop') closeCmd();
};
document.getElementById('cmdInput').oninput = (e) => renderCmdList(e.target.value);
document.getElementById('modalBackdrop').onclick = (e) => {
  if (e.target.id === 'modalBackdrop') hideModal();
};
window.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    openCmd();
  } else if (e.key === 'Escape') {
    closeCmd();
    hideModal();
    closeDrawer();
  }
});

render();
