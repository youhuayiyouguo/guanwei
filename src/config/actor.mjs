/**
 * 观微（Guanwei）M1 — 设备级 `actor_hash`（HMAC-SHA-256）与 CI 标识。
 *
 * - 密钥仅存于受保护的本地密钥文件（权限 0600）或环境变量，永不上传；
 * - actor_hash = 'actor_' + HMAC-SHA-256(secret, `guanwei-actor-v1:${project_id}`)[0..32]，
 *   每设备独立且跨项目域分隔；CI 场景固定为 `ci_runner:<pipeline_hash>`，不落 commit author。
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import { resolveInsideRoot } from './guanwei-config.mjs';

export class ActorKeyError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ActorKeyError';
    this.code = code;
  }
}

export function loadActorSecret({ rootReal, config, env = process.env }) {
  const envName = config.actor?.key_env || 'GUANWEI_ACTOR_KEY';
  const fromEnv = env[envName];
  if (typeof fromEnv === 'string' && fromEnv.trim().length > 0) {
    const secret = Buffer.from(fromEnv.trim(), 'utf8');
    if (secret.length < 16) throw new ActorKeyError('ACTOR_KEY_TOO_SHORT', 'actor 密钥至少 16 字节');
    return { secret, source: 'env' };
  }
  const keyFileRel = config.actor?.key_file || '.guanwei/actor.key';
  let resolved;
  try {
    resolved = resolveInsideRoot(rootReal, keyFileRel, { allowMissing: true });
  } catch (error) {
    throw new ActorKeyError('ACTOR_KEY_PATH_INVALID', `actor 密钥文件路径非法: ${error.code || 'UNKNOWN'}`);
  }
  let stat;
  try {
    stat = fs.statSync(resolved.real);
  } catch {
    throw new ActorKeyError('ACTOR_KEY_MISSING', `未找到 actor 密钥文件（${keyFileRel}），也未设置环境变量 ${envName}`);
  }
  if ((stat.mode & 0o077) !== 0) {
    throw new ActorKeyError('ACTOR_KEY_PERMISSIONS', 'actor 密钥文件权限过宽，需仅所有者可读写（chmod 600）');
  }
  const secret = Buffer.from(fs.readFileSync(resolved.real, 'utf8').trim(), 'utf8');
  if (secret.length < 16) throw new ActorKeyError('ACTOR_KEY_TOO_SHORT', 'actor 密钥至少 16 字节');
  return { secret, source: 'key_file' };
}

export function computeActorHash({ secret, projectId }) {
  const key = Buffer.isBuffer(secret) ? secret : Buffer.from(String(secret), 'utf8');
  const digest = crypto.createHmac('sha256', key).update(`guanwei-actor-v1:${projectId}`, 'utf8').digest('hex');
  return `actor_${digest.slice(0, 32)}`;
}

export function computeCiActorHash(pipelineHash) {
  const safe = String(pipelineHash || '').replace(/[^a-zA-Z0-9._-]/g, '');
  if (!safe) throw new ActorKeyError('INVALID_PIPELINE_HASH', 'pipeline_hash 不能为空');
  return `ci_runner:${safe}`;
}

/**
 * 解析当前环境 actor_hash。密钥缺失/权限异常时不抛出，返回 error 供 Dry-Run 展示；
 * 需要强制身份时调用 `requireActorHash`。
 */
export function resolveActorHash({ rootReal, config, env = process.env }) {
  try {
    const { secret, source } = loadActorSecret({ rootReal, config, env });
    return { actor_hash: computeActorHash({ secret, projectId: config.project_id }), key_source: source, error: null };
  } catch (error) {
    if (error instanceof ActorKeyError) return { actor_hash: null, key_source: null, error: { code: error.code, message: error.message } };
    throw error;
  }
}

export function requireActorHash({ rootReal, config, env = process.env }) {
  const resolved = resolveActorHash({ rootReal, config, env });
  if (resolved.error) throw new ActorKeyError(resolved.error.code, resolved.error.message);
  return resolved.actor_hash;
}
