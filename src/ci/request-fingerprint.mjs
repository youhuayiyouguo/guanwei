/**
 * 观微（Guanwei）M1 — 回归请求指纹（Stub / Cassette 共用，ADR-007）。
 * 覆盖：模型、生成参数、prompt_template_hash、rendered_prompt_hash、tool_schema_hash、规范化请求结构与适配器版本。
 */

import crypto from 'node:crypto';
import { stableStringify } from '../config/fingerprint.mjs';

export const REQUEST_FINGERPRINT_VERSION = 1;
export const REQUEST_FINGERPRINT_ADAPTER = 'claude-code-otlp@1.0.0';

export function canonicalRequest(request = {}) {
  return {
    v: REQUEST_FINGERPRINT_VERSION,
    model: request.model ?? null,
    params: request.params ?? {},
    prompt_template_hash: request.prompt_template_hash ?? null,
    rendered_prompt_hash: request.rendered_prompt_hash ?? null,
    tool_schema_hash: request.tool_schema_hash ?? null,
    request: request.request ?? {},
    adapter_version: request.adapter_version ?? REQUEST_FINGERPRINT_ADAPTER
  };
}

export function computeRequestFingerprint(request = {}) {
  const canonical = canonicalRequest(request);
  const digest = crypto.createHash('sha256').update(stableStringify(canonical), 'utf8').digest('hex');
  return `req_${digest.slice(0, 32)}`;
}

export function deepEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    if (a.length !== b.length) return false;
    return a.every((item, idx) => deepEqual(item, b[idx]));
  }
  const ka = Object.keys(a).sort();
  const kb = Object.keys(b).sort();
  if (ka.length !== kb.length || ka.some((key, idx) => key !== kb[idx])) return false;
  return ka.every((key) => deepEqual(a[key], b[key]));
}
