/**
 * 观微（Guanwei）数据源契约（ADR-003 / ADR-004）。
 * 本轮实现 static-demo；为下轮 local-http 本机适配器预留清晰接口：
 * - 仅允许 127.0.0.1 / localhost 回环地址；
 * - 显式超时毫秒数；
 * - 统一错误信封 { ok: false, error: { code, message } }；
 * - CORS 白名单固定为 http://127.0.0.1 同源入口。
 */

export const SOURCE_KINDS = Object.freeze({
  STATIC_DEMO: 'static-demo',
  LOCAL_HTTP: 'local-http'
});

export const SOURCE_METHODS = Object.freeze(['listProjects', 'listRuns', 'getTrace', 'listEvals']);

export const LOCAL_HTTP_CORS_ALLOWLIST = Object.freeze(['http://127.0.0.1']);

export const LOCAL_HTTP_DEFAULTS = Object.freeze({
  baseUrl: 'http://127.0.0.1:4318',
  timeoutMs: 3000,
  endpoints: Object.freeze({
    listProjects: '/api/projects',
    listRuns: '/api/projects/:projectId/runs',
    getTrace: '/api/traces/:runId',
    listEvals: '/api/projects/:projectId/evals'
  })
});

export const LOCAL_HTTP_CONTRACT = Object.freeze({
  protocol: 'http',
  loopbackOnly: true,
  allowedHosts: Object.freeze(['127.0.0.1', 'localhost']),
  corsAllowlist: LOCAL_HTTP_CORS_ALLOWLIST,
  timeoutMs: LOCAL_HTTP_DEFAULTS.timeoutMs,
  errorEnvelope: Object.freeze({ ok: false, error: Object.freeze({ code: 'string', message: 'string' }) }),
  endpoints: LOCAL_HTTP_DEFAULTS.endpoints
});

export class SourceError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'SourceError';
    this.code = code;
    this.details = details;
  }

  toEnvelope() {
    return createErrorEnvelope(this.code, this.message);
  }
}

export function createErrorEnvelope(code, message) {
  return { ok: false, error: { code, message } };
}

export function validateSource(source) {
  const errors = [];
  if (!source || typeof source !== 'object') {
    return { ok: false, errors: ['数据源必须是对象'] };
  }
  if (typeof source.kind !== 'string' || !source.kind.trim()) errors.push('缺少 kind');
  if (typeof source.version !== 'string' || !source.version.trim()) errors.push('缺少 version');
  for (const method of SOURCE_METHODS) {
    if (typeof source[method] !== 'function') errors.push(`缺少方法 ${method}`);
  }
  return { ok: errors.length === 0, errors };
}

export function assertLoopbackBaseUrl(baseUrl) {
  let url;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new SourceError('INVALID_BASE_URL', `数据源地址不是合法 URL：${String(baseUrl)}`);
  }
  if (url.protocol !== 'http:') {
    throw new SourceError('NON_LOOPBACK_PROTOCOL', 'local-http 数据源仅允许 http:// 回环地址');
  }
  if (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') {
    throw new SourceError('NON_LOOPBACK_HOST', `local-http 数据源仅允许 127.0.0.1 或 localhost，收到 ${url.hostname}`);
  }
  return url;
}

export function isAllowedCorsOrigin(origin) {
  if (typeof origin !== 'string' || !origin.trim()) return false;
  try {
    const url = new URL(origin);
    return url.protocol === 'http:' && (url.hostname === '127.0.0.1' || url.hostname === 'localhost');
  } catch {
    return false;
  }
}

async function parseErrorEnvelope(response) {
  try {
    const data = await response.json();
    if (data && data.ok === false && data.error && typeof data.error.code === 'string') {
      return new SourceError(data.error.code, data.error.message || '数据源返回错误');
    }
  } catch {
    // 非 JSON 错误响应降级为 HTTP 状态码错误
  }
  return new SourceError(`HTTP_${response.status}`, `数据源请求失败（HTTP ${response.status}）`);
}

/**
 * 预留的下轮本机 HTTP 适配器实现。
 */
export function createLocalHttpSource(options = {}) {
  const baseUrl = options.baseUrl || LOCAL_HTTP_DEFAULTS.baseUrl;
  const base = assertLoopbackBaseUrl(baseUrl);
  const timeoutMs =
    typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? options.timeoutMs
      : LOCAL_HTTP_DEFAULTS.timeoutMs;
  if (options.origin !== undefined && !isAllowedCorsOrigin(options.origin)) {
    throw new SourceError('CORS_ORIGIN_NOT_ALLOWED', `来源 ${String(options.origin)} 不在 CORS 白名单内`);
  }
  const fetchImpl = options.fetchImpl || (typeof fetch === 'function' ? fetch.bind(globalThis) : null);

  async function request(path) {
    if (typeof fetchImpl !== 'function') {
      throw new SourceError('FETCH_UNAVAILABLE', '当前运行环境未提供 fetch 实现');
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(new URL(path, base), {
        method: 'GET',
        headers: { accept: 'application/json' },
        credentials: 'omit',
        signal: controller.signal
      });
      if (!response.ok) throw await parseErrorEnvelope(response);
      const payload = await response.json();
      if (payload && payload.ok === false && payload.error) {
        throw new SourceError(payload.error.code || 'SOURCE_ERROR', payload.error.message || '数据源返回错误');
      }
      return payload && typeof payload === 'object' && 'data' in payload ? payload.data : payload;
    } catch (error) {
      if (error instanceof SourceError) throw error;
      if (error && error.name === 'AbortError') {
        throw new SourceError('TIMEOUT', `local-http 请求超时（${timeoutMs}ms）`);
      }
      throw new SourceError('NETWORK_ERROR', `local-http 请求失败：${error && error.message ? error.message : 'unknown'}`);
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    kind: SOURCE_KINDS.LOCAL_HTTP,
    version: '1.0.0',
    baseUrl: base.origin,
    timeoutMs,
    contract: LOCAL_HTTP_CONTRACT,
    listProjects: () => request(LOCAL_HTTP_DEFAULTS.endpoints.listProjects),
    listRuns: (projectId) => request(`/api/projects/${encodeURIComponent(projectId)}/runs`),
    getTrace: (runId) => request(`/api/traces/${encodeURIComponent(runId)}`),
    listEvals: (projectId) => request(`/api/projects/${encodeURIComponent(projectId)}/evals`)
  };
}
