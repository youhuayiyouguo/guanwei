import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { PROJECTS, ASSET_INVENTORY, SDK_SNIPPETS, REDACTION_PRESETS } from '../web/src/data.mjs';
import {
  filterRuns,
  pickDefaultSpan,
  fmtMs,
  fmtTokens,
  escapeHtml,
  computeEvalDeltas,
  buildTraceRawMeta,
  redactPayloadObject
} from '../web/src/app.mjs';
import { parseEvent } from '../web/src/core/schema.mjs';
import { redactUnknown } from '../web/src/core/redaction.mjs';
import { runDiagnostics } from '../web/src/core/diagnostics.mjs';
import { buildTraceTree } from '../web/src/core/trace-tree.mjs';
import { summarizeMetrics } from '../web/src/core/metrics.mjs';
import { validateSource } from '../web/src/sources/source-contract.mjs';
import { createStaticSource } from '../web/src/sources/static-source.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const WEB_SRC = path.join(ROOT, 'web', 'src');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const COPILOT = PROJECTS['code-copilot'];
const ORDER = PROJECTS['order-agent'];

test('[AC-001.1] 主干 T2 工程资产完整保留且旧版 ui/ 模块已移除', () => {
  const preserved = [
    'web/src/core/schema.mjs',
    'web/src/core/redaction.mjs',
    'web/src/core/diagnostics.mjs',
    'web/src/core/trace-tree.mjs',
    'web/src/core/metrics.mjs',
    'web/src/sources/source-contract.mjs',
    'web/src/sources/static-source.mjs',
    'scripts/build.mjs',
    'scripts/preview-server.mjs',
    'docs/architecture-v1.2.md',
    'docs/architecture-v1.5.md',
    'docs/stage0-host-otel-matrix.md',
    'docs/workflows/ci.yml',
    'docs/workflows/deploy-pages.yml',
    'web/src/app.mjs',
    'web/src/data.mjs',
    'web/src/index.html',
    'web/src/styles.css',
    'web/src/favicon.svg'
  ];
  for (const rel of preserved) {
    assert.equal(fs.existsSync(path.join(ROOT, rel)), true, `应保留主干资产 ${rel}`);
  }
  assert.equal(fs.existsSync(path.join(WEB_SRC, 'ui')), false, '旧版 web/src/ui/ 应随新版单体前端一并移除');
  const preview = read('scripts/preview-server.mjs');
  assert.ok(preview.includes('content-security-policy'), '加固版预览服务应保留 CSP 响应头');
  assert.ok(preview.includes('Method Not Allowed'), '加固版预览服务应保留 405 方法拦截');
  const build = read('scripts/build.mjs');
  assert.ok(build.includes('SECURITY_SCAN_RULES') && build.includes('verifyManifest'), '构建脚本应保留安全扫描与 manifest 校验');
});

test('[AC-001.2] 新版前端四文件已移植：三视图壳层、零第三方依赖与响应式样式契约', () => {
  const html = read('web/src/index.html');
  for (const id of ['view-traces', 'view-evals', 'view-ingest', 'projectSelect', 'themeToggleBtn', 'tracesTableBody', 'traceDrawerPane', 'evalMatrixBody', 'redactionAuditBar', 'toastRegion']) {
    assert.ok(html.includes(`id="${id}"`), `index.html 缺少工作台节点 #${id}`);
  }
  const views = Array.from(html.matchAll(/class="rail-btn[^"]*" data-view="([a-z]+)"/g)).map((m) => m[1]);
  assert.deepEqual(views, ['traces', 'evals', 'ingest'], '侧栏应提供追踪 / 评测 / 脱敏三视图入口');
  assert.ok(html.includes('<script type="module" src="./app.mjs"></script>'), '入口脚本应为原生 ESM 模块');

  const app = read('web/src/app.mjs');
  const imports = Array.from(app.matchAll(/^import\s+[^'"]*from\s+['"]([^'"]+)['"]/gm)).map((m) => m[1]);
  assert.deepEqual(imports, ['./data.mjs', './local-source.mjs'], 'app.mjs 仅允许引用本地相对模块，保持零第三方依赖');
  assert.equal(/https?:\/\//i.test(app), false, 'app.mjs 不应包含任何外链 URL');

  const data = read('web/src/data.mjs');
  assert.equal(/https?:\/\/(?!127\.0\.0\.1(?::\d+)?\/)/i.test(data), false, '合成数据集仅允许本机回环示例地址，不得包含外部链接');
  assert.equal(/cdn\.|unpkg|jsdelivr|googleapis|gstatic/i.test(data), false, '合成数据集不得引用外链 CDN');

  const css = read('web/src/styles.css');
  assert.ok(css.includes('[data-theme="dark"]'), '样式应保留暗夜主题令牌');
  assert.ok(css.includes('@media (max-width: 1060px)'), '样式应保留 1060px 断点');
  assert.ok(css.includes('@media (max-width: 820px)'), '样式应保留 820px 移动断点');
  assert.ok(css.includes('prefers-reduced-motion'), '样式应尊重减少动态偏好');
  assert.equal(/@import/i.test(css), false, '样式不得使用 @import');
  assert.equal(/url\(\s*['"]?https?:/i.test(css), false, '样式不得引用外部资源');
});

test('[AC-001.2] 数据集结构完整：双合成项目、三聚簇、多运行与评测矩阵字段', () => {
  assert.deepEqual(Object.keys(PROJECTS), ['code-copilot', 'order-agent']);
  assert.equal(COPILOT.clusters.length, 3);
  assert.equal(COPILOT.runs.length, 6);
  assert.equal(ORDER.runs.length, 2);
  for (const project of [COPILOT, ORDER]) {
    assert.ok(project.evals.baselineRef && project.evals.candidateRef, '评测需声明基线与候选版本');
    assert.ok(project.evals.cases.length >= 1, '评测需至少含 1 条回归用例');
    for (const run of project.runs) {
      assert.ok(run.id && run.title && run.host && run.protocol && run.model, `运行 ${run.id} 缺少基础元数据`);
      assert.ok(Array.isArray(run.spans) && run.spans.length >= 2, `运行 ${run.id} 应包含多个 Span`);
      for (const span of run.spans) {
        assert.ok(span.id && span.name && span.kind && typeof span.durationMs === 'number', `Span ${span.id} 字段不完整`);
      }
    }
    for (const c of project.evals.cases) {
      assert.ok(['strict_offline', 'allowlisted_internal_gateway'].includes(c.networkMode), `用例 ${c.id} 网络边界非法`);
      assert.ok(Array.isArray(c.assertions) && c.assertions.length > 0, `用例 ${c.id} 缺少断言证据`);
    }
  }
  assert.equal(ASSET_INVENTORY.length, 4);
  assert.deepEqual(Object.keys(SDK_SNIPPETS), ['cli', 'python', 'ts', 'go']);
  assert.ok(REDACTION_PRESETS.claudeUnknown?.payload && REDACTION_PRESETS.otlpPrompt?.payload, '脱敏沙盒应内置两类预设');
});

test('[AC-001.2] filterRuns 支持状态、聚簇与关键词组合筛选且不修改入参', () => {
  const runs = COPILOT.runs;
  const snapshot = JSON.stringify(runs);
  assert.equal(filterRuns(runs).length, 6);
  assert.deepEqual(filterRuns(runs, { statusFilter: 'ok' }).map((r) => r.id), ['run_otlp_catalog_04', 'run_ts_schema_05', 'run_go_gateway_06']);
  assert.equal(filterRuns(runs, { statusFilter: 'issue' }).length, 3);
  assert.deepEqual(filterRuns(runs, { clusterFilter: 'clu_edit_loop' }).map((r) => r.id), ['run_pay_lock_01']);
  assert.deepEqual(filterRuns(runs, { searchQuery: 'claude-code' }).map((r) => r.id), ['run_pay_lock_01', 'run_ts_schema_05']);
  assert.deepEqual(filterRuns(runs, { searchQuery: '  CODEX  ' }).map((r) => r.id), ['run_points_refactor_02']);
  assert.deepEqual(filterRuns(runs, { searchQuery: '不存在的关键词-xyz' }), []);
  assert.deepEqual(filterRuns(runs, { statusFilter: 'ok', clusterFilter: 'clu_edit_loop' }), []);
  assert.equal(JSON.stringify(runs), snapshot, '筛选函数不得修改入参');
  assert.deepEqual(filterRuns(null), []);
});

test('[AC-001.2] pickDefaultSpan 优先证据步骤，其次异常步骤，最后首步', () => {
  assert.equal(pickDefaultSpan(COPILOT.runs[0]).id, 'sp_05');
  const warnRun = COPILOT.runs[1];
  const picked = pickDefaultSpan(warnRun);
  assert.equal(picked.status !== 'ok' || picked.isEvidence, true);
  assert.equal(pickDefaultSpan({ id: 'x', spans: [] }), null);
  assert.equal(pickDefaultSpan(null), null);
  assert.equal(pickDefaultSpan({ spans: [{ id: 'only', status: 'ok' }] }).id, 'only');
});

test('[AC-001.2] fmtMs / fmtTokens 格式化与 escapeHtml XSS 转义正确', () => {
  assert.equal(fmtMs(430), '430ms');
  assert.equal(fmtMs(8640), '8.64s');
  assert.equal(fmtTokens(0), '0');
  assert.equal(fmtTokens(999), '999');
  assert.equal(fmtTokens(19400), '19.4k');
  assert.equal(escapeHtml('<img src=x onerror="alert(1)">'), '&lt;img src=x onerror=&quot;alert(1)&quot;&gt;');
  assert.equal(escapeHtml('A & B < C > D'), 'A &amp; B &lt; C &gt; D');
  assert.equal(escapeHtml(null), '');
  assert.equal(escapeHtml(42), '42');
});

test('[AC-001.2] computeEvalDeltas 输出评测差值，buildTraceRawMeta 仅投影元数据字段', () => {
  const deltas = computeEvalDeltas(COPILOT.evals);
  assert.equal(deltas.passDelta, COPILOT.evals.passRateAfter - COPILOT.evals.passRateBefore);
  assert.equal(Number.isFinite(deltas.durDeltaPct), true);
  assert.equal(Number.isFinite(deltas.costDeltaPct), true);
  assert.ok(deltas.durDeltaPct < 0 && deltas.costDeltaPct < 0, '候选版本耗时与费用应低于基线');

  const run = COPILOT.runs[0];
  const span = run.spans.find((s) => s.id === 'sp_07');
  const meta = buildTraceRawMeta(run, span);
  assert.deepEqual(Object.keys(meta), [
    'trace_id',
    'span_id',
    'parent_span_id',
    'host',
    'protocol',
    'kind',
    'name',
    'start_offset_ms',
    'duration_ms',
    'status',
    'error_code',
    'model',
    'tokens_in',
    'tokens_out',
    'output_bytes',
    'content_policy',
    'unparsed_meta'
  ]);
  assert.equal(meta.content_policy, 'metadata-only');
  assert.equal(meta.span_id, 'sp_07');
  assert.ok(meta.unparsed_meta && meta.unparsed_meta.adapter_version, 'sp_07 应携带未知字段降级元数据');
  for (const forbidden of ['prompt', 'source_code', 'tool_output', 'completion', 'gen_ai.prompt']) {
    assert.equal(forbidden in meta, false, `协议元数据不得包含正文字段 ${forbidden}`);
  }
  assert.equal(buildTraceRawMeta(run, run.spans[0]).unparsed_meta, null, '无未知字段的步骤 unparsed_meta 应为 null');
  assert.equal(buildTraceRawMeta({}, {}).content_policy, 'metadata-only');
});

test('[AC-001.3] core 与 sources 纯函数契约在融合后保持可用', () => {
  const event = parseEvent(
    {
      schema_version: '1.0',
      trace_id: 'a'.repeat(32),
      span_id: 'b'.repeat(16),
      parent_span_id: null,
      source_type: 'host',
      adapter_name: 'claude-code',
      adapter_version: '1.2.0',
      started_at: '2026-12-31T00:00:00.000Z',
      duration_ms: 420,
      status: 'error',
      kind: 'tool',
      tool_name: 'edit_file',
      model: 'claude-sonnet-4',
      tokens: { in: 120, out: 40, cache_read: 0, cache_write: 0, reasoning: 0 },
      payload_bytes: 2048,
      error_category: 'TS2345',
      raw_prompt: 'SHOULD_NOT_LEAK'
    },
    { source: 'claude-code' }
  );
  assert.equal(event.ok, true);
  assert.equal('raw_prompt' in event.value, false, 'schema 不得透传白名单外字段');

  const redacted = redactUnknown(
    { span_id: 'sp_1', prompt: 'PRIVATE_PROMPT_TEXT', host_ext: { blob: 'SECRET_BLOB' } },
    ['span_id'],
    { maxDepth: 3, maxBytes: 1024, maxEntries: 10 }
  );
  assert.equal(JSON.stringify(redacted).includes('PRIVATE_PROMPT_TEXT'), false);
  assert.equal(JSON.stringify(redacted).includes('SECRET_BLOB'), false);
  assert.ok(Array.isArray(redacted.unparsedMeta) && redacted.unparsedMeta.length >= 2);

  const spans = [
    { span_id: '1'.repeat(16), parent_span_id: null, trace_id: 'a'.repeat(32), kind: 'tool', tool_name: 'edit_file', status: 'error', error_category: 'TS2345', name: 'edit', started_at: '2026-12-31T00:00:00.000Z', duration_ms: 100 },
    { span_id: '2'.repeat(16), parent_span_id: '1'.repeat(16), trace_id: 'a'.repeat(32), kind: 'tool', tool_name: 'edit_file', status: 'error', error_category: 'TS2345', name: 'edit', started_at: '2026-12-31T00:00:01.000Z', duration_ms: 100 }
  ];
  const diagnostics = runDiagnostics({ spans });
  assert.ok(Array.isArray(diagnostics), 'runDiagnostics 应返回诊断数组');
  const tree = buildTraceTree(spans);
  assert.equal(tree.roots.length, 1);
  assert.equal(tree.roots[0].children.length, 1);
  const metrics = summarizeMetrics([{ status: 'ok', durationMs: 100, tokens: 10, costEstimate: 1 }, { status: 'error', durationMs: 300, tokens: 20, costEstimate: 2 }]);
  assert.equal(metrics.total, 2);
  assert.equal(metrics.avgDurationMs, 200);
  assert.equal(Number.isFinite(metrics.successRate), true);
  const source = createStaticSource();
  assert.deepEqual(validateSource(source), { ok: true, errors: [] });
});

test('[AC-002.1] 前端标记与脚本零内联 style / 内联事件 / 内联脚本，完全兼容严格 CSP', () => {
  const html = read('web/src/index.html');
  const app = read('web/src/app.mjs');
  for (const [label, content] of [['index.html', html], ['app.mjs', app]]) {
    assert.equal(/\sstyle\s*=\s*["']/i.test(content), false, `${label} 不得包含内联 style 属性`);
    assert.equal(/<style[\s>]/i.test(content), false, `${label} 不得包含 <style> 标签`);
    assert.equal(/javascript:/i.test(content), false, `${label} 不得包含 javascript: 协议`);
  }
  const inlineHandlers = html.match(/\son[a-z]+\s*=\s*["']/gi) || [];
  assert.deepEqual(inlineHandlers, [], 'index.html 不得包含内联事件处理器');
  const scripts = Array.from(html.matchAll(/<script\b([^>]*)>/gi)).map((m) => m[1]);
  assert.equal(scripts.length, 1);
  assert.ok(scripts[0].includes('src="./app.mjs"'), '唯一脚本必须为外链模块 ./app.mjs');
  assert.ok(app.includes("style.setProperty('--indent'"), '动态缩进应经 CSSOM 写入，不受 CSP style-src 拦截');
  assert.ok(app.includes("style.setProperty('--wf-left'"), '瀑布流条形几何应经 CSSOM 写入');
  assert.ok(app.includes("style.setProperty('--eval-width'"), '评测进度条应经 CSSOM 写入');
  const css = read('web/src/styles.css');
  for (const cls of [
    '.s-val-protocol',
    '.kv-grid-spaced',
    '.info-card-note',
    '.insp-sandbox-btn',
    '.protocol-inline',
    '.m-main-sm',
    '.eval-case-title',
    '.eval-case-delta',
    '.eval-insp-head',
    '.mono-sm',
    '.kv-v-sm',
    '.code-sm',
    'var(--indent',
    'var(--wf-left',
    'var(--eval-width'
  ]) {
    assert.ok(css.includes(cls), `styles.css 缺少 CSP 兼容样式钩子 ${cls}`);
  }
});

test('[AC-002.1] redactPayloadObject 拦截敏感正文与未知字段原值且幂等、不修改入参', () => {
  const payload = REDACTION_PRESETS.claudeUnknown.payload;
  const snapshot = JSON.stringify(payload);
  const result = redactPayloadObject(payload);
  const again = redactPayloadObject(payload);

  assert.deepEqual(result, again, '重复调用结果应深度相等');
  assert.equal(JSON.stringify(payload), snapshot, '不得修改入参对象');
  assert.equal(result.kept.content_policy, 'metadata-only');
  assert.equal(result.kept.span_id, payload.span_id);
  assert.equal(result.kept.error_code, 'TS2345');
  assert.deepEqual(result.droppedSensitive.map((d) => d.key).sort(), ['prompt', 'source_code', 'tool_output']);
  for (const dropped of result.droppedSensitive) {
    assert.ok(dropped.bytes > 0, `${dropped.key} 应记录被阻断字节数`);
  }
  const unknownKeys = result.unknownFields.map((f) => f.key_path).sort();
  assert.deepEqual(unknownKeys, ['experimental_host_blob_v9', 'trace_ctx']);
  const unknownEntry = result.unknownFields.find((f) => f.key_path === 'experimental_host_blob_v9');
  assert.equal(unknownEntry.value_type, 'string');
  assert.ok(unknownEntry.byte_size > 0);
  assert.deepEqual(result.kept.unparsed_meta, {
    adapter_version: 'guanwei-collector@1.2.0',
    parse_error_code: 'UNKNOWN_FIELDS_DROPPED',
    unknown_fields: result.unknownFields
  });
  assert.deepEqual(Object.keys(result.kept.unparsed_meta.unknown_fields[0]).sort(), ['byte_size', 'key_path', 'value_type']);

  const serialized = JSON.stringify(result);
  for (const leak of ['请帮我修改', 'sk-prod-demo-secret', 'acquireLock', 'proprietary', 'Argument of type string', 'raw_untyped_secret', 'API_KEY=demo_should_be_dropped']) {
    assert.equal(serialized.includes(leak), false, `脱敏结果不得出现原始正文片段: ${leak}`);
  }
  const otlpPayload = REDACTION_PRESETS.otlpPrompt.payload;
  const otlp = redactPayloadObject(otlpPayload);
  assert.deepEqual(otlp.droppedSensitive.map((d) => d.key).sort(), ['gen_ai.completion', 'gen_ai.prompt']);
  assert.deepEqual(otlp.unknownFields.map((f) => f.key_path), ['unknown_sdk_extension_v2']);
  const otlpSerialized = JSON.stringify(otlp);
  for (const leak of [otlpPayload['gen_ai.prompt'].slice(0, 10), otlpPayload['gen_ai.completion'].slice(0, 10), otlpPayload.unknown_sdk_extension_v2.raw_headers]) {
    assert.equal(otlpSerialized.includes(leak), false, `OTLP 样例脱敏结果不得泄漏原值: ${leak}`);
  }
});

test('[AC-002.2] 图标资源契约：index.html 显式声明 favicon.svg，不再请求 /favicon.ico', () => {
  const html = read('web/src/index.html');
  assert.ok(html.includes('<link rel="icon" href="./favicon.svg" type="image/svg+xml" />'), '应显式声明 SVG 图标');
  assert.equal(html.includes('favicon.ico'), false, '不应引用 favicon.ico');
  const svg = read('web/src/favicon.svg');
  assert.ok(svg.trimStart().startsWith('<svg'), 'favicon.svg 应为合法 SVG 文档');
  assert.ok(svg.includes('</svg>'));
  const headLinks = Array.from(html.matchAll(/<link\b[^>]*href="([^"]+)"/g)).map((m) => m[1]);
  assert.deepEqual(headLinks.sort(), ['./favicon.svg', './styles.css']);
  for (const href of headLinks) {
    assert.equal(href.startsWith('./'), true, `资源引用必须为相对路径: ${href}`);
  }
});

test('[AC-004.1] SoloSOP T2 工件落盘且规格指纹、验证命令与设计矩阵完整', () => {
  const profilePath = '.sop/current/profile.json';
  for (const rel of [profilePath, '.sop/current/01-req.md', '.sop/current/02-arch.md', '.sop/current/03-design.md']) {
    assert.equal(fs.existsSync(path.join(ROOT, rel)), true, `缺少 SoloSOP 工件 ${rel}`);
  }
  const profile = JSON.parse(read(profilePath));
  assert.equal(profile.sourceFile, '.sop/current/01-req.md');
  const reqText = read('.sop/current/01-req.md').trim();
  const expected = crypto.createHash('sha256').update(reqText).digest('hex');
  assert.equal(profile.specSha256, expected, 'profile.json 指纹应与 01-req.md 一致，避免规格漂移');
  assert.ok(['medium', 'high', 'critical'].includes(profile.riskLevel), 'T2 迭代风险等级不应为 low');
  for (const stage of ['S1', 'S2', 'S3', 'S4', 'S5']) {
    assert.ok(profile.requiredStages.includes(stage), `requiredStages 应包含 ${stage}`);
  }
  const design = read('.sop/current/03-design.md');
  const reqIds = Array.from(read('.sop/current/01-req.md').matchAll(/^###\s+(REQ-\d+)/gm)).map((m) => m[1]);
  assert.ok(reqIds.length >= 4, `需求文档应至少包含 4 个 REQ，当前 ${reqIds.length}`);
  for (const reqId of ['REQ-001', 'REQ-002', 'REQ-003', 'REQ-004']) {
    assert.ok(reqIds.includes(reqId), `需求文档应包含 ${reqId}`);
  }
  for (const reqId of reqIds) {
    const linked = new RegExp(`TASK-\\d+[^\\n]*\\[${reqId}\\]`).test(design);
    assert.equal(linked, true, `任务切片应映射 ${reqId}`);
  }
  const acIds = Array.from(read('.sop/current/01-req.md').matchAll(/\*\*(AC-\d+\.\d+)\*\*/g)).map((m) => m[1]);
  assert.equal(acIds.length >= 8, true, `需求文档应至少定义 8 条验收标准，当前 ${acIds.length}`);
  for (const acId of acIds) {
    assert.ok(design.includes(`| ${acId} |`), `03-design.md 矩阵缺少 ${acId}`);
  }
  const config = JSON.parse(read('.sop/config.json'));
  assert.ok(config.verification.L1.join(' ').includes('build.mjs --check'));
  assert.ok(config.verification.L2.join(' ').includes('node --test'));
  assert.ok(config.verification.L3.join(' ').includes('tests/browser/e2e.mjs'));
});

test('[AC-004.2] 交付契约：npm 脚本齐全，README 记录新版融合、CSP 兼容与图标修复', () => {
  const pkg = JSON.parse(read('package.json'));
  for (const script of ['preview', 'test', 'test:unit', 'test:e2e', 'build', 'build:check']) {
    assert.equal(typeof pkg.scripts[script], 'string', `缺少 npm 脚本 ${script}`);
    assert.ok(pkg.scripts[script].length > 0);
  }
  assert.equal(pkg.version, '0.3.0');
  const readme = read('README.md');
  assert.ok(readme.includes('workbench-ui-v2'), 'README 应记录新版前端 workbench-ui-v2 的融合说明');
  assert.ok(readme.includes('favicon.svg'), 'README 应记录图标资源');
  assert.ok(readme.includes('CSP'), 'README 应说明严格 CSP 兼容策略');
  assert.equal(readme.includes('web/src/ui/'), false, 'README 结构不应再列出已移除的 web/src/ui/');
  assert.ok(readme.includes('npm run build') && readme.includes('npm run build:check'), '构建说明应保留可执行命令');
  assert.ok(readme.includes('npm run test:unit') && readme.includes('npm run test:e2e'), '测试说明应保留单测与 E2E 命令');
});
