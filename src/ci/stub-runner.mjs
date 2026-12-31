/**
 * 观微（Guanwei）M1 — 纯本地 CLI/CI 回归卡点运行器（ADR-007 / ADR-009 / 架构 §6.5）。
 *
 * - 完全离线纯本地执行：不依赖服务端、不等待 45s 静默窗口、不发起任何网络请求、不调用真实模型；
 * - 默认多响应 Synthetic Stub：按请求指纹匹配，支持同一指纹按序返回多条响应；
 * - 可选本地授权加密 Cassette（AES-256-GCM，见 cassette.mjs），解密后按同一运行器执行；
 * - 退出码：0 全部断言通过且无阻断级诊断；1 断言失败或命中阻断级规则（severity=high）；
 *   2 配置错误 / 指纹未命中 / 夹具校验失败 / Cassette 授权或认证失败（抛 CiError/CassetteError）。
 *
 * 诚实能力边界（写入输出）：Stub 仅验证工具适配、Schema 序列化、参数校验、错误处理、超时重试与断言本身，
 * 不验证模型驱动的分支选择与多轮推理路径。
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import { computeRequestFingerprint, deepEqual } from './request-fingerprint.mjs';
import { CassetteError, decryptCassette } from './cassette.mjs';
import { computeCiActorHash } from '../config/actor.mjs';
import { runM1Diagnostics } from '../diagnostics/diagnostics.mjs';

export const STUB_CAPABILITY_STATEMENT =
  '多响应 Synthetic Stub 仅验证工具适配、Schema 序列化、参数校验、错误处理、超时重试与断言本身；不验证模型驱动的分支选择与多轮推理路径。';

export const ASSERTION_TYPES = Object.freeze(['equals', 'contains', 'not_contains', 'tool_call_count', 'status']);
const MATCH_FIELDS = ['model', 'prompt_template_hash', 'rendered_prompt_hash', 'tool_schema_hash', 'adapter_version'];

export class CiError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'CiError';
    this.code = code;
    this.exitCode = 2;
  }
}

export function computePipelineHash({ codeCommit = null, promptTemplateHash = null, renderedPromptHash = null, agentConfigHash = null, toolSchemaHash = null } = {}) {
  const material = `${codeCommit || 'nogit'}|${promptTemplateHash || ''}|${renderedPromptHash || ''}|${agentConfigHash || ''}|${toolSchemaHash || ''}`;
  return crypto.createHash('sha256').update(material, 'utf8').digest('hex').slice(0, 12);
}

export function validateFixture(fixture, { label = 'fixture' } = {}) {
  if (!fixture || typeof fixture !== 'object' || Array.isArray(fixture)) throw new CiError('FIXTURE_INVALID', `${label} 必须为 JSON 对象`);
  if (fixture.version !== 1) throw new CiError('FIXTURE_INVALID', `${label} 版本必须为 1`);
  if (!Array.isArray(fixture.stubs) || fixture.stubs.length === 0) throw new CiError('FIXTURE_INVALID', `${label} 缺少 stubs 响应脚本`);
  for (let i = 0; i < fixture.stubs.length; i += 1) {
    const stub = fixture.stubs[i];
    if (!stub || typeof stub !== 'object' || !stub.match || typeof stub.match !== 'object') {
      throw new CiError('FIXTURE_INVALID', `${label} stubs[${i}] 缺少 match`);
    }
    if (!Array.isArray(stub.responses) || stub.responses.length === 0) {
      throw new CiError('FIXTURE_INVALID', `${label} stubs[${i}] 缺少 responses`);
    }
    for (const response of stub.responses) {
      if (!response || typeof response !== 'object' || Array.isArray(response)) {
        throw new CiError('FIXTURE_INVALID', `${label} stubs[${i}].responses 必须为对象数组`);
      }
    }
  }
  if (!Array.isArray(fixture.cases) || fixture.cases.length === 0) throw new CiError('FIXTURE_INVALID', `${label} 缺少 cases`);
  fixture.cases.forEach((caseDef, index) => {
    if (!caseDef || typeof caseDef.id !== 'string' || !caseDef.id) throw new CiError('FIXTURE_INVALID', `${label} cases[${index}] 缺少 id`);
    if (!Array.isArray(caseDef.requests) || caseDef.requests.length === 0) throw new CiError('FIXTURE_INVALID', `${label} 用例 ${caseDef.id} 缺少 requests`);
    if (!Array.isArray(caseDef.assertions) || caseDef.assertions.length === 0) throw new CiError('FIXTURE_INVALID', `${label} 用例 ${caseDef.id} 缺少 assertions`);
    caseDef.assertions.forEach((assertion, aIndex) => {
      if (!assertion || typeof assertion !== 'object' || typeof assertion.id !== 'string' || !assertion.id) {
        throw new CiError('FIXTURE_INVALID', `${label} 用例 ${caseDef.id} assertions[${aIndex}] 缺少 id`);
      }
      if (!ASSERTION_TYPES.includes(assertion.type)) {
        throw new CiError('FIXTURE_INVALID', `${label} 断言 ${assertion.id} 类型不受支持: ${String(assertion.type)}`);
      }
      if (assertion.type !== 'tool_call_count' && assertion.type !== 'status' && (typeof assertion.path !== 'string' || !assertion.path)) {
        throw new CiError('FIXTURE_INVALID', `${label} 断言 ${assertion.id} 缺少 path`);
      }
    });
  });
  return fixture;
}

export function loadFixtureFile(fixturePath) {
  let text;
  try {
    text = fs.readFileSync(fixturePath, 'utf8');
  } catch (error) {
    throw new CiError('FIXTURE_NOT_FOUND', `无法读取夹具文件：${error.code || 'UNKNOWN'}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new CiError('FIXTURE_INVALID', '夹具文件不是合法 JSON');
  }
  return validateFixture(parsed, { label: fixturePath });
}

export function loadCassetteEnvelopeFile(cassettePath) {
  let text;
  try {
    text = fs.readFileSync(cassettePath, 'utf8');
  } catch (error) {
    throw new CiError('CASSETTE_NOT_FOUND', `无法读取 Cassette 文件：${error.code || 'UNKNOWN'}`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new CiError('CASSETTE_INVALID', 'Cassette 文件不是合法 JSON');
  }
}

export function matchStub(stub, request) {
  const match = stub.match || {};
  const fingerprint = computeRequestFingerprint(request);
  if (match.fingerprint !== undefined && match.fingerprint !== fingerprint) return null;
  for (const field of MATCH_FIELDS) {
    if (match[field] !== undefined && match[field] !== request[field]) return null;
  }
  if (match.params !== undefined && !deepEqual(match.params, request.params ?? {})) return null;
  if (match.request !== undefined && !deepEqual(match.request, request.request ?? {})) return null;
  return fingerprint;
}

export function resolvePath(obj, pathText) {
  const parts = String(pathText || '').split('.').filter(Boolean);
  let current = obj;
  for (const part of parts) {
    if (current === null || current === undefined) return undefined;
    if (Array.isArray(current) && part === 'length') {
      current = current.length;
    } else {
      current = current[part];
    }
  }
  return current;
}

export function evaluateAssertion(assertion, response) {
  if (assertion.type === 'status') {
    const actual = assertion.path ? resolvePath(response, assertion.path) : response.status;
    return { passed: actual === assertion.expected, actual };
  }
  if (assertion.type === 'tool_call_count') {
    const calls = resolvePath(response, 'tool_calls') ?? resolvePath(response, 'output.tool_calls');
    const count = Array.isArray(calls) ? calls.length : -1;
    return { passed: count === assertion.expected, actual: count };
  }
  const actual = resolvePath(response, assertion.path);
  if (assertion.type === 'equals') {
    return { passed: deepEqual(actual, assertion.expected), actual };
  }
  if (assertion.type === 'contains') {
    return { passed: typeof actual === 'string' && actual.includes(String(assertion.expected)), actual: typeof actual === 'string' ? actual.slice(0, 120) : actual };
  }
  if (assertion.type === 'not_contains') {
    return { passed: typeof actual === 'string' && !actual.includes(String(assertion.expected)), actual: typeof actual === 'string' ? actual.slice(0, 120) : actual };
  }
  return { passed: false, actual };
}

/**
 * 运行纯本地 CI 回归检查。
 * @param {object} options
 * @param {object} [options.fixture] 明文夹具（Synthetic Stub）
 * @param {object} [options.envelope] 加密 Cassette 信封（与 cassetteKey 搭配）
 * @param {string|Buffer} [options.cassetteKey] Cassette 密钥
 * @param {object|object[]} [options.trace] 可选归一化 Trace（用于内置诊断规则阻断）
 * @param {Date} [options.now] 用于 TTL 判定
 * @param {string} [options.pipelineHash] CI pipeline_hash（默认 local）
 */
export function runCiCheck(options = {}) {
  const { fixture, envelope, cassetteKey, trace, now = new Date(), pipelineHash = 'local', diagnosticsOptions = {} } = options;
  if (!fixture && !envelope) throw new CiError('NO_FIXTURE', '必须提供 --stub 夹具或 --cassette 加密 Cassette');
  let payload = fixture;
  let mode = 'synthetic_stub';
  if (envelope) {
    if (!cassetteKey) throw new CassetteError('CASSETTE_KEY_MISSING', '使用加密 Cassette 时必须提供本地密钥（--key-file 或 GUANWEI_CASSETTE_KEY）');
    payload = decryptCassette(envelope, { key: cassetteKey, now });
    validateFixture(payload, { label: 'cassette' });
    if (typeof payload.fingerprint === 'string' && payload.fingerprint) {
      const matchedCase = payload.cases.some((caseDef) => computeRequestFingerprint(caseDef.requests[0]) === payload.fingerprint);
      if (!matchedCase) {
        const firstFp = computeRequestFingerprint(payload.cases[0].requests[0]);
        throw new CassetteError('FINGERPRINT_MISMATCH', `Cassette 指纹 ${payload.fingerprint} 未命中任何用例请求（首个请求指纹 ${firstFp}）：硬失败（绝不回退真实模型）`);
      }
    }
    mode = 'authorized_cassette';
  } else {
    validateFixture(payload);
  }

  const consumption = new Map();
  const caseResults = [];
  for (const caseDef of payload.cases) {
    const outputs = [];
    for (const request of caseDef.requests) {
      const fingerprint = computeRequestFingerprint(request);
      let matchedIndex = -1;
      for (let i = 0; i < payload.stubs.length; i += 1) {
        if (matchStub(payload.stubs[i], request)) {
          matchedIndex = i;
          break;
        }
      }
      if (matchedIndex === -1) {
        throw new CiError('FINGERPRINT_MISMATCH', `用例 ${caseDef.id} 的请求指纹 ${fingerprint} 未命中任何响应脚本：硬失败（绝不回退真实模型）`);
      }
      const stub = payload.stubs[matchedIndex];
      const used = consumption.get(matchedIndex) || 0;
      if (used >= stub.responses.length) {
        throw new CiError('RESPONSE_EXHAUSTED', `用例 ${caseDef.id} 的第 ${used + 1} 次同指纹调用超出脚本响应条数（${stub.responses.length}）`);
      }
      consumption.set(matchedIndex, used + 1);
      outputs.push({ request_fingerprint: fingerprint, response: stub.responses[used] });
    }
    const failures = [];
    for (const assertion of caseDef.assertions) {
      const lastResponse = outputs.length ? outputs[outputs.length - 1].response : {};
      const outcome = evaluateAssertion(assertion, lastResponse);
      if (!outcome.passed) {
        failures.push({ assertion_id: assertion.id, type: assertion.type, path: assertion.path || null, expected: assertion.expected ?? null, actual: outcome.actual ?? null });
      }
    }
    caseResults.push({
      id: caseDef.id,
      passed: failures.length === 0,
      request_fingerprints: outputs.map((item) => item.request_fingerprint),
      responses_count: outputs.length,
      failures
    });
  }

  let diagnostics = [];
  let missingEvidence = [];
  if (trace) {
    const diag = runM1Diagnostics(
      { trace_id: trace.trace_id || trace.traceId || null, spans: Array.isArray(trace) ? trace : trace.spans || [] },
      diagnosticsOptions
    );
    diagnostics = diag.diagnostics;
    missingEvidence = diag.missing_evidence;
  }
  const blocking = diagnostics.filter((d) => d.severity === 'high');
  const failedCases = caseResults.filter((item) => !item.passed);
  const exitCode = failedCases.length > 0 || blocking.length > 0 ? 1 : 0;

  return {
    exit_code: exitCode,
    passed: exitCode === 0,
    mode,
    actor_hash: computeCiActorHash(pipelineHash),
    pipeline_hash: pipelineHash,
    cases: caseResults,
    failed_case_count: failedCases.length,
    diagnostics,
    blocking_diagnostic_count: blocking.length,
    missing_evidence: missingEvidence,
    capability: {
      statement: STUB_CAPABILITY_STATEMENT,
      deterministic: true,
      model_calls: 0,
      network_calls: 0,
      waits_for_quiescence: false,
      waited_quiescence_ms: 0
    }
  };
}
