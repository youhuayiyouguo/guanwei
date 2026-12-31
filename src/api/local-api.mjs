/**
 * 观微（Guanwei）M1 — 本机只读 API + 工作台静态托管（ADR-010）。
 *
 * - DEPLOY_MODE=local 代码级强制仅绑定 127.0.0.1（拒绝 0.0.0.0 / :: / 主机名）；
 * - 仅允许 GET/HEAD，其余方法 405（Allow: GET, HEAD）；沿用加固版预览服务的严格 CSP 与安全响应头；
 * - 只读接口（全部经 TraceStore 读取，不提供任何写方法）：
 *   GET /api/health、/api/project、/api/traces（游标分页）、/api/traces/:id（Span 树/时间倒挂/诊断/五类计价/unparsed_meta/指纹）、
 *   /api/traces/:id/spans（游标分页）、/api/regressions（回归记录）；
 * - 同时托管 web/src 静态资源：仅当由本服务提供 index.html 时，将 `<meta name="guanwei-local-api" content="auto">`
 *   注入为 `content="available"`，工作台据此感知本机 API 可用；静态预览/github pages 不注入，工作台零请求优雅降级为内置示例。
 */

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { CSP_HEADER, resolveSafePath, securityHeaders } from '../../scripts/preview-server.mjs';
import { TraceStoreError } from '../storage/trace-store.mjs';
import { annotateTimeInconsistency, computeTimeInconsistency, runM1Diagnostics } from '../diagnostics/diagnostics.mjs';
import { M1_PRICING_TABLE, computeTraceCost } from '../pricing/pricing.mjs';

export const LOCAL_API_DEFAULT_PORT = 4320;
export const LOCAL_BIND_HOST = '127.0.0.1';
export const DEVICE_STAT_NOTE = '按采集设备统计（非跨设备自然人归并）';
export const LOCAL_API_META_RE = /<meta name="guanwei-local-api" content="auto"\s*\/>/;

const STATIC_MIME = {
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

export class LocalApiError extends Error {
  constructor(code, message, status = 500) {
    super(message);
    this.name = 'LocalApiError';
    this.code = code;
    this.status = status;
  }
}

export function assertLocalApiHost(host = LOCAL_BIND_HOST, { deployMode } = {}) {
  const mode = deployMode === undefined ? process.env.DEPLOY_MODE || 'local' : deployMode;
  if (mode !== 'local') throw new LocalApiError('DEPLOY_MODE_UNSUPPORTED', `M1 本机 API 仅支持 DEPLOY_MODE=local，收到 ${mode}`, 400);
  const normalized = String(host ?? '').trim();
  if (normalized !== LOCAL_BIND_HOST) {
    throw new LocalApiError('LOCAL_BIND_HOST_FORBIDDEN', `DEPLOY_MODE=local 仅允许绑定 ${LOCAL_BIND_HOST}，拒绝 ${normalized || '(空)'}`, 400);
  }
  return normalized;
}

function sendJson(res, status, payload, { headOnly = false } = {}) {
  const body = Buffer.from(`${JSON.stringify(payload)}\n`, 'utf8');
  res.writeHead(
    status,
    securityHeaders({
      'content-type': 'application/json; charset=utf-8',
      'content-length': body.length
    })
  );
  res.end(headOnly ? undefined : body);
}

function sendText(res, status, message, extraHeaders = {}, { headOnly = false } = {}) {
  const body = Buffer.from(`${message}\n`, 'utf8');
  res.writeHead(
    status,
    securityHeaders({
      'content-type': 'text/plain; charset=utf-8',
      'content-length': body.length,
      ...extraHeaders
    })
  );
  res.end(headOnly ? undefined : body);
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

/** 路径百分号编码解码：非法 UTF-8 序列或残缺转义一律映射为 400 INVALID_PATH_ENCODING。 */
export function decodePathSegment(raw) {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw new LocalApiError('INVALID_PATH_ENCODING', '路径百分号编码非法', 400);
  }
}

function summarizeMetricsForApi(traceId, traceDetail, pricingTable) {
  if (!traceDetail) return null;
  const spans = traceDetail.spans || [];
  let minStart = null;
  let maxEnd = null;
  let hasUnparsed = false;
  const tokenTotal = { input: 0, output: 0, cache_read: 0, cache_write: 0, reasoning: 0 };
  for (const span of spans) {
    const start = Date.parse(span.started_at);
    if (Number.isFinite(start)) {
      const end = start + (Number(span.duration_ms) || 0);
      if (minStart === null || start < minStart) minStart = start;
      if (maxEnd === null || end > maxEnd) maxEnd = end;
    }
    if (span.unparsed_meta) hasUnparsed = true;
    for (const key of Object.keys(tokenTotal)) {
      const value = span.tokens ? span.tokens[key] : null;
      if (typeof value === 'number' && Number.isFinite(value) && value > 0) tokenTotal[key] += value;
    }
  }
  const cost = computeTraceCost({ trace_id: traceId, spans }, { pricingTable });
  const timeInfo = computeTimeInconsistency(spans);
  const diagnostics = runM1Diagnostics({ trace_id: traceId, spans }).diagnostics;
  return {
    duration_ms: minStart !== null && maxEnd !== null ? Math.max(0, maxEnd - minStart) : 0,
    total_tokens: tokenTotal,
    cost,
    has_unparsed_meta: hasUnparsed,
    time_inconsistency_ms: timeInfo.max_ms,
    diagnostics_count: diagnostics.length,
    blocking_diagnostics: diagnostics.filter((d) => d.severity === 'high').length
  };
}

/**
 * 创建本机只读 API + 工作台静态服务（不自动监听）。
 */
export function createLocalApiServer({
  store,
  webRoot,
  projectId = 'guanwei-local',
  regressions = [],
  pricingTable = M1_PRICING_TABLE,
  host = LOCAL_BIND_HOST,
  port = LOCAL_API_DEFAULT_PORT,
  deployMode,
  diagnosticsOptions = {},
  now = () => new Date()
} = {}) {
  if (!store || typeof store.listTraces !== 'function' || typeof store.getTrace !== 'function' || typeof store.listSpans !== 'function') {
    throw new LocalApiError('STORE_REQUIRED', 'createLocalApiServer 需要提供 TraceStore 实现', 500);
  }
  if (!webRoot || !fs.existsSync(webRoot)) throw new LocalApiError('WEB_ROOT_MISSING', 'webRoot 不存在', 500);
  const boundHost = assertLocalApiHost(host, { deployMode });
  const root = path.resolve(webRoot);
  const regressionRecords = Array.isArray(regressions) ? cloneJson(regressions) : [];

  async function handleApi(req, res, pathname, headOnly) {
    const query = new URL(req.url || '/', `http://${LOCAL_BIND_HOST}`).searchParams;
    if (pathname === '/api/health') {
      sendJson(res, 200, { ok: true, local_api: true, mode: 'local', deploy_mode: 'local', read_only: true, store: store.kind, project_id: projectId, time: now().toISOString() }, { headOnly });
      return;
    }
    if (pathname === '/api/project') {
      sendJson(res, 200, { project_id: projectId, name: `真实本机 · ${projectId}`, read_only: true, device_policy: { name: 'per_device', label: DEVICE_STAT_NOTE } }, { headOnly });
      return;
    }
    if (pathname === '/api/regressions') {
      sendJson(res, 200, { items: regressionRecords, count: regressionRecords.length }, { headOnly });
      return;
    }
    if (pathname === '/api/traces') {
      const cursor = query.get('cursor');
      const limitRaw = query.get('limit');
      const page = await store.listTraces(projectId, { cursor, limit: limitRaw === null ? undefined : Number(limitRaw) });
      const items = [];
      for (const summary of page.items) {
        const detail = await store.getTrace(projectId, summary.trace_id);
        const metrics = summarizeMetricsForApi(summary.trace_id, detail, pricingTable);
        items.push({
          ...summary,
          duration_ms: metrics ? metrics.duration_ms : 0,
          total_tokens: metrics ? metrics.total_tokens : null,
          cost: metrics ? metrics.cost : null,
          has_unparsed_meta: metrics ? metrics.has_unparsed_meta : false,
          time_inconsistency_ms: metrics ? metrics.time_inconsistency_ms : 0,
          diagnostics_count: metrics ? metrics.diagnostics_count : 0,
          blocking_diagnostics: metrics ? metrics.blocking_diagnostics : 0
        });
      }
      sendJson(res, 200, { project_id: projectId, items, nextCursor: page.nextCursor, device_policy: { name: 'per_device', label: DEVICE_STAT_NOTE } }, { headOnly });
      return;
    }
    const spansMatch = pathname.match(/^\/api\/traces\/([^/]+)\/spans$/);
    if (spansMatch) {
      const traceId = decodePathSegment(spansMatch[1]);
      const cursor = query.get('cursor');
      const limitRaw = query.get('limit');
      const detail = await store.getTrace(projectId, traceId);
      if (!detail) {
        sendJson(res, 404, { ok: false, error: { code: 'TRACE_NOT_FOUND', message: `未找到追踪 ${traceId}` } }, { headOnly });
        return;
      }
      const annotation = new Map(computeTimeInconsistency(detail.spans, diagnosticsOptions.time || {}).items.map((item) => [item.span_id, item]));
      const page = await store.listSpans(projectId, traceId, { cursor, limit: limitRaw === null ? undefined : Number(limitRaw) });
      const items = page.items.map((span) => ({
        ...span,
        time_inconsistency_ms: annotation.get(span.span_id)?.time_inconsistency_ms ?? null
      }));
      sendJson(res, 200, { trace_id: traceId, items, nextCursor: page.nextCursor, total: page.total, truncation_count: page.truncation_count }, { headOnly });
      return;
    }
    const traceMatch = pathname.match(/^\/api\/traces\/([^/]+)$/);
    if (traceMatch) {
      const traceId = decodePathSegment(traceMatch[1]);
      const detail = await store.getTrace(projectId, traceId);
      if (!detail) {
        sendJson(res, 404, { ok: false, error: { code: 'TRACE_NOT_FOUND', message: `未找到追踪 ${traceId}` } }, { headOnly });
        return;
      }
      const spans = annotateTimeInconsistency(detail.spans, diagnosticsOptions.time || {});
      const diagnosticsResult = runM1Diagnostics({ trace_id: traceId, spans }, diagnosticsOptions);
      const cost = computeTraceCost({ trace_id: traceId, spans }, { pricingTable });
      const timeInfo = computeTimeInconsistency(detail.spans, diagnosticsOptions.time || {});
      const firstWithFp = spans.find((span) => span.fingerprints) || {};
      sendJson(
        res,
        200,
        {
          project_id: projectId,
          trace_id: traceId,
          summary: detail.summary,
          truncation_count: detail.truncation_count,
          spans,
          diagnostics: diagnosticsResult.diagnostics,
          missing_evidence: diagnosticsResult.missing_evidence,
          cost,
          time_inconsistency: { max_ms: timeInfo.max_ms, threshold_ms: timeInfo.threshold_ms, warnings: timeInfo.warnings },
          fingerprints: detail.summary ? {
            prompt_template_hash: detail.summary.prompt_template_hash ?? null,
            rendered_prompt_hash: detail.summary.rendered_prompt_hash ?? null,
            code_commit: detail.summary.code_commit ?? null,
            git_dirty: detail.summary.git_dirty ?? null
          } : (firstWithFp.fingerprints || {}),
          device_policy: { name: 'per_device', label: DEVICE_STAT_NOTE, actor_hash: detail.summary ? detail.summary.actor_hash : null },
          read_only: true
        },
        { headOnly }
      );
      return;
    }
    sendJson(res, 404, { ok: false, error: { code: 'NOT_FOUND', message: '未知 API 路径' } }, { headOnly });
  }

  function serveStatic(req, res, pathname, headOnly) {
    const resolved = resolveSafePath(root, req.url || '/');
    if (resolved.status !== 200) {
      const message = resolved.status === 403 ? 'Forbidden' : resolved.status === 404 ? 'Not found' : 'Bad request';
      sendText(res, resolved.status, message, {}, { headOnly });
      return;
    }
    fs.stat(resolved.target, (statError, stat) => {
      if (statError || !stat || !stat.isFile()) {
        sendText(res, 404, 'Not found', {}, { headOnly });
        return;
      }
      const ext = path.extname(resolved.target).toLowerCase();
      const contentType = STATIC_MIME[ext] || 'application/octet-stream';
      if (resolved.relative === 'index.html') {
        const raw = fs.readFileSync(resolved.target, 'utf8');
        const injected = raw.replace(LOCAL_API_META_RE, '<meta name="guanwei-local-api" content="available" />');
        const body = Buffer.from(injected, 'utf8');
        res.writeHead(200, securityHeaders({ 'content-type': contentType, 'content-length': body.length }));
        res.end(headOnly ? undefined : body);
        return;
      }
      res.writeHead(200, securityHeaders({ 'content-type': contentType, 'content-length': stat.size }));
      if (headOnly) {
        res.end();
        return;
      }
      const stream = fs.createReadStream(resolved.target);
      stream.on('error', () => {
        if (!res.headersSent) sendText(res, 500, 'Internal error');
        else res.destroy();
      });
      res.on('close', () => stream.destroy());
      stream.pipe(res);
    });
  }

  const server = http.createServer((req, res) => {
    const method = (req.method || 'GET').toUpperCase();
    let pathname;
    try {
      pathname = new URL(req.url || '/', `http://${LOCAL_BIND_HOST}`).pathname;
    } catch {
      sendText(res, 400, 'Bad request');
      return;
    }
    const isApi = pathname === '/api' || pathname.startsWith('/api/');
    if (method !== 'GET' && method !== 'HEAD') {
      if (isApi) sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: '只读 API 仅支持 GET/HEAD' } }, {});
      else sendText(res, 405, 'Method Not Allowed', { allow: 'GET, HEAD' });
      return;
    }
    const headOnly = method === 'HEAD';
    if (isApi) {
      handleApi(req, res, pathname, headOnly).catch((error) => {
        if (res.writableEnded) return;
        if (error instanceof LocalApiError) {
          sendJson(res, error.status || 400, { ok: false, error: { code: error.code, message: error.message } }, { headOnly });
          return;
        }
        if (error instanceof TraceStoreError) {
          const status = ['INVALID_CURSOR', 'INVALID_ARGUMENT', 'INVALID_PROJECT_ID'].includes(error.code) ? 400 : error.code === 'TRACE_NOT_FOUND' ? 404 : 500;
          sendJson(res, status, { ok: false, error: { code: error.code, message: error.message } }, { headOnly });
          return;
        }
        sendJson(res, 500, { ok: false, error: { code: 'API_INTERNAL_ERROR', message: '内部错误' } }, { headOnly });
      });
      return;
    }
    try {
      serveStatic(req, res, pathname, headOnly);
    } catch {
      if (!res.headersSent) sendText(res, 500, 'Internal error');
      else res.destroy();
    }
  });

  return {
    server,
    host: boundHost,
    port,
    csp: CSP_HEADER,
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
        server.listen(port, boundHost);
      });
    },
    close() {
      return new Promise((resolve) => {
        server.close(() => resolve());
      });
    }
  };
}
