import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  CASSETTE_ALGORITHM,
  CASSETTE_IV_BYTES,
  CASSETTE_TAG_BYTES,
  CassetteError,
  decryptCassette,
  encryptCassette,
  parseCassetteKey
} from '../src/ci/cassette.mjs';
import { computeRequestFingerprint } from '../src/ci/request-fingerprint.mjs';
import { runCiCheck } from '../src/ci/stub-runner.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CLI = path.join(ROOT, 'bin', 'guanwei.mjs');

const KEY_HEX = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90';
const KEY = Buffer.from(KEY_HEX, 'hex');
const REQUEST = {
  model: 'claude-sonnet-4',
  params: { temperature: 0 },
  prompt_template_hash: 'sha256:t',
  rendered_prompt_hash: 'sha256:r',
  tool_schema_hash: 'sha256:s',
  request: { messages: [{ role: 'user', text: 'authorized replay' }] }
};
const FINGERPRINT = computeRequestFingerprint(REQUEST);
const NOW = new Date('2026-12-31T10:00:00.000Z');

function makePayload(fingerprint = FINGERPRINT) {
  return {
    version: 1,
    name: 'authorized-cassette',
    fingerprint,
    stubs: [{ match: { fingerprint }, responses: [{ status: 'ok', output: { text: 'recorded real response' }, tool_calls: [] }] }],
    cases: [{ id: 'cassette-case', requests: [REQUEST], assertions: [{ id: 'A1', type: 'contains', path: 'output.text', expected: 'recorded' }] }]
  };
}

function approval(overrides = {}) {
  return { approved: true, approved_by: 'owner-review', approved_at: '2026-12-31T09:00:00.000Z', ttl_seconds: 3600, ...overrides };
}

test('[AC-007.2] 加密 Cassette：AES-256-GCM + 随机 96-bit IV、显式人工授权与 TTL 生效', () => {
  assert.equal(CASSETTE_ALGORITHM, 'aes-256-gcm');
  assert.equal(CASSETTE_IV_BYTES, 12);
  assert.equal(CASSETTE_TAG_BYTES, 16);
  assert.equal(parseCassetteKey(KEY_HEX).length, 32);
  assert.equal(parseCassetteKey(KEY.toString('base64')).length, 32);
  assert.throws(() => parseCassetteKey('too-short'), (error) => error instanceof CassetteError && error.code === 'CASSETTE_KEY_INVALID');
  assert.throws(() => parseCassetteKey(''), (error) => error.code === 'CASSETTE_KEY_INVALID');

  const payload = makePayload();
  const envelope = encryptCassette(payload, { key: KEY, authorization: approval(), now: NOW });
  assert.equal(envelope.version, 1);
  assert.equal(envelope.algorithm, 'aes-256-gcm');
  assert.equal(envelope.iv_bits, 96);
  assert.equal(Buffer.from(envelope.iv, 'base64').length, 12, 'IV 必须为 96-bit 随机值');
  assert.equal(Buffer.from(envelope.tag, 'base64').length, 16);
  assert.equal(envelope.authorization.approved, true);
  assert.equal(envelope.authorization.approved_by, 'owner-review');
  assert.equal(envelope.authorization.ttl_seconds, 3600);
  assert.equal(envelope.authorization.expires_at, '2026-12-31T10:00:00.000Z');
  const serialized = JSON.stringify(envelope);
  assert.equal(serialized.includes('recorded real response'), false, '密文信封不得包含明文响应');
  assert.equal(serialized.includes('authorized replay'), false, '密文信封不得包含请求正文');

  const second = encryptCassette(payload, { key: KEY, authorization: approval(), now: NOW });
  assert.notEqual(second.iv, envelope.iv, '每次加密必须使用新的随机 IV');
  assert.notEqual(second.ciphertext, envelope.ciphertext);

  const decrypted = decryptCassette(envelope, { key: KEY, now: NOW });
  assert.deepEqual(decrypted, payload);
  assert.deepEqual(decryptCassette(envelope, { key: KEY, expectedFingerprint: FINGERPRINT, now: NOW }), payload);
  assert.throws(() => decryptCassette(envelope, { key: KEY, expectedFingerprint: 'req_ffffffffffffffffffffffffffffffff', now: NOW }), (error) => error.code === 'FINGERPRINT_MISMATCH' && error.exitCode === 2);
});

test('[AC-007.2] 无弱算法可选：拒绝非 aes-256-gcm、篡改密文/标签/IV 与非法 IV/标签', () => {
  const envelope = encryptCassette(makePayload(), { key: KEY, authorization: approval(), now: NOW });
  for (const algorithm of ['aes-256-cbc', 'aes-128-gcm', 'aes-192-gcm', 'none', '', undefined]) {
    assert.throws(() => decryptCassette({ ...envelope, algorithm }, { key: KEY, now: NOW }), (error) => error.code === 'UNSUPPORTED_ALGORITHM', `必须拒绝弱算法 ${String(algorithm)}`);
  }
  const tamperedCipher = Buffer.from(envelope.ciphertext, 'base64');
  tamperedCipher[0] ^= 0xff;
  assert.throws(() => decryptCassette({ ...envelope, ciphertext: tamperedCipher.toString('base64') }, { key: KEY, now: NOW }), (error) => error.code === 'CASSETTE_AUTH_FAILED');
  const tamperedTag = Buffer.from(envelope.tag, 'base64');
  tamperedTag[0] ^= 0x01;
  assert.throws(() => decryptCassette({ ...envelope, tag: tamperedTag.toString('base64') }, { key: KEY, now: NOW }), (error) => error.code === 'CASSETTE_AUTH_FAILED');
  assert.throws(() => decryptCassette({ ...envelope, aad: 'different-aad' }, { key: KEY, now: NOW }), (error) => error.code === 'CASSETTE_AUTH_FAILED');
  assert.throws(() => decryptCassette({ ...envelope, iv: Buffer.alloc(16).toString('base64') }, { key: KEY, now: NOW }), (error) => error.code === 'CASSETTE_IV_INVALID');
  assert.throws(() => decryptCassette({ ...envelope, tag: Buffer.alloc(8).toString('base64') }, { key: KEY, now: NOW }), (error) => error.code === 'CASSETTE_TAG_INVALID');
  assert.throws(() => decryptCassette({ ...envelope, algorithm: 'aes-256-cbc' }, { key: KEY, now: NOW }), (error) => error.code === 'UNSUPPORTED_ALGORITHM');
  const wrongKey = Buffer.from('b'.repeat(64), 'hex');
  assert.throws(() => decryptCassette(envelope, { key: wrongKey, now: NOW }), (error) => error.code === 'CASSETTE_AUTH_FAILED');
  const wrongKeyAsText = decryptCassette.bind(null, envelope, { key: wrongKey, now: NOW });
  assert.throws(wrongKeyAsText, (error) => error.exitCode === 2);
  assert.throws(() => encryptCassette(makePayload(), { key: KEY, authorization: approval(), iv: Buffer.alloc(8), now: NOW }), (error) => error.code === 'CASSETTE_IV_INVALID');
  assert.throws(() => decryptCassette(null, { key: KEY }), (error) => error.code === 'CASSETTE_INVALID');
  assert.throws(() => decryptCassette({ ...envelope, version: 2 }, { key: KEY, now: NOW }), (error) => error.code === 'CASSETTE_VERSION_UNSUPPORTED');
});

test('[AC-007.2] Cassette 授权与 TTL 硬门禁：未授权、过期、TTL 非法均拒绝解密', () => {
  const envelope = encryptCassette(makePayload(), { key: KEY, authorization: approval(), now: NOW });
  assert.throws(() => decryptCassette({ ...envelope, authorization: { ...envelope.authorization, approved: false } }, { key: KEY, now: NOW }), (error) => error.code === 'CASSETTE_NOT_AUTHORIZED');
  assert.throws(() => decryptCassette({ ...envelope, authorization: undefined }, { key: KEY, now: NOW }), (error) => error.code === 'CASSETTE_NOT_AUTHORIZED');
  const afterExpiry = new Date('2026-12-31T10:00:01.000Z');
  assert.throws(() => decryptCassette(envelope, { key: KEY, now: afterExpiry }), (error) => error.code === 'CASSETTE_EXPIRED');
  assert.deepEqual(decryptCassette(envelope, { key: KEY, now: new Date('2026-12-31T10:00:00.000Z') }).name, 'authorized-cassette', '到期瞬间仍有效');
  assert.throws(() => encryptCassette(makePayload(), { key: KEY, authorization: approval({ ttl_seconds: 0 }) }), (error) => error.code === 'CASSETTE_TTL_INVALID');
  assert.throws(() => encryptCassette(makePayload(), { key: KEY, authorization: approval({ approved_at: 'not-a-date' }) }), (error) => error.code === 'CASSETTE_TTL_INVALID');
  assert.throws(() => encryptCassette(makePayload(), { key: KEY, authorization: approval({ approved: false }) }), (error) => error.code === 'CASSETTE_NOT_AUTHORIZED');
});

test('[AC-007.2] runCiCheck 使用授权 Cassette：指纹命中执行、失配/过期/错钥一律 exit 2 且绝不回退真实模型；CLI 黑盒', () => {
  const payload = makePayload();
  const envelope = encryptCassette(payload, { key: KEY, authorization: approval(), now: NOW });

  const ok = runCiCheck({ envelope, cassetteKey: KEY, now: NOW, pipelineHash: 'ci-pipe-77' });
  assert.equal(ok.exit_code, 0);
  assert.equal(ok.mode, 'authorized_cassette');
  assert.equal(ok.actor_hash, 'ci_runner:ci-pipe-77');
  assert.equal(ok.capability.model_calls, 0);
  assert.equal(ok.capability.network_calls, 0);

  assert.throws(() => runCiCheck({ envelope, cassetteKey: KEY, now: new Date('2026-12-31T11:30:00.000Z') }), (error) => error.code === 'CASSETTE_EXPIRED' && error.exitCode === 2);
  assert.throws(() => runCiCheck({ envelope, cassetteKey: Buffer.from('c'.repeat(64), 'hex'), now: NOW }), (error) => error.code === 'CASSETTE_AUTH_FAILED' && error.exitCode === 2);
  assert.throws(() => runCiCheck({ envelope, now: NOW }), (error) => error.code === 'CASSETTE_KEY_MISSING' && error.exitCode === 2);
  const tampered = { ...envelope, authorization: { ...envelope.authorization, approved: false } };
  assert.throws(() => runCiCheck({ envelope: tampered, cassetteKey: KEY, now: NOW }), (error) => error.code === 'CASSETTE_NOT_AUTHORIZED' && error.exitCode === 2);

  const mismatchPayload = makePayload('req_0123456789abcdef0123456789abcdef');
  const mismatchEnvelope = encryptCassette(mismatchPayload, { key: KEY, authorization: approval(), now: NOW });
  assert.throws(() => runCiCheck({ envelope: mismatchEnvelope, cassetteKey: KEY, now: NOW }), (error) => error.code === 'FINGERPRINT_MISMATCH' && error.exitCode === 2);

  const runnerSource = fs.readFileSync(path.join(ROOT, 'src/ci/stub-runner.mjs'), 'utf8') + fs.readFileSync(path.join(ROOT, 'src/ci/cassette.mjs'), 'utf8');
  assert.equal(runnerSource.includes('fetch('), false, 'Cassette/Stub 运行器不得有任何真实模型网络回退路径');
  for (const weak of ['aes-256-cbc', 'createCipher(', "createHash('md5')", 'des-']) {
    assert.equal(fs.readFileSync(path.join(ROOT, 'src/ci/cassette.mjs'), 'utf8').includes(weak), false, `cassette.mjs 不得包含弱算法 ${weak}`);
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gw-cassette-'));
  try {
    const cassettePath = path.join(tmp, 'case.cassette.json');
    const keyPath = path.join(tmp, 'cassette.key');
    fs.writeFileSync(cassettePath, JSON.stringify(envelope), 'utf8');
    fs.writeFileSync(keyPath, `${KEY_HEX}\n`, 'utf8');
    const cliOk = spawnSync(process.execPath, [CLI, 'ci', 'check', '--cassette', cassettePath, '--key-file', keyPath, '--root', tmp, '--pipeline-hash', 'cli-pipe'], { encoding: 'utf8', timeout: 15000 });
    assert.equal(cliOk.status, 0, cliOk.stderr);
    const parsed = JSON.parse(cliOk.stdout);
    assert.equal(parsed.mode, 'authorized_cassette');
    assert.equal(parsed.actor_hash, 'ci_runner:cli-pipe');

    const expiredEnvelope = encryptCassette(payload, { key: KEY, authorization: { ...approval(), approved_at: '2026-12-20T09:00:00.000Z', ttl_seconds: 60 }, now: new Date('2026-12-20T09:00:00.000Z') });
    const expiredPath = path.join(tmp, 'expired.cassette.json');
    fs.writeFileSync(expiredPath, JSON.stringify(expiredEnvelope), 'utf8');
    const cliExpired = spawnSync(process.execPath, [CLI, 'ci', 'check', '--cassette', expiredPath, '--key-file', keyPath, '--root', tmp], { encoding: 'utf8', timeout: 15000 });
    assert.equal(cliExpired.status, 2);
    assert.ok(cliExpired.stderr.includes('CASSETTE_EXPIRED'));

    const mismatchPath = path.join(tmp, 'mismatch.cassette.json');
    fs.writeFileSync(mismatchPath, JSON.stringify(mismatchEnvelope), 'utf8');
    const cliMismatch = spawnSync(process.execPath, [CLI, 'ci', 'check', '--cassette', mismatchPath, '--key-file', keyPath, '--root', tmp], { encoding: 'utf8', timeout: 15000 });
    assert.equal(cliMismatch.status, 2);
    assert.ok(cliMismatch.stderr.includes('FINGERPRINT_MISMATCH'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
