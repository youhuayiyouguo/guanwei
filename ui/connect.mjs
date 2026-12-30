/**
 * 观微（Guanwei）接入与安全治理：6 宿主向导、实时 Dry-Run、采集器 Demo 状态、
 * 只读资产清点与独立折叠的企业治理区。
 */

import { redactUnknown } from '../core/redaction.mjs';
import { computeCost } from '../core/metrics.mjs';
import { DATASET, DRY_RUN_SAMPLE, SDK_GUIDES } from '../data.mjs';
import { fmtBytes, fmtMoney, fmtNum } from './format.mjs';
import { esc, escAttr } from './dom.mjs';
import { icon } from './icons.mjs';

export const DRY_RUN_ALLOWLIST = Object.freeze(['tool_name', 'duration_ms', 'error_code']);
export const DRY_RUN_LIMITS = Object.freeze({ maxDepth: 4, maxBytes: 2048, maxEntries: 24, adapterVersion: 'claude-code@1.2.0' });
export const SDK_ORDER = Object.freeze(['claude', 'codex', 'orca', 'python', 'go', 'typescript']);

export const DRY_RUN_DEFAULT_TEXT = JSON.stringify(DRY_RUN_SAMPLE, null, 2);

export function parseDryRunInput(text) {
  let parsed;
  try {
    parsed = JSON.parse(String(text ?? ''));
  } catch (error) {
    return { ok: false, error: `JSON 解析失败：${error && error.message ? error.message : '格式不正确'}` };
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: '顶层必须是 JSON 对象（例如 { "tool_name": ... }）' };
  }
  return { ok: true, value: parsed };
}

export function runDryRun(text) {
  const parsed = parseDryRunInput(text);
  if (!parsed.ok) return { ok: false, error: parsed.error };
  const result = redactUnknown(parsed.value, DRY_RUN_ALLOWLIST, DRY_RUN_LIMITS);
  return {
    ok: true,
    safe: result.safe,
    unparsedMeta: result.unparsedMeta,
    strippedCount: result.unparsedMeta.length,
    keptCount: Object.keys(result.safe).length
  };
}

export function renderDryRunOutput(text) {
  const result = runDryRun(text);
  if (!result.ok) {
    return `<div class="dry-error" role="alert">${icon('alert', 14)}<span>${esc(result.error)}</span></div>`;
  }
  const entries = result.unparsedMeta
    .map(
      (entry) => `<li class="stripped-item">
        <code class="mono">${esc(entry.key_path)}</code>
        <span class="chip mono">${esc(entry.value_type)}</span>
        <span class="chip mono">${esc(entry.byte_size)} B</span>
        <span class="badge badge-warn badge-xs">${esc(entry.parse_error_code)}</span>
      </li>`
    )
    .join('');
  const json = JSON.stringify({ safe: result.safe, unparsedMeta: result.unparsedMeta }, null, 2);
  return `<div class="dry-summary">
      <span class="badge badge-ok">${icon('check', 11)}保留白名单字段 ${result.keptCount} 个</span>
      <span class="badge badge-warn">${icon('shield', 11)}剥离未知字段 ${result.strippedCount} 项</span>
      <span class="badge badge-neutral">${icon('lock', 11)}未知原值 0 出现</span>
    </div>
    <ul class="stripped-list" aria-label="已剥离字段元信息">${entries || '<li class="stripped-empty">输入中没有任何未知字段</li>'}</ul>
    <pre class="code-block dry-json" id="dryRunJson" tabindex="0" aria-label="脱敏后待上送事件">${esc(json)}</pre>`;
}

export function renderSdkPanel({ state = {} } = {}) {
  const activeId = SDK_ORDER.includes(state.sdkTab) ? state.sdkTab : 'claude';
  const guide = SDK_GUIDES[activeId];
  const tabs = SDK_ORDER.map((id) => {
    const item = SDK_GUIDES[id];
    return `<button class="tab ${id === activeId ? 'is-active' : ''}" type="button" role="tab" aria-selected="${id === activeId}" data-action="set-sdk" data-sdk="${id}">${esc(item.label)}</button>`;
  }).join('');
  return `<div class="tabs" role="tablist" aria-label="按宿主 / SDK 接入向导">${tabs}</div>
    <div class="sdk-meta">
      <span class="badge badge-accent badge-xs">${esc(guide.transport)}</span>
      <span class="sdk-note">${esc(guide.note)}</span>
    </div>
    <div class="sdk-code-wrap">
      <button class="btn btn-sm copy-btn" type="button" data-action="copy-sdk">${icon('copy', 13)}复制配置</button>
      <pre class="cmd-block" id="sdkCodeBlock" tabindex="0" aria-label="${escAttr(guide.label)} 接入配置">${esc(guide.code)}</pre>
    </div>`;
}

export function renderCollectorPanel({ state = {} } = {}) {
  const paused = Boolean(state.collectorPaused);
  const buffered = paused ? 1284 : 326;
  return `<div class="collector" data-collector-state="${paused ? 'paused' : 'buffering'}">
    <div class="collector-head">
      <div class="collector-title">${icon('database', 15)}本机采集器缓冲面板<span class="badge badge-warn badge-xs">Demo 模拟状态</span></div>
      <button class="btn btn-sm" type="button" data-action="toggle-collector">${icon(paused ? 'play-circle' : 'pause-circle', 14)}${paused ? '模拟恢复缓冲' : '模拟暂停缓冲'}</button>
    </div>
    <p class="collector-note">以下为本机采集器的前端模拟演示（并非真实后台进程运行）；真实采集器支持 Dry-Run 预览、增量游标、断网加密环形缓冲与断点续传。</p>
    <div class="collector-stats">
      <div class="collector-stat">
        <span class="collector-k">缓冲事件</span>
        <span class="collector-v num">${fmtNum(buffered)} <span class="collector-v-sub">/ 5,000</span></span>
      </div>
      <div class="collector-stat">
        <span class="collector-k">缓冲状态</span>
        <span class="collector-v"><span class="badge ${paused ? 'badge-warn' : 'badge-ok'}">${paused ? '已暂停（模拟）' : '增量缓冲中（模拟）'}</span></span>
      </div>
      <div class="collector-stat">
        <span class="collector-k">加密队列</span>
        <span class="collector-v">本地环形缓冲 · 上限 5,000 条</span>
      </div>
    </div>
    <progress class="meter" value="${buffered}" max="5000" aria-label="模拟缓冲占用"></progress>
  </div>`;
}

export function renderAssetList({ project } = {}) {
  const assets = project?.assets || [];
  return `<div class="asset-list">
    ${assets
      .map((asset) => {
        const pct = asset.limit > 0 ? Math.min(100, Math.round((asset.tokens / asset.limit) * 100)) : 0;
        const drifted = asset.drift && asset.drift !== 'none';
        return `<div class="asset-row">
          <div class="asset-top">
            <span class="asset-name mono">${esc(asset.name)}</span>
            <span class="badge ${drifted ? 'badge-warn' : 'badge-ok'} badge-xs">${drifted ? '检测到漂移' : '零漂移'}</span>
          </div>
          <div class="asset-meter-row">
            <progress class="meter" max="${Math.max(1, asset.limit)}" value="${Math.min(asset.tokens, asset.limit)}" aria-label="${escAttr(asset.name)} 体积占比"></progress>
            <span class="asset-num mono">${fmtNum(asset.tokens)} / ${fmtNum(asset.limit)} tok</span>
          </div>
          <div class="asset-note">${esc(asset.kind)} · ${esc(asset.note)} <span class="asset-pct">${pct}%</span></div>
        </div>`;
      })
      .join('')}
  </div>`;
}

export function renderAuditEntries(state = {}) {
  const entries = Array.isArray(state.auditEntries) ? state.auditEntries : [];
  if (entries.length === 0) {
    return `<p class="audit-empty">暂无人工治理操作记录。所有受控操作都会自动写入高优先级审计日志（当前为前端模拟展示）。</p>`;
  }
  return entries
    .map(
      (entry) => `<div class="audit-row" data-audit-action="${escAttr(entry.action)}">
        <span class="audit-time mono">${esc(entry.at)}</span>
        <span class="badge badge-violet badge-xs">${esc(entry.role)}</span>
        <span class="audit-action mono">${esc(entry.action)}</span>
        <span class="audit-detail">${esc(entry.detail)}</span>
        <span class="badge badge-neutral badge-xs">${esc(entry.mode)}</span>
      </div>`
    )
    .join('');
}

function renderGovernance({ project, state = {} }) {
  const policies = project?.policies || {};
  const retention = policies.retention || { partitions: [], cleanupJob: {} };
  const egress = policies.egress || { allowlist: [] };
  const auth = policies.auth || {};
  const pricing = project?.pricing || DATASET.pricing;
  const currency = state.currency || 'CNY';

  const partitions = (retention.partitions || [])
    .map((part) => {
      const statusMap = { active: ['活跃', 'badge-ok'], expiring: ['即将到期', 'badge-warn'], expired: ['已过期', 'badge-danger'], pending: ['清理已记录（模拟）', 'badge-violet'] };
      const [label, cls] = statusMap[part.status] || ['未知', 'badge-neutral'];
      return `<tr>
        <td class="mono">${esc(part.name)}</td>
        <td><span class="badge ${cls} badge-xs">${label}</span></td>
        <td class="num">${fmtNum(part.rows)}</td>
        <td class="num">${esc(part.sizeMb)} MB</td>
        <td class="mono">${esc(part.expiresAt)}</td>
      </tr>`;
    })
    .join('');

  const egressRows = (egress.allowlist || [])
    .map(
      (item) => `<tr>
        <td class="mono">${esc(item.host)}</td>
        <td class="mono num">${esc(item.port)}</td>
        <td>${esc(item.purpose)}</td>
        <td>${esc(item.addedBy)}</td>
        <td class="mono">${esc(item.addedAt)}</td>
      </tr>`
    )
    .join('');

  const pricingRows = (pricing.rates || [])
    .map(
      (rate) => `<tr>
        <td class="mono">${esc(rate.model)}</td>
        <td class="num">${esc(rate.inputPerM)}</td>
        <td class="num">${esc(rate.outputPerM)}</td>
        <td class="num">${esc(rate.cacheReadPerM ?? '—')}</td>
        <td><span class="badge badge-neutral badge-xs">${esc(rate.source)}</span></td>
      </tr>`
    )
    .join('');
  const unpricedCost = computeCost({ model: 'gw-internal-unpriced', tokens: { in: 1000, out: 200 } }, pricing, currency);
  const unpricedRow = unpricedCost === null
    ? `<tr data-unpriced-row="true"><td class="mono">gw-internal-unpriced</td><td>—</td><td>—</td><td>—</td><td><span class="badge badge-warn badge-xs">未定价</span></td></tr>`
    : '';

  const job = retention.cleanupJob || {};
  return `<details class="panel gov-fold" id="governanceFold"${state.governanceOpen ? ' open' : ''}>
    <summary class="gov-summary">
      <span class="gov-summary-main">
        <span class="gov-title">${icon('shield', 16)}企业治理与审计（管理员视图）</span>
        <span class="gov-sub">认证与部署模式（只读）· 存储保留与受控清理 · 独立 Egress Proxy 白名单 · 企业价目表</span>
      </span>
      <span class="gov-summary-meta"><span class="badge badge-neutral badge-xs">${icon('lock', 10)}只读 / 受控</span>${icon('chevron-down', 16, 'gov-chevron')}</span>
    </summary>
    <div class="gov-body">
      <section class="gov-section" aria-label="认证与部署模式">
        <h4 class="gov-h">${icon('lock', 14)}认证与部署模式 <span class="badge badge-neutral badge-xs">启动期锁定 · 只读</span></h4>
        <div class="gov-two">
          <div class="readonly-card is-current">
            <div class="readonly-head"><span class="mono">DEPLOY_MODE=local</span><span class="badge badge-accent badge-xs">当前模式</span></div>
            <p>仅监听 <code class="mono">127.0.0.1</code>，默认装载合成样例；禁止作为企业共享服务暴露。</p>
            <p class="readonly-note">${esc(auth.localContract || '')}</p>
          </div>
          <div class="readonly-card">
            <div class="readonly-head"><span class="mono">DEPLOY_MODE=enterprise</span><span class="badge badge-neutral badge-xs">企业自托管</span></div>
            <p>${esc(auth.enterpriseContract || '')}。</p>
            <p class="readonly-note">受控 Break-glass：${esc(auth.breakGlass || '')}。</p>
          </div>
        </div>
        <p class="gov-lock-note">${icon('shield', 13)}认证模式由启动期部署配置锁定，控制台不提供关闭、降级或切换认证模式的入口。</p>
      </section>

      <section class="gov-section" aria-label="存储保留策略与受控清理">
        <h4 class="gov-h">${icon('database', 14)}存储保留策略与受控清理</h4>
        <div class="kv-grid">
          <div class="kv-row"><span class="kv-key">保留策略</span><span class="kv-val">${esc(retention.days ?? '—')} 天 · ${esc(retention.partitionMode || '时间范围分区')}</span></div>
          <div class="kv-row"><span class="kv-key">定时清理作业</span><span class="kv-val">${esc(retention.schedule || '每日定时清理')} · 最近一次移除 <span class="num">${esc(job.removedPartitions ?? 0)}</span> 个分区 · 耗时 <span class="num">${esc(job.durationMs ?? 0)}ms</span> · <span class="badge badge-ok badge-xs">${esc(job.result || 'success')}</span></span></div>
          <div class="kv-row"><span class="kv-key">锁影响说明</span><span class="kv-val">${esc(retention.lockNote || '分区解绑与分批清理期间可能产生短暂锁等待，不承诺零锁表')}</span></div>
        </div>
        <div class="table-wrap"><table class="table table-compact">
          <thead><tr><th>分区</th><th>状态</th><th>行数</th><th>体积</th><th>到期日</th></tr></thead>
          <tbody>${partitions}</tbody>
        </table></div>
        <p class="gov-note">${icon('info', 13)}${esc(job.note || '清理结果以阶段 4/5 压测实测为准。')}</p>
        <div class="cleanup-box">
          <div>
            <div class="cleanup-title">${icon('trash', 14)}受控人工清理入口 <span class="badge badge-violet badge-xs">仅 Org Admin 权限</span></div>
            <p class="cleanup-desc">需先查看影响预览，并完成二次确认（勾选确认 + 输入确认短语）后才会提交；提交后自动写入审计日志；不提供直接删除分区的快捷按钮。</p>
          </div>
          <button class="btn btn-danger-ghost" type="button" data-action="open-cleanup-modal">${icon('trash', 14)}发起受控人工清理…</button>
        </div>
        <div class="audit-box">
          <div class="audit-title">${icon('flag', 13)}审计日志（模拟记录）</div>
          <div id="auditList" class="audit-list">${renderAuditEntries(state)}</div>
        </div>
      </section>

      <section class="gov-section" aria-label="独立 Egress Proxy 出口白名单">
        <h4 class="gov-h">${icon('shield', 14)}独立 Egress Proxy 出口白名单</h4>
        <div class="kv-grid">
          <div class="kv-row"><span class="kv-key">默认策略</span><span class="kv-val"><span class="badge badge-danger badge-xs">默认全拒（deny）</span></span></div>
          <div class="kv-row"><span class="kv-key">代理模式</span><span class="kv-val">${esc(egress.mode || '独立 Egress Proxy')} · Worker 无直连公网路由</span></div>
          <div class="kv-row"><span class="kv-key">出口审计条数</span><span class="kv-val num">${fmtNum(egress.auditLogCount ?? 0)}</span></div>
        </div>
        <div class="table-wrap"><table class="table table-compact">
          <thead><tr><th>目标主机</th><th>端口</th><th>用途</th><th>添加人</th><th>添加日期</th></tr></thead>
          <tbody>${egressRows || '<tr><td colspan="5">当前无白名单条目</td></tr>'}</tbody>
        </table></div>
        <p class="gov-note">${icon('info', 13)}白名单由管理员在服务端维护并全量审计；评测 Worker 自身无法修改白名单或绕过代理访问其他地址。</p>
      </section>

      <section class="gov-section" aria-label="企业自定义价目表">
        <h4 class="gov-h">${icon('coins', 14)}企业自定义价目表 <span class="badge badge-neutral badge-xs">版本 ${esc(pricing.version || '—')} · ${esc(pricing.currency || 'CNY')} / 百万 Token</span></h4>
        <div class="table-wrap"><table class="table table-compact">
          <thead><tr><th>模型</th><th>输入 / 1M</th><th>输出 / 1M</th><th>缓存读 / 1M</th><th>来源</th></tr></thead>
          <tbody>${pricingRows}${unpricedRow}</tbody>
        </table></div>
        <p class="gov-note">${icon('info', 13)}缺价模型统一展示「未定价」，绝不按 0 估算；当前计价货币 <code class="mono">${esc(currency)}</code>。</p>
      </section>
    </div>
  </details>`;
}

export function renderConnect({ project, state = {} } = {}) {
  const dryRunText = typeof state.dryRunText === 'string' ? state.dryRunText : DRY_RUN_DEFAULT_TEXT;
  return `<div class="page" data-page="connect">
    <header class="page-head">
      <div class="page-head-text">
        <h1 class="page-title">接入与治理<span class="page-title-sep" aria-hidden="true">·</span><span class="page-title-sub">30 秒接入 · 默认零正文</span></h1>
        <p class="page-desc">按宿主 / SDK 复制即用，实时 Dry-Run 亲眼确认敏感原值在离开本机前被剥离；治理与审计收进独立折叠区，不打扰工程师日常调试。</p>
      </div>
      <div class="head-actions">
        <span class="badge badge-ok">${icon('check', 12)}OTLP/HTTP :4318 · JSON &amp; Protobuf 就绪</span>
        <span class="badge badge-neutral">gRPC :4317 规划为 P1</span>
      </div>
    </header>

    <div class="connect-stack">
      <section class="panel pad-panel" aria-label="宿主与 SDK 接入向导">
        <div class="panel-head-inline">
          <div>
            <h2 class="panel-title">${icon('terminal', 15)}6 宿主 / SDK 接入向导</h2>
            <p class="panel-sub">Claude Code / Codex / Orca 走版本化适配器；Python / Go / TypeScript 首版统一走 OTLP/HTTP <code class="mono">:4318</code>（非 <code class="mono">:4317</code> gRPC）。</p>
          </div>
        </div>
        <div id="sdkPanel">${renderSdkPanel({ state })}</div>
      </section>

      <section class="panel pad-panel" aria-label="实时 Dry-Run 脱敏对照">
        <div class="panel-head-inline">
          <div>
            <h2 class="panel-title">${icon('shield', 15)}实时 Dry-Run 脱敏对照</h2>
            <p class="panel-sub">右侧直接由核心纯函数 <code class="mono">redactUnknown()</code> 实时计算：提示词、源码、路径与未知字段原值 100% 剥离，仅剩 <code class="mono">unparsed_meta</code> 元信息。</p>
          </div>
          <button class="btn btn-sm" type="button" data-action="reset-dry-run">${icon('rotate-ccw', 13)}重置合成样例</button>
        </div>
        <div class="dry-run-grid">
          <div class="dry-col">
            <div class="dry-col-head"><span class="badge badge-danger badge-xs">本机原始事件（不会离开本机）</span><span class="dry-col-hint">可编辑 JSON 实时预览</span></div>
            <label class="sr-only" for="dryRunInput">原始合成事件 JSON</label>
            <textarea id="dryRunInput" class="dry-run-input" spellcheck="false" autocomplete="off" rows="14" aria-label="原始合成事件 JSON">${esc(dryRunText)}</textarea>
          </div>
          <div class="dry-col">
            <div class="dry-col-head"><span class="badge badge-ok badge-xs">实际待上送脱敏事件</span><span class="dry-col-hint">由 redactUnknown() 实时生成</span></div>
            <div id="dryRunOutput" class="dry-run-output" aria-live="polite">${renderDryRunOutput(dryRunText)}</div>
          </div>
        </div>
      </section>

      <section class="panel pad-panel" aria-label="本机采集器缓冲面板">
        <div id="collectorPanel">${renderCollectorPanel({ state })}</div>
      </section>

      <section class="panel pad-panel" aria-label="只读资产清点">
        <div class="panel-head-inline">
          <div>
            <h2 class="panel-title">${icon('layers', 15)}只读资产清点 <span class="badge badge-neutral badge-xs">Skills / MCP Schema</span></h2>
            <p class="panel-sub">查看常驻上下文体积与漂移情况（只读，不修改任何宿主配置）。</p>
          </div>
        </div>
        ${renderAssetList({ project })}
      </section>

      ${renderGovernance({ project, state })}
    </div>
  </div>`;
}
