/**
 * 观微（Guanwei）未知字段脱敏引擎（ADR-001 / ADR-003）。
 * 纯函数、零依赖：Dry-Run 预览与真实上送共用同一实现。
 *
 * 红线：未知字段原始值在输出 / 日志 / UI 中 0 出现；
 * 仅保留受限元信息：key_path / value_type / byte_size / location / parse_error_code / adapter_version。
 */

export const UNPARSED_META_FIELDS = Object.freeze([
  'key_path',
  'value_type',
  'byte_size',
  'location',
  'parse_error_code',
  'adapter_version'
]);

export const DEFAULT_REDACTION_LIMITS = Object.freeze({
  maxDepth: 4,
  maxBytes: 4096,
  maxEntries: 32,
  adapterVersion: '1.0.0'
});

const BLOCKED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const TRUNCATED_ENTRY = Object.freeze({
  key_path: '*',
  value_type: 'unknown',
  byte_size: 0,
  location: 'root',
  parse_error_code: 'TRUNCATED',
  adapter_version: '1.0.0'
});

const ENCODER = new TextEncoder();

function utf8ByteLength(text) {
  return ENCODER.encode(text).length;
}

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function valueTypeOf(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  const type = typeof value;
  if (type === 'string' || type === 'number' || type === 'boolean') return type;
  if (type === 'object') return 'object';
  return 'unknown';
}

export function byteSizeOf(value) {
  const type = valueTypeOf(value);
  if (type === 'string') return utf8ByteLength(value);
  if (type === 'number' || type === 'boolean') return String(value).length;
  if (type === 'null') return 4;
  if (type === 'object' || type === 'array') {
    try {
      const json = JSON.stringify(value);
      return typeof json === 'string' ? utf8ByteLength(json) : 0;
    } catch {
      return 0;
    }
  }
  return 0;
}

function normalizeLimits(limits) {
  const source = isPlainObject(limits) ? limits : {};
  const pickInt = (value, fallback, min) => {
    if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
    return Math.max(min, Math.floor(value));
  };
  return {
    maxDepth: pickInt(source.maxDepth, DEFAULT_REDACTION_LIMITS.maxDepth, 1),
    maxBytes: pickInt(source.maxBytes, DEFAULT_REDACTION_LIMITS.maxBytes, 0),
    maxEntries: pickInt(source.maxEntries, DEFAULT_REDACTION_LIMITS.maxEntries, 0),
    adapterVersion:
      typeof source.adapterVersion === 'string' && source.adapterVersion.trim()
        ? source.adapterVersion.trim().slice(0, 64)
        : DEFAULT_REDACTION_LIMITS.adapterVersion
  };
}

function makeAllowNode() {
  return { allowAll: false, children: new Map() };
}

function insertAllowPath(rootNode, rawPath) {
  if (typeof rawPath !== 'string') return;
  const parts = rawPath
    .split('.')
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length === 0) return;
  let current = rootNode;
  for (const seg of parts) {
    if (!current.children.has(seg)) current.children.set(seg, makeAllowNode());
    current = current.children.get(seg);
    if (current.allowAll) return;
  }
  current.allowAll = true;
}

function normalizeAllowlist(allowlist) {
  const root = makeAllowNode();
  if (Array.isArray(allowlist)) {
    for (const entry of allowlist) {
      if (typeof entry === 'string' && entry.trim()) insertAllowPath(root, entry);
    }
  } else if (isPlainObject(allowlist)) {
    for (const [key, rule] of Object.entries(allowlist)) {
      if (rule === false || rule === null || rule === undefined) continue;
      const cleanKey = key.trim();
      if (!cleanKey) continue;
      if (isPlainObject(rule) && Array.isArray(rule.fields)) {
        if (!root.children.has(cleanKey)) root.children.set(cleanKey, makeAllowNode());
        const childNode = root.children.get(cleanKey);
        for (const field of rule.fields) {
          if (typeof field === 'string' && field.trim()) insertAllowPath(childNode, field);
        }
      } else {
        insertAllowPath(root, cleanKey);
      }
    }
  }
  return root;
}

function cloneTrusted(value, depth = 0, seen = new WeakSet()) {
  if (value === null || typeof value !== 'object') return value;
  if (depth > 16) return '[depth-limited]';
  if (seen.has(value)) return '[circular]';
  seen.add(value);
  let out;
  if (Array.isArray(value)) {
    out = value.map((item) => cloneTrusted(item, depth + 1, seen));
  } else {
    out = {};
    for (const key of Object.keys(value)) {
      if (BLOCKED_KEYS.has(key)) continue;
      Object.defineProperty(out, key, {
        value: cloneTrusted(value[key], depth + 1, seen),
        enumerable: true,
        writable: true,
        configurable: true
      });
    }
  }
  seen.delete(value);
  return out;
}

/**
 * 按 allowlist 裁剪输入，未知字段仅输出元信息。
 * @param {unknown} input
 * @param {string[] | Record<string, unknown>} allowlist
 * @param {Partial<{ maxDepth: number, maxBytes: number, maxEntries: number, adapterVersion: string }>} [limits]
 * @returns {{ safe: object, unparsedMeta: Array<object> }}
 */
export function redactUnknown(input, allowlist = [], limits = {}) {
  const effective = normalizeLimits(limits);
  const allowTree = normalizeAllowlist(allowlist);
  let safe = {};
  const collected = [];

  const pushEntry = (keyPath, value, depth, location, codeOverride) => {
    const type = valueTypeOf(value);
    const size = byteSizeOf(value);
    const isContainer = type === 'object' || type === 'array';
    let code = codeOverride || 'UNKNOWN_FIELD_DROPPED';
    if (!codeOverride) {
      if (isContainer && depth >= effective.maxDepth) code = 'DEPTH_EXCEEDED';
      else if (size > effective.maxBytes) code = 'SIZE_EXCEEDED';
    }
    collected.push({
      key_path: keyPath,
      value_type: type,
      byte_size: size,
      location,
      parse_error_code: code,
      adapter_version: effective.adapterVersion
    });
    return { type, isContainer, code };
  };

  const walkUnknown = (value, keyPath, depth, location, ancestors) => {
    const type = valueTypeOf(value);
    if ((type === 'object' || type === 'array') && ancestors.has(value)) {
      pushEntry(keyPath, value, depth, location, 'CIRCULAR_REFERENCE');
      return;
    }
    const { isContainer, code } = pushEntry(keyPath, value, depth, location);
    if (!isContainer || code !== 'UNKNOWN_FIELD_DROPPED') return;
    ancestors.add(value);
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i += 1) {
        const childPath = `${keyPath}[${i}]`;
        walkUnknown(value[i], childPath, depth + 1, `root.${childPath}`, ancestors);
      }
    } else {
      for (const key of Object.keys(value)) {
        const childPath = `${keyPath}.${key}`;
        walkUnknown(value[key], childPath, depth + 1, `root.${childPath}`, ancestors);
      }
    }
    ancestors.delete(value);
  };

  const processAllowedObject = (obj, allowNode, prefix, depth, ancestors) => {
    const out = {};
    for (const key of Object.keys(obj)) {
      const value = obj[key];
      const keyPath = prefix ? `${prefix}.${key}` : key;
      const location = `root.${keyPath}`;
      const childRule = !BLOCKED_KEYS.has(key) ? allowNode.children.get(key) : undefined;
      if (!childRule) {
        walkUnknown(value, keyPath, depth, location, ancestors);
        continue;
      }
      if (childRule.allowAll) {
        const copied = cloneTrusted(value, depth - 1, new WeakSet());
        Object.defineProperty(out, key, { value: copied, enumerable: true, writable: true, configurable: true });
        continue;
      }
      if (isPlainObject(value)) {
        if (ancestors.has(value)) {
          pushEntry(keyPath, value, depth, location, 'CIRCULAR_REFERENCE');
          continue;
        }
        ancestors.add(value);
        const nestedOut = processAllowedObject(value, childRule, keyPath, depth + 1, ancestors);
        ancestors.delete(value);
        Object.defineProperty(out, key, { value: nestedOut, enumerable: true, writable: true, configurable: true });
      } else if (value === null || value === undefined) {
        Object.defineProperty(out, key, { value, enumerable: true, writable: true, configurable: true });
      } else {
        walkUnknown(value, keyPath, depth, location, ancestors);
      }
    }
    return out;
  };

  if (!isPlainObject(input)) {
    if (input !== null && input !== undefined) {
      pushEntry('$root', input, 1, 'root');
    }
  } else {
    const rootAncestors = new WeakSet([input]);
    safe = processAllowedObject(input, allowTree, '', 1, rootAncestors);
  }

  let unparsedMeta;
  if (collected.length > effective.maxEntries) {
    if (effective.maxEntries === 0) {
      unparsedMeta = [];
    } else {
      const kept = collected.slice(0, effective.maxEntries - 1);
      const truncated = { ...TRUNCATED_ENTRY, adapter_version: effective.adapterVersion };
      unparsedMeta = [...kept, truncated];
    }
  } else {
    unparsedMeta = collected;
  }

  return { safe, unparsedMeta };
}
