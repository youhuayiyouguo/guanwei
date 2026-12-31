import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PREVIEW_SCRIPT = path.resolve(__dirname, '../scripts/preview-server.mjs');

import {
  createPreviewServer,
  parsePort,
  resolveSafePath,
  DEFAULT_ROOT,
  DEFAULT_PORT,
  CSP_HEADER
} from '../scripts/preview-server.mjs';

function request({ port, reqPath = '/', method = 'GET' }) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, path: reqPath, method, headers: { connection: 'close' } },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8')
          });
        });
        res.on('error', () => {
          resolve({ status: res.statusCode || 0, headers: res.headers || {}, body: Buffer.concat(chunks).toString('utf8'), aborted: true });
        });
      }
    );
    req.on('error', (error) => {
      resolve({ status: 0, headers: {}, body: '', error: error.message });
    });
    req.end();
  });
}

function makeTempFixture() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'gw-preview-test-'));
  const root = path.join(base, 'src');
  const sibling = path.join(base, 'src-evil');
  fs.mkdirSync(path.join(root, 'sub'), { recursive: true });
  fs.mkdirSync(sibling, { recursive: true });
  fs.writeFileSync(path.join(root, 'index.html'), '<!doctype html><title>gw</title>');
  fs.writeFileSync(path.join(root, 'app.mjs'), 'export const ok = true;\n');
  fs.writeFileSync(path.join(root, 'style.css'), 'body{color:#111}\n');
  fs.writeFileSync(path.join(root, 'sub', 'note.txt'), 'nested note\n');
  fs.writeFileSync(path.join(sibling, 'secret.txt'), 'SIBLING_SECRET_CONTENT');
  fs.writeFileSync(path.join(base, 'package.json'), '{"secret":"OUTSIDE_ROOT_SECRET"}');
  return { base, root, sibling };
}

test('[AC-009.1] 预览服务仅监听 127.0.0.1，端口解析支持 --port/PORT 且拒绝非法端口', async () => {
  assert.equal(DEFAULT_PORT, 4318);
  assert.equal(parsePort(undefined), 4318);
  assert.equal(parsePort(''), 4318);
  assert.equal(parsePort('4321'), 4321);
  assert.throws(() => parsePort('0'), /非法端口/);
  assert.throws(() => parsePort('65536'), /非法端口/);
  assert.throws(() => parsePort('abc'), /非法端口/);
  assert.throws(() => parsePort('-1'), /非法端口/);
  assert.equal(resolveSafePath(DEFAULT_ROOT, '/').status, 200);

  for (const badArgs of [['--port'], ['--port='], ['--port', '--unknown']]) {
    const cliRun = spawnSync(process.execPath, [PREVIEW_SCRIPT, ...badArgs], { encoding: 'utf8', timeout: 5000 });
    assert.notEqual(cliRun.status, 0, `参数 ${badArgs.join(' ')} 应以非 0 退出`);
    assert.match(cliRun.stderr, /非法端口/, `参数 ${badArgs.join(' ')} 应明确提示非法端口，实际: ${cliRun.stderr}`);
  }

  const preview = createPreviewServer({ rootDir: DEFAULT_ROOT, port: 0 });
  const address = await preview.listen();
  try {
    assert.equal(address.address, '127.0.0.1');
    assert.ok(address.port > 0);
    const res = await request({ port: address.port, reqPath: '/' });
    assert.equal(res.status, 200);
    assert.ok(res.body.includes('观微'));
  } finally {
    await preview.close();
  }
});

test('[AC-009.2] 阻断路径穿越、sibling-prefix、非法编码、NUL、反斜杠与目录访问', async () => {
  const fixture = makeTempFixture();
  const preview = createPreviewServer({ rootDir: fixture.root, port: 0 });
  const address = await preview.listen();
  try {
    const port = address.port;
    const ok = await request({ port, reqPath: '/' });
    assert.equal(ok.status, 200);
    assert.ok(ok.body.includes('<title>gw</title>'));
    const nested = await request({ port, reqPath: '/sub/note.txt' });
    assert.equal(nested.status, 200);
    assert.equal(nested.body, 'nested note\n');

    const attacks = [
      '/../package.json',
      '/%2e%2e/package.json',
      '/%2e%2e%2fpackage.json',
      '/..%2f..%2fpackage.json',
      '/sub/../../package.json',
      '/../src-evil/secret.txt',
      '/%2e%2e/src-evil/secret.txt',
      '/..%2fsrc-evil%2fsecret.txt'
    ];
    for (const reqPath of attacks) {
      const res = await request({ port, reqPath });
      assert.ok([403, 404].includes(res.status), `${reqPath} 应被阻断，实际 ${res.status}`);
      assert.equal(res.body.includes('SIBLING_SECRET_CONTENT'), false);
      assert.equal(res.body.includes('OUTSIDE_ROOT_SECRET'), false);
      assert.equal(res.body.includes(fixture.base), false, '错误响应不得泄漏本机绝对路径');
    }

    const badBackslash = await request({ port, reqPath: '/sub%5cnote.txt' });
    assert.equal(badBackslash.status, 400);
    const rawBackslash = await request({ port, reqPath: '/sub\\note.txt' });
    assert.ok([400, 403, 404].includes(rawBackslash.status));

    const nul = await request({ port, reqPath: '/index.html%00.png' });
    assert.equal(nul.status, 400);
    const badEncoding = await request({ port, reqPath: '/%E0%A4%A' });
    assert.equal(badEncoding.status, 400);
    const dir = await request({ port, reqPath: '/sub' });
    assert.ok([403, 404].includes(dir.status), '目录访问应被阻断');
    assert.equal(dir.body.includes(fixture.base), false);

    assert.equal(resolveSafePath('/tmp/gw/src', '/../src-evil/x').status, 403);
    assert.equal(resolveSafePath('/tmp/gw/src', '/a/b/../../c').status, 403);
    assert.equal(resolveSafePath('/tmp/gw/src', '/%00').status, 400);
    assert.equal(resolveSafePath('/tmp/gw/src', '/\\evil').status, 400);
  } finally {
    await preview.close();
    fs.rmSync(fixture.base, { recursive: true, force: true });
  }
});

test('[AC-009.3] 仅允许 GET/HEAD 且响应携带严格 CSP 与安全头、正确 MIME', async () => {
  const fixture = makeTempFixture();
  const preview = createPreviewServer({ rootDir: fixture.root, port: 0 });
  const address = await preview.listen();
  try {
    const port = address.port;
    const ok = await request({ port, reqPath: '/' });
    assert.equal(ok.headers['content-type'], 'text/html; charset=utf-8');
    assert.equal(ok.headers['content-security-policy'], CSP_HEADER);
    assert.ok(CSP_HEADER.includes("script-src 'self'"));
    assert.ok(CSP_HEADER.includes("style-src 'self'"));
    assert.equal(ok.headers['x-content-type-options'], 'nosniff');
    assert.equal(ok.headers['referrer-policy'], 'no-referrer');
    assert.equal(ok.headers['x-frame-options'], 'DENY');

    const css = await request({ port, reqPath: '/style.css' });
    assert.equal(css.headers['content-type'], 'text/css; charset=utf-8');
    assert.equal(css.headers['x-content-type-options'], 'nosniff');
    const js = await request({ port, reqPath: '/app.mjs' });
    assert.equal(js.headers['content-type'], 'application/javascript; charset=utf-8');
    assert.equal(js.headers['content-security-policy'], CSP_HEADER);

    for (const method of ['POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS']) {
      const res = await request({ port, reqPath: '/', method });
      assert.equal(res.status, 405, `${method} 应返回 405`);
      assert.equal(res.headers.allow, 'GET, HEAD');
      assert.equal(res.headers['x-content-type-options'], 'nosniff');
    }

    const missing = await request({ port, reqPath: '/no-such-file.html' });
    assert.equal(missing.status, 404);
    assert.equal(missing.headers['x-frame-options'], 'DENY');
    assert.equal(missing.body.includes(fixture.base), false);
  } finally {
    await preview.close();
    fs.rmSync(fixture.base, { recursive: true, force: true });
  }
});

test('[AC-009.4] HEAD 返回空响应体，流错误优雅处理且服务持续存活不泄漏路径', async () => {
  const fixture = makeTempFixture();
  const preview = createPreviewServer({ rootDir: fixture.root, port: 0 });
  const address = await preview.listen();
  try {
    const port = address.port;
    const get = await request({ port, reqPath: '/index.html' });
    const head = await request({ port, reqPath: '/index.html', method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.body, '');
    assert.equal(head.headers['content-length'], get.headers['content-length']);
    assert.equal(head.headers['content-type'], get.headers['content-type']);
    assert.equal(head.headers['content-security-policy'], CSP_HEADER);

    const unreadable = path.join(fixture.root, 'broken.html');
    fs.writeFileSync(unreadable, 'SYNTHETIC_UNREADABLE');
    fs.chmodSync(unreadable, 0o000);
    const errored = await request({ port, reqPath: '/broken.html' });
    assert.equal(errored.body.includes(fixture.base), false);
    assert.equal(errored.body.includes('SYNTHETIC_UNREADABLE'), false);
    fs.chmodSync(unreadable, 0o600);
    fs.rmSync(unreadable);

    const after = await request({ port, reqPath: '/app.mjs' });
    assert.equal(after.status, 200);
    assert.ok(after.body.includes('export const ok = true'));

    const headMissing = await request({ port, reqPath: '/missing.png', method: 'HEAD' });
    assert.equal(headMissing.status, 404);
    assert.equal(headMissing.body, '');
  } finally {
    await preview.close();
    fs.rmSync(fixture.base, { recursive: true, force: true });
  }
});

test('[AC-002.1] 加固版预览服务对真实 web/src 生效：新版前端资源、favicon.svg 与严格 CSP/405', async () => {
  const preview = createPreviewServer({ rootDir: DEFAULT_ROOT, port: 0 });
  const address = await preview.listen();
  try {
    const port = address.port;
    const assets = [
      ['/', 'text/html; charset=utf-8'],
      ['/app.mjs', 'application/javascript; charset=utf-8'],
      ['/data.mjs', 'application/javascript; charset=utf-8'],
      ['/styles.css', 'text/css; charset=utf-8'],
      ['/favicon.svg', 'image/svg+xml'],
      ['/core/schema.mjs', 'application/javascript; charset=utf-8'],
      ['/sources/static-source.mjs', 'application/javascript; charset=utf-8']
    ];
    for (const [reqPath, contentType] of assets) {
      const res = await request({ port, reqPath });
      assert.equal(res.status, 200, `${reqPath} 应返回 200`);
      assert.equal(res.headers['content-type'], contentType, `${reqPath} MIME 不正确`);
      assert.equal(res.headers['content-security-policy'], CSP_HEADER, `${reqPath} 应携带严格 CSP`);
      assert.equal(res.headers['x-content-type-options'], 'nosniff');
      assert.equal(res.headers['x-frame-options'], 'DENY');
      assert.equal(res.headers['referrer-policy'], 'no-referrer');
    }
    const html = await request({ port, reqPath: '/' });
    assert.ok(html.body.includes('href="./favicon.svg"'), '首页应声明 SVG 图标以避免 /favicon.ico 404');
    assert.ok(html.body.includes('id="view-traces"') && html.body.includes('id="view-evals"') && html.body.includes('id="view-ingest"'));
    assert.equal(/rel="icon"[^>]*favicon\.ico/.test(html.body), false);

    const post = await request({ port, reqPath: '/', method: 'POST' });
    assert.equal(post.status, 405);
    assert.equal(post.headers.allow, 'GET, HEAD');
    const traversal = await request({ port, reqPath: '/../package.json' });
    assert.equal(traversal.status, 403);
    assert.equal(traversal.body.includes('"scripts"'), false);
    const missingIcon = await request({ port, reqPath: '/favicon.ico' });
    assert.equal(missingIcon.status, 404);
    assert.equal(missingIcon.headers['content-security-policy'], CSP_HEADER);
  } finally {
    await preview.close();
  }
});
