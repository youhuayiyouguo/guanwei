/**
 * 轻量零依赖 Chrome DevTools Protocol 客户端（Node 22+ 全局 WebSocket）。
 * 供 E2E 测试驱动本机无头 Chrome：导航、真实鼠标点击、键盘事件、截图与运行时错误采集。
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser'
].filter(Boolean);

export function findChrome() {
  for (const candidate of CHROME_CANDIDATES) {
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new Error('未找到本机 Chrome/Chromium，请设置 CHROME_PATH');
}

export function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function launchChrome({ width = 1440, height = 900 } = {}) {
  if (typeof WebSocket !== 'function') {
    throw new Error('当前 Node 版本缺少全局 WebSocket（需要 Node 22+ 运行 E2E）');
  }
  const chromePath = findChrome();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gw-e2e-'));
  const args = [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-background-networking',
    '--disable-component-update',
    '--hide-scrollbars',
    `--window-size=${width},${height}`,
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    'about:blank'
  ];
  const child = spawn(chromePath, args, { stdio: ['ignore', 'ignore', 'pipe'] });
  const wsUrl = await new Promise((resolve, reject) => {
    let buffer = '';
    const timer = setTimeout(() => reject(new Error('等待 Chrome DevTools 端点超时')), 15000);
    child.stderr.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      const match = buffer.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Chrome 提前退出（code=${code}）`));
    });
  });

  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', () => resolve(), { once: true });
    ws.addEventListener('error', () => reject(new Error('无法连接 Chrome DevTools WebSocket')), { once: true });
  });

  let nextId = 1;
  const pending = new Map();
  const listeners = new Set();
  ws.addEventListener('message', (event) => {
    let message;
    try {
      message = JSON.parse(String(event.data));
    } catch {
      return;
    }
    if (message.id && pending.has(message.id)) {
      const entry = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) entry.reject(new Error(`${entry.method}: ${message.error.message || 'CDP error'}`));
      else entry.resolve(message.result || {});
      return;
    }
    for (const listener of listeners) listener(message);
  });

  function send(method, params = {}, sessionId) {
    const id = nextId;
    nextId += 1;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject, method });
      const payload = { id, method, params };
      if (sessionId) payload.sessionId = sessionId;
      ws.send(JSON.stringify(payload));
    });
  }

  async function newPage() {
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    const page = new CdpPage({ send, sessionId, listeners, targetId });
    await page.init(width, height);
    return page;
  }

  async function close() {
    try {
      await Promise.race([send('Browser.close'), delay(1500)]);
    } catch {
      // 浏览器关闭阶段的连接中断可忽略
    }
    try {
      ws.close();
    } catch {
      // 忽略关闭异常
    }
    if (!child.killed) child.kill('SIGKILL');
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch {
      // 临时目录清理失败不影响测试结果
    }
  }

  return { newPage, close, send };
}

class CdpPage {
  constructor({ send, sessionId, listeners, targetId }) {
    this.send = send;
    this.sessionId = sessionId;
    this.listeners = listeners;
    this.targetId = targetId;
    this.consoleErrors = [];
    this.pageErrors = [];
    this.requests = [];
    this.responses = [];
    this.externalRequests = [];
    this.origin = null;
    this.listener = (message) => this.onEvent(message);
    this.listeners.add(this.listener);
  }

  async init(width, height) {
    await this.send('Page.enable', {}, this.sessionId);
    await this.send('Runtime.enable', {}, this.sessionId);
    await this.send('Log.enable', {}, this.sessionId);
    await this.send('Network.enable', {}, this.sessionId);
    await this.setViewport(width, height);
  }

  onEvent(message) {
    if (message.sessionId !== this.sessionId) return;
    const { method, params } = message;
    if (method === 'Runtime.consoleAPICalled' && params.type === 'error') {
      const text = (params.args || []).map((arg) => arg.value ?? arg.description ?? '').join(' ');
      this.consoleErrors.push(text);
    } else if (method === 'Runtime.exceptionThrown') {
      const details = params.exceptionDetails || {};
      this.pageErrors.push(details.exception?.description || details.text || 'pageerror');
    } else if (method === 'Log.entryAdded' && params.entry && params.entry.level === 'error') {
      this.consoleErrors.push(params.entry.text || 'log error');
    } else if (method === 'Network.requestWillBeSent') {
      const url = params.request?.url || '';
      this.requests.push(url);
      if (/^https?:\/\//i.test(url) && this.origin && !url.startsWith(this.origin)) {
        this.externalRequests.push(url);
      }
    } else if (method === 'Network.responseReceived') {
      const response = params.response || {};
      this.responses.push({ url: response.url || '', status: response.status || 0, mimeType: response.mimeType || '' });
    }
  }

  resetErrors() {
    this.consoleErrors = [];
    this.pageErrors = [];
    this.responses = [];
    this.externalRequests = [];
  }

  async addInitScript(source) {
    await this.send('Page.addScriptToEvaluateOnNewDocument', { source }, this.sessionId);
  }

  async setViewport(width, height) {
    await this.send(
      'Emulation.setDeviceMetricsOverride',
      { width, height, deviceScaleFactor: 1, mobile: width <= 480 },
      this.sessionId
    );
  }

  async goto(url) {
    this.origin = new URL(url).origin;
    const loaded = new Promise((resolve) => {
      const handler = (message) => {
        if (message.sessionId === this.sessionId && message.method === 'Page.loadEventFired') {
          this.listeners.delete(handler);
          resolve();
        }
      };
      this.listeners.add(handler);
    });
    await this.send('Page.navigate', { url }, this.sessionId);
    await Promise.race([loaded, delay(10000)]);
    await this.waitFor(() => {
      const shell = document.querySelector('.app-shell');
      const rows = document.querySelectorAll('#tracesTableBody .trace-row');
      return Boolean(shell && rows.length > 0);
    });
  }

  async reload() {
    const loaded = new Promise((resolve) => {
      const handler = (message) => {
        if (message.sessionId === this.sessionId && message.method === 'Page.loadEventFired') {
          this.listeners.delete(handler);
          resolve();
        }
      };
      this.listeners.add(handler);
    });
    await this.send('Page.reload', {}, this.sessionId);
    await Promise.race([loaded, delay(10000)]);
    await this.waitFor(() => {
      const shell = document.querySelector('.app-shell');
      const rows = document.querySelectorAll('#tracesTableBody .trace-row');
      return Boolean(shell && rows.length > 0);
    });
  }

  async evaluate(fnOrExpression, { awaitPromise = true } = {}) {
    const expression =
      typeof fnOrExpression === 'function' ? `(${fnOrExpression.toString()})()` : String(fnOrExpression);
    const result = await this.send(
      'Runtime.evaluate',
      { expression, awaitPromise, returnByValue: true, userGesture: true },
      this.sessionId
    );
    if (result.exceptionDetails) {
      throw new Error(`页面脚本执行失败: ${result.exceptionDetails.exception?.description || result.exceptionDetails.text}`);
    }
    return result.result ? result.result.value : undefined;
  }

  async waitFor(predicate, { timeout = 5000, interval = 50 } = {}) {
    const expression = typeof predicate === 'function' ? `Boolean((${predicate.toString()})())` : `Boolean(${predicate})`;
    const start = Date.now();
    let lastError = null;
    while (Date.now() - start < timeout) {
      try {
        if (await this.evaluate(expression)) return true;
      } catch (error) {
        lastError = error;
      }
      await delay(interval);
    }
    throw new Error(`waitFor 超时：${lastError ? lastError.message : expression}`);
  }

  async rect(selector) {
    return this.evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      el.scrollIntoView({ block: 'center', inline: 'center' });
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, width: r.width, height: r.height, left: r.left, top: r.top };
    })()`);
  }

  async click(selector) {
    const rect = await this.rect(selector);
    if (!rect) throw new Error(`找不到可点击元素: ${selector}`);
    await this.send(
      'Input.dispatchMouseEvent',
      { type: 'mousePressed', x: rect.x, y: rect.y, button: 'left', clickCount: 1 },
      this.sessionId
    );
    await this.send(
      'Input.dispatchMouseEvent',
      { type: 'mouseReleased', x: rect.x, y: rect.y, button: 'left', clickCount: 1 },
      this.sessionId
    );
  }

  async clickByText(selector, text) {
    const clicked = await this.evaluate(`(() => {
      const nodes = Array.from(document.querySelectorAll(${JSON.stringify(selector)}));
      const el = nodes.find((node) => (node.textContent || '').includes(${JSON.stringify(text)}));
      if (!el) return false;
      el.scrollIntoView({ block: 'center', inline: 'center' });
      const r = el.getBoundingClientRect();
      el.dataset.__gwClickTarget = '1';
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    if (!clicked) throw new Error(`找不到包含文本的元素: ${selector} :: ${text}`);
    const rect = typeof clicked === 'object' ? clicked : await this.rect('[data-__gw-click-target="1"]');
    await this.send(
      'Input.dispatchMouseEvent',
      { type: 'mousePressed', x: rect.x, y: rect.y, button: 'left', clickCount: 1 },
      this.sessionId
    );
    await this.send(
      'Input.dispatchMouseEvent',
      { type: 'mouseReleased', x: rect.x, y: rect.y, button: 'left', clickCount: 1 },
      this.sessionId
    );
    await this.evaluate(`document.querySelectorAll('[data-__gw-click-target]').forEach((el) => el.removeAttribute('data-__gw-click-target'))`);
  }

  async focus(selector) {
    await this.evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) throw new Error('not found: ' + ${JSON.stringify(selector)});
      el.scrollIntoView({ block: 'center' });
      el.focus();
      if (typeof el.select === 'function' && el.tagName === 'INPUT') el.select();
    })()`);
  }

  async insertText(text) {
    await this.send('Input.insertText', { text }, this.sessionId);
  }

  async pressKey(key, { modifiers = 0 } = {}) {
    const map = {
      ArrowDown: { code: 'ArrowDown', keyCode: 40 },
      ArrowUp: { code: 'ArrowUp', keyCode: 38 },
      Enter: { code: 'Enter', keyCode: 13 },
      Escape: { code: 'Escape', keyCode: 27 },
      Tab: { code: 'Tab', keyCode: 9 },
      k: { code: 'KeyK', keyCode: 75 }
    };
    const info = map[key] || { code: key, keyCode: 0 };
    const base = { key, code: info.code, windowsVirtualKeyCode: info.keyCode, nativeVirtualKeyCode: info.keyCode, modifiers };
    await this.send('Input.dispatchKeyEvent', { ...(key === 'Enter' ? { type: 'keyDown', text: '\r' } : { type: 'rawKeyDown' }), ...base }, this.sessionId);
    if (key.length === 1 && !modifiers) {
      await this.send('Input.dispatchKeyEvent', { type: 'char', text: key, ...base }, this.sessionId);
    }
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base }, this.sessionId);
  }

  async screenshot(filePath, { fullPage = false } = {}) {
    const params = { format: 'png', fromSurface: true };
    if (fullPage) {
      const metrics = await this.send('Page.getLayoutMetrics', {}, this.sessionId);
      const size = metrics.cssContentSize || metrics.contentSize;
      params.clip = { x: 0, y: 0, width: size.width, height: size.height, scale: 1 };
      params.captureBeyondViewport = true;
    }
    const { data } = await this.send('Page.captureScreenshot', params, this.sessionId);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, Buffer.from(data, 'base64'));
  }

  async close() {
    this.listeners.delete(this.listener);
    try {
      await this.send('Target.closeTarget', { targetId: this.targetId });
    } catch {
      // 页面已关闭
    }
  }
}
