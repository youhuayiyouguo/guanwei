import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  build,
  scanArtifacts,
  verifyManifest,
  generateManifest,
  DEFAULT_SOURCE_DIR,
  BUILD_VERSION
} from '../scripts/build.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function makeTempDir(prefix = 'gw-build-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('[AC-002.3] 构建以 web/src 为唯一源输出 dist 与含 SHA-256 的 manifest 并通过安全扫描', () => {
  const tmp = makeTempDir();
  const distDir = path.join(tmp, 'dist');
  try {
    const result = build({
      sourceDir: DEFAULT_SOURCE_DIR,
      distDir,
      buildVersion: BUILD_VERSION,
      generatedAt: '2026-12-30T00:00:00.000Z'
    });
    assert.equal(result.ok, true);
    assert.equal(result.scan.passed, true);
    assert.equal(result.verification.ok, true);

    const manifest = JSON.parse(fs.readFileSync(path.join(distDir, 'manifest.json'), 'utf8'));
    assert.equal(manifest.buildVersion, BUILD_VERSION);
    assert.equal(manifest.sourceDir, 'web/src');
    const sourceFiles = fs.readdirSync(DEFAULT_SOURCE_DIR, { recursive: true }).filter((item) => typeof item === 'string' && fs.statSync(path.join(DEFAULT_SOURCE_DIR, item)).isFile()).length;
    assert.equal(manifest.files.length, sourceFiles, '应包含全部 web/src 源文件');
    assert.ok(manifest.files.length >= 12);
    const paths = manifest.files.map((file) => file.path);
    const requiredFiles = [
      'index.html',
      'styles.css',
      'app.mjs',
      'data.mjs',
      'favicon.svg',
      'core/schema.mjs',
      'core/redaction.mjs',
      'core/diagnostics.mjs',
      'core/trace-tree.mjs',
      'core/metrics.mjs',
      'sources/source-contract.mjs',
      'sources/static-source.mjs'
    ];
    for (const required of requiredFiles) {
      assert.ok(paths.includes(required), `manifest 缺少 ${required}`);
    }
    for (const file of manifest.files) {
      assert.match(file.sha256, /^[0-9a-f]{64}$/);
      assert.equal(typeof file.bytes, 'number');
      assert.ok(file.bytes > 0);
      const disk = fs.readFileSync(path.join(distDir, file.path));
      assert.equal(file.bytes, disk.length);
    }
    assert.equal(manifest.totalBytes, manifest.files.reduce((sum, file) => sum + file.bytes, 0));
    assert.equal(manifest.fileCount, manifest.files.length);

    const second = generateManifest(distDir, { buildVersion: BUILD_VERSION, generatedAt: '2026-12-30T00:00:00.000Z' });
    assert.equal(second.totalBytes, manifest.totalBytes);
    assert.deepEqual(second.files, manifest.files, '同源构建 manifest 应稳定可复现');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('[AC-002.3] 产物篡改、缺失或多余文件会被 manifest 校验拦截', () => {
  const tmp = makeTempDir();
  const distDir = path.join(tmp, 'dist');
  try {
    const result = build({ distDir, generatedAt: '2026-12-30T00:00:00.000Z' });
    assert.equal(result.ok, true);

    fs.appendFileSync(path.join(distDir, 'app.mjs'), '\n// tampered\n');
    const tampered = verifyManifest(distDir);
    assert.equal(tampered.ok, false);
    assert.ok(tampered.errors.some((msg) => msg.includes('SHA-256 不匹配')));

    fs.rmSync(path.join(distDir, 'manifest.json'));
    const missingManifest = verifyManifest(distDir);
    assert.equal(missingManifest.ok, false);
    assert.ok(missingManifest.errors[0].includes('manifest.json'));

    fs.writeFileSync(path.join(distDir, 'manifest.json'), JSON.stringify({ buildVersion: 'x', files: [] }));
    const mismatch = verifyManifest(distDir);
    assert.equal(mismatch.ok, false);
    assert.ok(mismatch.errors.some((msg) => msg.includes('未写入 manifest')));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('[AC-002.3] 安全扫描拦截绝对路径、凭据、原始提示词/源码泄露与外链 CDN', () => {
  const tmp = makeTempDir();
  try {
    fs.writeFileSync(path.join(tmp, 'clean.html'), '<!doctype html><p>ok</p>');
    const clean = scanArtifacts(tmp);
    assert.equal(clean.passed, true);
    assert.equal(clean.findings.length, 0);

    const fakeAws = `AKIA${'A'.repeat(16)}`;
    const fakeGithub = `ghp_${'B'.repeat(36)}`;
    const fakeSk = `sk-${'live'}-${'C'.repeat(20)}`;
    const fakeKey = ['-----BEGIN', 'RSA PRIVATE KEY-----'].join(' ');
    const cases = [
      ['/Users/someone/private/repo/index.html', 'absolute_path'],
      [`token = "${fakeAws}"`, 'credential_or_token'],
      [fakeGithub, 'credential_or_token'],
      [fakeSk, 'credential_or_token'],
      [fakeKey, 'credential_or_token'],
      ['RAW_PROMPT_BODY_BEGIN 用户真实提示词', 'raw_prompt_or_source_leak'],
      ['RAW_SOURCE_DUMP_BEGIN', 'raw_prompt_or_source_leak'],
      ['<script src="https://cdn.jsdelivr.net/npm/vue"></script>', 'external_cdn'],
      ['@import url("https://fonts.googleapis.com/css2?family=Inter");', 'external_cdn']
    ];
    for (const [payload, ruleId] of cases) {
      fs.writeFileSync(path.join(tmp, 'bad.html'), payload);
      const scan = scanArtifacts(tmp);
      assert.equal(scan.passed, false, `应拦截: ${payload}`);
      assert.ok(scan.findings.some((finding) => finding.ruleId === ruleId), `应命中规则 ${ruleId}`);
    }
    fs.rmSync(path.join(tmp, 'bad.html'));
    fs.writeFileSync(path.join(tmp, 'clean.html'), '<!doctype html><p>ok</p>');
    assert.equal(scanArtifacts(tmp).passed, true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('[AC-004.2] package.json 脚本、.sop/config.json 与 CI/Pages 工作流模板完整', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  for (const script of ['test', 'test:unit', 'test:e2e', 'build', 'build:check', 'preview']) {
    assert.equal(typeof pkg.scripts[script], 'string', `缺少 npm 脚本 ${script}`);
    assert.ok(pkg.scripts[script].length > 0);
  }
  assert.equal(pkg.type, 'module');

  const sop = JSON.parse(fs.readFileSync(path.join(ROOT, '.sop/config.json'), 'utf8'));
  for (const level of ['L1', 'L2', 'L3']) {
    assert.ok(Array.isArray(sop.verification[level]), `${level} 应为数组`);
    assert.ok(sop.verification[level].length > 0, `${level} 命令不得为空数组`);
    for (const cmd of sop.verification[level]) {
      assert.equal(typeof cmd, 'string');
      assert.ok(cmd.trim().length > 4, `${level} 命令应为真实可执行命令`);
    }
  }
  assert.ok(sop.verification.L1.join(' ').includes('node --check'));
  assert.ok(sop.verification.L1.join(' ').includes('build.mjs --check'));
  assert.ok(sop.verification.L2.join(' ').includes('node --test'));
  assert.ok(sop.verification.L3.join(' ').includes('e2e.mjs'));

  const ci = fs.readFileSync(path.join(ROOT, 'docs/workflows/ci.yml'), 'utf8');
  assert.ok(ci.includes('npm run test:unit'));
  assert.ok(ci.includes('npm run build:check'));
  assert.ok(ci.includes('npm run test:e2e'));

  const deploy = fs.readFileSync(path.join(ROOT, 'docs/workflows/deploy-pages.yml'), 'utf8');
  assert.ok(deploy.includes('npm run build'));
  assert.ok(deploy.includes('manifest.json'));
  assert.ok(deploy.includes('upload-pages-artifact'));
  assert.ok(deploy.includes('deploy-pages'));
  assert.ok(deploy.includes('dist'));
});

test('[AC-003.1] 单元测试体系使用 node:test + assert/strict、全部绑定 AC 标签且禁止跳过/关注/空断言', () => {
  const testsDir = path.join(ROOT, 'tests');
  const testFiles = fs
    .readdirSync(testsDir)
    .filter((name) => name.endsWith('.test.mjs'))
    .sort();
  assert.ok(testFiles.length >= 8, `单元测试文件数量不足: ${testFiles.length}`);
  const requiredModules = ['schema', 'redaction', 'diagnostics', 'trace-tree', 'metrics', 'source-contract', 'workbench-ui', 'preview-server'];
  for (const moduleName of requiredModules) {
    assert.ok(testFiles.includes(`${moduleName}.test.mjs`), `缺少测试文件 ${moduleName}.test.mjs`);
  }
  const skipOnlyPattern = new RegExp(`\\b(?:it|test|describe|context|suite)\\.(?:${['skip', 'only', 'todo'].join('|')})\\s*\\(`);
  let totalCases = 0;
  for (const name of testFiles) {
    const content = fs.readFileSync(path.join(testsDir, name), 'utf8');
    assert.ok(content.includes("from 'node:test'"), `${name} 应使用 node:test`);
    assert.ok(content.includes("from 'node:assert/strict'"), `${name} 应使用 node:assert/strict`);
    assert.equal(skipOnlyPattern.test(content), false, `${name} 不得包含跳过或仅运行标记`);
    const titles = Array.from(content.matchAll(/\btest\(\s*'([^']+)'/g)).map((match) => match[1]);
    assert.ok(titles.length > 0, `${name} 应包含测试用例`);
    for (const title of titles) {
      totalCases += 1;
      assert.match(title, /\[AC-\d+\.\d+\]/, `${name} 用例缺少 AC 标签: ${title}`);
    }
  }
  assert.ok(totalCases >= 45, `单元测试用例应覆盖全部 AC，当前仅 ${totalCases} 条`);
});

test('[AC-002.3] 新版静态资产（三视图入口、favicon.svg 与核心引擎）全部进入构建清单且无外链', () => {
  const tmp = makeTempDir();
  const distDir = path.join(tmp, 'dist');
  try {
    const result = build({ distDir, generatedAt: '2026-12-31T00:00:00.000Z' });
    assert.equal(result.ok, true);
    assert.equal(result.scan.passed, true);
    assert.equal(result.scan.findings.length, 0, '安全扫描应 0 命中');
    assert.ok(result.scan.scannedFiles >= 10, '安全扫描应覆盖全部文本产物');
    const manifest = JSON.parse(fs.readFileSync(path.join(distDir, 'manifest.json'), 'utf8'));
    const paths = manifest.files.map((file) => file.path);
    assert.ok(paths.includes('favicon.svg'), 'manifest 应包含修复后的 SVG 图标');
    assert.ok(paths.includes('app.mjs') && paths.includes('data.mjs') && paths.includes('styles.css') && paths.includes('index.html'));
    assert.equal(paths.some((p) => p.startsWith('ui/')), false, '构建产物不应残留已移除的旧版 ui/ 模块');
    const distIndex = fs.readFileSync(path.join(distDir, 'index.html'), 'utf8');
    assert.ok(distIndex.includes('href="./favicon.svg"'), '产物 index.html 应声明 favicon.svg');
    assert.ok(distIndex.includes('id="view-evals"') && distIndex.includes('id="view-ingest"'), '产物应包含新版三视图壳层');
    const distApp = fs.readFileSync(path.join(distDir, 'app.mjs'), 'utf8');
    assert.equal(/\sstyle\s*=\s*["']/.test(distApp), false, '产物 app.mjs 不应包含内联 style 属性');
    assert.equal(/https?:\/\//.test(distApp), false, '产物 app.mjs 不应包含外链 URL');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
