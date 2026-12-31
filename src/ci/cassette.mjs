/**
 * 观微（Guanwei）M1 — 本地授权加密 Cassette（ADR-007 / ADR-009）。
 *
 * 安全硬约束：
 * - 仅支持 AES-256-GCM（认证加密），每份 Cassette 使用随机 96-bit IV 与 128-bit 认证标签；
 * - 不提供任何弱算法 / 无认证加密 / 降级选项（非 aes-256-gcm 一律 UNSUPPORTED_ALGORITHM）；
 * - 必须具备显式人工授权标记（authorization.approved === true）与 TTL（过期即拒绝）；
 * - 认证失败、授权缺失、过期或指纹不命中均硬失败（CiError exitCode 2），绝不回退真实模型。
 */

import crypto from 'node:crypto';

export const CASSETTE_ALGORITHM = 'aes-256-gcm';
export const CASSETTE_KEY_BYTES = 32;
export const CASSETTE_IV_BYTES = 12;
export const CASSETTE_TAG_BYTES = 16;

export class CassetteError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'CassetteError';
    this.code = code;
    this.exitCode = 2;
  }
}

export function parseCassetteKey(raw) {
  if (Buffer.isBuffer(raw) && raw.length === CASSETTE_KEY_BYTES) return Buffer.from(raw);
  if (typeof raw !== 'string' || !raw.trim()) throw new CassetteError('CASSETTE_KEY_INVALID', 'Cassette 密钥不能为空');
  const text = raw.trim();
  if (/^[0-9a-fA-F]{64}$/.test(text)) return Buffer.from(text, 'hex');
  const decoded = Buffer.from(text, 'base64');
  if (decoded.length === CASSETTE_KEY_BYTES) return decoded;
  throw new CassetteError('CASSETTE_KEY_INVALID', 'Cassette 密钥必须为 32 字节（64 位十六进制或 base64 编码）');
}

function assertAuthorization(authorization, now = new Date()) {
  if (!authorization || typeof authorization !== 'object' || authorization.approved !== true) {
    throw new CassetteError('CASSETTE_NOT_AUTHORIZED', 'Cassette 缺少显式人工授权标记（authorization.approved=true）');
  }
  const ttl = Number(authorization.ttl_seconds);
  if (!Number.isFinite(ttl) || ttl <= 0) {
    throw new CassetteError('CASSETTE_TTL_INVALID', 'Cassette 必须声明正整数 TTL（ttl_seconds）');
  }
  const approvedAt = Date.parse(authorization.approved_at);
  if (!Number.isFinite(approvedAt)) throw new CassetteError('CASSETTE_TTL_INVALID', 'Cassette 授权时间非法（approved_at 需为 ISO 时间）');
  const expiresAt = authorization.expires_at ? Date.parse(authorization.expires_at) : approvedAt + ttl * 1000;
  if (!Number.isFinite(expiresAt)) throw new CassetteError('CASSETTE_TTL_INVALID', 'Cassette 过期时间非法');
  if (now.getTime() > expiresAt) {
    throw new CassetteError('CASSETTE_EXPIRED', 'Cassette 已超过授权 TTL，拒绝解密');
  }
  return { approvedAt, expiresAt };
}

/**
 * 加密并封装一份 Cassette（返回可落盘的 JSON 信封）。
 * @param {object} plaintext 明文对象（夹具 + responses + 指纹等）
 * @param {{ key: Buffer|string, authorization: object, aad?: string, iv?: Buffer, now?: Date }} options
 */
export function encryptCassette(plaintext, { key, authorization, aad = null, iv, now = new Date() } = {}) {
  const keyBuf = parseCassetteKey(key);
  const ivBuf = iv ? Buffer.from(iv) : crypto.randomBytes(CASSETTE_IV_BYTES);
  if (ivBuf.length !== CASSETTE_IV_BYTES) throw new CassetteError('CASSETTE_IV_INVALID', 'AES-256-GCM IV 必须为 96-bit（12 字节）');
  const { expiresAt } = assertAuthorization(authorization, now);
  const cipher = crypto.createCipheriv(CASSETTE_ALGORITHM, keyBuf, ivBuf, { authTagLength: CASSETTE_TAG_BYTES });
  const aadBuf = aad ? Buffer.from(String(aad), 'utf8') : Buffer.alloc(0);
  if (aadBuf.length) cipher.setAAD(aadBuf);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(plaintext), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    version: 1,
    algorithm: CASSETTE_ALGORITHM,
    iv: ivBuf.toString('base64'),
    iv_bits: 96,
    tag: tag.toString('base64'),
    ciphertext: ciphertext.toString('base64'),
    aad: aad || null,
    authorization: {
      approved: true,
      approved_by: String(authorization.approved_by || 'local-owner'),
      approved_at: new Date(authorization.approved_at).toISOString(),
      ttl_seconds: Number(authorization.ttl_seconds),
      expires_at: new Date(expiresAt).toISOString()
    },
    created_at: now.toISOString()
  };
}

/**
 * 校验并解密 Cassette 信封。任何异常均抛 CassetteError（退出码 2）。
 * @param {object} envelope
 * @param {{ key: Buffer|string, expectedFingerprint?: string|null, now?: Date }} options
 */
export function decryptCassette(envelope, { key, expectedFingerprint = null, now = new Date() } = {}) {
  if (!envelope || typeof envelope !== 'object') throw new CassetteError('CASSETTE_INVALID', 'Cassette 信封必须为 JSON 对象');
  if (envelope.version !== 1) throw new CassetteError('CASSETTE_VERSION_UNSUPPORTED', `不支持的 Cassette 版本 ${envelope.version}`);
  if (envelope.algorithm !== CASSETTE_ALGORITHM) {
    throw new CassetteError('UNSUPPORTED_ALGORITHM', `仅支持 ${CASSETTE_ALGORITHM}，拒绝算法 ${String(envelope.algorithm)}`);
  }
  const keyBuf = parseCassetteKey(key);
  const iv = Buffer.from(String(envelope.iv || ''), 'base64');
  if (iv.length !== CASSETTE_IV_BYTES) throw new CassetteError('CASSETTE_IV_INVALID', 'IV 必须为 96-bit（12 字节）');
  const tag = Buffer.from(String(envelope.tag || ''), 'base64');
  if (tag.length !== CASSETTE_TAG_BYTES) throw new CassetteError('CASSETTE_TAG_INVALID', '认证标签必须为 128-bit（16 字节）');
  const ciphertext = Buffer.from(String(envelope.ciphertext || ''), 'base64');
  assertAuthorization(envelope.authorization, now);

  let plaintext;
  try {
    const decipher = crypto.createDecipheriv(CASSETTE_ALGORITHM, keyBuf, iv, { authTagLength: CASSETTE_TAG_BYTES });
    if (envelope.aad) decipher.setAAD(Buffer.from(String(envelope.aad), 'utf8'));
    decipher.setAuthTag(tag);
    plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  } catch {
    throw new CassetteError('CASSETTE_AUTH_FAILED', 'Cassette 认证解密失败（密钥/IV/密文/AAD 不匹配或数据被篡改）');
  }
  let parsed;
  try {
    parsed = JSON.parse(plaintext);
  } catch {
    throw new CassetteError('CASSETTE_PAYLOAD_INVALID', 'Cassette 明文不是合法 JSON');
  }
  if (expectedFingerprint && parsed.fingerprint !== expectedFingerprint) {
    throw new CassetteError('FINGERPRINT_MISMATCH', 'Cassette 指纹不命中：硬失败（绝不回退真实模型）');
  }
  return parsed;
}
