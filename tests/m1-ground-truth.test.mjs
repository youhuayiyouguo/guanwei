import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ANON_SALT,
  RULE_IDS,
  anonymizeActionId,
  anonymizeFileId,
  assertNoRawLeakage,
  canonicalTool,
  classifyObservation,
  derivePublicSample,
  transformRawSample
} from '../scripts/import-public-gt.mjs';
import { loadFixtures } from '../src/eval/ground-truth.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const GT_DIR = path.join(ROOT, 'fixtures', 'ground-truth');

const SPAN_KEYS = new Set(['span_id', 'parent_span_id', 'kind', 'name', 'tool_name', 'status', 'error_category', 'started_at', 'duration_ms', 'finish_reason', 'tokens', 'attributes', 'field_sources']);
const ATTR_KEYS = new Set(['anonymous_file_id', 'action_hash']);
const SYNTH_ATTR_KEYS = new Set(['anonymous_file_id', 'action_hash', 'gen_ai.request.max_tokens', 'tool_result_size_bytes']);
const TOOL_KINDS = new Set(['shell', 'editor', 'think', 'finish', 'task', 'search', 'other']);
const PROVENANCE_KEYS = new Set(['dataset', 'license', 'license_url', 'revision', 'row_group', 'row_index', 'row_hash', 'exit_status_class', 'resolved', 'transform_version']);

function scanSensitive(text, label) {
  const forbidden = [
    ['绝对路径', /\/Users\/|\/home\/|[A-Za-z]:\\\\Users\\\\/],
    ['邮箱', /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/],
    ['密钥/Token', /AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{36}|sk-(?:live|proj|ant)-[A-Za-z0-9_-]{16,}|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/]
  ];
  for (const [name, pattern] of forbidden) {
    assert.equal(pattern.test(text), false, `${label} 命中禁止模式（${name}）`);
  }
}

test('[AC-001.1] 公开 CC BY 4.0 脱敏样本 fixture：数量、来源许可、匿名标识与字段白名单合规且零敏感原值', () => {
  const rawText = fs.readFileSync(path.join(GT_DIR, 'public-derived.json'), 'utf8');
  const fixture = JSON.parse(rawText);
  assert.equal(fixture.source_group, 'public_derived');
  assert.equal(fixture.provenance.dataset, 'nebius/SWE-rebench-openhands-trajectories');
  assert.match(fixture.provenance.license, /CC BY 4\.0/i);
  assert.equal(fixture.provenance.license_url, 'https://creativecommons.org/licenses/by/4.0/');
  assert.equal(fixture.provenance.revision, '35455389ab51bf5e2306bfd436ef72d0f98bf882');
  assert.equal(fixture.samples.length >= 15, true, `公开样本应 ≥15，实际 ${fixture.samples.length}`);
  assert.equal(fixture.samples.length, 25);

  const ids = new Set();
  const rowHashes = new Set();
  const positiveCounts = Object.fromEntries(RULE_IDS.map((rule) => [rule, 0]));
  for (const sample of fixture.samples) {
    assert.equal(sample.source_group, 'public_derived');
    assert.match(sample.id, /^pub-[0-9a-f]{10}$/);
    ids.add(sample.id);
    assert.deepEqual(Object.keys(sample.provenance).sort(), [...PROVENANCE_KEYS].sort());
    assert.equal(sample.provenance.dataset, fixture.provenance.dataset);
    assert.match(sample.provenance.row_hash, /^sha256:[0-9a-f]{64}$/);
    rowHashes.add(sample.provenance.row_hash);
    assert.ok(['submit', 'max_iteration', 'stuck_in_loop', 'timeout', 'other_error'].includes(sample.provenance.exit_status_class));
    assert.ok([0, 1].includes(sample.provenance.resolved));
    assert.deepEqual(Object.keys(sample.labels).sort(), [...RULE_IDS].sort());
    for (const rule of RULE_IDS) {
      assert.equal(typeof sample.labels[rule], 'boolean');
      if (sample.labels[rule]) positiveCounts[rule] += 1;
    }
    assert.ok(Array.isArray(sample.spans) && sample.spans.length >= 2);
    for (const span of sample.spans) {
      for (const key of Object.keys(span)) {
        assert.equal(SPAN_KEYS.has(key), true, `span 出现非白名单字段 ${key}`);
      }
      assert.match(span.span_id, /^[0-9a-f]{16}$/);
      if (span.parent_span_id !== null) assert.match(span.parent_span_id, /^[0-9a-f]{16}$/);
      assert.ok(['llm', 'tool'].includes(span.kind));
      assert.ok(['ok', 'warn', 'error'].includes(span.status));
      if (span.kind === 'tool') assert.equal(TOOL_KINDS.has(span.tool_name), true, `非规范工具类别 ${span.tool_name}`);
      for (const attrKey of Object.keys(span.attributes || {})) {
        assert.equal(ATTR_KEYS.has(attrKey), true, `attributes 出现非白名单键 ${attrKey}`);
      }
      for (const value of Object.values(span.attributes || {})) {
        assert.match(String(value), /^[fa]_[0-9a-f]{12}$/);
      }
      assert.equal('content' in span, false);
      assert.equal('arguments' in span, false);
    }
    const serialized = JSON.stringify(sample);
    for (const forbiddenKey of ['"content"', '"arguments"', '"repo"', '"instance_id"', '"trajectory_id"', '"tool_call_id"', '"model_patch"']) {
      assert.equal(serialized.includes(forbiddenKey), false, `样本不得包含原始键 ${forbiddenKey}`);
    }
  }
  assert.equal(ids.size, fixture.samples.length, '样本 ID 必须唯一');
  assert.equal(rowHashes.size, fixture.samples.length, 'row_hash 必须唯一');
  assert.equal(positiveCounts.REPEAT_FAILURE_LOOP, 13);
  assert.equal(positiveCounts.FINISH_REASON_LENGTH, 8);
  assert.equal(positiveCounts.REPEATED_FILE_OR_FANOUT, 24);
  scanSensitive(rawText.replace(/"transform_version": "import-public-gt@1\.1\.0"/g, ''), 'public-derived.json');
  scanSensitive(JSON.stringify(fixture.samples), 'public-derived samples');
  assert.ok(Buffer.byteLength(rawText, 'utf8') < 5 * 1024 * 1024, 'fixture 应保持轻量（<5MB）');
});

test('[AC-001.2] 合成正负对照 ≥21 条、合计 N ≥36，覆盖 3 条规则的正例/边界近失/健康负例，且 docs 与 fixtures 零敏感原值', () => {
  const syntheticText = fs.readFileSync(path.join(GT_DIR, 'synthetic.json'), 'utf8');
  const synthetic = JSON.parse(syntheticText);
  assert.equal(synthetic.source_group, 'synthetic');
  assert.equal(synthetic.samples.length >= 21, true);
  assert.equal(synthetic.samples.length, 30);
  const counts = Object.fromEntries(RULE_IDS.map((rule) => [rule, { pos: 0, neg: 0 }]));
  const allIds = new Set();
  for (const sample of synthetic.samples) {
    assert.match(sample.id, /^synth-\d{2}$/);
    allIds.add(sample.id);
    assert.equal(sample.source_group, 'synthetic');
    assert.ok(sample.spans.length >= 1);
    for (const rule of RULE_IDS) {
      if (sample.labels[rule]) counts[rule].pos += 1;
      else counts[rule].neg += 1;
    }
    for (const span of sample.spans) {
      for (const key of Object.keys(span)) assert.equal(SPAN_KEYS.has(key), true, `合成 span 非白名单字段 ${key}`);
      for (const attrKey of Object.keys(span.attributes || {})) assert.equal(SYNTH_ATTR_KEYS.has(attrKey), true);
    }
  }
  assert.equal(allIds.size, 30);
  for (const rule of RULE_IDS) {
    assert.ok(counts[rule].pos >= 4, `${rule} 合成正例不足: ${counts[rule].pos}`);
    assert.ok(counts[rule].neg >= 10, `${rule} 合成负例不足: ${counts[rule].neg}`);
  }
  for (const boundaryId of ['synth-04', 'synth-08', 'synth-15', 'synth-16', 'synth-17', 'synth-29']) {
    const sample = synthetic.samples.find((item) => item.id === boundaryId);
    assert.ok(sample, `缺少边界近失负例 ${boundaryId}`);
    assert.deepEqual(sample.labels, { REPEAT_FAILURE_LOOP: false, FINISH_REASON_LENGTH: false, REPEATED_FILE_OR_FANOUT: false }, `${boundaryId} 应为全负例`);
  }
  const total = loadFixtures().samples.length;
  assert.equal(total >= 36, true);
  assert.equal(total, 55);

  const docsToScan = [path.join(GT_DIR, 'README.md'), path.join(ROOT, 'docs', 'm1-blind-study-protocol.md'), path.join(ROOT, 'docs', 'm1-ground-truth-report.md')];
  for (const docPath of docsToScan) {
    assert.equal(fs.existsSync(docPath), true, `缺少文档 ${path.relative(ROOT, docPath)}`);
    const text = fs.readFileSync(docPath, 'utf8').replace(/import-public-gt@1\.1\.0/g, '');
    scanSensitive(text, path.relative(ROOT, docPath));
  }
  scanSensitive(syntheticText, 'synthetic.json');
});

test('[AC-001.2] 导入器脱敏单元测试：原始内容/路径/邮箱/身份/参数零泄漏，观测分类仅输出粗粒度状态，泄漏断言可拦截注入', () => {
  const secrets = [
    'SUPER_SECRET_SYSTEM_PROMPT_TEXT',
    'SECRET_SOURCE_CODE_LINE',
    'SECRET_COMMAND_BODY',
    'SECRET_TRACE_OUTPUT',
    'SECRET_FINAL_MESSAGE',
    '/Users/alice/private/key.py',
    'alice@example.com',
    'traj-secret-id-001',
    'inst-secret-id-002',
    'secret-org/secret-repo',
    'call_secret_123',
    'call_finish_456'
  ];
  const raw = {
    dataset: 'nebius/SWE-rebench-openhands-trajectories',
    license: 'CC BY 4.0',
    license_url: 'https://creativecommons.org/licenses/by/4.0/',
    revision: '35455389ab51bf5e2306bfd436ef72d0f98bf882',
    row_group: 16,
    rows: [
      {
        row_index_in_row_group: 7,
        trajectory_id: 'traj-secret-id-001',
        instance_id: 'inst-secret-id-002',
        repo: 'secret-org/secret-repo',
        exit_status: 'submit',
        resolved: 1,
        trajectory: [
          { role: 'system', content: 'SUPER_SECRET_SYSTEM_PROMPT_TEXT with /Users/alice/private/key.py and alice@example.com', tool_calls: [] },
          {
            role: 'assistant',
            content: 'SECRET_SOURCE_CODE_LINE',
            tool_calls: [{ id: 'call_secret_123', type: 'function', function: { name: 'execute_bash', arguments: JSON.stringify({ command: 'cat /Users/alice/private/key.py && echo SECRET_COMMAND_BODY' }) } }]
          },
          { role: 'tool', tool_call_id: 'call_secret_123', content: 'Traceback (most recent call last): SECRET_TRACE_OUTPUT\nprocess exited with code 1' },
          { role: 'assistant', content: 'all done', tool_calls: [{ id: 'call_finish_456', type: 'function', function: { name: 'finish', arguments: JSON.stringify({ message: 'SECRET_FINAL_MESSAGE' }) } }] },
          { role: 'tool', tool_call_id: 'call_finish_456', content: 'ok' }
        ]
      }
    ]
  };
  const result = transformRawSample(raw);
  assert.equal(result.samples.length, 1);
  const sample = result.samples[0];
  const serialized = JSON.stringify(sample);
  for (const secret of secrets) {
    assert.equal(serialized.includes(secret), false, `脱敏样本泄漏原始片段: ${secret}`);
  }
  assert.match(sample.id, /^pub-[0-9a-f]{10}$/);
  assert.equal(sample.labels.REPEAT_FAILURE_LOOP, false);
  assert.equal(sample.labels.FINISH_REASON_LENGTH, false);
  assert.equal(sample.spans.length, 4);
  assert.deepEqual(sample.spans.map((s) => s.kind), ['llm', 'tool', 'llm', 'tool']);
  assert.equal(sample.spans[1].tool_name, 'shell');
  assert.equal(sample.spans[1].status, 'error');
  assert.equal(sample.spans[1].error_category, 'COMMAND_FAILED');
  assert.match(sample.spans[1].attributes.action_hash, /^a_[0-9a-f]{12}$/);
  assert.equal(sample.spans[3].tool_name, 'finish');
  assert.equal(sample.spans[3].status, 'ok');
  assert.equal(sample.spans[0].finish_reason, null);
  assert.equal(sample.spans[2].finish_reason, 'stop', '最后一条助手消息在 submit 轨迹映射为 stop');

  const leaked = { ...sample, provenance: { ...sample.provenance, dataset: 'secret-org/secret-repo' } };
  assert.throws(() => assertNoRawLeakage(leaked, raw.rows[0]), /脱敏泄漏检测失败/);
  assert.match(derivePublicSample(raw.rows[0], { ...raw, row_group: 16 }).id, /^pub-[0-9a-f]{10}$/);
  assert.throws(() => transformRawSample({ ...raw, license: 'MIT' }), /CC BY 4\.0/);
  assert.throws(() => transformRawSample({ ...raw, dataset: 'other/dataset' }), /数据集不匹配/);

  assert.equal(canonicalTool('execute_bash'), 'shell');
  assert.equal(canonicalTool('str_replace_editor'), 'editor');
  assert.equal(canonicalTool('think'), 'think');
  assert.equal(canonicalTool('finish'), 'finish');
  assert.equal(canonicalTool('task_tracker'), 'task');
  assert.equal(canonicalTool('web_search'), 'search');
  assert.equal(canonicalTool('mystery_tool'), 'other');

  assert.deepEqual(classifyObservation('Request timed out after 30s'), { status: 'error', error_category: 'TIMEOUT' });
  assert.deepEqual(classifyObservation('Output is truncated: 12000 characters truncated'), { status: 'error', error_category: 'TRUNCATED' });
  assert.deepEqual(classifyObservation('Traceback (most recent call last):\nValueError'), { status: 'error', error_category: 'COMMAND_FAILED' });
  assert.deepEqual(classifyObservation('Process exited with exit code 2'), { status: 'error', error_category: 'COMMAND_FAILED' });
  assert.deepEqual(classifyObservation('bash: Permission denied'), { status: 'error', error_category: 'PERMISSION_DENIED' });
  assert.deepEqual(classifyObservation('cat: foo: No such file or directory'), { status: 'error', error_category: 'FILE_NOT_FOUND' });
  assert.deepEqual(classifyObservation('zsh: command not found: foo'), { status: 'error', error_category: 'COMMAND_NOT_FOUND' });
  assert.deepEqual(classifyObservation('Error: something broke'), { status: 'error', error_category: 'TOOL_ERROR' });
  assert.deepEqual(classifyObservation('All tests passed successfully'), { status: 'ok', error_category: null });
  assert.deepEqual(classifyObservation(''), { status: 'ok', error_category: null });

  const fileA = anonymizeFileId('src/a.ts');
  assert.equal(fileA, anonymizeFileId('src/a.ts'));
  assert.notEqual(fileA, anonymizeFileId('src/b.ts'));
  assert.match(fileA, /^f_[0-9a-f]{12}$/);
  assert.equal(anonymizeFileId(''), null);
  const actionA = anonymizeActionId('shell', { command: 'npm test', cwd: 'x' });
  assert.equal(actionA, anonymizeActionId('shell', { cwd: 'x', command: 'npm test' }), '参数键序不影响动作指纹');
  assert.notEqual(actionA, anonymizeActionId('shell', { command: 'npm run lint' }));
  assert.notEqual(actionA, anonymizeActionId('editor', { command: 'npm test', cwd: 'x' }));
});

test('[AC-005.1] 交付契约：npm 脚本、SoloSOP 工件、报告/基准/协议/README 与门禁材料齐全', async () => {
  const crypto = await import('node:crypto');
  const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
  const pkg = JSON.parse(read('package.json'));
  for (const script of ['eval:ground-truth', 'bench:locate', 'score:blind-study', 'test:pg-live', 'import:public-gt', 'build:synthetic-gt']) {
    assert.equal(typeof pkg.scripts[script], 'string', `缺少 npm 脚本 ${script}`);
    assert.ok(pkg.scripts[script].length > 0);
  }
  assert.equal(pkg.version, '0.3.0');
  for (const file of ['docs/m1-ground-truth-report.md', 'docs/m1-locate-benchmark.json', 'docs/m1-blind-study-protocol.md', 'scripts/fetch-public-gt-sample.py', 'scripts/import-public-gt.mjs', 'scripts/eval-ground-truth.mjs', 'scripts/bench-locate.mjs', 'scripts/score-blind-study.mjs', 'scripts/test-pg-live.mjs', 'fixtures/ground-truth/public-derived.json', 'fixtures/ground-truth/synthetic.json', 'fixtures/ground-truth/README.md']) {
    assert.equal(fs.existsSync(path.join(ROOT, file)), true, `缺少交付文件 ${file}`);
  }
  const report = read('docs/m1-ground-truth-report.md');
  for (const marker of ['N = 55', 'CC BY 4.0', '95% Wilson', '修复前（v1 累计失败）', '修复后（v2 连续失败 + 匿名动作）', '自动化基准，非真人盲测', '未执行', 'pub-de65de743d']) {
    assert.ok(report.includes(marker), `报告缺少 ${marker}`);
  }
  const protocol = read('docs/m1-blind-study-protocol.md');
  for (const marker of ['未执行', '≥8', 'AB / BA', 'score-blind-study.mjs', 'INVALID_INPUT', '不得伪造', '不收集姓名/邮箱']) {
    assert.ok(protocol.includes(marker), `盲测协议缺少 ${marker}`);
  }
  const readme = read('README.md');
  for (const marker of ['Ground Truth 客观验收', 'eval:ground-truth', 'bench:locate', 'score:blind-study', 'test:pg-live', 'CC BY 4.0']) {
    assert.ok(readme.includes(marker), `README 缺少 ${marker}`);
  }
  const profile = JSON.parse(read('.sop/current/profile.json'));
  assert.equal(profile.sourceFile, '.sop/current/01-req.md');
  const reqText = read('.sop/current/01-req.md').trim();
  const hash = crypto.createHash('sha256').update(reqText).digest('hex');
  assert.equal(profile.specSha256, hash, 'profile 指纹应与 01-req.md 一致');
  assert.ok(profile.requiredStages.includes('S5'));
  const design = read('.sop/current/03-design.md');
  const acIds = Array.from(read('.sop/current/01-req.md').matchAll(/\*\*(AC-\d+\.\d+)\*\*/g)).map((m) => m[1]);
  assert.equal(acIds.length, 9);
  for (const acId of acIds) assert.ok(design.includes(`| ${acId} |`), `设计矩阵缺少 ${acId}`);
  for (const art of ['.sop/current/02-arch.md', '.sop/current/03-design.md']) {
    const text = read(art);
    assert.ok(text.length > 500);
    scanSensitive(text.replace(/import-public-gt@1\.1\.0/g, ''), art);
  }
});
