#!/usr/bin/env node
/**
 * 观微（Guanwei）真实浏览器 E2E（AC-007/008/010.2）。
 * 启动本地 preview-server.mjs，驱动本机无头 Chrome 实测：
 * 三视口 × 双主题、0 横向溢出、0 console error / 0 pageerror / 0 外链、
 * 搜索焦点与选区保持、静音与撤销、实时 Dry-Run 脱敏、评测 simulated 流转、键盘导航、治理受控清理。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPreviewServer } from '../../scripts/preview-server.mjs';
import { launchChrome, delay } from './cdp.mjs';

const argv = process.argv.slice(2);
const screenshotIndex = argv.indexOf('--screenshots');
const screenshotDir = screenshotIndex >= 0 ? path.resolve(argv[screenshotIndex + 1] || path.join(os.tmpdir(), 'gw-e2e-shots')) : null;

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

async function navTo(page, view) {
  const isMobile = await page.evaluate(() => window.matchMedia('(max-width: 960px)').matches);
  if (isMobile) {
    await page.click('#mobileMenuBtn');
    await delay(280);
  }
  await page.click(`.nav-item[data-view="${view}"]`);
  await delay(280);
  await page.waitFor(`document.querySelector('[data-page]') !== null`);
}

async function ensureLightTheme(page) {
  const theme = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
  if (theme !== 'light') {
    await page.click('#themeBtn');
    await delay(120);
  }
}

async function checkNoHorizontalOverflow(page, label) {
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

async function checkContrast(page, label) {
  const report = await page.evaluate(() => {
    const parse = (color) => {
      const match = String(color).match(/rgba?\(([^)]+)\)/);
      if (!match) return null;
      const parts = match[1].split(',').map((item) => parseFloat(item.trim()));
      return { r: parts[0], g: parts[1], b: parts[2], a: parts.length > 3 ? parts[3] : 1 };
    };
    const lum = ({ r, g, b }) => {
      const channel = (value) => {
        const v = value / 255;
        return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
      };
      return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
    };
    const bgOf = (el) => {
      let current = el;
      while (current) {
        const style = getComputedStyle(current);
        const parsed = parse(style.backgroundColor);
        if (parsed && parsed.a > 0.95) return parsed;
        current = current.parentElement;
      }
      return parse(getComputedStyle(document.documentElement).backgroundColor) || { r: 255, g: 255, b: 255, a: 1 };
    };
    const selectors = [
      '.page-title',
      '.page-desc',
      '.diag-title',
      '.diag-summary',
      '.diag-impact',
      '.btn-primary',
      '.nav-item.is-active',
      '.metric-label',
      '.metric-value',
      '.metric-foot',
      '.panel-sub',
      '.chip',
      '.run-title',
      '.run-meta',
      '.callout-desc',
      '.kv-key',
      '.kv-val',
      '.eval-title',
      '.assert-evidence',
      '.sample-stats',
      '.eval-rate-note',
      '.readonly-card p',
      '.collector-note'
    ];
    const badgeSelector = '.badge, .count-pill, .eval-prefix, .host-demo-flag, .lock-chip';
    const failures = [];
    let checked = 0;
    const inspectNode = (el, labelKey) => {
      if (!el) return;
      const style = getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0 || style.visibility === 'hidden' || style.display === 'none') return;
      const fg = parse(style.color);
      if (!fg) return;
      const bg = bgOf(el);
      const l1 = lum(fg);
      const l2 = lum(bg);
      const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
      checked += 1;
      if (ratio < 4.5) {
        failures.push({
          selector: labelKey,
          text: (el.textContent || '').trim().slice(0, 24),
          ratio: Math.round(ratio * 100) / 100,
          color: style.color
        });
      }
    };
    for (const selector of selectors) {
      inspectNode(document.querySelector(selector), selector);
    }
    for (const badge of document.querySelectorAll(badgeSelector)) {
      inspectNode(badge, badge.className || 'badge');
    }
    return { checked, failures };
  });
  assert(report.checked >= 5, `${label} 对比度采样过少: ${report.checked}`);
  assert(report.failures.length === 0, `${label} 对比度不足 (<4.5): ${JSON.stringify(report.failures)}`);
}

async function checkTouchTargets(page, label) {
  const tooSmall = await page.evaluate(() => {
    const nodes = Array.from(document.querySelectorAll('button, select, input, textarea, summary, a[href]'));
    const small = [];
    for (const el of nodes) {
      if (el.classList.contains('skip-link')) continue;
      if (el.closest('.sidebar')) continue;
      if (el.closest('.hidden')) continue;
      const style = getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      if (rect.bottom < 0 || rect.top > window.innerHeight) continue;
      if (rect.right < 0 || rect.left > window.innerWidth) continue;
      if (rect.width + 0.5 < 44 || rect.height + 0.5 < 44) {
        small.push({
          tag: el.tagName.toLowerCase(),
          text: (el.getAttribute('aria-label') || el.textContent || el.id || '').trim().slice(0, 24),
          w: Math.round(rect.width),
          h: Math.round(rect.height)
        });
      }
    }
    return small;
  });
  assert(tooSmall.length === 0, `${label} 触控热区小于 44×44: ${JSON.stringify(tooSmall)}`);
}

const assertEq = (actual, expected, message) => assert(actual === expected, message);
const assertDeep = (actual, expected, message) => assert(JSON.stringify(actual) === JSON.stringify(expected), `${message} :: actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`);

async function injectActionProbe(page, dataset) {
  await page.evaluate(`(() => {
    document.querySelectorAll('[data-__gw_probe]').forEach((n) => n.remove());
    const fake = document.createElement('button');
    fake.type = 'button';
    fake.dataset.action = 'open-evidence';
    fake.setAttribute('data-__gw_probe', '1');
    Object.entries(${JSON.stringify(dataset)}).forEach(([key, value]) => { fake.dataset[key] = value; });
    fake.textContent = 'probe';
    document.body.appendChild(fake);
  })()`);
  await delay(40);
  await page.evaluate(`document.querySelector('[data-__gw_probe]').click()`);
  await delay(260);
  await page.evaluate(`document.querySelectorAll('[data-__gw_probe]').forEach((n) => n.remove())`);
}

async function assertTouchSpacing(page, selectors, label) {
  const issues = await page.evaluate(`(() => {
    const out = [];
    for (const sel of ${JSON.stringify(selectors)}) {
      for (const container of document.querySelectorAll(sel)) {
        const kids = Array.from(container.querySelectorAll('button, select, input, a[href]')).filter((el) => {
          if (el.closest('.hidden') || el.closest('.sidebar')) return false;
          const style = getComputedStyle(el);
          if (style.display === 'none' || style.visibility === 'hidden') return false;
          const r = el.getBoundingClientRect();
          if (r.width === 0 || r.height === 0) return false;
          return true;
        });
        const rects = kids.map((el) => {
          const r = el.getBoundingClientRect();
          return { text: (el.getAttribute('aria-label') || el.textContent || el.id || '').trim().slice(0, 16), l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width, h: r.height };
        });
        for (let i = 0; i < rects.length; i += 1) {
          const a = rects[i];
          if (a.w + 0.5 < 44 || a.h + 0.5 < 44) out.push({ type: 'size', sel, text: a.text, w: Math.round(a.w), h: Math.round(a.h) });
          for (let j = i + 1; j < rects.length; j += 1) {
            const b = rects[j];
            const vOverlap = Math.min(a.b, b.b) - Math.max(a.t, b.t);
            const hOverlap = Math.min(a.r, b.r) - Math.max(a.l, b.l);
            if (vOverlap > 1) {
              const gap = Math.max(b.l - a.r, a.l - b.r);
              if (gap < 8) out.push({ type: 'gap', sel, pair: [a.text, b.text], gap: Math.round(gap) });
            } else if (hOverlap > 1) {
              const gap = Math.max(b.t - a.b, a.t - b.b);
              if (gap < 8) out.push({ type: 'gap', sel, pair: [a.text, b.text], gap: Math.round(gap) });
            }
          }
        }
      }
    }
    return out;
  })()`);
  assert(issues.length === 0, `${label} 触控目标需 >=44x44 且间隔 >=8px: ${JSON.stringify(issues)}`);
}

async function main() {
  console.log('观微 E2E 启动中…');
  const preview = createPreviewServer({ port: 0 });
  const address = await preview.listen();
  const baseUrl = `http://127.0.0.1:${address.port}/`;
  const chrome = await launchChrome();
  const page = await chrome.newPage();

  try {
    // 初始化
    await page.setViewport(1440, 900);
    await page.goto(baseUrl);
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await delay(150);

    if (screenshotDir) {
      fs.mkdirSync(screenshotDir, { recursive: true });
      await page.screenshot(path.join(screenshotDir, 'overview-light-1440.png'));
    }

    await step('[AC-007.1] 壳层：项目切换、DEPLOY_MODE=local、4 宿主 Demo 心跳、零正文锁、币种/主题/⌘K/演示空态', async () => {
      const shell = await page.evaluate(() => ({
        text: document.body.innerText,
        hosts: Array.from(document.querySelectorAll('#hostStrip .host-chip')).map((el) => el.textContent.trim()),
        demoFlag: document.querySelector('#hostStrip .host-demo-flag')?.textContent || '',
        theme: document.documentElement.getAttribute('data-theme'),
        projects: document.querySelectorAll('#projectSelect option').length,
        modeBadge: document.querySelector('.badge-mode')?.textContent || '',
        lockText: document.querySelector('.side-trust')?.textContent || '',
        inlineHandlers: document.querySelectorAll('[onclick],[onload],[onerror],[style]').length,
        inlineScripts: Array.from(document.querySelectorAll('script')).filter((s) => !s.src).length
      }));
      assert(shell.projects >= 3, '项目切换器应至少有 3 个合成项目');
      assert(shell.modeBadge.includes('DEPLOY_MODE=local') && shell.modeBadge.includes('127.0.0.1'), '缺少 DEPLOY_MODE=local 标识');
      assert(shell.hosts.length === 4, `宿主心跳应为 4 个，实际 ${shell.hosts.length}`);
      assert(shell.hosts.some((h) => h.includes('Claude Code')) && shell.hosts.some((h) => h.includes('Codex')) && shell.hosts.some((h) => h.includes('Orca')) && shell.hosts.some((h) => h.includes('Python OTLP')), '宿主名称不全');
      assert(shell.demoFlag.includes('Demo 模拟态'), '宿主心跳需明确标注 Demo 模拟态');
      assert(shell.lockText.includes('默认零正文保护'), '缺少默认零正文保护锁');
      assert(shell.inlineHandlers === 0, '页面不得存在内联事件或内联 style 属性');
      assert(shell.inlineScripts === 0, '页面不得存在内联 script');

      await page.click('#currencyBtn');
      await delay(120);
      assert((await page.evaluate(() => document.getElementById('currencyLabel').textContent)).includes('$'), '币种切换后应显示 $ USD');
      assert((await page.evaluate(() => document.body.innerText)).includes('$'), '费用数字应切换为美元符号');
      await page.click('#currencyBtn');
      await delay(120);

      await page.click('#themeBtn');
      await delay(120);
      assert((await page.evaluate(() => document.documentElement.getAttribute('data-theme'))) === 'dark', '主题应切到 dark');
      if (screenshotDir) await page.screenshot(path.join(screenshotDir, 'overview-dark-1440.png'));
      await checkContrast(page, '暗夜 1440');
      await page.click('#themeBtn');
      await delay(120);
      assert((await page.evaluate(() => document.documentElement.getAttribute('data-theme'))) === 'light', '主题应切回 light');
      if (screenshotDir) await page.screenshot(path.join(screenshotDir, 'overview-light-1440.png'));
      await checkContrast(page, '瓷白 1440');

      await page.pressKey('k', { modifiers: 4 });
      await delay(150);
      assert(await page.evaluate(() => !document.getElementById('cmdBackdrop').classList.contains('hidden')), '⌘K 应打开命令面板');
      await page.focus('#cmdInput');
      await page.insertText('接入');
      await delay(100);
      assert((await page.evaluate(() => document.querySelectorAll('.cmdk-item').length)) >= 1, '命令面板应可搜索命令');
      await page.pressKey('Escape');
      await page.send('Page.bringToFront', {}, page.sessionId);
      await delay(100);
      assert(await page.evaluate(() => document.getElementById('cmdBackdrop').classList.contains('hidden')), 'Esc 应关闭命令面板');

      assert((await page.evaluate(() => document.querySelectorAll('[data-page="overview"] .diag-card').length)) >= 2, '诊断收件箱应渲染动态诊断卡');
      assert((await page.evaluate(() => document.querySelectorAll('.metric-strip .metric-cell').length)) === 3, '指标条应为 3 格非等权结构');
      assert(await page.evaluate(() => getComputedStyle(document.querySelector('.metric-value')).fontVariantNumeric.includes('tabular-nums')), '指标数字应使用 tabular-nums');
      assert((await page.evaluate(() => document.getElementById('runsCount')?.textContent?.trim())) === '4 / 4', '首屏最近运行计数应立即显示 4 / 4 而非 —');
      const topbarHeight = await page.evaluate(() => {
        const bar = document.querySelector('.top-chrome') || document.querySelector('.topbar');
        return bar ? Math.round(bar.getBoundingClientRect().height) : 999;
      });
      assert(topbarHeight <= 58, `1440×900 顶栏应保持单行 ≤ 58px，实际 ${topbarHeight}px`);
      const longestTopbarH = await page.evaluate(() => {
        const sel = document.getElementById('projectSelect');
        sel.value = 'sql-analyst';
        sel.dispatchEvent(new Event('change', { bubbles: true }));
        const bar = document.querySelector('.top-chrome') || document.querySelector('.topbar');
        const h = bar ? Math.round(bar.getBoundingClientRect().height) : 999;
        sel.value = 'code-copilot';
        sel.dispatchEvent(new Event('change', { bubbles: true }));
        return h;
      });
      assert(longestTopbarH <= 58, `1440×900 切换最长项目名后顶栏仍应保持单行 ≤ 58px，实际 ${longestTopbarH}px`);
    });

    await step('[AC-007.3] 搜索局部更新：保持输入节点、焦点、选区、滚动与 <main> 不重建（含 IME 组合输入）', async () => {
      await page.evaluate(() => {
        const main = document.getElementById('mainView');
        main.firstElementChild.dataset.__gwKeep = '1';
        document.getElementById('runSearchInput').dataset.__gwNode = 'search';
        window.scrollTo(0, 80);
      });
      await page.focus('#runSearchInput');
      await page.evaluate(() => window.scrollTo(0, 80));
      const before = await page.evaluate(() => ({ y: window.scrollY, rows: document.querySelectorAll('#runsList .run-row').length }));
      await page.insertText('e');
      await delay(180);
      const after = await page.evaluate(() => {
        const input = document.getElementById('runSearchInput');
        return {
          y: window.scrollY,
          rows: document.querySelectorAll('#runsList .run-row').length,
          sameNode: input.dataset.__gwNode === 'search',
          focused: document.activeElement === input,
          selectionStart: input.selectionStart,
          selectionEnd: input.selectionEnd,
          mainMarker: Boolean(document.querySelector('[data-__gw-keep="1"]')),
          inputInMain: Boolean(input.closest('#mainView'))
        };
      });
      assert(after.sameNode, '搜索输入节点被替换（焦点/IME 会被打断）');
      assert(after.focused, '输入后焦点丢失');
      assert(after.selectionStart === 1 && after.selectionEnd === 1, `选区未保持: ${after.selectionStart}-${after.selectionEnd}`);
      assert(after.mainMarker, '搜索时 <main> 被重建');
      assert(after.y === before.y, `搜索时滚动跳动: ${before.y} -> ${after.y}`);
      assert(after.rows === before.rows, '关键词 e 应匹配全部 4 条运行');
      assert(after.inputInMain, '输入框应位于局部更新区域内');

      // IME 组合输入期间不更新列表，组合结束后更新
      const imeResult = await page.evaluate(async () => {
        const input = document.getElementById('runSearchInput');
        input.focus();
        input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
        input.value = '积';
        input.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true, data: '积' }));
        const duringRows = document.querySelectorAll('#runsList .run-row').length;
        input.value = '积分';
        input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '积分' }));
        return {
          duringRows,
          afterRows: document.querySelectorAll('#runsList .run-row').length,
          sameNode: input.dataset.__gwNode === 'search',
          focused: document.activeElement === input,
          countText: document.getElementById('runsCount').textContent
        };
      });
      assert(imeResult.duringRows === before.rows, 'IME 组合期间不应更新列表');
      assert(imeResult.afterRows === 1, `IME 组合结束后应筛选为 1 条，实际 ${imeResult.afterRows}`);
      assert(imeResult.sameNode && imeResult.focused, 'IME 结束后输入节点/焦点应保持');
      assert(imeResult.countText.includes('1 / 4'), `结果计数应更新为 1 / 4，实际 ${imeResult.countText}`);

      // 多维组合筛选
      await page.evaluate(() => {
        const input = document.getElementById('runSearchInput');
        input.value = '';
        input.dispatchEvent(new InputEvent('input', { bubbles: true }));
      });
      await page.click('[data-action="set-status"][data-status="warn"]');
      await delay(120);
      assert((await page.evaluate(() => document.querySelectorAll('#runsList .run-row').length)) === 2, '状态=预警应筛出 2 条');
      await page.evaluate(() => {
        const sel = document.getElementById('hostFilter');
        sel.value = 'Codex';
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await delay(120);
      assert((await page.evaluate(() => document.querySelectorAll('#runsList .run-row').length)) === 1, '状态+宿主组合应筛出 1 条');
      await page.click('#clearFiltersBtn');
      await delay(150);
      assert((await page.evaluate(() => document.querySelectorAll('#runsList .run-row').length)) === 4, '清空筛选应恢复 4 条');
    });

    await step('[AC-007.2] 静音仅隐藏展示、顶部已静音提示、一键恢复与 localStorage 持久化', async () => {
      const beforeCount = await page.evaluate(() => document.querySelectorAll('.diag-card').length);
      const firstKey = await page.evaluate(() => document.querySelector('.diag-card').dataset.diagKey);
      await page.click('.diag-card [data-action="mute-diag"]');
      await delay(180);
      const muted = await page.evaluate(() => ({
        cards: document.querySelectorAll('.diag-card').length,
        banner: document.querySelector('[data-testid="muted-banner"]')?.textContent || '',
        stored: localStorage.getItem('gw:mutedDiagnostics') || '',
        hasUnmute: Boolean(document.querySelector('[data-testid="muted-banner"] [data-action="unmute-all"]'))
      }));
      assert(muted.cards === beforeCount - 1, '静音后应少一张诊断卡');
      assert(muted.banner.includes('已静音') && muted.banner.includes('1'), '顶部应显示已静音 1 条');
      assert(muted.hasUnmute, '应提供一键恢复按钮');
      assert(muted.stored.includes(firstKey.replace(/"/g, '\\"')) || muted.stored.includes('code-copilot'), '静音状态应持久化到 localStorage');

      await page.reload();
      await delay(250);
      const afterReload = await page.evaluate(() => ({
        banner: document.querySelector('[data-testid="muted-banner"]')?.textContent || '',
        cards: document.querySelectorAll('.diag-card').length
      }));
      assert(afterReload.banner.includes('已静音'), '刷新后应保留静音计数');
      assert(afterReload.cards === beforeCount - 1, '刷新后静音诊断仍隐藏');
      await page.click('[data-testid="muted-banner"] [data-action="unmute-all"]');
      await delay(180);
      const restored = await page.evaluate(() => ({
        cards: document.querySelectorAll('.diag-card').length,
        banner: Boolean(document.querySelector('[data-testid="muted-banner"]'))
      }));
      assert(restored.cards === beforeCount && !restored.banner, '一键恢复应还原全部诊断');
    });

    await step('[AC-007.4] 三类空态：演示空态/首次上手、无待处理诊断、筛选结果为空', async () => {
      await page.click('#demoEmptyBtn');
      await delay(220);
      const firstRun = await page.evaluate(() => ({
        empty: Boolean(document.querySelector('[data-empty="first-run"]')),
        chips: document.querySelectorAll('[data-action="open-sdk"]').length,
        text: document.body.innerText
      }));
      assert(firstRun.empty, '应展示演示空态 / 首次上手');
      assert(firstRun.chips === 6, `首次上手空态应给出 6 个 SDK 入口，实际 ${firstRun.chips}`);
      assert(firstRun.text.includes('一键加载脱敏合成样例'), '首次上手空态应提供一键加载合成样例');
      if (screenshotDir) await page.screenshot(path.join(screenshotDir, 'empty-first-run-1440.png'));
      await page.click('[data-action="load-demo-data"]');
      await delay(220);
      assert(await page.evaluate(() => document.querySelectorAll('.diag-card').length > 0), '加载合成样例后应恢复诊断收件箱');

      // 全部静音 → 无待处理诊断
      for (let guard = 0; guard < 12; guard += 1) {
        const remaining = await page.evaluate(() => document.querySelectorAll('.diag-card [data-action="mute-diag"]').length);
        if (remaining === 0) break;
        await page.click('.diag-card [data-action="mute-diag"]');
        await delay(140);
      }
      const noDiag = await page.evaluate(() => ({
        empty: Boolean(document.querySelector('[data-empty="no-diagnostics"]')),
        text: document.querySelector('[data-empty="no-diagnostics"]')?.textContent || ''
      }));
      assert(noDiag.empty && noDiag.text.includes('无待处理诊断'), '全部静音后应展示「无待处理诊断」空态');
      assert(noDiag.text.includes('一键恢复已静音诊断'), '无待处理诊断空态应提供一键恢复');
      await page.click('[data-empty="no-diagnostics"] [data-action="unmute-all"]');
      await delay(180);
      assert(await page.evaluate(() => document.querySelectorAll('.diag-card').length > 0), '恢复后诊断应回来');

      // 筛选结果为空
      await page.focus('#runSearchInput');
      await page.insertText('zzz-no-such-run');
      await delay(160);
      const filterEmpty = await page.evaluate(() => ({
        empty: Boolean(document.querySelector('[data-empty="filter"]')),
        text: document.querySelector('#runsList')?.textContent || ''
      }));
      assert(filterEmpty.empty && filterEmpty.text.includes('筛选结果为空'), '无匹配筛选结果应展示空态');
      assert(filterEmpty.text.includes('清空筛选条件'), '筛选空态应提供清空筛选按钮');
      await page.click('[data-empty="filter"] [data-action="clear-run-filters"]');
      await delay(180);
      assert((await page.evaluate(() => document.querySelectorAll('#runsList .run-row').length)) === 4, '清空筛选后应恢复列表');
    });

    await step('[AC-007.2/008.2] 直达现场高亮证据 Span、键盘导航 ↑/↓/Enter 与 focus-visible', async () => {
      await page.click('.diag-card [data-action="open-evidence"]');
      await delay(300);
      assert(await page.evaluate(() => Boolean(document.querySelector('[data-page="traces"]'))), '应跳转到轨迹调试器');
      const jump = await page.evaluate(() => {
        const selected = document.querySelector('.trace-row.is-selected');
        return {
          selected: Boolean(selected),
          highlighted: Boolean(document.querySelector('.trace-row.is-highlight')),
          hasEvidence: Boolean(document.querySelector('.trace-row.is-evidence')),
          focused: document.activeElement === selected,
          activeInfo: `${document.activeElement ? document.activeElement.tagName : 'none'}#${document.activeElement ? document.activeElement.id : ''}.${document.activeElement ? document.activeElement.className : ''}`,
          insp: document.getElementById('inspectorPanel')?.textContent || ''
        };
      });
      assert(jump.selected && jump.highlighted && jump.hasEvidence, '直达现场应选中并高亮证据 Span');
      assert(jump.focused, `直达现场后焦点应落在选中 Span 行（当前焦点: ${jump.activeInfo}）`);
      assert(jump.insp.length > 0, '详情抽屉应展示步骤摘要');
      if (screenshotDir) await page.screenshot(path.join(screenshotDir, 'traces-light-1440.png'));

      const beforeSpan = await page.evaluate(() => document.querySelector('.trace-row.is-selected').dataset.spanId);
      await page.pressKey('ArrowDown');
      await delay(150);
      const afterDown = await page.evaluate(() => ({
        span: document.querySelector('.trace-row.is-selected').dataset.spanId,
        focused: document.activeElement.classList.contains('trace-row') && document.activeElement.classList.contains('is-selected'),
        focusVisible: document.activeElement.matches(':focus-visible'),
        outline: getComputedStyle(document.activeElement).outlineStyle
      }));
      assert(afterDown.span !== beforeSpan, 'ArrowDown 应切换选中 Span');
      assert(afterDown.focused, 'ArrowDown 后焦点应随选中行移动');
      assert(afterDown.focusVisible || afterDown.outline === 'solid', '键盘焦点应清晰可见 (:focus-visible)');
      await page.pressKey('ArrowUp');
      await delay(150);
      assert((await page.evaluate(() => document.querySelector('.trace-row.is-selected').dataset.spanId)) === beforeSpan, 'ArrowUp 应回到原 Span');
      await page.pressKey('Enter');
      await delay(120);
      assert((await page.evaluate(() => document.activeElement.id)) === 'inspectorPanel', 'Enter 应聚焦详情抽屉');
    });

    await step('[AC-008.1/008.3] 并行泳道、断链缺口可选中、unparsed_meta 降级与三视图抽屉', async () => {
      await page.evaluate(() => {
        const sel = document.getElementById('traceRunSelect');
        sel.value = 'run_cc_points_02';
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await delay(220);
      const parallel = await page.evaluate(() => ({
        rows: document.querySelectorAll('.trace-row').length,
        parallelRows: document.querySelectorAll('.trace-row.is-parallel').length,
        rails: document.querySelectorAll('.lane-rail').length,
        text: document.getElementById('traceList').textContent
      }));
      assert(parallel.parallelRows >= 2 && parallel.rails >= 2, '并行子任务应渲染泳道连线与标记');
      assert(parallel.text.includes('并行泳道 1/2') && parallel.text.includes('并行泳道 2/2'), '泳道标签缺失');
      if (screenshotDir) await page.screenshot(path.join(screenshotDir, 'traces-parallel-1440.png'));

      await page.evaluate(() => {
        const sel = document.getElementById('traceRunSelect');
        sel.value = 'run_cc_broken_05';
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await delay(220);
      const gapRow = await page.evaluate(() => {
        const row = document.querySelector('.trace-row.is-gap');
        return row ? { spanId: row.dataset.spanId, text: row.textContent } : null;
      });
      assert(gapRow && gapRow.text.includes('断链缺口'), '断链缺口节点应显式呈现');
      await page.click('.trace-row.is-gap');
      await delay(180);
      const gapInsp = await page.evaluate(() => document.getElementById('inspectorPanel').textContent);
      assert(gapInsp.includes('不伪造父节点'), '选中断链缺口节点应展示原因且不伪造父节点');
      assert(gapInsp.includes('sp_missing_parent_99'), '应展示缺失的 parent_span_id');
      if (screenshotDir) await page.screenshot(path.join(screenshotDir, 'traces-broken-1440.png'));

      await page.evaluate(() => {
        const sel = document.getElementById('traceRunSelect');
        sel.value = 'run_cc_lock_01';
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await delay(220);
      await page.click('.trace-row[data-span-id="sp_cc_07"]');
      await delay(180);
      const unparsed = await page.evaluate(() => ({
        insp: document.getElementById('inspectorPanel').textContent,
        html: document.getElementById('inspectorPanel').innerHTML
      }));
      assert(unparsed.insp.includes('未解析未知字段（原值已丢弃）'), 'unparsed_meta 应显示降级元信息卡片');
      assert(unparsed.insp.includes('host_ext.experimental_blob_v9'), '应展示字段路径');
      assert(!unparsed.html.includes('SYNTHETIC') && !unparsed.insp.includes('raw_unparsed'), '不得展示未知字段原值');

      await page.click('[data-action="set-insp-tab"][data-tab="compare"]');
      await delay(160);
      const compare = await page.evaluate(() => document.getElementById('inspectorPanel').textContent);
      assert(compare.includes('样本数') && compare.includes('n = 24') && compare.includes('波动区间'), '基线对比应包含样本数 n 与波动区间');
      assert(compare.includes('+92%') && !compare.includes('-94%'), '基线对比端到端耗时变化率应为 +92%');
      await page.click('#currencyBtn');
      await delay(120);
      const compareUsd = await page.evaluate(() => document.getElementById('inspectorPanel').textContent);
      assert(compareUsd.includes('$0.04') && compareUsd.includes('$0.13') && !compareUsd.includes('¥0.31'), '切 USD 后基线对比单次估算费用应同步切换美元');
      await page.click('#currencyBtn');
      await delay(120);
      const traceHeadLayout = await page.evaluate(() => {
        const sel = document.getElementById('traceRunSelect');
        const btn = document.querySelector('[data-action="to-eval-run"]');
        const sr = sel.getBoundingClientRect();
        const br = btn.getBoundingClientRect();
        return {
          hasWrap: Boolean(sel.closest('.select-wrap')),
          selWidth: Math.round(sr.width),
          centerDiff: Math.abs((sr.top + sr.height / 2) - (br.top + br.height / 2))
        };
      });
      assert(traceHeadLayout.hasWrap, '#traceRunSelect 应带 .select-wrap 下拉箭头');
      assert(traceHeadLayout.selWidth <= 282, `桌面端 #traceRunSelect 宽度应受控 (<=280px)，实际 ${traceHeadLayout.selWidth}px`);
      assert(traceHeadLayout.centerDiff <= 6, `桌面端 #traceRunSelect 与「转为回归测试」应单行对齐，中心差 ${traceHeadLayout.centerDiff}px`);
      await page.click('[data-action="set-insp-tab"][data-tab="protocol"]');
      await delay(160);
      const protocol = await page.evaluate(() => document.getElementById('inspectorPanel').textContent);
      assert(protocol.includes('"schema_version": "1.0"') && protocol.includes('"trace_id"'), '协议元数据应展示 OTLP 结构化 JSON');
      await page.click('[data-action="set-insp-tab"][data-tab="summary"]');
      await delay(120);
    });

    await step('[AC-008.4] 回归验证：基线/候选、采样点阵、断言直达、安全边界确认窗与 simulated 流转', async () => {
      await navTo(page, 'evals');
      await page.waitFor(() => document.querySelector('.eval-card'));
      await delay(180);
      const evalsView = await page.evaluate(() => ({
        text: document.body.innerText,
        baseline: document.querySelectorAll('.eval-prefix.is-baseline').length,
        candidate: document.querySelectorAll('.eval-prefix.is-candidate').length,
        dots: document.querySelectorAll('.sample-dot').length,
        noLink: document.querySelectorAll('.assert-nolink').length,
        links: document.querySelectorAll('.assert-link').length,
        simBefore: Boolean(document.querySelector('[data-sim-state]'))
      }));
      assert(evalsView.baseline >= 3 && evalsView.candidate >= 3, '基线/候选应并排成对展示');
      assert(evalsView.text.includes('基线 Baseline') && evalsView.text.includes('候选 Candidate'), '应明确标注基线/候选前缀');
      assert(evalsView.dots >= 12, '应渲染重复采样圆点点阵');
      assert(evalsView.text.includes('mean') && evalsView.text.includes('σ'), '应展示 mean / σ 统计');
      assert(evalsView.noLink >= 1 && evalsView.links >= 1, '断言应同时包含可直达源 Span 与无关联 Span 提示');
      assert(!evalsView.simBefore, '未运行时不应出现 simulated 结果');
      if (screenshotDir) await page.screenshot(path.join(screenshotDir, 'evals-light-1440.png'));

      await page.click('.eval-card [data-action="run-eval"]');
      await page.waitFor(() => !document.getElementById('modalBackdrop').classList.contains('hidden'));
      await delay(150);
      const modal = await page.evaluate(() => ({
        text: document.getElementById('modalBody').textContent,
        disabled: document.querySelector('#modalBody .btn-primary').disabled
      }));
      assert(modal.text.includes('零 DB 凭证') || modal.text.includes('不持有服务端 PostgreSQL 凭证'), '确认窗应说明零 DB 凭证边界');
      assert(modal.text.includes('纯断网'), '确认窗应说明网络策略（纯断网 / 独立 Egress Proxy）');
      assert(modal.text.includes('超时') && modal.text.includes('内存') && modal.text.includes('CPU'), '确认窗应说明 CPU/内存/超时配额');
      assert(modal.disabled, '未勾选确认前运行按钮应禁用');
      if (screenshotDir) await page.screenshot(path.join(screenshotDir, 'evals-modal-1440.png'));
      await page.click('#evalBoundaryConfirm');
      await delay(100);
      assert(!(await page.evaluate(() => document.querySelector('#modalBody .btn-primary').disabled)), '勾选确认后按钮应可点击');
      await page.click('#modalBody .btn-primary');
      await page.waitFor(() => Boolean(document.querySelector('[data-sim-state="running"], [data-sim-state="simulated"]')));
      await page.waitFor(() => Boolean(document.querySelector('[data-sim-state="simulated"]')), { timeout: 3000 });
      await delay(120);
      const sim = await page.evaluate(() => {
        const banner = document.querySelector('[data-sim-state="simulated"]');
        return { text: banner ? banner.textContent : '', html: document.body.innerText };
      });
      assert(sim.text.includes('SIMULATED') && sim.text.includes('模拟演示态'), '静态演示模式必须明确显示 simulated 模拟演示态');
      assert(sim.text.includes('不代表真实'), 'simulated 结果不得伪造为生产通过');
      if (screenshotDir) await page.screenshot(path.join(screenshotDir, 'evals-simulated-1440.png'));

      // 断言直达源 Span
      await page.click('.assert-link');
      await delay(280);
      const jumped = await page.evaluate(() => ({
        page: document.querySelector('[data-page]')?.dataset.page || '',
        selected: document.querySelector('.trace-row.is-selected')?.dataset.spanId || '',
        highlighted: Boolean(document.querySelector('.trace-row.is-highlight'))
      }));
      assert(jumped.page === 'traces' && jumped.selected === 'sp_cc_07' && jumped.highlighted, '断言证据应可直达源 Span 并高亮');
    });

    await step('[AC-007.2/008.4] 诊断「转为回归」生成 simulated 草稿用例', async () => {
      await navTo(page, 'overview');
      await page.waitFor(() => document.querySelector('.diag-card'));
      const beforeCases = await page.evaluate(async () => {
        const main = document.getElementById('mainView');
        return main.querySelectorAll('.diag-card').length;
      });
      assert(beforeCases >= 1, '总览应有诊断卡');
      await page.click('.diag-card [data-action="to-eval"]');
      await page.waitFor(() => !document.getElementById('modalBackdrop').classList.contains('hidden'));
      await delay(150);
      const draftModal = await page.evaluate(() => document.getElementById('modalBody').textContent);
      assert(draftModal.includes('simulated') && draftModal.includes('建议断言'), '转为回归弹窗应说明 simulated 草稿与建议断言');
      await page.click('#draftConfirm');
      await delay(100);
      await page.click('#modalBody .btn-primary');
      await delay(300);
      const draftView = await page.evaluate(() => ({
        page: document.querySelector('[data-page]')?.dataset.page || '',
        badge: document.querySelector('.eval-card .badge-violet')?.textContent || '',
        simBanner: Boolean(document.querySelector('.eval-card [data-sim-state="simulated"]'))
      }));
      assert(draftView.page === 'evals', '确认后应进入回归验证中心');
      assert(draftView.badge.includes('simulated 草稿用例'), '新草稿用例应标注 simulated');
      assert(draftView.simBanner, '新草稿应展示 simulated 状态而非伪造通过');
    });

    await step('[AC-008.5] 接入向导 6 宿主、cmd-block 不截断 http://、实时 Dry-Run 与采集器 Demo 状态', async () => {
      await navTo(page, 'connect');
      await page.waitFor(() => document.querySelector('#sdkPanel'));
      await delay(180);
      const sdk = await page.evaluate(() => ({
        tabs: document.querySelectorAll('#sdkPanel .tab').length,
        labels: Array.from(document.querySelectorAll('#sdkPanel .tab')).map((el) => el.textContent),
        code: document.getElementById('sdkCodeBlock')?.textContent || '',
        style: (() => {
          const pre = document.getElementById('sdkCodeBlock');
          if (!pre) return null;
          const cs = getComputedStyle(pre);
          return { overflowX: cs.overflowX, textOverflow: cs.textOverflow, whiteSpace: cs.whiteSpace };
        })()
      }));
      assert(sdk.tabs === 6, `应有 6 个宿主/SDK 标签，实际 ${sdk.tabs}`);
      for (const label of ['Claude Code', 'Codex', 'Orca', 'Python OTLP/HTTP', 'Go OTLP/HTTP', 'TypeScript OTLP/HTTP']) {
        assert(sdk.labels.some((item) => item.includes(label)), `缺少 SDK 标签: ${label}`);
      }
      assert(sdk.code.includes('http://'), '接入配置应保留完整 http:// 前缀');
      assert(sdk.style.overflowX !== 'hidden' && sdk.style.textOverflow !== 'ellipsis', '.cmd-block 不得截断 http://');
      assert(sdk.style.whiteSpace === 'pre', '.cmd-block 应保持 pre 换行');
      await page.click('#sdkPanel [data-action="set-sdk"][data-sdk="go"]');
      await delay(150);
      const goCode = await page.evaluate(() => document.getElementById('sdkCodeBlock').textContent);
      assert(goCode.includes('http://127.0.0.1:4318/v1/traces'), 'Go 向导应显式指向 :4318');
      assert(goCode.includes(':4317'), 'Go 向导应说明非 :4317 gRPC 限制');
      await page.click('#sdkPanel [data-action="set-sdk"][data-sdk="python"]');
      await delay(120);
      const pyCode = await page.evaluate(() => document.getElementById('sdkCodeBlock').textContent);
      assert(pyCode.includes(':4318') && pyCode.includes(':4317'), 'Python 向导应说明 :4318 与 :4317 限制');
      await page.click('#sdkPanel [data-action="copy-sdk"]');
      await delay(200);
      assert(!(await page.evaluate(() => document.getElementById('toast').classList.contains('hidden'))), '点击复制应给出反馈提示');
      if (screenshotDir) await page.screenshot(path.join(screenshotDir, 'connect-light-1440.png'));

      const dryBefore = await page.evaluate(() => ({
        out: document.getElementById('dryRunOutput').textContent,
        html: document.getElementById('dryRunOutput').innerHTML
      }));
      for (const raw of ['SYNTHETIC_PROMPT_BODY', 'SYNTHETIC_UNKNOWN_RAW_VALUE_DO_NOT_FORWARD', '/synthetic/workspace/payment_lock.ts']) {
        assert(!dryBefore.out.includes(raw) && !dryBefore.html.includes(raw), `Dry-Run 输出泄漏原值: ${raw}`);
      }
      assert(dryBefore.out.includes('unparsedMeta') && dryBefore.out.includes('UNKNOWN_FIELD_DROPPED'), 'Dry-Run 应输出 unparsed_meta 元信息');
      const liveJson = '{"tool_name":"read_file","duration_ms":12,"prompt":"TOP_SECRET_PROMPT_999","api_secret":"TOP_SECRET_TOKEN_999","host_ext":{"blob":"TOP_SECRET_BLOB_999"}}';
      await page.focus('#dryRunInput');
      await page.evaluate(() => document.getElementById('dryRunInput').select());
      await page.insertText(liveJson);
      await delay(220);
      const dryAfter = await page.evaluate(() => ({
        out: document.getElementById('dryRunOutput').textContent,
        html: document.getElementById('dryRunOutput').innerHTML,
        raw: document.getElementById('dryRunInput').value
      }));
      assert(dryAfter.raw.includes('TOP_SECRET_PROMPT_999'), '左侧原始事件应保留用户编辑内容');
      assert(!dryAfter.out.includes('TOP_SECRET_') && !dryAfter.html.includes('TOP_SECRET_'), 'Dry-Run 实时输出不得出现敏感原值');
      assert(dryAfter.out.includes('read_file'), 'Dry-Run 应保留白名单字段 tool_name');
      assert(dryAfter.out.includes('"prompt"') && dryAfter.out.includes('host_ext.blob'), '未知字段应仅以 key_path 元信息出现');

      await page.focus('#dryRunInput');
      await page.evaluate(() => document.getElementById('dryRunInput').select());
      await page.insertText('{ not valid json');
      await delay(180);
      assert(await page.evaluate(() => Boolean(document.querySelector('#dryRunOutput .dry-error'))), '非法 JSON 应显示可读错误');
      await page.click('[data-action="reset-dry-run"]');
      await delay(180);
      assert((await page.evaluate(() => document.getElementById('dryRunInput').value)).includes('edit_file'), '重置应还原合成样例');

      const collector = await page.evaluate(() => ({
        text: document.querySelector('#collectorPanel').textContent,
        state: document.querySelector('.collector').dataset.collectorState
      }));
      assert(collector.text.includes('Demo 模拟状态'), '采集器面板应明确标注 Demo 模拟状态');
      assert(collector.state === 'buffering', '初始缓冲状态应为 buffering');
      await page.click('[data-action="toggle-collector"]');
      await delay(150);
      const paused = await page.evaluate(() => ({
        state: document.querySelector('.collector').dataset.collectorState,
        text: document.querySelector('#collectorPanel').textContent
      }));
      assert(paused.state === 'paused' && paused.text.includes('模拟恢复缓冲'), '应支持模拟暂停并展示恢复按钮');
      await page.click('[data-action="toggle-collector"]');
      await delay(150);
      assert((await page.evaluate(() => document.querySelector('.collector').dataset.collectorState)) === 'buffering', '应可模拟恢复缓冲');
    });

    await step('[AC-008.6] 治理区折叠、认证只读无降级开关、受控清理二次确认与审计日志', async () => {
      const closed = await page.evaluate(() => ({
        open: document.getElementById('governanceFold').open,
        hasOidcToggle: Array.from(document.querySelectorAll('button, [role="switch"], input[type="checkbox"]')).some((el) => /关闭\s*OIDC|切换\s*OIDC|降级认证|切换部署模式/.test(el.textContent || el.getAttribute('aria-label') || '')),
        dropButton: Array.from(document.querySelectorAll('button')).some((el) => /DROP\s+PARTITION/i.test(el.textContent || ''))
      }));
      assert(closed.open === false, '治理区默认应折叠');
      assert(!closed.hasOidcToggle, '不得存在关闭/降级 OIDC 或切换部署模式的控件');
      assert(!closed.dropButton, '不得存在直接 DROP 分区按钮');

      await page.evaluate(() => {
        const summary = document.querySelector('#governanceFold .gov-summary');
        summary.scrollIntoView({ block: 'start' });
      });
      await delay(100);
      await page.click('#governanceFold .gov-summary');
      await delay(260);
      const gov = await page.evaluate(() => {
        const el = document.getElementById('governanceFold');
        return {
          open: el.open,
          text: el.textContent,
          oidcButtons: Array.from(el.querySelectorAll('button, [role="switch"], input[type="checkbox"]')).filter((node) => /关闭|降级|切换.*(OIDC|认证|部署)/.test(node.textContent || node.getAttribute('aria-label') || '')).length
        };
      });
      assert(gov.open === true, '点击后治理区应展开');
      assert(gov.text.includes('DEPLOY_MODE=local') && gov.text.includes('DEPLOY_MODE=enterprise'), '应区分 local 与 enterprise 部署模式');
      assert(gov.text.includes('不提供关闭、降级或切换认证模式的入口'), '应说明认证模式只读锁定');
      assert(gov.oidcButtons === 0, '治理区不得出现关闭/降级认证的控件');
      assert(gov.text.includes('不承诺零锁表'), '应如实说明锁等待风险，不承诺零锁表');
      assert(gov.text.includes('仅 Org Admin 权限'), '人工清理应标注 Org Admin 权限');
      assert(gov.text.includes('默认全拒'), 'Egress Proxy 应展示默认全拒策略');
      assert(gov.text.includes('未定价'), '缺价模型应展示未定价');
      assert(gov.text.includes('llm-gateway.synthetic.example'), '应展示 Egress 白名单');
      if (screenshotDir) {
        await page.evaluate(() => document.getElementById('governanceFold').scrollIntoView({ block: 'start' }));
        await delay(120);
        await page.screenshot(path.join(screenshotDir, 'connect-governance-1440.png'));
      }

      await page.click('[data-action="open-cleanup-modal"]');
      await page.waitFor(() => !document.getElementById('modalBackdrop').classList.contains('hidden'));
      await delay(160);
      const cleanupModal = await page.evaluate(() => ({
        text: document.getElementById('modalBody').textContent,
        disabled: document.querySelector('#modalBody .btn-primary').disabled
      }));
      assert(cleanupModal.text.includes('影响预览') && cleanupModal.text.includes('spans_2026_11_15'), '清理弹窗应展示影响预览');
      assert(cleanupModal.text.includes('不承诺零锁表'), '清理弹窗应说明锁等待风险');
      assert(cleanupModal.disabled, '初始确认按钮应禁用');
      await page.click('#cleanupConfirmCheck');
      await delay(100);
      assert(await page.evaluate(() => document.querySelector('#modalBody .btn-primary').disabled), '仅勾选但未输入短语时仍应禁用');
      await page.focus('#cleanupPhraseInput');
      await page.insertText('WRONG');
      await delay(100);
      assert(await page.evaluate(() => document.querySelector('#modalBody .btn-primary').disabled), '短语错误时不得提交');
      await page.evaluate(() => document.getElementById('cleanupPhraseInput').select());
      await page.insertText('CLEANUP');
      await delay(120);
      assert(!(await page.evaluate(() => document.querySelector('#modalBody .btn-primary').disabled)), '勾选+正确短语后应可提交');
      await page.click('#modalBody .btn-primary');
      await delay(260);
      const audit = await page.evaluate(() => ({
        modalHidden: document.getElementById('modalBackdrop').classList.contains('hidden'),
        audit: document.getElementById('auditList')?.textContent || ''
      }));
      assert(audit.modalHidden, '提交后弹窗应关闭');
      assert(audit.audit.includes('RETENTION_CLEANUP_REQUEST') && audit.audit.includes('Org Admin'), '受控清理应自动写入审计日志');
    });

    await step('[AC-007.5] 三视口 × 双主题：0 横向溢出、对比度 ≥ 4.5、prefers-reduced-motion、移动端热区 ≥ 44px', async () => {
      // 验证跨页面切换时自动清除残留 toast（P2-3）
      await page.evaluate(() => {
        const t = document.getElementById('toast');
        t.textContent = '跨页残留测试提示';
        t.classList.remove('hidden');
      });
      await navTo(page, 'overview');
      assert(await page.evaluate(() => document.getElementById('toast').classList.contains('hidden')), '切换视图时应自动清除残留 #toast');
      assert((await page.evaluate(() => document.getElementById('runsCount')?.textContent?.trim())) === '4 / 4', '切回总览后最近运行计数应为 4 / 4');

      const viewports = [
        [1440, 900],
        [1024, 768],
        [768, 1024],
        [390, 844],
        [375, 812]
      ];
      for (const [width, height] of viewports) {
        await page.setViewport(width, height);
        await delay(260);
        for (const theme of ['light', 'dark']) {
          if (width !== 1440 || theme !== 'light') {
            const current = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
            if (current !== theme) {
              await page.click('#themeBtn');
              await delay(150);
            }
          }
          assert((await page.evaluate(() => document.documentElement.getAttribute('data-theme'))) === theme, `主题未切换到 ${theme}`);
          await delay(80);
          for (const view of ['overview', 'traces', 'evals', 'connect']) {
            await navTo(page, view);
            await page.waitFor(() => document.querySelector('[data-page]') !== null);
            await delay(120);
            await checkNoHorizontalOverflow(page, `${width}x${height} ${theme} ${view}`);
            await checkContrast(page, `${width}x${height} ${theme} ${view}`);
            const allSelectsWrapped = await page.evaluate(() =>
              Array.from(document.querySelectorAll('select.select')).every((sel) => Boolean(sel.closest('.select-wrap')))
            );
            assert(allSelectsWrapped, `${width} ${view} 存在未包裹 .select-wrap 的下拉框`);
            if (screenshotDir && (view === 'overview' || view === 'traces')) {
              await page.screenshot(path.join(screenshotDir, `${view}-${theme}-${width}.png`));
            }
            if (width === 1024 && view === 'overview') {
              const spacing1024 = await page.evaluate(() => {
                const badge = document.querySelector('.metric-main .badge');
                const spark = document.querySelector('.metric-main .spark');
                if (!badge || !spark) return { gap: 99 };
                const br = badge.getBoundingClientRect();
                const sr = spark.getBoundingClientRect();
                const verticalOverlap = !(br.bottom <= sr.top || br.top >= sr.bottom);
                return { gap: verticalOverlap ? Math.round(sr.left - br.right) : 99 };
              });
              assert(spacing1024.gap >= 12, `1024×768 主指标徽章与折线间距不足: ${spacing1024.gap}px`);
            }
            if (width === 768) {
              await checkTouchTargets(page, `768 ${theme} ${view}`);
            }
            if (width === 390 || width === 375) {
              await checkTouchTargets(page, `${width} ${theme} ${view}`);
              if (view === 'overview') {
                const mobileFirstFold = await page.evaluate(() => {
                  window.scrollTo(0, 0);
                  const topbar = document.querySelector('.topbar');
                  const topbarStyle = getComputedStyle(topbar);
                  const topbarRect = topbar.getBoundingClientRect();
                  const hostChips = Array.from(document.querySelectorAll('#hostStrip .host-chip')).map((c) => {
                    const r = c.getBoundingClientRect();
                    return { text: c.textContent.trim(), left: Math.round(r.left), right: Math.round(r.right), w: Math.round(r.width) };
                  });
                  const diagPanel = document.querySelector('.diag-panel');
                  const firstDiag = document.querySelector('.diag-card');
                  const dr = diagPanel ? diagPanel.getBoundingClientRect() : null;
                  const cr = firstDiag ? firstDiag.getBoundingClientRect() : null;
                  const modeBadge = document.querySelector('.badge-mode');
                  return {
                    sticky: topbarStyle.position === 'sticky',
                    topbarH: Math.round(topbarRect.height),
                    modeClipped: modeBadge ? modeBadge.scrollWidth > modeBadge.clientWidth + 1 : false,
                    hostChips,
                    innerW: window.innerWidth,
                    diagTop: dr ? Math.round(dr.top) : 999,
                    firstCardTop: cr ? Math.round(cr.top) : 999,
                    firstCardVisiblePx: cr ? Math.round(Math.min(window.innerHeight, cr.bottom) - Math.max(0, cr.top)) : 0
                  };
                });
                assert(mobileFirstFold.sticky && mobileFirstFold.topbarH <= 62, `390 移动端 sticky 顶栏应精简为单行 (<=62px)，实际 sticky=${mobileFirstFold.sticky}, h=${mobileFirstFold.topbarH}px`);
                assert(!mobileFirstFold.modeClipped, '390 移动端顶栏 DEPLOY_MODE 徽章不得半字裁切');
                assert(
                  mobileFirstFold.hostChips.length === 4 &&
                    mobileFirstFold.hostChips.every((c) => c.left >= 0 && c.right <= mobileFirstFold.innerW && c.w > 20),
                  `390 移动端宿主心跳不得截断 Python OTLP: ${JSON.stringify(mobileFirstFold.hostChips)}`
                );
                assert(
                  mobileFirstFold.diagTop < 540 && mobileFirstFold.firstCardVisiblePx >= 120,
                  `390×844 首屏应清晰展示诊断收件箱主体内容: diagTop=${mobileFirstFold.diagTop}, cardVisible=${mobileFirstFold.firstCardVisiblePx}px`
                );

                // 触发可见态 #clearFiltersBtn 并实测 390 热区 >= 44×44
                await page.click('[data-action="set-status"][data-status="warn"]');
                await delay(100);
                const clearRect = await page.evaluate(() => {
                  const btn = document.getElementById('clearFiltersBtn');
                  const r = btn.getBoundingClientRect();
                  return { hidden: btn.classList.contains('hidden'), w: Math.round(r.width), h: Math.round(r.height) };
                });
                assert(!clearRect.hidden && clearRect.w >= 44 && clearRect.h >= 44, `390 可见态 #clearFiltersBtn 热区需 >=44×44，实际 ${JSON.stringify(clearRect)}`);
                await checkTouchTargets(page, `390 ${theme} overview (active filter)`);
                await page.click('#clearFiltersBtn');
                await delay(100);
              }
              if (view === 'evals') {
                const prefixes = await page.evaluate(() => ({
                  base: Boolean(document.querySelector('.eval-prefix.is-baseline')),
                  cand: Boolean(document.querySelector('.eval-prefix.is-candidate')),
                  visible: Array.from(document.querySelectorAll('.eval-prefix')).every((el) => {
                    const r = el.getBoundingClientRect();
                    return r.width > 0 && r.height > 0 && getComputedStyle(el).display !== 'none';
                  })
                }));
                assert(prefixes.base && prefixes.cand && prefixes.visible, '移动端评测断言卡片应清晰展示基线/候选前缀');
              }
            }
          }
        }
      }
      await page.setViewport(1440, 900);
      await ensureLightTheme(page);
      await delay(150);

      // prefers-reduced-motion
      await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] }, page.sessionId);
      await delay(100);
      const reduced = await page.evaluate(() => {
        const dot = document.querySelector('.pulse-dot');
        const pseudo = dot ? getComputedStyle(dot, '::after') : null;
        return {
          animationDuration: pseudo ? pseudo.animationDuration : 'missing',
          transitionDuration: getComputedStyle(document.documentElement).transitionDuration
        };
      });
      await page.send('Emulation.setEmulatedMedia', { features: [] }, page.sessionId);
      assert(reduced.animationDuration !== 'missing', '应存在宿主心跳指示元素');
      assert(/^(0s|0\.001ms|0\.000001s|1e-06s)$/.test(reduced.animationDuration) || parseFloat(reduced.animationDuration) < 0.01, `reduced-motion 应关闭动画，实际 ${reduced.animationDuration}`);
    });

    await step('[AC-007.2/008.2] 首要诊断唯一突出、第 1/2/3 次证据同步、切换运行清除旧定位', async () => {
      await page.setViewport(1440, 900);
      await page.goto(baseUrl);
      await page.evaluate(() => localStorage.clear());
      await page.reload();
      await delay(220);
      await ensureLightTheme(page);
      await delay(100);
      const ov = await page.evaluate(() => ({
        primary: document.querySelectorAll('.diag-card.is-primary').length,
        compact: document.querySelectorAll('.diag-card.is-compact').length,
        total: document.querySelectorAll('.diag-card').length,
        title: document.querySelector('.diag-card.is-primary .diag-title')?.textContent.trim() || '',
        runCtx: document.querySelector('.diag-card.is-primary .diag-run-context')?.textContent.replace(/\s+/g, ' ').trim() || '',
        cta: document.querySelector('.diag-card.is-primary .diag-jump-btn')?.textContent.trim() || '',
        factBadges: document.querySelectorAll('.diag-card .badge-fact').length,
        order: Array.from(document.querySelectorAll('.diag-card')).map((c) => c.dataset.rule)
      }));
      assertEq(ov.primary, 1, '总览应仅有一张首要诊断卡');
      assertEq(ov.total, 3, '默认项目今天应展示 3 条待处理诊断');
      assertEq(ov.compact, 2, '其余诊断应折叠为紧凑行');
      assert(ov.title.includes('edit_file 连续失败 3 次'), '首要诊断应为严重度最高的重复失败循环');
      assert(ov.runCtx.includes('修复支付回调幂等校验并发锁'), '首要卡应突出所属运行');
      assert(ov.cta.includes('直达现场'), '首要卡主操作应为直达现场');
      assertEq(ov.factBadges, 1, '重复的观测事实徽章只应在首要卡出现一次');
      assertDeep(ov.order, ['REPEAT_FAILURE_LOOP', 'LARGE_PAYLOAD', 'SLOW_BOTTLENECK'], '诊断排序应沿用严重度/影响/时间');

      await page.click('.diag-card.is-primary .diag-jump-btn');
      await delay(260);
      const step1 = await page.evaluate(() => ({
        selected: document.querySelector('.trace-row.is-selected')?.dataset.spanId || '',
        highlight: document.querySelector('.trace-row.is-highlight')?.dataset.spanId || '',
        located: (document.body.innerText.match(/已定位/g) || []).length,
        currentBtns: Array.from(document.querySelectorAll('.evidence-btn.is-current')).map((b) => b.textContent.trim()),
        btnCount: document.querySelectorAll('.evidence-btn').length,
        tags: Array.from(document.querySelectorAll('.trace-row.is-evidence')).map((r) => r.textContent),
        insp: document.getElementById('inspectorPanel')?.textContent || ''
      }));
      assert(step1.selected === 'sp_cc_05' && step1.highlight === 'sp_cc_05', '单击直达应默认选中首条关联证据');
      assertEq(step1.btnCount, 3, '连续失败三次应提供三个可直接点选的证据按钮');
      assertDeep(step1.currentBtns, ['第 1 次']);
      assertEq(step1.located, 1, '只有当前项标为已定位');
      assert(step1.tags.some((t) => t.includes('第 1 次，共 3 次')) && step1.tags.some((t) => t.includes('第 2 次，共 3 次')) && step1.tags.some((t) => t.includes('第 3 次，共 3 次')), '三次失败步骤均应显示第 N 次，共 3 次');
      assert(step1.insp.includes('第 1 次，共 3 次') && step1.insp.includes('TS2345'), '详情抽屉应同步当前证据序号与错误摘要');

      await page.click('.evidence-btn[data-span-id="sp_cc_06"]');
      await delay(220);
      const step2 = await page.evaluate(() => ({
        selected: document.querySelector('.trace-row.is-selected')?.dataset.spanId || '',
        highlight: document.querySelector('.trace-row.is-highlight')?.dataset.spanId || '',
        locatedRows: Array.from(document.querySelectorAll('.trace-row')).filter((r) => r.textContent.includes('已定位')).map((r) => r.dataset.spanId),
        currentBtns: Array.from(document.querySelectorAll('.evidence-btn.is-current')).map((b) => b.textContent.trim()),
        locatedTextCount: (document.body.innerText.match(/已定位/g) || []).length,
        insp: document.getElementById('inspectorPanel')?.textContent || ''
      }));
      assert(step2.selected === 'sp_cc_06' && step2.highlight === 'sp_cc_06', '点击第 2 次应切换选中与高亮');
      assertDeep(step2.locatedRows, ['sp_cc_06'], '切换后只有当前项标为已定位，旧行不得残留');
      assertEq(step2.locatedTextCount, 1, '页面仅出现一处已定位');
      assertDeep(step2.currentBtns, ['第 2 次']);
      assert(step2.insp.includes('第 2 次，共 3 次') && step2.insp.includes('未检查上游接口类型直接重试修改'), '时间轴切换后详情应同步第 2 次摘要');

      await page.click('.evidence-btn[data-span-id="sp_cc_07"]');
      await delay(200);
      assert(await page.evaluate(() => document.querySelector('.trace-row.is-selected')?.dataset.spanId === 'sp_cc_07' && document.querySelector('.trace-row.is-highlight')?.dataset.spanId === 'sp_cc_07' && (document.body.innerText.match(/已定位/g) || []).length === 1), '第 3 次证据同样应可直接点选且唯一已定位');

      await page.evaluate(() => {
        const sel = document.getElementById('traceRunSelect');
        sel.value = 'run_cc_points_02';
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await delay(240);
      const switchedRun = await page.evaluate(() => ({
        selected: document.querySelector('.trace-row.is-selected')?.dataset.spanId || '',
        highlight: document.querySelector('.trace-row.is-highlight')?.dataset.spanId || '',
        locatedText: (document.body.innerText.match(/已定位/g) || []).length,
        insp: document.getElementById('inspectorPanel')?.textContent || ''
      }));
      assert(switchedRun.selected === 'sp_pt_05', '切换运行后应默认选中新运行首条证据');
      assertEq(switchedRun.highlight, '', '切换运行应清除旧定位高亮');
      assertEq(switchedRun.locatedText, 0, '切换运行后旧已定位文案必须清除');
      assert(switchedRun.insp.includes('mcp:query_schema_explain'), '详情应同步新运行证据');

      await page.evaluate(() => {
        const sel = document.getElementById('traceRunSelect');
        sel.value = 'run_cc_lock_01';
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await delay(220);
      assert(await page.evaluate(() => !document.querySelector('.trace-row.is-highlight') && (document.body.innerText.match(/已定位/g) || []).length === 0 && document.querySelector('.trace-row.is-selected')?.dataset.spanId === 'sp_cc_05'), '切回运行后旧定位不复活，仅默认选中首条证据');
      await page.click('.trace-row[data-span-id="sp_cc_07"]');
      await delay(200);
      assert(await page.evaluate(() => document.querySelector('.trace-row.is-selected')?.dataset.spanId === 'sp_cc_07' && document.querySelector('.trace-row.is-highlight')?.dataset.spanId === 'sp_cc_07' && (document.body.innerText.match(/已定位/g) || []).length === 1), '手动点选步骤后只有当前行标为已定位');
      await page.click('[data-action="nav"][data-view="overview"]');
      await delay(200);
      assertEq(await page.evaluate(() => document.getElementById('runsCount')?.textContent?.trim()), '4 / 4', '从轨迹返回总览后最近运行计数应恢复 4 / 4');
      assertEq(await page.evaluate(() => document.querySelectorAll('.diag-card').length), 3, '返回总览后待处理诊断保持 3 条');
    });

    await step('[AC-008.2] 证据缺失、未知运行的安全退路与查看原轨迹', async () => {
      await page.setViewport(1440, 900);
      await page.evaluate(() => { const nav = document.querySelector('[data-action="nav"][data-view="overview"]'); if (nav) nav.click(); });
      await delay(180);
      await ensureLightTheme(page);

      await injectActionProbe(page, { run: 'run_missing_999', span: 'sp_cc_05' });
      const unknown = await page.evaluate(() => ({
        page: document.querySelector('[data-page]')?.dataset.page || '',
        toast: document.getElementById('toast')?.classList.contains('hidden') ? '' : document.getElementById('toast')?.textContent || ''
      }));
      assertEq(unknown.page, 'overview', '运行不存在时应停留总览');
      assert(unknown.toast.includes('未找到对应运行记录'), '运行不存在时应给出明确提示');

      await page.evaluate(() => { document.querySelector('[data-action="nav"][data-view="overview"]')?.click(); });
      await delay(180);
      await injectActionProbe(page, { run: 'run_cc_lock_01', span: 'sp_missing_xyz' });
      const missing = await page.evaluate(() => ({
        page: document.querySelector('[data-page]')?.dataset.page || '',
        alert: document.querySelector('[data-testid="missing-evidence-alert"]')?.textContent || '',
        selected: document.querySelectorAll('.trace-row.is-selected').length,
        highlighted: document.querySelectorAll('.trace-row.is-highlight').length,
        locatedText: (document.body.innerText.match(/已定位/g) || []).length,
        rows: document.querySelectorAll('.trace-row').length,
        insp: document.getElementById('inspectorPanel')?.textContent || '',
        rawBtn: Boolean(document.querySelector('[data-testid="missing-evidence-alert"] [data-action="view-raw-trace"]'))
      }));
      assertEq(missing.page, 'traces');
      assert(missing.alert.includes('sp_missing_xyz') && missing.alert.includes('不会自动选中或标记其他步骤'), '证据缺失应明确提示且不误标');
      assert(missing.rawBtn, '应提供查看原轨迹入口');
      assertEq(missing.selected + missing.highlighted + missing.locatedText, 0, '证据缺失时禁止选中/高亮/误标其他步骤');
      assertEq(missing.rows, 9, '原轨迹步骤仍应完整可见');
      assert(missing.insp.includes('证据步骤缺失'), '详情区应说明证据缺失');

      await page.click('[data-testid="missing-evidence-alert"] [data-action="view-raw-trace"]');
      await delay(200);
      const raw = await page.evaluate(() => ({
        notice: document.querySelector('[data-testid="raw-trace-notice"]')?.textContent || '',
        selected: document.querySelectorAll('.trace-row.is-selected').length,
        highlighted: document.querySelectorAll('.trace-row.is-highlight').length
      }));
      assert(raw.notice.includes('原轨迹视图'), '应进入原轨迹视图提示');
      assertEq(raw.selected + raw.highlighted, 0, '原轨迹视图不得自动选中或高亮步骤');
      await page.click('.trace-row[data-span-id="sp_cc_05"]');
      await delay(200);
      assert(await page.evaluate(() => document.querySelector('.trace-row.is-selected')?.dataset.spanId === 'sp_cc_05' && document.querySelector('.trace-row.is-highlight')?.dataset.spanId === 'sp_cc_05'), '原轨迹中仍可手动点选步骤恢复定位');

      await page.evaluate(() => { document.querySelector('[data-action="nav"][data-view="overview"]')?.click(); });
      await delay(180);
      await injectActionProbe(page, { run: 'run_cc_lock_01', span: '' });
      const emptySpan = await page.evaluate(() => ({
        alert: document.querySelector('[data-testid="missing-evidence-alert"]')?.textContent || '',
        selected: document.querySelectorAll('.trace-row.is-selected').length
      }));
      assert(emptySpan.alert.includes('（未提供）'), '空证据步骤也应明确提示');
      assertEq(emptySpan.selected, 0, '空证据步骤不得回退选中其他步骤');
    });

    await step('[AC-5] 五视口证据键盘焦点和两页控件尺寸（含折下和空态）', async () => {
      for (const [width, height] of [[375, 812], [390, 844], [768, 1024], [1024, 768], [1440, 900]]) {
        await page.setViewport(width, height);
        await page.evaluate(() => localStorage.clear());
        await page.goto(baseUrl);
        await delay(220);
        await page.click('[data-action="set-status"][data-status="warn"]');
        await assertTouchSpacing(page, ['.top-actions', '.diag-actions', '.run-filters', '.runs-list'], width + ' 总览');
        await page.click('#clearFiltersBtn');
        await page.click('.diag-card.is-primary .diag-jump-btn');
        await delay(180);
        await assertTouchSpacing(page, ['.trace-head-actions', '.evidence-nav', '.trace-list', '.insp-tabs'], width + ' 轨迹');
        await page.evaluate(() => document.querySelector('.evidence-btn[data-span-id="sp_cc_06"]').focus());
        await page.pressKey('Enter');
        assert(await page.evaluate(() => document.activeElement.matches('.evidence-btn.is-current[data-span-id="sp_cc_06"]')),
          width + ' Enter 后焦点应保留在已选中的第 2 次');
        await page.pressKey('Tab');
        assert(await page.evaluate(() => document.activeElement.matches('.evidence-btn[data-span-id="sp_cc_07"]')),
          width + ' Tab 应到第 3 次');
        await page.click('#demoEmptyBtn');
        await delay(180);
        assertEq(await page.evaluate(() => document.querySelectorAll('.sdk-quick .sdk-chip').length), 6, '空态 SDK 入口');
        await assertTouchSpacing(page, ['.sdk-quick', '.empty-actions'], width + ' 演示空态');
      }
    });

    await step('[AC-007.5/008.2] 375×812、390×844 首屏主操作与跳转摘要、768×1024 摘要常驻、触控 44px/8px', async () => {
      for (const [width, height] of [[390, 844], [375, 812]]) {
        await page.setViewport(width, height);
        await page.goto(baseUrl);
        await page.evaluate(() => localStorage.clear());
        await page.reload();
        await delay(220);
        await ensureLightTheme(page);
        await delay(100);
        const cta = await page.evaluate(() => {
          window.scrollTo(0, 0);
          const el = document.querySelector('.diag-card.is-primary .diag-jump-btn');
          const r = el.getBoundingClientRect();
          return { text: el.textContent.trim(), top: Math.round(r.top), bottom: Math.round(r.bottom), vh: window.innerHeight };
        });
        assert(cta.text.includes('直达现场'), `移动端首要主操作应为直达现场`);
        assert(cta.top >= 0 && cta.bottom <= cta.vh, `${width}×${height} 首屏应完整显示主操作：${JSON.stringify(cta)}`);
        await assertTouchSpacing(page, ['.top-actions', '.overview-head .head-actions', '.diag-card.is-primary .diag-actions', '.diag-card.is-compact .diag-actions'], `${width} 总览触控`);

        await page.click('.diag-card.is-primary .diag-jump-btn');
        await delay(260);
        const first = await page.evaluate(() => {
          const card = document.querySelector('[data-testid="mobile-focus-card"]');
          const sel = document.querySelector('.trace-row.is-selected');
          const cr = card.getBoundingClientRect();
          const sr = sel.getBoundingClientRect();
          return {
            scrollY: window.scrollY,
            focusDisplay: getComputedStyle(card).display,
            focusTop: Math.round(cr.top), focusBottom: Math.round(cr.bottom),
            focusText: card.textContent.replace(/\s+/g, ' ').trim(),
            selId: sel.dataset.spanId,
            selTop: Math.round(sr.top), selBottom: Math.round(sr.bottom),
            vh: window.innerHeight
          };
        });
        assertEq(first.scrollY, 0, '跳转后应回到页面顶部，无需手动滚动');
        assertEq(first.focusDisplay, 'flex', '移动端应展示当前选中摘要卡');
        assert(first.focusTop >= 0 && first.focusBottom <= first.vh, `${width} 摘要卡应完整位于首屏`);
        assert(first.focusText.includes('edit_file: payment_lock.ts (第 1 次)') && first.focusText.includes('TS2345') && first.focusText.includes('第 1 次，共 3 次'), `移动端摘要卡应清晰展示选中步骤与错误摘要: ${first.focusText}`);
        assert(first.selId === 'sp_cc_05' && first.selTop >= 0 && first.selBottom <= first.vh, `${width} 首屏应同时完整露出选中的失败步骤行: ${JSON.stringify(first)}`);
        await assertTouchSpacing(page, ['.trace-head-actions', '.evidence-nav'], `${width} 轨迹触控`);

        await page.click('.evidence-btn[data-span-id="sp_cc_06"]');
        await delay(220);
        const second = await page.evaluate(() => {
          const card = document.querySelector('[data-testid="mobile-focus-card"]');
          const cr = card.getBoundingClientRect();
          return {
            selected: document.querySelector('.trace-row.is-selected')?.dataset.spanId || '',
            highlight: document.querySelector('.trace-row.is-highlight')?.dataset.spanId || '',
            located: (document.body.innerText.match(/已定位/g) || []).length,
            focusTop: Math.round(cr.top), focusBottom: Math.round(cr.bottom), vh: window.innerHeight,
            focusText: card.textContent.replace(/\s+/g, ' ').trim()
          };
        });
        assert(second.selected === 'sp_cc_06' && second.highlight === 'sp_cc_06' && second.located === 1, '移动端切换证据后仅当前项已定位');
        assert(second.focusTop >= 0 && second.focusBottom <= second.vh && second.focusText.includes('第 2 次，共 3 次') && second.focusText.includes('TS2345'), '移动端切换证据后摘要仍清晰可见');
      }

      await page.setViewport(768, 1024);
      await page.goto(baseUrl);
      await page.evaluate(() => localStorage.clear());
      await page.reload();
      await delay(220);
      await ensureLightTheme(page);
      await delay(100);
      const ov768 = await page.evaluate(() => {
        window.scrollTo(0, 0);
        const el = document.querySelector('.diag-card.is-primary .diag-jump-btn');
        const r = el.getBoundingClientRect();
        return { top: Math.round(r.top), bottom: Math.round(r.bottom), vh: window.innerHeight, hScroll: document.documentElement.scrollWidth > window.innerWidth + 1 };
      });
      assert(ov768.top >= 0 && ov768.bottom <= ov768.vh, `768×1024 首屏应完整显示主操作: ${JSON.stringify(ov768)}`);
      assertEq(ov768.hScroll, false, '768×1024 总览不得横向滚动');
      await page.click('.diag-card.is-primary .diag-jump-btn');
      await delay(260);
      const t768 = await page.evaluate(() => {
        const insp = document.getElementById('inspectorPanel');
        const r = insp.getBoundingClientRect();
        return {
          selected: document.querySelector('.trace-row.is-selected')?.dataset.spanId || '',
          highlight: document.querySelector('.trace-row.is-highlight')?.dataset.spanId || '',
          rows: document.querySelectorAll('.trace-row').length,
          inspTop: Math.round(r.top), inspBottom: Math.round(r.bottom), inspVisible: Math.round(Math.max(0, Math.min(innerHeight, r.bottom) - Math.max(0, r.top))),
          inspText: insp.textContent.replace(/\s+/g, ' ').trim(),
          hScroll: document.documentElement.scrollWidth > window.innerWidth + 1
        };
      });
      assert(t768.selected === 'sp_cc_05' && t768.highlight === 'sp_cc_05', '768×1024 直达应选中首条证据');
      assertEq(t768.rows, 9, '768×1024 完整时间轴 9 步可查');
      assert(t768.inspTop >= 0 && t768.inspVisible >= 300, `768×1024 详情摘要应完整可见: ${JSON.stringify(t768)}`);
      assert(t768.inspText.includes('第 1 次，共 3 次') && t768.inspText.includes('TS2345'), '768×1024 详情摘要应展示证据序号与错误');
      assertEq(t768.hScroll, false, '768×1024 轨迹页不得横向滚动');

      await page.click('.evidence-btn[data-span-id="sp_cc_06"]');
      await delay(220);
      const sw768 = await page.evaluate(() => {
        const insp = document.getElementById('inspectorPanel');
        const r = insp.getBoundingClientRect();
        const sel = document.querySelector('.trace-row.is-selected');
        const sr = sel.getBoundingClientRect();
        return {
          selected: sel.dataset.spanId,
          highlight: document.querySelector('.trace-row.is-highlight')?.dataset.spanId || '',
          locatedRows: Array.from(document.querySelectorAll('.trace-row')).filter((x) => x.textContent.includes('已定位')).map((x) => x.dataset.spanId),
          rows: document.querySelectorAll('.trace-row').length,
          inspVisible: Math.round(Math.max(0, Math.min(innerHeight, r.bottom) - Math.max(0, r.top))),
          inspText: insp.textContent.replace(/\s+/g, ' ').trim(),
          selTop: Math.round(sr.top), selBottom: Math.round(sr.bottom), vh: window.innerHeight
        };
      });
      assert(sw768.selected === 'sp_cc_06' && sw768.highlight === 'sp_cc_06', '768×1024 切换证据后选中项保留');
      assertDeep(sw768.locatedRows, ['sp_cc_06'], '768×1024 切换证据后仅当前项已定位');
      assert(sw768.inspVisible >= 300 && sw768.inspText.includes('第 2 次，共 3 次') && sw768.inspText.includes('未检查上游接口类型直接重试修改'), '768×1024 切换证据后摘要仍可见且同步');
      assertEq(sw768.rows, 9, '768×1024 切换证据后完整时间轴仍可查');
      assert(sw768.selTop >= 0 && sw768.selBottom <= sw768.vh, '768×1024 选中的失败步骤应在视口内');
      await assertTouchSpacing(page, ['.trace-head-actions', '.evidence-nav'], '768 轨迹触控');
    });

    await step('[AC-010.2] 全流程 0 console error / 0 pageerror / 0 外链请求', async () => {
      assert(page.consoleErrors.length === 0, `console error: ${JSON.stringify(page.consoleErrors)}`);
      assert(page.pageErrors.length === 0, `pageerror: ${JSON.stringify(page.pageErrors)}`);
      assert(page.externalRequests.length === 0, `外链请求: ${JSON.stringify(page.externalRequests)}`);
      assert(page.requests.every((url) => url.startsWith(baseUrl) || url.startsWith('data:') || url.startsWith('about:')), `出现非本地请求: ${JSON.stringify(page.requests.filter((url) => !url.startsWith(baseUrl)))}`);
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
