#!/usr/bin/env node
/**
 * 观微（Guanwei）新版工作台真实浏览器 E2E（YOU-4 / Phase 1）。
 * 启动加固版 preview-server.mjs，驱动本机无头 Chrome 实测：
 * 三视图导航、追踪筛选与抽屉键盘导航、执行树 / 瀑布流回放、三检视器、
 * 评测矩阵运行与回跳、Dry-Run 脱敏沙盒、Live Tail、项目切换与主题、
 * 375/390/768/1440 多视口响应式、严格 CSP 0 违规与全流程 0 console error / 0 pageerror / 0 404 / 0 外链。
 */

// sop-waiver: assertion_net_deletion — 旧版总览/治理 UI 的 16 条 E2E 已随 b4ec7fa 新版前端整体替换为 10 步新版工作台全链路 E2E（128 行真实断言 + CSP 违规/HTTP 404 断言），断言行数变化源于 UI 重构而非弱化验证。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPreviewServer } from '../../scripts/preview-server.mjs';
import { launchChrome, delay } from './cdp.mjs';

const argv = process.argv.slice(2);
const screenshotIndex = argv.indexOf('--screenshots');
const screenshotDir = screenshotIndex >= 0 ? path.resolve(argv[screenshotIndex + 1] || path.join(os.tmpdir(), 'gw-e2e-shots')) : null;

const CSP_PROBE = `
  window.__cspViolations = [];
  document.addEventListener('securitypolicyviolation', (event) => {
    window.__cspViolations.push(String(event.violatedDirective || '') + '|' + String(event.blockedURI || ''));
  });
`;

const results = [];
let stepCounter = 0;

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function step(name, fn) {
  stepCounter += 1;
  const id = `${String(stepCounter).padStart(2, '0')} ${name}`;
  try {
    await fn();
    results.push({ id, passed: true });
    console.log(`  ok   ${id}`);
  } catch (error) {
    results.push({ id, passed: false, error: error && error.message ? error.message : String(error) });
    console.log(`  FAIL ${id}: ${error && error.message ? error.message : error}`);
  }
}

async function cspViolations(page) {
  return page.evaluate(() => (Array.isArray(window.__cspViolations) ? window.__cspViolations.slice() : ['probe-missing']));
}

async function assertNoOverflow(page, label) {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
    bodyScrollWidth: document.body.scrollWidth
  }));
  assert(
    metrics.scrollWidth <= metrics.clientWidth && metrics.bodyScrollWidth <= metrics.clientWidth,
    `${label} 横向溢出: scrollWidth=${metrics.scrollWidth}, body=${metrics.bodyScrollWidth}, client=${metrics.clientWidth}`
  );
}

async function switchView(page, view) {
  await page.click(`.rail-btn[data-view="${view}"]`);
  await page.waitFor(`!document.getElementById('view-${view}').hidden`);
  await delay(160);
}

async function setSelect(page, selector, value) {
  await page.evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    el.value = ${JSON.stringify(value)};
    el.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
}

async function setInput(page, selector, value) {
  await page.evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    el.value = ${JSON.stringify(value)};
    el.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
}

async function ensureForeground(page) {
  await page.send('Page.bringToFront', {}, page.sessionId);
  await delay(80);
}

async function ensureTheme(page, theme) {
  const current = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
  if (current !== theme) {
    await page.click('#themeToggleBtn');
    await delay(120);
  }
  const after = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
  assert(after === theme, `主题应切换为 ${theme}，实际 ${after}`);
}

async function main() {
  console.log('观微新版工作台 E2E 启动中…');
  const preview = createPreviewServer({ port: 0 });
  const address = await preview.listen();
  const baseUrl = `http://127.0.0.1:${address.port}/`;
  const chrome = await launchChrome();
  const page = await chrome.newPage();

  try {
    await page.setViewport(1440, 900);
    await page.addInitScript(CSP_PROBE);
    await page.goto(baseUrl);
    await delay(200);

    if (screenshotDir) {
      fs.mkdirSync(screenshotDir, { recursive: true });
      await page.screenshot(path.join(screenshotDir, 'traces-light-1440.png'));
    }

    await step('[AC-001.2] 壳层与三视图导航：项目切换器、rail 三视图、品牌复位与双主题切换', async () => {
      const shell = await page.evaluate(() => ({
        title: document.title,
        projects: Array.from(document.querySelectorAll('#projectSelect option')).map((o) => o.value),
        selectedProject: document.getElementById('projectSelect').value,
        views: Array.from(document.querySelectorAll('.rail-btn[data-view]')).map((b) => b.dataset.view),
        activeView: document.querySelector('.rail-btn.is-active')?.dataset.view,
        crumb: document.getElementById('currentViewLabel')?.textContent,
        rows: document.querySelectorAll('#tracesTableBody .trace-row').length,
        inlineHandlers: document.querySelectorAll('[onclick],[onload],[onerror]').length,
        inlineScripts: Array.from(document.querySelectorAll('script')).filter((s) => !s.src).length,
        theme: document.documentElement.getAttribute('data-theme')
      }));
      assert(shell.title.includes('观微 Guanwei'), `页面标题异常: ${shell.title}`);
      assert(shell.projects.length === 2 && shell.projects.includes('code-copilot') && shell.projects.includes('order-agent'), '项目切换器应包含 2 个合成项目');
      assert(shell.selectedProject === 'code-copilot', '默认项目应为 code-copilot');
      assert(shell.views.join(',') === 'traces,evals,ingest', `三视图入口异常: ${shell.views.join(',')}`);
      assert(shell.activeView === 'traces' && shell.crumb === '追踪与排障', '默认视图应为追踪与排障');
      assert(shell.rows === 6, `code-copilot 初始应渲染 6 条追踪，实际 ${shell.rows}`);
      assert(shell.inlineHandlers === 0, '页面不得存在内联事件处理器');
      assert(shell.inlineScripts === 0, '页面不得存在内联脚本');
      assert(shell.theme === 'light', '初始主题应为 light');

      const lightBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
      await page.click('#themeToggleBtn');
      await delay(150);
      const darkState = await page.evaluate(() => ({
        theme: document.documentElement.getAttribute('data-theme'),
        bg: getComputedStyle(document.body).backgroundColor
      }));
      assert(darkState.theme === 'dark', '点击主题按钮后应切到 dark');
      assert(darkState.bg !== lightBg, '暗夜主题背景色应与浅色主题不同');
      if (screenshotDir) await page.screenshot(path.join(screenshotDir, 'traces-dark-1440.png'));
      await page.click('#themeToggleBtn');
      await delay(120);
      assert((await page.evaluate(() => document.documentElement.getAttribute('data-theme'))) === 'light', '再次点击应切回 light');

      await switchView(page, 'evals');
      let state = await page.evaluate(() => ({
        crumb: document.getElementById('currentViewLabel').textContent,
        evalRows: document.querySelectorAll('#evalMatrixBody .eval-row').length,
        metricCells: document.querySelectorAll('#evalMetricStrip .metric-cell').length,
        tracesHidden: document.getElementById('view-traces').hidden
      }));
      assert(state.crumb === '回归评测' && state.evalRows === 3 && state.metricCells === 4, `评测视图应渲染 3 条用例与 4 格指标: ${JSON.stringify(state)}`);
      assert(state.tracesHidden === true, '切换到评测后追踪视图应隐藏');

      await switchView(page, 'ingest');
      state = await page.evaluate(() => ({
        crumb: document.getElementById('currentViewLabel').textContent,
        sdkTabs: document.querySelectorAll('.sdk-tab').length,
        assetRows: document.querySelectorAll('#assetBudgetBody tr').length,
        out: document.getElementById('redactedOutput').textContent
      }));
      assert(state.crumb === '接入与脱敏' && state.sdkTabs === 4 && state.assetRows === 4, `接入视图应渲染 4 个 SDK 页签与 4 条资产预算: ${JSON.stringify(state)}`);
      assert(state.out.includes('"content_policy": "metadata-only"'), '首次进入接入视图应自动载入脱敏预设');

      await page.click('#brandResetBtn');
      await delay(160);
      assert((await page.evaluate(() => document.querySelector('.rail-btn.is-active')?.dataset.view)) === 'traces', '品牌按钮应复位到追踪视图');
    });

    await step('[AC-001.2] 追踪列表筛选：状态胶囊、聚簇芯片、关键词搜索与空态', async () => {
      assert((await page.evaluate(() => document.querySelectorAll('#tracesTableBody .trace-row').length)) === 6);
      await page.click('.filter-pill[data-status="ok"]');
      await delay(120);
      assert((await page.evaluate(() => document.querySelectorAll('#tracesTableBody .trace-row').length)) === 3, '仅平稳应命中 3 条');
      await page.click('.filter-pill[data-status="issue"]');
      await delay(120);
      assert((await page.evaluate(() => document.querySelectorAll('#tracesTableBody .trace-row').length)) === 3, '仅异常应命中 3 条');
      await page.click('.filter-pill[data-status="all"]');
      await delay(120);

      await page.click('.cluster-chip[data-cluster="clu_edit_loop"]');
      await delay(120);
      const clustered = await page.evaluate(() => ({
        rows: Array.from(document.querySelectorAll('#tracesTableBody .trace-row')).map((r) => r.dataset.runId),
        count: document.getElementById('traceCountText').textContent
      }));
      assert(clustered.rows.length === 1 && clustered.rows[0] === 'run_pay_lock_01', `聚簇筛选应仅命中 run_pay_lock_01: ${JSON.stringify(clustered)}`);
      assert(clustered.count.includes('显示 1 / 6'), `计数文本应显示 1 / 6，实际 ${clustered.count}`);
      await page.click('.cluster-chip[data-cluster=""]');
      await delay(120);
      assert((await page.evaluate(() => document.querySelectorAll('#tracesTableBody .trace-row').length)) === 6, '清空聚簇后应恢复 6 条');

      await page.focus('#searchInput');
      await page.insertText('claude-code');
      await delay(160);
      const searched = await page.evaluate(() => Array.from(document.querySelectorAll('#tracesTableBody .trace-row')).map((r) => r.dataset.runId));
      assert(searched.join(',') === 'run_pay_lock_01,run_ts_schema_05', `搜索 claude-code 应命中 2 条: ${searched.join(',')}`);

      await setInput(page, '#searchInput', '不存在的关键词-xyz');
      await delay(120);
      const empty = await page.evaluate(() => ({
        rows: document.querySelectorAll('#tracesTableBody .trace-row').length,
        text: document.querySelector('#tracesTableBody .empty-state')?.textContent || '',
        count: document.getElementById('traceCountText').textContent
      }));
      assert(empty.rows === 0 && empty.text.includes('没有匹配的追踪记录'), `无命中应展示空态: ${JSON.stringify(empty)}`);
      assert(empty.count.includes('0 条'), '空态计数应为 0 条');
      await setInput(page, '#searchInput', '');
      await delay(120);
      assert((await page.evaluate(() => document.querySelectorAll('#tracesTableBody .trace-row').length)) === 6, '清空搜索应恢复 6 条');
    });

    await step('[AC-001.2] 轨迹行点击进详情、上下条切换、键盘 ↑/↓/Esc 与抽屉收起/展开', async () => {
      await page.click('.trace-row[data-run-id="run_points_refactor_02"]');
      await delay(180);
      let state = await page.evaluate(() => ({
        selected: document.querySelector('.trace-row.is-selected')?.dataset.runId,
        title: document.getElementById('drawerTitle').textContent,
        traceId: document.getElementById('drawerTraceId').textContent,
        drawerOpen: document.getElementById('tracesWorkbench').classList.contains('is-drawer-open')
      }));
      assert(state.selected === 'run_points_refactor_02' && state.drawerOpen === true, `点击行后应选中并打开抽屉: ${JSON.stringify(state)}`);
      assert(state.title === '重构会员积分对账定时任务' && state.traceId === 'tr_81c3e0b4', `抽屉标题与追踪号应同步: ${JSON.stringify(state)}`);

      await page.click('#nextTraceBtn');
      await delay(160);
      assert((await page.evaluate(() => document.getElementById('drawerTitle').textContent)) === '生成本周接口变更影响评估报告', '下一条按钮应切到 run_orca_release_03');
      await page.click('#prevTraceBtn');
      await delay(160);
      assert((await page.evaluate(() => document.getElementById('drawerTitle').textContent)) === '重构会员积分对账定时任务', '上一条按钮应切回 run_points_refactor_02');

      await page.evaluate(() => { if (document.activeElement) document.activeElement.blur(); });
      await page.pressKey('ArrowDown');
      await delay(160);
      assert((await page.evaluate(() => document.getElementById('drawerTitle').textContent)) === '生成本周接口变更影响评估报告', '↓ 键应切到下一条追踪');
      await page.pressKey('ArrowUp');
      await delay(160);
      assert((await page.evaluate(() => document.getElementById('drawerTitle').textContent)) === '重构会员积分对账定时任务', '↑ 键应切回上一条追踪');

      await page.pressKey('Escape');
      await ensureForeground(page);
      await delay(160);
      state = await page.evaluate(() => ({
        open: document.getElementById('tracesWorkbench').classList.contains('is-drawer-open'),
        selected: document.querySelectorAll('.trace-row.is-selected').length
      }));
      assert(state.open === false && state.selected === 0, `Esc 应收起抽屉并清除选中态: ${JSON.stringify(state)}`);

      await page.click('.trace-row[data-run-id="run_pay_lock_01"]');
      await delay(180);
      await page.click('#drawerExpandBtn');
      await delay(120);
      assert((await page.evaluate(() => document.getElementById('tracesWorkbench').classList.contains('is-drawer-maximized'))) === true, '展开按钮应最大化抽屉');
      await page.click('#drawerExpandBtn');
      await delay(120);
      assert((await page.evaluate(() => document.getElementById('tracesWorkbench').classList.contains('is-drawer-maximized'))) === false, '再次点击应恢复分栏');

      await page.click('#drawerCloseBtn');
      await delay(160);
      assert((await page.evaluate(() => document.getElementById('tracesWorkbench').classList.contains('is-drawer-open'))) === false, '关闭按钮应收起抽屉');
      await page.click('.trace-row[data-run-id="run_pay_lock_01"]');
      await delay(180);
      assert((await page.evaluate(() => document.getElementById('tracesWorkbench').classList.contains('is-drawer-open'))) === true, '重新点击行应恢复抽屉');
    });

    await step('[AC-001.2] 执行树、节点选中、检视器三视图、证据定位与节点搜索', async () => {
      const tree = await page.evaluate(() => ({
        nodes: document.querySelectorAll('#spanTreeContainer .span-node').length,
        selected: document.querySelector('.span-node.is-selected')?.dataset.spanId,
        depthVars: Array.from(document.querySelectorAll('#spanTreeContainer .span-node')).map((n) => getComputedStyle(n).marginLeft),
        evidence: document.querySelectorAll('#spanTreeContainer .span-node.is-evidence').length
      }));
      assert(tree.nodes === 9, `run_pay_lock_01 应渲染 9 个 Span 节点，实际 ${tree.nodes}`);
      assert(tree.selected === 'sp_05', `默认应自动定位首个证据步骤 sp_05，实际 ${tree.selected}`);
      assert(tree.evidence === 3, `应有 3 个证据步骤，实际 ${tree.evidence}`);
      assert(tree.depthVars.some((v) => parseFloat(v) > 0), `子节点应具有非零 CSSOM 缩进: ${JSON.stringify(tree.depthVars)}`);

      await page.click('.span-node[data-span-id="sp_07"]');
      await delay(160);
      let insp = await page.evaluate(() => ({
        selected: document.querySelector('.span-node.is-selected')?.dataset.spanId,
        header: document.getElementById('inspectorHeader').textContent,
        body: document.getElementById('spanDetailBody').textContent
      }));
      assert(insp.selected === 'sp_07', '点击节点后应选中 sp_07');
      assert(insp.header.includes('edit_file: payment_lock.ts (第 3 次)'), `检视器标题应同步 sp_07: ${insp.header}`);
      assert(insp.body.includes('unparsed_meta') && insp.body.includes('claude-code-jsonl@1.2.0'), 'sp_07 摘要应展示未知字段降级元数据');

      await page.click('.insp-tab[data-insp-tab="privacy"]');
      await delay(140);
      let bodyText = await page.evaluate(() => document.getElementById('spanDetailBody').textContent);
      assert(bodyText.includes('metadata-only') && bodyText.includes('已拦截字段'), '脱敏审计页应展示隐私防线与拦截字段');
      assert(bodyText.includes('打开 Dry-Run 脱敏沙盒验证'), '脱敏审计页应提供沙盒跳转入口');

      await page.click('.insp-tab[data-insp-tab="raw"]');
      await delay(140);
      bodyText = await page.evaluate(() => document.getElementById('spanDetailBody').textContent);
      assert(bodyText.includes('"content_policy": "metadata-only"') && bodyText.includes('sp_07'), '协议字段页应输出 metadata-only 元数据 JSON');
      assert(bodyText.includes('claude-code-jsonl'), '协议字段页应回显接入协议');

      await page.click('.insp-tab[data-insp-tab="summary"]');
      await delay(140);
      bodyText = await page.evaluate(() => document.getElementById('spanDetailBody').textContent);
      assert(bodyText.includes('当前步骤发生了什么') && bodyText.includes('人话摘要'), '摘要页应恢复人话摘要');
      await page.click('[data-jump-span="sp_06"]');
      await delay(160);
      insp = await page.evaluate(() => ({
        selected: document.querySelector('.span-node.is-selected')?.dataset.spanId,
        header: document.getElementById('inspectorHeader').textContent
      }));
      assert(insp.selected === 'sp_06' && insp.header.includes('(第 2 次)'), `证据定位按钮应选中 sp_06: ${JSON.stringify(insp)}`);

      await page.focus('#spanSearchInput');
      await page.insertText('payment_lock');
      await delay(140);
      assert((await page.evaluate(() => document.querySelectorAll('#spanTreeContainer .span-node').length)) >= 3, '节点搜索 payment_lock 应保留至少 3 个节点');
      await setInput(page, '#spanSearchInput', '不存在的节点');
      await delay(120);
      assert((await page.evaluate(() => document.getElementById('spanTreeContainer').textContent)).includes('未找到匹配节点'), '节点搜索无命中应展示空态');
      await setInput(page, '#spanSearchInput', '');
      await delay(120);
      assert((await page.evaluate(() => document.querySelectorAll('#spanTreeContainer .span-node').length)) === 9, '清空节点搜索应恢复 9 个节点');
    });

    await step('[AC-001.2] 瀑布流模式、CSSOM 条宽几何、回放播放/暂停/拖拽/倍速与节点选中', async () => {
      await page.click('.seg-btn[data-span-mode="waterfall"]');
      await delay(200);
      const wf = await page.evaluate(() => {
        const bars = Array.from(document.querySelectorAll('#spanTreeContainer .wf-bar'));
        const first = bars[0];
        const style = first ? getComputedStyle(first) : null;
        return {
          replayVisible: !document.getElementById('replayStrip').hidden,
          rows: document.querySelectorAll('#spanTreeContainer .wf-row').length,
          bars: bars.length,
          firstLeft: style ? parseFloat(style.left) : -1,
          firstWidth: style ? parseFloat(style.width) : -1,
          playhead: Boolean(document.getElementById('wfPlayhead'))
        };
      });
      assert(wf.replayVisible === true, '瀑布流模式应显示回放控制条');
      assert(wf.rows === 9 && wf.bars === 9, `瀑布流应渲染 9 行与 9 个条: ${JSON.stringify(wf)}`);
      assert(wf.firstWidth > 0, `瀑布流首条应经 CSSOM 获得正宽度，实际 ${wf.firstWidth}`);
      assert(wf.playhead === true, '瀑布流应渲染播放头');

      await page.click('#replayPlayBtn');
      await delay(480);
      const playing = await page.evaluate(() => ({
        btn: document.getElementById('replayPlayBtn').textContent,
        time: document.getElementById('replayTimeText').textContent,
        scrub: Number(document.getElementById('replayScrubInput').value)
      }));
      assert(playing.btn === '暂停', `播放中按钮应显示暂停，实际 ${playing.btn}`);
      assert(playing.time.length > 0 && playing.scrub < 1000, `播放中进度应推进: ${JSON.stringify(playing)}`);
      await page.click('#replayPlayBtn');
      await delay(160);
      assert((await page.evaluate(() => document.getElementById('replayPlayBtn').textContent)) === '播放', '再次点击应暂停回放');

      await setInput(page, '#replayScrubInput', '500');
      await delay(140);
      const scrubbed = await page.evaluate(() => ({
        time: document.getElementById('replayTimeText').textContent,
        future: document.querySelectorAll('#spanTreeContainer .wf-row.is-future').length
      }));
      assert(scrubbed.time.length > 0 && scrubbed.time !== '0ms', `拖拽进度后时间文本应更新: ${JSON.stringify(scrubbed)}`);
      assert(scrubbed.future > 0, '拖拽到 50% 后应有未来步骤标记 is-future');

      await page.click('#replaySpeedBtn');
      await delay(100);
      assert((await page.evaluate(() => document.getElementById('replaySpeedBtn').textContent)) === '4x', '倍速应按 2x → 4x 切换');
      await page.click('#replaySpeedBtn');
      await delay(100);
      assert((await page.evaluate(() => document.getElementById('replaySpeedBtn').textContent)) === '1x', '倍速应按 4x → 1x 切换');
      await page.click('#replaySpeedBtn');
      await delay(100);
      assert((await page.evaluate(() => document.getElementById('replaySpeedBtn').textContent)) === '2x', '倍速应回到 2x');

      await page.click('#spanTreeContainer .wf-row[data-span-id="sp_06"]');
      await delay(160);
      assert((await page.evaluate(() => document.querySelector('#spanTreeContainer .wf-row.is-selected')?.dataset.spanId)) === 'sp_06', '点击瀑布流行应选中 sp_06');
      assert((await page.evaluate(() => document.getElementById('inspectorHeader').textContent)).includes('(第 2 次)'), '瀑布流选中后检视器应同步 sp_06');

      await page.click('.seg-btn[data-span-mode="tree"]');
      await delay(160);
      assert((await page.evaluate(() => document.querySelectorAll('#spanTreeContainer .span-node').length)) === 9, '切回执行树应重新渲染 9 个节点');
    });

    await step('[AC-001.2] 加入回归集与评测视图：已有追踪定位、新建用例、隔离回归运行与跳回原轨迹', async () => {
      await page.click('.trace-row[data-run-id="run_pay_lock_01"]');
      await delay(160);
      await page.click('#addEvalBtn');
      await delay(200);
      let state = await page.evaluate(() => ({
        view: document.querySelector('.rail-btn.is-active')?.dataset.view,
        selectedEval: document.querySelector('#evalMatrixBody .eval-row.is-selected')?.dataset.evalId,
        inspector: document.getElementById('evalCaseInspector').textContent,
        toast: document.getElementById('toastRegion').textContent
      }));
      assert(state.view === 'evals' && state.selectedEval === 'case_01', `已在回归集的追踪应定位到 case_01: ${JSON.stringify(state)}`);
      assert(state.toast.includes('已在回归集中'), '应提示已在回归集中');
      assert(state.inspector.includes('连续同类报错次数 < 3'), '评测检视器应展示断言证据');

      await page.click('#evalMatrixBody .eval-row[data-eval-id="case_03"]');
      await delay(140);
      const caseThree = await page.evaluate(() => ({
        selected: document.querySelector('#evalMatrixBody .eval-row.is-selected')?.dataset.evalId,
        text: document.getElementById('evalCaseInspector').textContent
      }));
      assert(caseThree.selected === 'case_03' && caseThree.text.includes('allowlisted_internal_gateway'), `case_03 应展示内网代理白名单边界: ${JSON.stringify(caseThree)}`);
      await page.click('#evalCaseInspector [data-open-run="run_orca_release_03"]');
      await delay(180);
      state = await page.evaluate(() => ({
        view: document.querySelector('.rail-btn.is-active')?.dataset.view,
        selected: document.querySelector('.trace-row.is-selected')?.dataset.runId,
        title: document.getElementById('drawerTitle').textContent
      }));
      assert(state.view === 'traces' && state.selected === 'run_orca_release_03', `跳转应回到追踪并选中源追踪: ${JSON.stringify(state)}`);

      await page.click('.trace-row[data-run-id="run_otlp_catalog_04"]');
      await delay(160);
      await page.click('#addEvalBtn');
      await delay(180);
      assert((await page.evaluate(() => document.getElementById('toastRegion').textContent)).includes('已生成回归用例'), '未入集的追踪应生成新回归用例');
      await switchView(page, 'evals');
      let matrix = await page.evaluate(() => ({
        rows: document.querySelectorAll('#evalMatrixBody .eval-row').length,
        selectedText: document.querySelector('#evalMatrixBody .eval-row.is-selected')?.textContent || ''
      }));
      assert(matrix.rows === 4, `加入回归集后评测用例应为 4 条，实际 ${matrix.rows}`);
      assert(matrix.selectedText.includes('待运行'), `新建用例应处于待运行状态: ${matrix.selectedText}`);

      await page.click('#runEvalBtn');
      await delay(160);
      const running = await page.evaluate(() => ({
        disabled: document.getElementById('runEvalBtn').disabled,
        label: document.getElementById('runEvalBtn').textContent,
        bar: document.querySelectorAll('#evalMatrixBody .eval-progress-fill').length
      }));
      assert(running.disabled === true && running.label.includes('受限容器运行中'), `运行中按钮应禁用并显示状态: ${JSON.stringify(running)}`);
      assert(running.bar >= 1, '运行中应展示评测进度条');

      await page.waitFor(() => {
        const rows = Array.from(document.querySelectorAll('#evalMatrixBody .eval-row'));
        return rows.some((r) => r.classList.contains('is-selected') && r.textContent.includes('3 / 3 通过'));
      }, { timeout: 6000 });
      const finished = await page.evaluate(() => ({
        toast: document.getElementById('toastRegion').textContent,
        label: document.getElementById('runEvalBtn').textContent,
        rows: document.querySelectorAll('#evalMatrixBody .eval-row').length
      }));
      assert(finished.toast.includes('受限容器隔离回归运行完成'), '运行完成应提示 0 越权外网请求');
      assert(finished.label === '运行隔离回归', '运行结束按钮应恢复可用文案');
      assert(finished.rows === 4, '运行结束后用例数保持不变');
      await delay(1350);
      assert((await page.evaluate(() => document.querySelectorAll('#evalMatrixBody .eval-progress-fill').length)) === 0, '运行收尾后进度条应被清理');
    });

    await step('[AC-001.2] 接入与脱敏：SDK 向导、Dry-Run 预设、自定义 JSON 脱敏、错误处理与资产预算', async () => {
      await switchView(page, 'ingest');
      let sdk = await page.evaluate(() => ({
        active: document.querySelector('.sdk-tab.is-active')?.dataset.sdk,
        code: document.getElementById('sdkCodeBlock').textContent,
        note: document.getElementById('sdkNoteText').textContent
      }));
      assert(sdk.active === 'cli' && sdk.code.includes('guanwei-collector preview'), '默认应展示本地采集器 CLI 向导');
      await page.click('.sdk-tab[data-sdk="python"]');
      await delay(120);
      sdk = await page.evaluate(() => ({ active: document.querySelector('.sdk-tab.is-active')?.dataset.sdk, code: document.getElementById('sdkCodeBlock').textContent }));
      assert(sdk.active === 'python' && sdk.code.includes('OTLPSpanExporter'), 'Python 页签应展示 OTLP HTTP 导出片段');
      await page.click('.sdk-tab[data-sdk="ts"]');
      await delay(120);
      assert((await page.evaluate(() => document.getElementById('sdkCodeBlock').textContent)).includes('OTLPTraceExporter'), 'TypeScript 页签应展示 OTLPTraceExporter 片段');
      await page.click('.sdk-tab[data-sdk="go"]');
      await delay(120);
      assert((await page.evaluate(() => document.getElementById('sdkCodeBlock').textContent)).includes('otlptracehttp'), 'Go 页签应展示 otlptracehttp 片段');
      await page.click('.sdk-tab[data-sdk="cli"]');
      await delay(120);

      await page.click('[data-preset="claudeUnknown"]');
      await delay(160);
      let sandbox = await page.evaluate(() => ({
        out: document.getElementById('redactedOutput').textContent,
        audit: document.getElementById('redactionAuditBar').textContent,
        raw: document.getElementById('rawPayloadInput').value
      }));
      assert(sandbox.out.includes('"content_policy": "metadata-only"') && sandbox.out.includes('unparsed_meta'), '默认预设应生成 metadata-only 输出与 unparsed_meta');
      assert(sandbox.out.includes('experimental_host_blob_v9'), '未知字段应降级为 unparsed_meta 键路径');
      assert(sandbox.audit.includes('已拦截敏感正文 3 项') && sandbox.audit.includes('未知字段降级 unparsed_meta 2 项'), `审计条计数异常: ${sandbox.audit}`);
      assert(!sandbox.out.includes('sk-prod-demo-secret') && !sandbox.out.includes('raw_untyped_secret'), '脱敏输出不得泄漏原始提示词或未知字段值');
      assert(sandbox.raw.includes('sk-prod-demo-secret'), '左侧原始事件应保留可编辑原文用于对比');

      await page.click('[data-preset="otlpPrompt"]');
      await delay(160);
      sandbox = await page.evaluate(() => ({
        out: document.getElementById('redactedOutput').textContent,
        audit: document.getElementById('redactionAuditBar').textContent
      }));
      assert(sandbox.audit.includes('已拦截敏感正文 2 项') && sandbox.audit.includes('未知字段降级 unparsed_meta 1 项'), `OTLP 审计条计数异常: ${sandbox.audit}`);
      assert(!sandbox.out.includes('身份证号') && !sandbox.out.includes('Bearer demo-token'), 'OTLP 预设脱敏后不得泄漏正文与请求头原值');

      await setInput(page, '#rawPayloadInput', JSON.stringify({ span_id: 'span_x', prompt: 'TOP_SECRET_PROMPT_TEXT', mystery_field: 'HIDDEN_VALUE_123' }));
      await delay(160);
      sandbox = await page.evaluate(() => ({
        out: document.getElementById('redactedOutput').textContent,
        audit: document.getElementById('redactionAuditBar').textContent
      }));
      assert(sandbox.out.includes('"span_id": "span_x"'), '白名单元数据应保留');
      assert(!sandbox.out.includes('TOP_SECRET_PROMPT_TEXT') && !sandbox.out.includes('HIDDEN_VALUE_123'), '自定义输入中的敏感正文与未知字段原值不得出现在输出');
      assert(sandbox.out.includes('mystery_field') && sandbox.audit.includes('已拦截敏感正文 1 项'), '未知字段应降级且审计条计数为 1');

      await setInput(page, '#rawPayloadInput', '{not-valid-json');
      await delay(140);
      sandbox = await page.evaluate(() => ({
        audit: document.getElementById('redactionAuditBar').textContent,
        out: document.getElementById('redactedOutput').textContent
      }));
      assert(sandbox.audit.includes('JSON 语法错误'), '非法 JSON 应显示语法错误徽标');
      assert(sandbox.out.includes('修正左侧 JSON'), '非法 JSON 应回退提示文本');

      await page.click('[data-preset="claudeUnknown"]');
      await delay(120);

      await page.evaluate(() => document.getElementById('copySnippetBtn').click());
      await delay(220);
      assert((await page.evaluate(() => document.querySelectorAll('#toastRegion .toast').length)) >= 1, '复制按钮应给出剪贴板或手动复制提示 toast');

      await page.click('.rail-btn[data-view="traces"]');
      await delay(180);
      await page.click('.insp-tab[data-insp-tab="privacy"]');
      await delay(140);
      await page.click('#openSandboxFromInspBtn');
      await delay(180);
      assert((await page.evaluate(() => document.querySelector('.rail-btn.is-active')?.dataset.view)) === 'ingest', '隐私检视器按钮应跳转到接入与脱敏视图');
    });

    await step('[AC-001.2] Live Tail 注入与项目切换：新追踪回流、评测引用随项目更新', async () => {
      await switchView(page, 'traces');
      await page.click('#liveTailBtn');
      await delay(200);
      let state = await page.evaluate(() => ({
        rows: document.querySelectorAll('#tracesTableBody .trace-row').length,
        fresh: document.querySelectorAll('#tracesTableBody .trace-row.is-fresh').length,
        firstId: document.querySelector('#tracesTableBody .trace-row')?.dataset.runId,
        toast: document.getElementById('toastRegion').textContent
      }));
      assert(state.rows === 7 && state.fresh === 1 && state.firstId === 'run_live_1', `Live Tail 应注入 1 条新追踪: ${JSON.stringify(state)}`);
      assert(state.toast.includes('Live Tail 收到新追踪'), 'Live Tail 注入应弹出 toast');

      await setSelect(page, '#projectSelect', 'order-agent');
      await delay(200);
      state = await page.evaluate(() => ({
        rows: document.querySelectorAll('#tracesTableBody .trace-row').length,
        firstTitle: document.querySelector('.trace-cell-title')?.textContent || '',
        selected: document.querySelector('.trace-row.is-selected')?.dataset.runId
      }));
      assert(state.rows === 2, `order-agent 应有 2 条追踪，实际 ${state.rows}`);
      assert(state.selected && state.selected.startsWith('run_'), '切换项目后应自动选中首条追踪');

      await switchView(page, 'evals');
      const orderEval = await page.evaluate(() => ({
        baseline: document.getElementById('evalBaselineRef').textContent,
        candidate: document.getElementById('evalCandidateRef').textContent,
        rows: document.querySelectorAll('#evalMatrixBody .eval-row').length
      }));
      assert(orderEval.baseline === 'v2.0-baseline' && orderEval.candidate === 'v2.1-timeout-fallback', `order-agent 评测引用应切换: ${JSON.stringify(orderEval)}`);
      assert(orderEval.rows === 1, 'order-agent 应含 1 条回归用例');

      await setSelect(page, '#projectSelect', 'code-copilot');
      await delay(200);
      await switchView(page, 'traces');
      assert((await page.evaluate(() => document.querySelectorAll('#tracesTableBody .trace-row').length)) === 7, '切回 code-copilot 后保留本次会话注入的 Live Tail 追踪');
      assert((await page.evaluate(() => document.getElementById('projectSelect').value)) === 'code-copilot', '项目选择器应回到 code-copilot');
    });

    await step('[AC-001.2/AC-002.1/AC-002.2] 多视口 × 双主题响应式：375/390/768/1440 零横向溢出、移动抽屉、触控目标与 CSP 0 违规', async () => {
      const viewports = [
        [1440, 900],
        [768, 1024],
        [390, 844],
        [375, 812]
      ];
      for (const [width, height] of viewports) {
        await page.setViewport(width, height);
        await page.reload();
        await delay(260);
        await assertNoOverflow(page, `${width}×${height} 追踪 light`);
        const mobile = width <= 820;
        const initial = await page.evaluate(() => ({
          open: document.getElementById('tracesWorkbench').classList.contains('is-drawer-open'),
          tracesVisible: getComputedStyle(document.getElementById('tracesListPane')).display !== 'none',
          drawerVisible: getComputedStyle(document.getElementById('traceDrawerPane')).display !== 'none',
          railHeights: Array.from(document.querySelectorAll('.rail-btn')).map((b) => Math.round(b.getBoundingClientRect().height))
        }));
        if (mobile) {
          assert(initial.open === false && initial.tracesVisible === true && initial.drawerVisible === false, `${width}×${height} 移动端首屏应展示追踪列表并收起抽屉: ${JSON.stringify(initial)}`);
          assert(initial.railHeights.every((h) => h >= 44), `${width}×${height} 移动端 rail 触控高度应 ≥ 44px: ${JSON.stringify(initial.railHeights)}`);
          await page.click('.trace-row[data-run-id="run_pay_lock_01"]');
          await delay(200);
          const opened = await page.evaluate(() => ({
            open: document.getElementById('tracesWorkbench').classList.contains('is-drawer-open'),
            tracesVisible: getComputedStyle(document.getElementById('tracesListPane')).display !== 'none',
            drawerVisible: getComputedStyle(document.getElementById('traceDrawerPane')).display !== 'none',
            backVisible: getComputedStyle(document.getElementById('drawerMobileBackBtn')).display !== 'none'
          }));
          assert(opened.open === true && opened.tracesVisible === false && opened.drawerVisible === true, `${width}×${height} 点击行应切到抽屉视图: ${JSON.stringify(opened)}`);
          assert(opened.backVisible === true, `${width}×${height} 移动端应显示返回列表按钮`);
          await assertNoOverflow(page, `${width}×${height} 抽屉 light`);
          await page.click('#drawerMobileBackBtn');
          await delay(200);
          assert((await page.evaluate(() => document.getElementById('tracesListPane').offsetParent !== null)) === true, `${width}×${height} 返回按钮应回到列表`);
        } else {
          assert(initial.open === true && initial.tracesVisible === true && initial.drawerVisible === true, `${width}×${height} 桌面端应默认展开分栏抽屉: ${JSON.stringify(initial)}`);
        }

        for (const view of ['evals', 'ingest']) {
          await switchView(page, view);
          await delay(120);
          await assertNoOverflow(page, `${width}×${height} ${view} light`);
        }
        await ensureTheme(page, 'dark');
        for (const view of ['traces', 'evals', 'ingest']) {
          await switchView(page, view);
          await delay(120);
          await assertNoOverflow(page, `${width}×${height} ${view} dark`);
        }
        if (width === 1440 && screenshotDir) {
          await page.screenshot(path.join(screenshotDir, 'traces-dark-1440-viewport.png'));
        }
        const violations = await cspViolations(page);
        assert(violations.length === 0, `${width}×${height} 出现 CSP 违规: ${JSON.stringify(violations)}`);
        await ensureTheme(page, 'light');
      }
      await page.setViewport(1440, 900);
      await page.reload();
      await delay(240);
    });

    await step('[AC-002.2/AC-003.2] 全流程 0 console error / 0 pageerror / 0 外链 / 0 HTTP 404 / 0 CSP 违规 且 favicon.svg 可访问', async () => {
      const icon = await page.evaluate(async () => {
        const res = await fetch('./favicon.svg');
        return { status: res.status, type: res.headers.get('content-type') || '', text: await res.text() };
      });
      assert(icon.status === 200 && icon.type.includes('image/svg+xml') && icon.text.includes('<svg'), `favicon.svg 应可访问且为 SVG: ${JSON.stringify({ status: icon.status, type: icon.type })}`);

      assert(page.consoleErrors.length === 0, `console error: ${JSON.stringify(page.consoleErrors)}`);
      assert(page.pageErrors.length === 0, `pageerror: ${JSON.stringify(page.pageErrors)}`);
      assert(page.externalRequests.length === 0, `外链请求: ${JSON.stringify(page.externalRequests)}`);
      const nonLocal = page.requests.filter((url) => !url.startsWith(baseUrl) && !url.startsWith('data:') && !url.startsWith('about:'));
      assert(nonLocal.length === 0, `出现非本地请求: ${JSON.stringify(nonLocal)}`);
      const notFound = page.responses.filter((r) => r.status >= 400);
      assert(notFound.length === 0, `出现 HTTP 4xx/5xx 响应: ${JSON.stringify(notFound)}`);
      const icoRequests = page.requests.filter((url) => url.endsWith('/favicon.ico'));
      assert(icoRequests.length === 0, `不应再请求 /favicon.ico: ${JSON.stringify(icoRequests)}`);
      const iconResponses = page.responses.filter((r) => r.url.endsWith('/favicon.svg'));
      assert(iconResponses.length >= 1 && iconResponses.every((r) => r.status === 200), `应成功加载 /favicon.svg: ${JSON.stringify(iconResponses)}`);
      const violations = await cspViolations(page);
      assert(violations.length === 0, `最终页面存在 CSP 违规: ${JSON.stringify(violations)}`);
    });
  } catch (error) {
    results.push({ id: 'fatal', passed: false, error: error && error.message ? error.message : String(error) });
    console.error('E2E 致命错误:', error);
  } finally {
    await page.close().catch(() => {});
    await chrome.close().catch(() => {});
    await preview.close().catch(() => {});
  }

  const failed = results.filter((item) => !item.passed);
  const summary = {
    passed: failed.length === 0,
    total: results.length,
    passedCount: results.length - failed.length,
    failedCount: failed.length,
    failures: failed,
    screenshots: screenshotDir || null
  };
  console.log(JSON.stringify(summary, null, 2));
  if (failed.length > 0) process.exit(1);
}

main().catch((error) => {
  console.error('E2E 启动失败:', error);
  process.exit(1);
});
