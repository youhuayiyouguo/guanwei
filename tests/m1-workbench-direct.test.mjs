import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEVICE_POLICY_LABEL,
  LOCAL_API_META_NAME,
  applyTraceDetailToRun,
  buildLocalProject,
  buildRedactionStats,
  computeSpanDepths,
  fetchJson,
  fetchLocalRegressions,
  fetchLocalTrace,
  fetchLocalTraces,
  isLocalApiAvailable,
  mapRegressionsToCases,
  mapSpansToWorkbench,
  mapTraceListItemToRun,
  mapUnparsedMeta
} from '../web/src/local-source.mjs';
import { fmtCost } from '../web/src/app.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const WEB = path.join(ROOT, 'web', 'src');
const read = (rel) => fs.readFileSync(path.join(WEB, rel), 'utf8');

const TRACE_ID = 'a'.repeat(32);

function detailFixture() {
  return {
    project_id: 'demo-proj',
    trace_id: TRACE_ID,
    summary: {
      trace_id: TRACE_ID,
      root_name: '修复支付回调幂等校验并发锁',
      started_at: '2026-12-31T10:00:00.000Z',
      span_count: 3,
      error_count: 1,
      status: 'error',
      actor_hash: 'actor_1234',
      code_commit: 'abc1234',
      git_dirty: true,
      session_id: 'conv_a'
    },
    truncation_count: 2,
    spans: [
      { span_id: '1'.repeat(16), parent_span_id: null, name: 'claude_code.interaction', kind: 'subagent', status: 'ok', started_at: '2026-12-31T10:00:00.000Z', duration_ms: 1000, model: null, tokens: {}, attributes: {}, unparsed_meta: null, field_sources: { kind: 'relay_enriched' }, time_inconsistency_ms: null },
      { span_id: '2'.repeat(16), parent_span_id: '1'.repeat(16), name: 'claude_code.llm_request', kind: 'llm', status: 'ok', started_at: '2026-12-31T10:00:00.500Z', duration_ms: 300, model: 'claude-sonnet-4', finish_reason: 'length', tokens: { input: 1000, output: 200, cache_read: 50, cache_write: 10, reasoning: 20 }, attributes: { 'gen_ai.request.model': 'claude-sonnet-4' }, unparsed_meta: null, time_inconsistency_ms: 0 },
      { span_id: '3'.repeat(16), parent_span_id: '2'.repeat(16), name: 'claude_code.tool', kind: 'tool', status: 'error', tool_name: 'edit_file', error_category: 'TS2345', started_at: '2026-12-31T10:00:00.250Z', duration_ms: 50, tokens: {}, attributes: { anonymous_file_id: 'h_abc' }, time_inconsistency_ms: 250, unparsed_meta: { adapter_version: 'guanwei-relay@1.0.0', parse_error_code: 'UNKNOWN_FIELDS_DROPPED', entries: [{ key_path: 'user_prompt', value_type: 'string', byte_size: 12, location: 'span.attributes', parse_error_code: 'SENSITIVE_KEY_STRIPPED', adapter_version: 'guanwei-relay@1.0.0' }] } }
    ],
    diagnostics: [
      { rule_id: 'FINISH_REASON_LENGTH', trigger: 'finish_reason_length', severity: 'high', span_ids: ['2'.repeat(16)], evidence_kind: '观测事实', confidence: 'fact', observed: {}, threshold: {}, summary: '长度截断' },
      { rule_id: 'REPEATED_FILE_OR_FANOUT', trigger: 'repeated_file_read', severity: 'medium', span_ids: ['3'.repeat(16)], evidence_kind: '观测事实', confidence: 'fact', observed: {}, threshold: {}, summary: '重复读文件' }
    ],
    missing_evidence: [],
    cost: { trace_id: TRACE_ID, currency: 'CNY', pricing_version: 'm1-test', amount: 0.042368, completeness: 'complete', missing: [], breakdown: [{ model: 'claude-sonnet-4' }] },
    time_inconsistency: { max_ms: 250, threshold_ms: 100, warnings: [{ span_id: '3'.repeat(16), time_inconsistency_ms: 250 }] },
    fingerprints: { prompt_template_hash: 'sha256:t', rendered_prompt_hash: null, code_commit: 'abc1234', git_dirty: true },
    device_policy: { name: 'per_device', label: DEVICE_POLICY_LABEL, actor_hash: 'actor_1234' }
  };
}

test('[AC-007.3] 本机数据源可用性检测与相对 API 请求：仅 meta=available 才视为可用，错误响应结构化抛出', async () => {
  assert.equal(LOCAL_API_META_NAME, 'guanwei-local-api');
  const makeDoc = (content) => ({ querySelector: (sel) => (sel.includes('guanwei-local-api') ? { getAttribute: () => content } : null) });
  assert.equal(isLocalApiAvailable(makeDoc('available')), true);
  assert.equal(isLocalApiAvailable(makeDoc('auto')), false);
  assert.equal(isLocalApiAvailable(makeDoc('')), false);
  assert.equal(isLocalApiAvailable(null), false);
  assert.equal(isLocalApiAvailable({}), false);

  const calls = [];
  const okFetch = async (url, init) => {
    calls.push({ url, init });
    return { ok: true, status: 200, json: async () => ({ items: [{ trace_id: TRACE_ID }], nextCursor: null, project_id: 'p' }) };
  };
  const list = await fetchLocalTraces({ limit: 10, cursor: 'abc', fetchImpl: okFetch });
  assert.equal(list.items.length, 1);
  assert.equal(calls[0].url, './api/traces?limit=10&cursor=abc');
  assert.equal(calls[0].init.method, 'GET');
  await fetchLocalTrace(TRACE_ID, { fetchImpl: okFetch });
  assert.equal(calls[1].url, `./api/traces/${TRACE_ID}`);
  await fetchLocalRegressions({ fetchImpl: okFetch });
  assert.equal(calls[2].url, './api/regressions');
  const noCursor = [];
  await fetchLocalTraces({ fetchImpl: async (url) => { noCursor.push(url); return { ok: true, status: 200, json: async () => ({ items: [] }) }; } });
  assert.equal(noCursor[0], './api/traces?limit=50');

  await assert.rejects(() => fetchJson('./api/health', { fetchImpl: async () => ({ ok: false, status: 404, json: async () => ({}) }) }), /HTTP 404/);
  await assert.rejects(() => fetchJson('./api/health', { fetchImpl: async () => { throw new Error('network down'); } }), /network down/);
  await assert.rejects(() => fetchJson('./api/health', { fetchImpl: null }), /fetch 不可用/);
  for (const [label, url] of calls.map((c) => ['call', c.url])) {
    assert.equal(/^https?:\/\//i.test(url), false, `${label} 必须为同源相对路径`);
    assert.equal(url.startsWith('./api/'), true);
  }
});

test('[AC-007.3] 真实 Trace 映射：Span 树深度、时间倒挂告警、诊断证据、unparsed_meta 脱敏审计与成本未定价', () => {
  const item = {
    trace_id: TRACE_ID,
    root_name: '修复支付回调幂等校验并发锁',
    started_at: '2026-12-31T10:00:00.000Z',
    status: 'error',
    error_count: 1,
    span_count: 3,
    git_dirty: true,
    actor_hash: 'actor_1234',
    code_commit: 'abc1234',
    duration_ms: 1000,
    total_tokens: { input: 1000, output: 200, cache_read: 50, cache_write: 10, reasoning: 20 },
    cost: { amount: 0.042368, currency: 'CNY', completeness: 'complete' },
    has_unparsed_meta: true,
    time_inconsistency_ms: 250,
    diagnostics_count: 2,
    blocking_diagnostics: 1
  };
  const run = mapTraceListItemToRun(item);
  assert.equal(run.isLocal, true);
  assert.equal(run.id, TRACE_ID);
  assert.equal(run.traceShortId, `tr_${TRACE_ID.slice(0, 8)}`);
  assert.equal(run.title, item.root_name);
  assert.equal(run.status, 'error');
  assert.equal(run.costCny, 0.042368);
  assert.equal(run.tokens, 1280);
  assert.equal(run.gitDirty, true);
  assert.equal(run.timeInconsistencyMs, 250);
  assert.equal(run.devicePolicyLabel, DEVICE_POLICY_LABEL);
  assert.equal(run.detailLoaded, false);
  assert.deepEqual(run.spans, []);

  applyTraceDetailToRun(run, detailFixture());
  assert.equal(run.detailLoaded, true);
  assert.equal(run.model, 'claude-sonnet-4');
  assert.equal(run.costCny, 0.042368);
  assert.equal(run.costCompleteness, 'complete');
  assert.equal(run.gitDirty, true);
  assert.equal(run.timeInconsistencyMs, 250);
  assert.equal(run.truncationCount, 2);
  assert.equal(run.actorHash, 'actor_1234');
  assert.equal(run.issueTag, '阻断规则 FINISH_REASON_LENGTH');
  assert.equal(run.spans.length, 3);
  const rootSpan = run.spans.find((s) => s.kind === 'subagent');
  const llmSpan = run.spans.find((s) => s.kind === 'llm');
  const toolSpan = run.spans.find((s) => s.kind === 'tool');
  assert.equal(rootSpan.depth, 0);
  assert.equal(llmSpan.depth, 1);
  assert.equal(toolSpan.depth, 2);
  assert.equal(llmSpan.kind, 'llm');
  assert.equal(llmSpan.tokensIn, 1000);
  assert.equal(llmSpan.tokensOut, 200);
  assert.equal(llmSpan.isEvidence, true);
  assert.equal(toolSpan.kind, 'tool');
  assert.equal(toolSpan.errorCode, 'TS2345');
  assert.equal(toolSpan.isEvidence, true);
  assert.equal(toolSpan.timeInconsistencyMs, 250);
  assert.equal(rootSpan.timeInconsistencyMs, 0);
  assert.ok(llmSpan.summary.includes('finish_reason=length'));
  assert.ok(llmSpan.summary.includes('默认无正文'));
  assert.ok(toolSpan.summary.includes('TS2345'));
  assert.equal(toolSpan.unparsedMeta.adapter_version, 'guanwei-relay@1.0.0');
  assert.equal(toolSpan.unparsedMeta.unknown_fields.length, 1);
  assert.equal(toolSpan.unparsedMeta.unknown_fields[0].key_path, 'user_prompt');
  assert.equal(toolSpan.unparsedMeta.unknown_fields[0].parse_error_code, 'SENSITIVE_KEY_STRIPPED');
  assert.deepEqual(toolSpan.redactionStats.droppedFields, ['user_prompt']);
  assert.equal(toolSpan.redactionStats.rawBytesBlocked, 12);
  assert.equal(toolSpan.redactionStats.keptMetaKeys, 1);
  assert.equal(run.diagnostics.length, 2);
  assert.equal(run.diagnostics[0].rule_id, 'FINISH_REASON_LENGTH');
  assert.equal(run.evalBadges.some((b) => b.name === '五类计价' && b.pass === true), true);
  assert.equal(fmtCost(run), '¥0.04');

  const unpricedRun = applyTraceDetailToRun(mapTraceListItemToRun({ ...item, cost: { amount: null, currency: 'CNY', completeness: null }, status: 'ok', error_count: 0, diagnostics_count: 0, blocking_diagnostics: 0, time_inconsistency_ms: 0, git_dirty: false }), { ...detailFixture(), diagnostics: [], cost: { amount: null, currency: 'CNY', completeness: null, missing: [{ kind: 'unpriced_model' }] }, time_inconsistency: { max_ms: 0, threshold_ms: 100, warnings: [] }, summary: { ...detailFixture().summary, status: 'ok', error_count: 0, git_dirty: false } });
  assert.equal(unpricedRun.costCny, null);
  assert.equal(fmtCost(unpricedRun), '未定价');
  assert.equal(unpricedRun.issueTag, '运行平稳');
  assert.equal(unpricedRun.evalBadges.some((b) => b.name === '五类计价' && b.pass === false), true);
  assert.equal(unpricedRun.gitDirty, false);
  assert.equal(unpricedRun.timeInconsistencyMs, 0);
});

test('[AC-007.3] 纯函数细节与本地项目构建：深度计算、脱敏统计、回归记录映射与空态', () => {
  const spans = [
    { span_id: 'a'.repeat(16), parent_span_id: 'b'.repeat(16) },
    { span_id: 'b'.repeat(16), parent_span_id: null },
    { span_id: 'c'.repeat(16), parent_span_id: 'a'.repeat(16) },
    { span_id: 'd'.repeat(16), parent_span_id: 'f'.repeat(16) }
  ];
  const depths = computeSpanDepths(spans);
  assert.equal(depths.get('b'.repeat(16)), 0);
  assert.equal(depths.get('a'.repeat(16)), 1);
  assert.equal(depths.get('c'.repeat(16)), 2);
  assert.equal(depths.get('d'.repeat(16)), 0, '缺失父节点按根深度 0 处理');

  assert.equal(mapUnparsedMeta(null), null);
  const meta = mapUnparsedMeta({ adapter_version: 'v1', parse_error_code: 'UNKNOWN_FIELDS_DROPPED', entries: [{ key_path: 'x', value_type: 'string', byte_size: 5, location: 'span.attributes', parse_error_code: 'UNKNOWN_FIELD_DROPPED', adapter_version: 'v1' }] });
  assert.equal(meta.unknown_fields[0].key_path, 'x');
  const stats = buildRedactionStats({ attributes: { a: 1, b: 2 }, unparsed_meta: { entries: [{ key_path: 'user.email', parse_error_code: 'IDENTITY_KEY_STRIPPED', byte_size: 16 }, { key_path: 'unknown_k', parse_error_code: 'UNKNOWN_FIELD_DROPPED', byte_size: 9 }] } });
  assert.deepEqual(stats.droppedFields, ['user.email']);
  assert.equal(stats.keptMetaKeys, 2);
  assert.equal(stats.rawBytesBlocked, 16);
  assert.equal(buildRedactionStats({}).droppedFields.length, 1);

  const mapped = mapSpansToWorkbench([{ span_id: 'b'.repeat(16), parent_span_id: null, kind: 'subagent', name: 'root', status: 'ok', started_at: '2026-12-31T10:00:00.000Z', duration_ms: 100 }], []);
  assert.equal(mapped.length, 1);
  assert.equal(mapped[0].depth, 0);
  assert.equal(mapped[0].isEvidence, false);

  const cases = mapRegressionsToCases([
    { id: 'r1', name: 'stub-happy', exit_code: 0, passed: true, trace_id: TRACE_ID, summary: '通过' },
    { id: 'r2', exit_code: 1, assertions: [{ id: 'A1', passed: false, name: 'A1', evidence: 'expected 2' }] },
    { id: 'r3', exit_code: 2 }
  ]);
  assert.equal(cases.length, 3);
  assert.equal(cases[0].status, 'pass');
  assert.equal(cases[0].stability, 'CI 通过');
  assert.equal(cases[0].assertions[0].name, 'CI 退出码');
  assert.equal(cases[1].status, 'warn');
  assert.equal(cases[1].assertions[0].passed, false);
  assert.equal(cases[2].status, 'warn');
  assert.equal(cases[2].stability, 'CI 失败');

  const project = buildLocalProject({
    projectId: 'demo-proj',
    items: [{ trace_id: TRACE_ID, root_name: 'r', started_at: '2026-12-31T10:00:00.000Z', status: 'error', error_count: 1, span_count: 1, git_dirty: true, cost: { amount: 1.5, currency: 'CNY', completeness: 'complete' } }],
    regressions: [{ id: 'r1', name: 'stub-happy', exit_code: 0, passed: true }]
  });
  assert.equal(project.id, 'local');
  assert.equal(project.name, '真实本机 · demo-proj');
  assert.equal(project.runs.length, 1);
  assert.equal(project.runs[0].isLocal, true);
  assert.equal(project.evals.cases.length, 1);
  assert.equal(project.evals.passRateAfter, 100);
  const emptyProject = buildLocalProject({ projectId: 'p', items: [], regressions: [] });
  assert.equal(emptyProject.runs.length, 0);
  assert.equal(emptyProject.evals.cases.length, 0);
  assert.equal(emptyProject.evals.passRateAfter, 0);
});

test('[AC-007.3] 工作台静态契约：数据源切换按钮、本机 API meta、严格 CSP 兼容与样式优先级修复', () => {
  const html = read('index.html');
  assert.ok(html.includes('<meta name="guanwei-local-api" content="auto" />'), '静态托管默认 meta=auto，避免任何本机 API 探测请求');
  assert.ok(html.includes('id="sourceToggleBtn"'), '顶栏应提供数据源切换按钮');
  assert.ok(html.includes('数据源：内置示例'));
  assert.equal(/\sstyle\s*=\s*["']/i.test(html), false, 'index.html 不得引入内联样式');

  const css = read('styles.css');
  assert.ok(css.includes('.info-card-body p.info-card-note {\n  margin-top: 10px;\n}'), '应修复 .info-card-note 选择器优先级');
  assert.equal(css.includes('\n.info-card-note {\n'), false, '旧低优先级选择器应被替换');
  assert.ok(css.includes('#sourceToggleBtn.is-local'));
  assert.ok(css.includes('.local-diag-row'));
  assert.ok(css.includes('@media (max-width: 820px) {\n  #sourceToggleBtn {\n    display: none;'));

  const app = read('app.mjs');
  const imports = Array.from(app.matchAll(/from\s+['"]([^'"]+)['"]/g)).map((m) => m[1]).sort();
  assert.deepEqual(imports, ['./data.mjs', './local-source.mjs'], 'app.mjs 仅允许引用本地相对模块（零第三方依赖）');
  assert.equal(/https?:\/\//i.test(app), false, 'app.mjs 不得包含外链 URL');
  assert.equal(/\sstyle\s*=\s*["']/i.test(app), false, 'app.mjs 不得包含内联 style 属性');
  assert.ok(app.includes("dataSource: 'demo'"));
  assert.ok(app.includes('sourceToggleBtn'));
  assert.ok(app.includes('isLocalApiAvailable'));

  const localSource = read('local-source.mjs');
  assert.equal(/https?:\/\//i.test(localSource), false, 'local-source 不得包含外链 URL');
  assert.equal(/fetch\(\s*['"`]https?:/i.test(localSource), false, '所有 API 请求必须为同源相对路径');
  assert.ok(localSource.includes('./api/traces'));
  assert.ok(localSource.includes('./api/regressions'));
  assert.ok(localSource.includes('按采集设备统计（非跨设备自然人归并）'));
  assert.equal(/\sstyle\s*=\s*["']/i.test(localSource), false);
});
