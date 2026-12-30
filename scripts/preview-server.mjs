#!/usr/bin/env node
/**
 * 观微（Guanwei）本地静态预览服务（ADR-006）。
 * - 仅监听 127.0.0.1；
 * - 严格限定根目录 web/src，阻断路径穿越 / sibling-prefix / 非法编码 / NUL / 反斜杠 / 目录访问；
 * - 仅允许 GET / HEAD，带严格 CSP 与安全响应头，错误不泄漏本机绝对路径。
 */

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const DEFAULT_ROOT = path.resolve(__dirname, '../web/src');
export const DEFAULT_PORT = 4318;
export const CSP_HEADER =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8'
};

export function securityHeaders(extra = {}) {
  return {
    'content-security-policy': CSP_HEADER,
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'x-frame-options': 'DENY',
    'cache-control': 'no-store',
    ...extra
  };
}

export function parsePort(raw) {
  if (raw === undefined || raw === null || raw === '') return DEFAULT_PORT;
  const text = String(raw).trim();
  if (!/^\d+$/.test(text)) {
    throw new Error(`非法端口 "${text}"：需为 1-65535 的整数`);
  }
  const port = Number(text);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`非法端口 "${text}"：需为 1-65535 的整数`);
  }
  return port;
}

/**
 * 将请求 URL 解析为根目录内的安全文件路径。
 * @returns {{ status: number, reason?: string, target?: string, relative?: string }}
 */
export function resolveSafePath(rootDir, rawUrl) {
  const rawPath = String(rawUrl || '/');
  if (rawPath.includes('\0') || /%00/i.test(rawPath)) return { status: 400, reason: 'NUL_BYTE' };
  if (rawPath.includes('\\') || /%5c/i.test(rawPath)) return { status: 400, reason: 'BACKSLASH' };

  const withoutQuery = rawPath.split('?')[0].split('#')[0];
  let decoded;
  try {
    decoded = decodeURIComponent(withoutQuery);
  } catch {
    return { status: 400, reason: 'BAD_ENCODING' };
  }
  if (decoded.includes('\0')) return { status: 400, reason: 'NUL_BYTE' };
  if (decoded.includes('\\')) return { status: 400, reason: 'BACKSLASH' };
  if (!decoded.startsWith('/')) return { status: 400, reason: 'BAD_PATH' };

  const segments = decoded.split('/');
  if (segments.includes('..')) return { status: 403, reason: 'TRAVERSAL' };

  let rel = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
  if (!rel || rel.endsWith('/')) return { status: 404, reason: 'NOT_FOUND' };

  const root = path.resolve(rootDir);
  const target = path.resolve(root, rel);
  const relative = path.relative(root, target);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    return { status: 403, reason: 'OUTSIDE_ROOT' };
  }
  return { status: 200, target, relative: relative.split(path.sep).join('/') };
}

function sendText(res, status, message, extraHeaders = {}, headOnly = false) {
  const body = `${message}\n`;
  res.writeHead(
    status,
    securityHeaders({
      'content-type': 'text/plain; charset=utf-8',
      'content-length': Buffer.byteLength(body),
      ...extraHeaders
    })
  );
  res.end(headOnly ? undefined : body);
}

function handleRequest(req, res, rootDir) {
  const method = (req.method || 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') {
    res.writeHead(405, securityHeaders({ 'content-type': 'text/plain; charset=utf-8', allow: 'GET, HEAD' }));
    res.end('Method Not Allowed\n');
    return;
  }

  const isHead = method === 'HEAD';
  const resolved = resolveSafePath(rootDir, req.url || '/');
  if (resolved.status !== 200) {
    const message =
      resolved.status === 403 ? 'Forbidden' : resolved.status === 404 ? 'Not found' : 'Bad request';
    sendText(res, resolved.status, message, {}, isHead);
    return;
  }

  fs.stat(resolved.target, (statError, stat) => {
    if (statError || !stat) {
      sendText(res, 404, 'Not found', {}, isHead);
      return;
    }
    if (!stat.isFile()) {
      sendText(res, 403, 'Forbidden', {}, isHead);
      return;
    }
    const ext = path.extname(resolved.target).toLowerCase();
    const contentType = MIME[ext] || 'application/octet-stream';
    const headers = securityHeaders({
      'content-type': contentType,
      'content-length': stat.size
    });

    if (isHead) {
      res.writeHead(200, headers);
      res.end();
      return;
    }

    res.writeHead(200, headers);
    const stream = fs.createReadStream(resolved.target);
    stream.on('error', () => {
      if (!res.headersSent) {
        sendText(res, 500, 'Internal error');
      } else {
        res.destroy();
      }
    });
    res.on('close', () => {
      stream.destroy();
    });
    stream.pipe(res);
  });
}

export function createPreviewServer({ rootDir = DEFAULT_ROOT, port = DEFAULT_PORT } = {}) {
  const root = path.resolve(rootDir);
  const server = http.createServer((req, res) => {
    try {
      handleRequest(req, res, root);
    } catch {
      if (!res.headersSent) sendText(res, 500, 'Internal error');
      else res.destroy();
    }
  });
  server.on('clientError', (_error, socket) => {
    if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
  });
  return {
    server,
    root,
    listen() {
      return new Promise((resolve, reject) => {
        const onError = (error) => {
          server.removeListener('listening', onListening);
          reject(error);
        };
        const onListening = () => {
          server.removeListener('error', onError);
          resolve(server.address());
        };
        server.once('error', onError);
        server.once('listening', onListening);
        server.listen(port, '127.0.0.1');
      });
    },
    close() {
      return new Promise((resolve) => {
        server.close(() => resolve());
      });
    }
  };
}

export function parseCli(argv) {
  let portRaw = process.env.PORT;
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--port') {
      const next = argv[i + 1];
      if (next === undefined || String(next).trim() === '' || String(next).startsWith('-')) {
        throw new Error('非法端口：--port 缺少端口参数（需为 1-65535 的整数）');
      }
      portRaw = next;
      i += 1;
    } else if (token.startsWith('--port=')) {
      const val = token.slice('--port='.length);
      if (val.trim() === '') {
        throw new Error('非法端口：--port 缺少端口参数（需为 1-65535 的整数）');
      }
      portRaw = val;
    }
  }
  return parsePort(portRaw);
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return path.resolve(process.argv[1]) === __filename;
  } catch {
    return false;
  }
}

if (isMainModule()) {
  let port;
  try {
    port = parseCli(process.argv.slice(2));
  } catch (error) {
    console.error(`启动失败：${error.message}`);
    process.exit(1);
  }
  const preview = createPreviewServer({ port });
  preview
    .listen()
    .then((address) => {
      console.log(`观微本地预览已启动: http://127.0.0.1:${address.port}（仅监听 127.0.0.1 · 合成样例）`);
    })
    .catch((error) => {
      console.error(`启动失败：${error && error.message ? error.message : '未知错误'}`);
      process.exit(1);
    });
}
