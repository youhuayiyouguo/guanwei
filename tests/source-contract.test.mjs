import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validateSource,
  createLocalHttpSource,
  assertLoopbackBaseUrl,
  isAllowedCorsOrigin,
  createErrorEnvelope,
  SourceError,
  SOURCE_KINDS,
  LOCAL_HTTP_CONTRACT
} from '../web/src/sources/source-contract.mjs';
import { createStaticSource } from '../web/src/sources/static-source.mjs';
import { DATASET, PRICING_TABLE, DATASET_VERSION } from '../web/src/data.mjs';
import { runDiagnostics, RULE_IDS } from '../web/src/core/diagnostics.mjs';
import { buildTraceTree } from '../web/src/core/trace-tree.mjs';
import { UNPARSED_META_FIELDS } from '../web/src/core/redaction.mjs';

test('[AC-006.1] DataSource 契约校验与 local-http 回环/超时/错误信封约定', async () => {
  const bad = validateSource({ kind: '', version: '', listProjects: () => [] });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.length >= 3);

  assert.throws(() => assertLoopbackBaseUrl('http://evil.example.com:4318'), (err) => err instanceof SourceError && err.code === 'NON_LOOPBACK_HOST');
  assert.throws(() => assertLoopbackBaseUrl('https://127.0.0.1:4318'), (err) => err instanceof SourceError && err.code === 'NON_LOOPBACK_PROTOCOL');
  assert.throws(() => assertLoopbackBaseUrl('not a url'), (err) => err instanceof SourceError && err.code === 'INVALID_BASE_URL');
  assert.equal(assertLoopbackBaseUrl('http://127.0.0.1:4318').hostname, '127.0.0.1');
  assert.equal(isAllowedCorsOrigin('http://127.0.0.1:4318'), true);
  assert.equal(isAllowedCorsOrigin('https://evil.example'), false);
  assert.equal(LOCAL_HTTP_CONTRACT.loopbackOnly, true);
  assert.deepEqual([...LOCAL_HTTP_CONTRACT.corsAllowlist], ['http://127.0.0.1']);
  assert.deepEqual(createErrorEnvelope('X', 'bad'), { ok: false, error: { code: 'X', message: 'bad' } });

  assert.throws(() => createLocalHttpSource({ baseUrl: 'http://192.168.1.9:4318' }), (err) => err.code === 'NON_LOOPBACK_HOST');
  assert.throws(() => createLocalHttpSource({ origin: 'https://evil.example' }), (err) => err.code === 'CORS_ORIGIN_NOT_ALLOWED');

  const calls = [];
  const fakeFetch = async (url, init) => {
    calls.push({ url: String(url), method: init.method, hasSignal: Boolean(init.signal) });
    return { ok: true, status: 200, json: async () => ({ data: [{ id: 'p1' }] }) };
  };
  const source = createLocalHttpSource({ baseUrl: 'http://127.0.0.1:4318', timeoutMs: 40, fetchImpl: fakeFetch });
  const valid = validateSource(source);
  assert.equal(valid.ok, true);
  assert.equal(source.kind, SOURCE_KINDS.LOCAL_HTTP);
  assert.equal(source.timeoutMs, 40);
  const projects = await source.listProjects();
  assert.deepEqual(projects, [{ id: 'p1' }]);
  assert.equal(calls[0].url, 'http://127.0.0.1:4318/api/projects');
  assert.equal(calls[0].method, 'GET');
  assert.equal(calls[0].hasSignal, true);

  const envelopeFetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ ok: false, error: { code: 'PROJECT_FORBIDDEN', message: 'no access' } })
  });
  const denied = createLocalHttpSource({ fetchImpl: envelopeFetch });
  await assert.rejects(() => denied.listRuns('p1'), (err) => err.code === 'PROJECT_FORBIDDEN');

  const hangingFetch = (_url, init) =>
    new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => {
        const abortError = new Error('aborted');
        abortError.name = 'AbortError';
        reject(abortError);
      });
    });
  const slow = createLocalHttpSource({ timeoutMs: 15, fetchImpl: hangingFetch });
  await assert.rejects(() => slow.getTrace('run_x'), (err) => err.code === 'TIMEOUT');
});

test('[AC-006.2] static-source 返回 static-demo 契约、Promise 与深拷贝隔离', async () => {
  const source = createStaticSource(DATASET);
  assert.equal(source.kind, 'static-demo');
  assert.match(source.version, /^\d+\.\d+\.\d+$/);
  assert.equal(validateSource(source).ok, true);

  const projectsPromise = source.listProjects();
  assert.equal(typeof projectsPromise.then, 'function');
  const projects = await projectsPromise;
  assert.equal(projects.length, 3);

  const runs1 = await source.listRuns('code-copilot');
  assert.ok(runs1.length >= 4);
  runs1[0].title = 'MUTATED_TITLE';
  runs1[0].spans[0].name = 'MUTATED_SPAN';
  const runs2 = await source.listRuns('code-copilot');
  assert.notEqual(runs2[0].title, 'MUTATED_TITLE');
  assert.notEqual(runs2[0].spans[0].name, 'MUTATED_SPAN');

  const trace = await source.getTrace('run_cc_lock_01');
  assert.equal(trace.id, 'run_cc_lock_01');
  assert.ok(Array.isArray(trace.spans));
  assert.equal(JSON.parse(JSON.stringify(trace)).id, trace.id);

  const evals = await source.listEvals('order-agent');
  assert.ok(Array.isArray(evals.cases));
  await assert.rejects(() => source.listRuns('no-such-project'), (err) => err.code === 'PROJECT_NOT_FOUND');
  await assert.rejects(() => source.getTrace('no-such-run'), (err) => err.code === 'TRACE_NOT_FOUND');
});

test('[AC-006.3] 合成数据集含 3 个项目并覆盖 4 类诊断、断链与 unparsed_meta 样例', async () => {
  assert.equal(DATASET.version, DATASET_VERSION);
  const source = createStaticSource(DATASET);
  const projects = await source.listProjects();
  const ids = projects.map((p) => p.id);
  assert.deepEqual(ids, ['code-copilot', 'order-agent', 'sql-analyst']);
  const names = projects.map((p) => p.name);
  assert.ok(names.some((n) => n.includes('代码研发助手')));
  assert.ok(names.some((n) => n.includes('订单客服智能体')));
  assert.ok(names.some((n) => n.includes('SQL 数据分析智能体')));

  const seenRules = new Set();
  let hasGap = false;
  let hasCycle = false;
  let hasUnparsedMeta = false;
  let hasUnpricedRun = false;
  let hasNullSpanAssertion = false;

  for (const project of DATASET.projects) {
    assert.ok(Array.isArray(project.runs) && project.runs.length >= 4);
    assert.ok(Array.isArray(project.evals.cases) && project.evals.cases.length >= 2);
    assert.ok(Array.isArray(project.pricing.rates) && project.pricing.rates.length >= 5);
    assert.ok(Array.isArray(project.assets) && project.assets.length >= 3);
    for (const run of project.runs) {
      if (run.cost === null) hasUnpricedRun = true;
      const spans = run.spans.map((span) => ({ ...span, traceId: run.id }));
      const diagnostics = runDiagnostics({ spans });
      for (const diag of diagnostics) seenRules.add(diag.ruleId);
      const tree = buildTraceTree(spans);
      if (tree.missingParents.length > 0) hasGap = true;
      if (tree.cycles.length > 0) hasCycle = true;
      if (run.spans.some((span) => span.unparsedMeta && span.unparsedMeta.entries.length > 0)) hasUnparsedMeta = true;
    }
    for (const evalCase of project.evals.cases) {
      if (evalCase.assertions.some((a) => a.spanId === null)) hasNullSpanAssertion = true;
    }
  }

  assert.deepEqual(
    [...seenRules].sort(),
    [
      RULE_IDS.LARGE_PAYLOAD,
      RULE_IDS.REPEAT_FAILURE_LOOP,
      RULE_IDS.SLOW_BOTTLENECK,
      RULE_IDS.TRACE_INCOMPLETE
    ].sort()
  );
  assert.equal(hasGap, true, '应包含断链缺口样例');
  assert.equal(hasCycle, true, '应包含循环引用样例');
  assert.equal(hasUnparsedMeta, true, '应包含 unparsed_meta 样例');
  assert.equal(hasUnpricedRun, true, '应包含未定价模型运行样例');
  assert.equal(hasNullSpanAssertion, true, '应包含无关联 Span 的断言样例');
  assert.equal(PRICING_TABLE.rates.some((r) => r.model === 'gw-internal-unpriced'), false);
});

test('[AC-006.4] 合成数据集合规扫描：零真实路径/凭据/内网域名，unparsed_meta 仅六字段', () => {
  const serialized = JSON.stringify(DATASET);
  const forbidden = [
    /\/Users\//,
    /\/home\//,
    /C:\\\\Users\\\\/,
    /AKIA[0-9A-Z]{16}/,
    /ghp_[A-Za-z0-9]{36}/,
    /sk-(?:live|proj|ant)-[A-Za-z0-9_-]{16,}/,
    /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
    /singularmedical/i,
    /wushuang/i
  ];
  for (const pattern of forbidden) {
    assert.equal(pattern.test(serialized), false, `命中禁止模式: ${pattern}`);
  }

  let metaCount = 0;
  for (const project of DATASET.projects) {
    for (const run of project.runs) {
      for (const span of run.spans) {
        if (!span.unparsedMeta) continue;
        for (const entry of span.unparsedMeta.entries) {
          metaCount += 1;
          assert.deepEqual(Object.keys(entry).sort(), [...UNPARSED_META_FIELDS].sort());
          assert.equal(typeof entry.byte_size, 'number');
          assert.ok(entry.byte_size > 0);
        }
      }
    }
  }
  assert.ok(metaCount >= 1, '应至少存在一条 unparsed_meta 样例');
});
