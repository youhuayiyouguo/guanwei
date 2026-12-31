import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { computeRequestFingerprint, canonicalRequest, deepEqual } from '../src/ci/request-fingerprint.mjs';
import {
  CiError,
  STUB_CAPABILITY_STATEMENT,
  computePipelineHash,
  evaluateAssertion,
  matchStub,
  resolvePath,
  runCiCheck,
  validateFixture
} from '../src/ci/stub-runner.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CLI = path.join(ROOT, 'bin', 'guanwei.mjs');

const REQUEST = {
  model: 'claude-sonnet-4',
  params: { temperature: 0, max_tokens: 1024 },
  prompt_template_hash: 'sha256:tmpl-a',
  rendered_prompt_hash: 'sha256:render-b',
  tool_schema_hash: 'sha256:tools-c',
  request: { messages: [{ role: 'user', text: 'read tool' }], tools: ['read_file'] }
};
const REQUEST_FP = computeRequestFingerprint(REQUEST);

function makeFixture(overrides = {}) {
  return {
    version: 1,
    name: 'demo-stub-fixture',
    stubs: [
      {
        match: { fingerprint: REQUEST_FP },
        responses: [
          { status: 'ok', output: { step: 1, text: 'calling read_file' }, tool_calls: [{ name: 'read_file', arguments: { path_hash: 'h1' } }] },
          { status: 'ok', output: { step: 2, text: 'final answer ready' }, tool_calls: [] }
        ]
      }
    ],
    cases: [
      {
        id: 'multi-response-happy-path',
        requests: [REQUEST, { ...REQUEST }],
        assertions: [
          { id: 'A1-final-status', type: 'status', expected: 'ok' },
          { id: 'A2-final-text', type: 'contains', path: 'output.text', expected: 'final answer' },
          { id: 'A3-no-more-tools', type: 'tool_call_count', expected: 0 }
        ]
      }
    ],
    ...overrides
  };
}

test('[AC-007.1] 请求指纹与多响应 Stub：按指纹顺序匹配多条响应，断言通过退出码 0 且含诚实能力声明', () => {
  assert.match(REQUEST_FP, /^req_[0-9a-f]{32}$/);
  assert.equal(computeRequestFingerprint(REQUEST), REQUEST_FP, '同请求指纹确定性一致');
  assert.notEqual(computeRequestFingerprint({ ...REQUEST, model: 'claude-haiku' }), REQUEST_FP);
  assert.notEqual(computeRequestFingerprint({ ...REQUEST, prompt_template_hash: 'sha256:other' }), REQUEST_FP);
  assert.notEqual(computeRequestFingerprint({ ...REQUEST, rendered_prompt_hash: 'sha256:other' }), REQUEST_FP);
  assert.notEqual(computeRequestFingerprint({ ...REQUEST, tool_schema_hash: 'sha256:other' }), REQUEST_FP);
  assert.deepEqual(canonicalRequest(REQUEST).params, { temperature: 0, max_tokens: 1024 });
  assert.equal(deepEqual({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] }), true);
  assert.equal(deepEqual({ a: 1 }, { a: 2 }), false);

  const fixture = makeFixture();
  const first = runCiCheck({ fixture, pipelineHash: 'pipe123' });
  assert.equal(first.exit_code, 0);
  assert.equal(first.passed, true);
  assert.equal(first.mode, 'synthetic_stub');
  assert.equal(first.actor_hash, 'ci_runner:pipe123');
  assert.equal(first.pipeline_hash, 'pipe123');
  assert.equal(first.cases.length, 1);
  assert.equal(first.cases[0].passed, true);
  assert.equal(first.cases[0].responses_count, 2);
  assert.deepEqual(first.cases[0].request_fingerprints, [REQUEST_FP, REQUEST_FP]);
  assert.equal(first.capability.statement, STUB_CAPABILITY_STATEMENT);
  assert.ok(first.capability.statement.includes('不验证模型驱动的分支选择'));
  assert.equal(first.capability.deterministic, true);
  assert.equal(first.capability.model_calls, 0);
  assert.equal(first.capability.network_calls, 0);
  assert.equal(first.capability.waits_for_quiescence, false);
  assert.equal(first.capability.waited_quiescence_ms, 0);
  const second = runCiCheck({ fixture, pipelineHash: 'pipe123' });
  assert.deepEqual(second, first, '多次运行结果必须确定性一致');
  assert.equal(evaluateAssertion({ type: 'equals', path: 'output.step', expected: 1 }, { output: { step: 1 } }).passed, true);
  assert.equal(resolvePath({ output: { list: [1, 2] } }, 'output.list.length'), 2);
});

test('[AC-007.1] 退出码语义：断言失败或命中阻断级规则退出 1，指纹未命中/夹具非法退出 2（抛错）', () => {
  const failingAssertion = makeFixture({
    cases: [
      {
        id: 'assert-fail',
        requests: [REQUEST],
        assertions: [{ id: 'A1', type: 'equals', path: 'output.step', expected: 999 }]
      }
    ]
  });
  const failed = runCiCheck({ fixture: failingAssertion, pipelineHash: 'p1' });
  assert.equal(failed.exit_code, 1);
  assert.equal(failed.passed, false);
  assert.equal(failed.failed_case_count, 1);
  assert.equal(failed.cases[0].failures[0].assertion_id, 'A1');
  assert.equal(failed.cases[0].failures[0].expected, 999);
  assert.equal(failed.cases[0].failures[0].actual, 1);

  const blockingTrace = {
    trace_id: 'a'.repeat(32),
    spans: [
      { span_id: '1'.repeat(16), kind: 'tool', name: 'edit', tool_name: 'edit_file', status: 'error', error_category: 'TS2345', started_at: '2026-12-31T10:00:00.000Z', duration_ms: 100 },
      { span_id: '2'.repeat(16), kind: 'tool', name: 'edit', tool_name: 'edit_file', status: 'error', error_category: 'TS2345', started_at: '2026-12-31T10:00:01.000Z', duration_ms: 100 },
      { span_id: '3'.repeat(16), kind: 'tool', name: 'edit', tool_name: 'edit_file', status: 'error', error_category: 'TS2345', started_at: '2026-12-31T10:00:02.000Z', duration_ms: 100 }
    ]
  };
  const blocked = runCiCheck({ fixture: makeFixture(), trace: blockingTrace, pipelineHash: 'p1' });
  assert.equal(blocked.exit_code, 1, '命中阻断级规则应退出 1');
  assert.equal(blocked.blocking_diagnostic_count, 1);
  assert.equal(blocked.diagnostics[0].rule_id, 'REPEAT_FAILURE_LOOP');

  const warnOnlyTrace = {
    trace_id: 'b'.repeat(32),
    spans: [0, 1000, 2000].map((offset, i) => ({
      span_id: `${i + 1}`.repeat(16),
      kind: 'tool',
      name: 'read_file',
      status: 'ok',
      started_at: new Date(Date.UTC(2026, 11, 31, 10, 0, 0) + offset).toISOString(),
      duration_ms: 50,
      attributes: { anonymous_file_id: 'hash-x' }
    }))
  };
  const warnOnly = runCiCheck({ fixture: makeFixture(), trace: warnOnlyTrace, pipelineHash: 'p1' });
  assert.equal(warnOnly.exit_code, 0, '仅 medium 告警不阻断');
  assert.equal(warnOnly.diagnostics.length, 1);
  assert.equal(warnOnly.diagnostics[0].rule_id, 'REPEATED_FILE_OR_FANOUT');

  const mismatchReq = { ...REQUEST, rendered_prompt_hash: 'sha256:changed-render' };
  const mismatchFixture = makeFixture({ cases: [{ id: 'fp-miss', requests: [mismatchReq], assertions: [{ id: 'A1', type: 'status', expected: 'ok' }] }] });
  assert.throws(() => runCiCheck({ fixture: mismatchFixture }), (error) => error instanceof CiError && error.code === 'FINGERPRINT_MISMATCH' && error.exitCode === 2);

  const noMatchStub = { match: { model: 'claude-haiku' }, responses: [{ status: 'ok', output: { step: 1, text: 'final answer' } }] };
  const subsetFixture = makeFixture({ stubs: [noMatchStub] });
  assert.equal(matchStub(noMatchStub, { ...REQUEST }), null, '子匹配字段不一致时不得命中');
  assert.throws(() => runCiCheck({ fixture: subsetFixture }), (error) => error.code === 'FINGERPRINT_MISMATCH');

  const exhausted = makeFixture({ cases: [{ id: 'too-many', requests: [REQUEST, REQUEST, REQUEST], assertions: [{ id: 'A1', type: 'status', expected: 'ok' }] }] });
  assert.throws(() => runCiCheck({ fixture: exhausted }), (error) => error.code === 'RESPONSE_EXHAUSTED' && error.exitCode === 2);

  for (const bad of [null, {}, { version: 2, stubs: [], cases: [] }, makeFixture({ stubs: [] }), makeFixture({ cases: [] }), makeFixture({ cases: [{ id: 'x', requests: [REQUEST], assertions: [] }] }), makeFixture({ cases: [{ id: 'x', requests: [REQUEST], assertions: [{ id: 'a', type: 'unknown-kind', path: 'x' }] }] }), makeFixture({ cases: [{ id: 'x', requests: [REQUEST], assertions: [{ id: 'a', type: 'equals', expected: 1 }] }] })]) {
    assert.throws(() => validateFixture(bad), (error) => error instanceof CiError && error.code === 'FIXTURE_INVALID' && error.exitCode === 2);
  }
  assert.throws(() => runCiCheck({}), (error) => error.code === 'NO_FIXTURE');
});

test('[AC-007.1] 纯本地无网络：运行期不调用 fetch/HTTP/子进程，CI 身份固定 ci_runner:<pipeline_hash>', () => {
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = () => {
    fetchCalls += 1;
    throw new Error('network is forbidden in ci check');
  };
  try {
    const started = Date.now();
    const result = runCiCheck({ fixture: makeFixture(), pipelineHash: 'abc123' });
    const elapsed = Date.now() - started;
    assert.equal(result.exit_code, 0);
    assert.equal(fetchCalls, 0, 'ci check 不得发起任何网络请求');
    assert.equal(elapsed < 2000, true, `纯本地运行应立即完成而不等待 45s 静默窗口，实际 ${elapsed}ms`);
    assert.equal(result.actor_hash, 'ci_runner:abc123');
    assert.equal(result.actor_hash.includes('@'), false, 'CI 身份不得包含 commit author 邮箱');
    assert.equal(result.capability.waited_quiescence_ms, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
  const runnerSource = fs.readFileSync(path.join(ROOT, 'src/ci/stub-runner.mjs'), 'utf8');
  for (const forbidden of ['fetch(', 'node:http', 'node:https', 'node:net', 'node:child_process', 'XMLHttpRequest']) {
    assert.equal(runnerSource.includes(forbidden), false, `ci runner 不得包含网络/子进程调用 ${forbidden}`);
  }
  const hashA = computePipelineHash({ codeCommit: 'abc1234', promptTemplateHash: 'sha256:t', toolSchemaHash: 'sha256:s' });
  assert.match(hashA, /^[0-9a-f]{12}$/);
  assert.notEqual(hashA, computePipelineHash({ codeCommit: 'abc1234', promptTemplateHash: 'sha256:t2', toolSchemaHash: 'sha256:s' }));
  const src = fs.readFileSync(path.join(ROOT, 'src/ci/request-fingerprint.mjs'), 'utf8');
  assert.equal(src.includes('fetch('), false);
});

test('[AC-007.1] CLI 黑盒：guanwei ci check 退出码 0/1/2、JSON 输出结构、--pipeline-hash 与错误码', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gw-ci-'));
  try {
    const fixturePath = path.join(tmp, 'stub.json');
    fs.writeFileSync(fixturePath, JSON.stringify(makeFixture()), 'utf8');
    const ok = spawnSync(process.execPath, [CLI, 'ci', 'check', '--stub', fixturePath, '--root', tmp, '--pipeline-hash', 'pipe-cli-01'], { encoding: 'utf8', timeout: 15000 });
    assert.equal(ok.status, 0, ok.stderr);
    const okJson = JSON.parse(ok.stdout);
    assert.equal(okJson.exit_code, 0);
    assert.equal(okJson.actor_hash, 'ci_runner:pipe-cli-01');
    assert.equal(okJson.capability.waited_quiescence_ms, 0);

    const failFixturePath = path.join(tmp, 'fail.json');
    fs.writeFileSync(failFixturePath, JSON.stringify(makeFixture({ cases: [{ id: 'fail', requests: [REQUEST], assertions: [{ id: 'A1', type: 'equals', path: 'output.step', expected: 42 }] }] })), 'utf8');
    const fail = spawnSync(process.execPath, [CLI, 'ci', 'check', '--stub', failFixturePath, '--root', tmp, '--pipeline-hash', 'pipe-cli-01'], { encoding: 'utf8', timeout: 15000 });
    assert.equal(fail.status, 1, `断言失败应退出 1，stderr=${fail.stderr}`);
    assert.equal(JSON.parse(fail.stdout).exit_code, 1);

    const tracePath = path.join(tmp, 'trace.json');
    fs.writeFileSync(tracePath, JSON.stringify({ trace_id: 'a'.repeat(32), spans: [0, 1, 2].map((i) => ({ span_id: `${i + 1}`.repeat(16), kind: 'tool', name: 'edit', tool_name: 'edit_file', status: 'error', error_category: 'TS2345', started_at: `2026-12-31T10:00:0${i}.000Z`, duration_ms: 100 })) }), 'utf8');
    const blocked = spawnSync(process.execPath, [CLI, 'ci', 'check', '--stub', fixturePath, '--trace', tracePath, '--root', tmp, '--pipeline-hash', 'p'], { encoding: 'utf8', timeout: 15000 });
    assert.equal(blocked.status, 1);
    assert.equal(JSON.parse(blocked.stdout).blocking_diagnostic_count, 1);

    const badJsonPath = path.join(tmp, 'bad.json');
    fs.writeFileSync(badJsonPath, '{not-json', 'utf8');
    const bad = spawnSync(process.execPath, [CLI, 'ci', 'check', '--stub', badJsonPath, '--root', tmp], { encoding: 'utf8', timeout: 15000 });
    assert.equal(bad.status, 2);
    assert.ok(bad.stderr.includes('FIXTURE_INVALID'));
    const missing = spawnSync(process.execPath, [CLI, 'ci', 'check', '--stub', path.join(tmp, 'nope.json'), '--root', tmp], { encoding: 'utf8', timeout: 15000 });
    assert.equal(missing.status, 2);
    assert.ok(missing.stderr.includes('FIXTURE_NOT_FOUND'));
    const noArgs = spawnSync(process.execPath, [CLI, 'ci', 'check'], { encoding: 'utf8', timeout: 15000 });
    assert.equal(noArgs.status, 2);
    assert.ok(noArgs.stderr.includes('NO_FIXTURE'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
