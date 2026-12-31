/**
 * 观微（Guanwei）M1 — 本机 OTLP/HTTP Protobuf Relay & Enricher。
 *
 * - `DEPLOY_MODE=local` 代码级强制：仅允许绑定 127.0.0.1，传入 0.0.0.0 / :: / 主机名一律拒绝启动；
 * - POST /v1/traces：解码 OTLP Protobuf → 入口白名单裁切（allowlist）→ Claude Code 归一化 →
 *   注入指纹与 actor_hash → 经 TraceStore 幂等落库 → 返回 ExportTraceServiceResponse；
 * - POST /v1/logs 与 /v1/metrics：仅做协议合法性校验后安全剥离全部内容（不落盘任何值），返回 200；
 * - 415 非 Protobuf 媒体类型 / 400 非法 Protobuf / 413 超出 5 MiB 或 1000 Span 上限 / 405 非 POST。
 */

import http from 'node:http';
import {
  decodeExportLogsServiceRequest,
  decodeExportTraceServiceRequest,
  encodeExportLogsServiceResponse,
  encodeExportMetricsServiceResponse,
  encodeExportTraceServiceResponse,
  summarizeMetricsRequest
} from './otlp-proto.mjs';
import { RELAY_ADAPTER_VERSION, sanitizeResource, sanitizeSpan } from './allowlist.mjs';
import { ADAPTER_VERSION, applyEnrichment, normalizeClaudeSpan } from './claude-adapter.mjs';
import { MAX_BATCH_BYTES, MAX_BATCH_SPANS, TraceStoreError } from '../storage/trace-store.mjs';

export const RELAY_DEFAULT_PORT = 4318;
export const RELAY_MAX_BODY_BYTES = MAX_BATCH_BYTES;
export const LOCAL_BIND_HOST = '127.0.0.1';
const PROTOBUF_CONTENT_TYPE = 'application/x-protobuf';

export class RelayError extends Error {
  constructor(code, message, status = 500) {
    super(message);
    this.name = 'RelayError';
    this.code = code;
    this.status = status;
  }
}

/**
 * 代码级回环绑定守卫：M1 仅支持 DEPLOY_MODE=local，且只允许 127.0.0.1。
 */
export function assertLocalBindHost(host = LOCAL_BIND_HOST, { deployMode } = {}) {
  const mode = deployMode === undefined ? process.env.DEPLOY_MODE || 'local' : deployMode;
  if (mode !== 'local') {
    throw new RelayError('DEPLOY_MODE_UNSUPPORTED', `M1 本机 Relay 仅支持 DEPLOY_MODE=local，收到 ${mode}`, 400);
  }
  const normalized = String(host ?? '').trim();
  if (normalized !== LOCAL_BIND_HOST) {
    throw new RelayError('LOCAL_BIND_HOST_FORBIDDEN', `DEPLOY_MODE=local 仅允许绑定 ${LOCAL_BIND_HOST}，拒绝 ${normalized || '(空)'}`, 400);
  }
  return normalized;
}

function sendText(res, status, text, extraHeaders = {}) {
  const body = `${text}\n`;
  res.writeHead(status, {
    'content-type': 'text/plain; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    ...extraHeaders
  });
  res.end(body);
}

function sendProto(res, status, buffer, extraHeaders = {}) {
  res.writeHead(status, {
    'content-type': PROTOBUF_CONTENT_TYPE,
    'content-length': buffer.length,
    'cache-control': 'no-store',
    ...extraHeaders
  });
  res.end(buffer);
}

function readBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let exceeded = false;
    req.on('data', (chunk) => {
      if (exceeded) return;
      total += chunk.length;
      if (total > maxBytes) {
        exceeded = true;
        reject(new RelayError('PAYLOAD_TOO_LARGE', `请求体超过 ${maxBytes} 字节上限`, 413));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!exceeded) resolve(Buffer.concat(chunks));
    });
    req.on('error', (error) => reject(error));
  });
}

function isProtobufContentType(header) {
  const value = String(header || '').split(';')[0].trim().toLowerCase();
  return value === PROTOBUF_CONTENT_TYPE;
}

function transformsTraceRequest(decoded) {
  const spans = [];
  for (const resourceSpans of decoded.resourceSpans || []) {
    const resource = sanitizeResource(resourceSpans.resource, { adapterVersion: RELAY_ADAPTER_VERSION });
    for (const scopeSpans of resourceSpans.scopeSpans || []) {
      for (const rawSpan of scopeSpans.spans || []) {
        const sanitized = sanitizeSpan(rawSpan, { adapterVersion: RELAY_ADAPTER_VERSION });
        spans.push(normalizeClaudeSpan(sanitized, { resource, adapterVersion: ADAPTER_VERSION }));
      }
    }
  }
  return spans;
}

/**
 * 创建 Relay HTTP 服务器（不自动监听）。
 * @param {object} options
 * @param {object} options.store TraceStore 实现
 * @param {() => Promise<{actor_hash: string, fingerprints: object}> | {actor_hash: string, fingerprints: object}} [options.enrichment] 每次批量写入前解析富化信息
 */
export function createRelayServer({
  store,
  projectId = 'guanwei-local',
  collectorId = 'local',
  enrichment = null,
  host = LOCAL_BIND_HOST,
  port = RELAY_DEFAULT_PORT,
  maxBodyBytes = RELAY_MAX_BODY_BYTES,
  deployMode,
  now = () => new Date()
} = {}) {
  if (!store || typeof store.upsertSpans !== 'function') {
    throw new RelayError('STORE_REQUIRED', 'createRelayServer 需要提供 TraceStore 实现', 500);
  }
  const boundHost = assertLocalBindHost(host, { deployMode });
  const stats = { tracesRequests: 0, logsRequests: 0, metricsRequests: 0, spansAccepted: 0, spansInserted: 0, spansDuplicate: 0, spansTruncated: 0 };

  async function handleTraces(req, res) {
    const body = await readBody(req, maxBodyBytes);
    let decoded;
    try {
      decoded = decodeExportTraceServiceRequest(body);
    } catch (error) {
      sendText(res, 400, `INVALID_PROTOBUF: ${error.message}`);
      return;
    }
    const normalized = transformsTraceRequest(decoded);
    if (normalized.length > MAX_BATCH_SPANS) {
      sendText(res, 413, `BATCH_TOO_LARGE: 单批 Span 数 ${normalized.length} 超过上限 ${MAX_BATCH_SPANS}`);
      return;
    }
    const resolved = typeof enrichment === 'function' ? await enrichment() : enrichment || {};
    const ingestedAt = now().toISOString();
    const events = normalized.map((event) =>
      applyEnrichment(event, {
        projectId,
        collectorId,
        actorHash: resolved.actor_hash || null,
        fingerprints: resolved.fingerprints || {},
        ingestedAt
      })
    );
    const result = await store.upsertSpans({ projectId, collectorId, spans: events });
    stats.tracesRequests += 1;
    stats.spansAccepted += result.accepted;
    stats.spansInserted += result.inserted;
    stats.spansDuplicate += result.duplicates;
    stats.spansTruncated += result.truncated;
    const response = encodeExportTraceServiceResponse({
      rejectedSpans: result.rejected || 0,
      errorMessage: result.rejected ? '部分 Span 被拒绝' : ''
    });
    sendProto(res, 200, response, {
      'x-guanwei-accepted': String(result.accepted),
      'x-guanwei-inserted': String(result.inserted),
      'x-guanwei-duplicates': String(result.duplicates),
      'x-guanwei-truncated': String(result.truncated)
    });
  }

  async function handleLogs(req, res) {
    const body = await readBody(req, maxBodyBytes);
    try {
      decodeExportLogsServiceRequest(body);
    } catch (error) {
      sendText(res, 400, `INVALID_PROTOBUF: ${error.message}`);
      return;
    }
    // 安全剥离：日志可能携带 user_prompt / response / user.id 等正文与身份值，M1 一律不落盘任何字段。
    stats.logsRequests += 1;
    sendProto(res, 200, encodeExportLogsServiceResponse({}));
  }

  async function handleMetrics(req, res) {
    const body = await readBody(req, maxBodyBytes);
    try {
      summarizeMetricsRequest(body);
    } catch (error) {
      sendText(res, 400, `INVALID_PROTOBUF: ${error.message}`);
      return;
    }
    stats.metricsRequests += 1;
    sendProto(res, 200, encodeExportMetricsServiceResponse({}));
  }

  const server = http.createServer((req, res) => {
    let pathname;
    try {
      pathname = new URL(req.url || '/', `http://${LOCAL_BIND_HOST}`).pathname;
    } catch {
      sendText(res, 400, 'BAD_REQUEST');
      return;
    }
    const method = (req.method || 'GET').toUpperCase();
    if (method !== 'POST') {
      sendText(res, 405, 'Method Not Allowed', { allow: 'POST' });
      return;
    }
    if (!['/v1/traces', '/v1/logs', '/v1/metrics'].includes(pathname)) {
      sendText(res, 404, 'Not Found');
      return;
    }
    if (!isProtobufContentType(req.headers['content-type'])) {
      sendText(res, 415, 'Unsupported Media Type: 仅支持 application/x-protobuf');
      return;
    }
    const runner = pathname === '/v1/traces' ? handleTraces(req, res) : pathname === '/v1/logs' ? handleLogs(req, res) : handleMetrics(req, res);
    runner.catch((error) => {
      if (res.writableEnded) return;
      if (error instanceof RelayError) {
        sendText(res, error.status, `${error.code}: ${error.message}`);
        return;
      }
      if (error instanceof TraceStoreError) {
        const status = error.code === 'BATCH_TOO_LARGE' ? 413 : error.code === 'INVALID_BATCH' || error.code === 'INVALID_PROJECT_ID' ? 400 : 500;
        sendText(res, status, `${error.code}: ${error.message}`);
        return;
      }
      if (error && error.code === 'INVALID_PROTOBUF') {
        sendText(res, 400, `INVALID_PROTOBUF: ${error.message}`);
        return;
      }
      sendText(res, 500, 'RELAY_INTERNAL_ERROR');
    });
  });

  return {
    server,
    host: boundHost,
    projectId,
    collectorId,
    stats,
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
