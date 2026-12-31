import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  ConfigError,
  assertSafeRelativePath,
  collectMatchedFiles,
  globToRegExp,
  loadGuanweiConfig,
  normalizeConfig,
  parseYaml
} from '../src/config/guanwei-config.mjs';
import {
  computeFingerprints,
  getGitInfo,
  hashFileSet,
  normalizeFileContent,
  normalizeText,
  stableStringify
} from '../src/config/fingerprint.mjs';
import {
  ActorKeyError,
  computeActorHash,
  computeCiActorHash,
  loadActorSecret,
  requireActorHash,
  resolveActorHash
} from '../src/config/actor.mjs';
import { buildDryRunReport, DRY_RUN_REDACTION_SUMMARY } from '../src/config/dry-run.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CLI = path.join(ROOT, 'bin', 'guanwei.mjs');

function makeTempDir(prefix = 'gw-cfg-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeFile(root, rel, content) {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, 'utf8');
  return full;
}

function git(cwd, args) {
  return execFileSync('git', ['-c', 'user.name=gw-test', '-c', 'user.email=gw-test@example.com', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function makeFixture() {
  const base = makeTempDir();
  const repo = path.join(base, 'repo');
  fs.mkdirSync(repo, { recursive: true });
  const yaml = `version: 1
project_id: fixture-proj
git_root: '.'
prompt_templates:
  - 'prompts/**/*.md'
rendered_prompts:
  - 'rendered/*.txt'
agent_configs:
  - 'agent.config.json'
tool_schemas:
  - 'tools/*.schema.json'
actor:
  key_env: GW_TEST_ACTOR_KEY
  key_file: '.guanwei/actor.key'
collector:
  id: test-collector
`;
  writeFile(repo, '.guanwei.yaml', yaml);
  writeFile(repo, 'prompts/system.md', 'You are a helpful SECRET_PROMPT_CONTENT_ONE\n');
  writeFile(repo, 'prompts/nested/review.md', 'Review SECRET_PROMPT_CONTENT_TWO   \n');
  writeFile(repo, 'rendered/turn-1.txt', 'Rendered SECRET_RENDERED_CONTENT\n');
  writeFile(repo, 'agent.config.json', '{"b":2,"a":1}');
  writeFile(repo, 'tools/edit.schema.json', '{"name":"edit","params":{}}');
  writeFile(repo, '.guanwei/actor.key', '0123456789abcdef0123456789abcdef');
  fs.chmodSync(path.join(repo, '.guanwei', 'actor.key'), 0o600);
  git(repo, ['init', '-q']);
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'init fixture']);
  return { base, repo };
}

test('[AC-004.1] .guanwei.yaml 子集解析与配置校验：默认值、示例文件与非法路径拒绝', () => {
  const parsed = parseYaml(`version: 1\nproject_id: 'demo'\ngit_root: '.'\nprompt_templates:\n  - 'prompts/**/*.md'\n  - "a/b.txt"\nactor:\n  key_env: GW_KEY\n  key_file: '.guanwei/actor.key'\n`);
  assert.deepEqual(parsed, {
    version: 1,
    project_id: 'demo',
    git_root: '.',
    prompt_templates: ['prompts/**/*.md', 'a/b.txt'],
    actor: { key_env: 'GW_KEY', key_file: '.guanwei/actor.key' }
  });
  const defaults = normalizeConfig({});
  assert.equal(defaults.project_id, 'guanwei-local');
  assert.equal(defaults.actor.key_file, '.guanwei/actor.key');
  assert.deepEqual(defaults.prompt_templates, []);

  const example = fs.readFileSync(path.join(ROOT, '.guanwei.example.yaml'), 'utf8');
  const exampleCfg = normalizeConfig(parseYaml(example));
  assert.equal(exampleCfg.project_id, 'guanwei-local');
  assert.ok(exampleCfg.prompt_templates.length >= 1);

  assert.throws(() => normalizeConfig({ project_id: '../bad' }), (error) => error.code === 'CONFIG_INVALID');
  assert.throws(() => normalizeConfig({ prompt_templates: ['../outside/*.md'] }), (error) => error.code === 'PATH_TRAVERSAL');
  assert.throws(() => normalizeConfig({ prompt_templates: ['/etc/passwd'] }), (error) => error.code === 'PATH_ABSOLUTE');
  assert.throws(() => normalizeConfig({ actor: { key_file: '/tmp/key' } }), (error) => error.code === 'PATH_ABSOLUTE');
  assert.throws(() => normalizeConfig({ agent_configs: 'not-array' }), (error) => error.code === 'CONFIG_INVALID');
  assert.throws(() => parseYaml('bad line without colon'), (error) => error.code === 'CONFIG_PARSE_ERROR');
  assert.throws(() => assertSafeRelativePath('a\\b'), (error) => error.code === 'PATH_BACKSLASH');
  assert.equal(globToRegExp("prompts/**/*.md").test("prompts/nested/review.md"), true);
  assert.equal(globToRegExp("tools/*.schema.json").test("tools/edit.schema.json"), true);
  assert.equal(globToRegExp("tools/*.schema.json").test("tools/nested/edit.schema.json"), false);
  const missing = loadGuanweiConfig({ root: makeTempDir(), configPath: '.guanwei.yaml' });
  assert.equal(missing.exists, false);
  assert.equal(missing.config.project_id, 'guanwei-local');
});

test('[AC-004.1] 路径安全：拒绝穿越与仓外 symlink 逃逸，异常文件跳过并仅报告 pattern+reason', () => {
  const base = makeTempDir();
  const repo = path.join(base, 'repo');
  const outside = path.join(base, 'outside');
  fs.mkdirSync(path.join(repo, 'prompts'), { recursive: true });
  fs.mkdirSync(outside, { recursive: true });
  const secretFile = writeFile(outside, 'secret-prompt.md', 'OUTSIDE_SECRET_CONTENT');
  writeFile(repo, 'prompts/ok.md', 'ok content');
  fs.symlinkSync(secretFile, path.join(repo, 'prompts', 'escape.md'));
  fs.symlinkSync(path.join(outside, 'missing.md'), path.join(repo, 'prompts', 'broken.md'));
  fs.symlinkSync(path.join(repo, 'prompts', 'ok.md'), path.join(repo, 'prompts', 'inside-link.md'));

  const repoReal = fs.realpathSync(repo);
  const collected = collectMatchedFiles(repoReal, ['prompts/*.md']);
  const matchedRels = collected.matched.map((item) => item.relPath).sort();
  assert.deepEqual(matchedRels, ['prompts/inside-link.md', 'prompts/ok.md']);
  assert.equal(JSON.stringify(collected.matched).includes(outside), false, '匹配结果不得泄漏仓外绝对路径');
  const reasons = collected.skipped.map((item) => item.reason).sort();
  assert.deepEqual(reasons, ['BROKEN_SYMLINK', 'SYMLINK_ESCAPE']);
  for (const skipped of collected.skipped) {
    assert.deepEqual(Object.keys(skipped).sort(), ['pattern', 'reason']);
    assert.equal(JSON.stringify(skipped).includes('escape.md'), false, '跳过报告不得含文件名');
  }
  const set = hashFileSet(repoReal, ['prompts/*.md']);
  const serialized = JSON.stringify(set);
  assert.equal(serialized.includes('OUTSIDE_SECRET_CONTENT'), false);
  assert.equal(serialized.includes('escape.md'), false);
  assert.equal(serialized.includes(repoReal), false);
  assert.equal(set.fileCount, 2);

  assert.throws(() => collectMatchedFiles(repoReal, ['../outside/secret-prompt.md']), (error) => error instanceof ConfigError && error.code === 'PATH_TRAVERSAL');
  assert.throws(() => collectMatchedFiles(repoReal, ['/etc/*.conf']), (error) => error.code === 'PATH_ABSOLUTE');
  fs.rmSync(base, { recursive: true, force: true });
});

test('[AC-004.2] 确定性哈希规范化：BOM/CRLF/尾随空白与 JSON 键序无关，内容与重命名敏感', () => {
  assert.equal(normalizeText('\uFEFFa\r\nb  \r\nc\t\n'), 'a\nb\nc\n');
  assert.equal(normalizeText(Buffer.from('\uFEFFhello\r\nworld  ')), 'hello\nworld');
  assert.equal(stableStringify({ b: 1, a: { d: 2, c: [3, 4] } }), '{"a":{"c":[3,4],"d":2},"b":1}');
  assert.equal(normalizeFileContent('x.json', Buffer.from('{ "b": 2, "a": 1 }')), '{"a":1,"b":2}');
  assert.equal(normalizeFileContent('x.json', Buffer.from('\uFEFF{ "a": 1,\r\n "b": 2 }')), '{"a":1,"b":2}');

  const repoA = makeTempDir();
  const repoB = makeTempDir();
  writeFile(repoA, 'p/a.md', 'line1\r\nline2  \r\n');
  writeFile(repoB, 'p/a.md', '\uFEFFline1\nline2\n');
  const realA = fs.realpathSync(repoA);
  const realB = fs.realpathSync(repoB);
  const hashA = hashFileSet(realA, ['p/*.md']).hash;
  const hashB = hashFileSet(realB, ['p/*.md']).hash;
  assert.ok(hashA.startsWith('sha256:'));
  assert.equal(hashA, hashB, '等价规范化文本应得到相同哈希');

  writeFile(repoB, 'p/a.md', 'line1\nline2 CHANGED\n');
  assert.notEqual(hashFileSet(realB, ['p/*.md']).hash, hashA, '内容变化必须改变哈希');

  const repoC = makeTempDir();
  writeFile(repoC, 'p/renamed.md', 'line1\nline2\n');
  assert.notEqual(hashFileSet(fs.realpathSync(repoC), ['p/*.md']).hash, hashA, '相对路径变化必须改变哈希');
  const empty = hashFileSet(fs.realpathSync(repoC), ['none/*.txt']);
  assert.equal(empty.hash, null);
  assert.equal(empty.fileCount, 0);

  const repoD = makeTempDir();
  writeFile(repoD, 'a.json', '{ "x": 1, "y": 2 }');
  const repoE = makeTempDir();
  writeFile(repoE, 'a.json', '{ "y": 2, "x": 1 }');
  assert.equal(hashFileSet(fs.realpathSync(repoD), ['*.json']).hash, hashFileSet(fs.realpathSync(repoE), ['*.json']).hash, 'JSON 键序不应影响哈希');
  writeFile(repoE, 'a.json', '{ "y": 3, "x": 1 }');
  assert.notEqual(hashFileSet(fs.realpathSync(repoE), ['*.json']).hash, hashFileSet(fs.realpathSync(repoD), ['*.json']).hash);
  for (const dir of [repoA, repoB, repoC, repoD, repoE]) fs.rmSync(dir, { recursive: true, force: true });
});

test('[AC-004.2] prompt_template_hash 与 rendered_prompt_hash 分离，注入 code_commit 与 git_dirty', () => {
  const { base, repo } = makeFixture();
  try {
    const { config, rootReal } = loadGuanweiConfig({ root: repo });
    const first = computeFingerprints({ rootReal, config });
    const expectedCommit = git(repo, ['rev-parse', '--short', 'HEAD']);
    assert.equal(first.fingerprints.code_commit, expectedCommit);
    assert.equal(first.fingerprints.git_dirty, false);
    assert.ok(first.fingerprints.prompt_template_hash.startsWith('sha256:'));
    assert.ok(first.fingerprints.rendered_prompt_hash.startsWith('sha256:'));
    assert.equal(first.fingerprints.prompt_version, `pt-${first.fingerprints.prompt_template_hash.replace('sha256:', '').slice(0, 12)}`);
    assert.ok(first.fingerprints.agent_config_hash.startsWith('sha256:'));
    assert.ok(first.fingerprints.tool_schema_hash.startsWith('sha256:'));
    assert.deepEqual(first.details.git, { code_commit: expectedCommit, git_dirty: false, reason: null });
    assert.equal(first.details.sets.prompt_templates.file_count, 2);
    assert.equal(first.details.sets.rendered_prompts.file_count, 1);

    writeFile(repo, 'rendered/turn-1.txt', 'Rendered CHANGED CONTENT\n');
    const renderedChanged = computeFingerprints({ rootReal, config });
    assert.equal(renderedChanged.fingerprints.prompt_template_hash, first.fingerprints.prompt_template_hash, '渲染文件变化不应改变模板指纹');
    assert.notEqual(renderedChanged.fingerprints.rendered_prompt_hash, first.fingerprints.rendered_prompt_hash);
    assert.equal(renderedChanged.fingerprints.git_dirty, true, '跟踪文件被修改后 git_dirty 必须为 true');

    writeFile(repo, 'prompts/system.md', 'You are a changed template\n');
    const templateChanged = computeFingerprints({ rootReal, config });
    assert.notEqual(templateChanged.fingerprints.prompt_template_hash, first.fingerprints.prompt_template_hash);
    assert.notEqual(templateChanged.fingerprints.prompt_version, first.fingerprints.prompt_version);

    const nonGit = makeTempDir();
    assert.deepEqual(getGitInfo(fs.realpathSync(nonGit)), { code_commit: null, git_dirty: true, reason: 'NOT_GIT_REPO' });
    fs.rmSync(nonGit, { recursive: true, force: true });
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('[AC-004.3] 设备 HMAC actor_hash 与 CI 标识：确定性、域分隔、密钥权限与错误码', () => {
  const secret = Buffer.from('0123456789abcdef0123456789abcdef', 'utf8');
  const a1 = computeActorHash({ secret, projectId: 'proj-a' });
  const a2 = computeActorHash({ secret, projectId: 'proj-a' });
  const b = computeActorHash({ secret: Buffer.from('ffffffffffffffffffffffffffffffff', 'utf8'), projectId: 'proj-a' });
  const otherProject = computeActorHash({ secret, projectId: 'proj-b' });
  assert.match(a1, /^actor_[0-9a-f]{32}$/);
  assert.equal(a1, a2, '同密钥同项目必须确定性一致');
  assert.notEqual(a1, b, '不同密钥必须得到不同 actor_hash');
  assert.notEqual(a1, otherProject, '不同项目必须域分隔');
  assert.equal(a1, `actor_${crypto.createHmac('sha256', secret).update('guanwei-actor-v1:proj-a').digest('hex').slice(0, 32)}`);
  assert.equal(computeCiActorHash('pipe-9f3a'), 'ci_runner:pipe-9f3a');
  assert.throws(() => computeCiActorHash(''), (error) => error instanceof ActorKeyError && error.code === 'INVALID_PIPELINE_HASH');

  const { base, repo } = makeFixture();
  try {
    const { config, rootReal } = loadGuanweiConfig({ root: repo });
    const fromFile = resolveActorHash({ rootReal, config, env: {} });
    assert.match(fromFile.actor_hash, /^actor_[0-9a-f]{32}$/);
    assert.equal(fromFile.key_source, 'key_file');
    const fromEnv = resolveActorHash({ rootReal, config, env: { GW_TEST_ACTOR_KEY: 'env-secret-0123456789abcdef' } });
    assert.equal(fromEnv.key_source, 'env');
    assert.notEqual(fromEnv.actor_hash, fromFile.actor_hash);
    assert.throws(() => requireActorHash({ rootReal, config, env: { GW_TEST_ACTOR_KEY: 'short' } }), (error) => error.code === 'ACTOR_KEY_TOO_SHORT');

    fs.chmodSync(path.join(repo, '.guanwei', 'actor.key'), 0o644);
    assert.throws(() => loadActorSecret({ rootReal, config, env: {} }), (error) => error.code === 'ACTOR_KEY_PERMISSIONS');
    fs.rmSync(path.join(repo, '.guanwei', 'actor.key'));
    const missing = resolveActorHash({ rootReal, config, env: {} });
    assert.equal(missing.actor_hash, null);
    assert.equal(missing.error.code, 'ACTOR_KEY_MISSING');
    assert.throws(() => requireActorHash({ rootReal, config, env: {} }), (error) => error.code === 'ACTOR_KEY_MISSING');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('[AC-004.3] Dry-Run 与 CLI preview 输出仅含哈希/计数/原因码，0 路径 0 文件名 0 正文；serve 拒绝非回环地址', () => {
  const { base, repo } = makeFixture();
  try {
    const report = buildDryRunReport({ root: repo, env: {} });
    assert.equal(report.dry_run, true);
    assert.equal(report.config_found, true);
    assert.equal(report.project_id, 'fixture-proj');
    assert.equal(report.collector_id, 'test-collector');
    assert.match(report.actor_hash, /^actor_[0-9a-f]{32}$/);
    assert.equal(report.actor_key.source, 'key_file');
    assert.equal(report.redaction.content_policy, 'metadata-only');
    assert.deepEqual(report.redaction, DRY_RUN_REDACTION_SUMMARY);
    assert.ok(report.redaction.stripped_content_keys.includes('user_prompt'));
    assert.ok(report.redaction.stripped_identity_keys.includes('user.email'));
    const serialized = JSON.stringify(report);
    for (const forbidden of [repo, fs.realpathSync(repo), '/Users/', 'system.md', 'review.md', 'turn-1.txt', 'agent.config.json', 'edit.schema.json', 'SECRET_PROMPT_CONTENT_ONE', 'SECRET_PROMPT_CONTENT_TWO', 'SECRET_RENDERED_CONTENT', '0123456789abcdef0123456789abcdef']) {
      assert.equal(serialized.includes(forbidden), false, `Dry-Run 输出不得包含 ${forbidden}`);
    }
    assert.equal(report.details.sets.prompt_templates.file_count, 2);
    assert.equal(report.fingerprints.git_dirty, false);

    const cliPreview = spawnSync(process.execPath, [CLI, 'collector', 'preview', '--root', repo], { encoding: 'utf8', timeout: 15000 });
    assert.equal(cliPreview.status, 0, cliPreview.stderr);
    const cliJson = JSON.parse(cliPreview.stdout);
    assert.equal(cliJson.project_id, 'fixture-proj');
    assert.equal(cliPreview.stdout.includes(repo), false);
    assert.equal(cliPreview.stdout.includes('SECRET_PROMPT_CONTENT'), false);

    const badHost = spawnSync(process.execPath, [CLI, 'collector', 'serve', '--root', repo, '--host', '0.0.0.0'], { encoding: 'utf8', timeout: 15000 });
    assert.equal(badHost.status, 2);
    assert.ok(badHost.stderr.includes('LOCAL_BIND_HOST_FORBIDDEN'));
    const badDomain = spawnSync(process.execPath, [CLI, 'collector', 'serve', '--root', repo, '--host', '::'], { encoding: 'utf8', timeout: 15000 });
    assert.equal(badDomain.status, 2);
    assert.ok(badDomain.stderr.includes('LOCAL_BIND_HOST_FORBIDDEN'));
    const badMode = spawnSync(process.execPath, [CLI, 'collector', 'serve', '--root', repo], { encoding: 'utf8', timeout: 15000, env: { ...process.env, DEPLOY_MODE: 'enterprise' } });
    assert.equal(badMode.status, 2);
    assert.ok(badMode.stderr.includes('DEPLOY_MODE_UNSUPPORTED'));
    const unknown = spawnSync(process.execPath, [CLI, 'nope'], { encoding: 'utf8', timeout: 15000 });
    assert.equal(unknown.status, 2);
    const help = spawnSync(process.execPath, [CLI, '--help'], { encoding: 'utf8', timeout: 15000 });
    assert.equal(help.status, 0);
    assert.ok(help.stdout.includes('collector preview') && help.stdout.includes('collector serve'));
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});
