#!/usr/bin/env node
/**
 * 观微（Guanwei）静态构建脚本（ADR-007）。
 * - 以 web/src 为唯一构建源输出 dist/；
 * - 生成含全部文件 SHA-256 的 dist/manifest.json；
 * - 内置构建产物安全扫描：零绝对路径、零凭据/Token、零原始提示词/源码泄露、零外链 CDN；
 * - --check 模式额外校验 manifest 完整性与必需产物，失败退出非 0。
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const REPO_ROOT = path.resolve(__dirname, '..');
export const DEFAULT_SOURCE_DIR = path.join(REPO_ROOT, 'web', 'src');
export const DEFAULT_DIST_DIR = path.join(REPO_ROOT, 'dist');
export const BUILD_VERSION = '0.3.0';
export const REQUIRED_ARTIFACTS = Object.freeze(['index.html', 'styles.css', 'app.mjs', 'data.mjs', 'favicon.svg', 'manifest.json']);

export const SECURITY_SCAN_RULES = Object.freeze([
  {
    id: 'absolute_path',
    message: '构建产物包含本机绝对路径',
    pattern: /\/Users\/[A-Za-z0-9._-]+\/|\/home\/[A-Za-z0-9._-]+\/|[A-Za-z]:\\\\Users\\\\/
  },
  {
    id: 'credential_or_token',
    message: '构建产物包含疑似凭据或 Token',
    pattern: /AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{36}|sk-(?:live|proj|ant)-[A-Za-z0-9_-]{16,}|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/
  },
  {
    id: 'raw_prompt_or_source_leak',
    message: '构建产物包含原始提示词或源码泄露标记',
    pattern: /RAW_PROMPT_BODY_BEGIN|RAW_SOURCE_DUMP_BEGIN|PROMPT_CONTENT_LEAK/
  },
  {
    id: 'external_cdn',
    message: '构建产物引用外链 CDN 或外部字体服务',
    pattern: /cdn\.jsdelivr\.net|unpkg\.com|cdnjs\.cloudflare\.com|fonts\.googleapis\.com|fonts\.gstatic\.com|esm\.sh/
  }
]);

const TEXT_EXTENSIONS = new Set(['.html', '.css', '.mjs', '.js', '.json', '.svg', '.txt', '.md']);

function walkFiles(dir, baseDir = dir) {
  const results = [];
  if (!fs.existsSync(dir)) return results;
  const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1));
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full, baseDir));
    } else if (entry.isFile()) {
      results.push(path.relative(baseDir, full).split(path.sep).join('/'));
    }
  }
  return results;
}

export function sha256Buffer(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

export function sha256File(filePath) {
  return sha256Buffer(fs.readFileSync(filePath));
}

export function copyDirectoryClean(sourceDir, distDir) {
  const source = path.resolve(sourceDir);
  const dist = path.resolve(distDir);
  if (!fs.existsSync(source)) throw new Error(`构建源目录不存在：${source}`);
  fs.rmSync(dist, { recursive: true, force: true });
  fs.mkdirSync(dist, { recursive: true });
  for (const rel of walkFiles(source)) {
    const from = path.join(source, rel);
    const to = path.join(dist, rel);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to);
  }
  return walkFiles(dist);
}

export function generateManifest(distDir, { buildVersion = BUILD_VERSION, generatedAt } = {}) {
  const dist = path.resolve(distDir);
  const files = walkFiles(dist)
    .filter((rel) => rel !== 'manifest.json')
    .map((rel) => {
      const buffer = fs.readFileSync(path.join(dist, rel));
      return { path: rel, bytes: buffer.length, sha256: sha256Buffer(buffer) };
    });
  return {
    buildVersion,
    sourceDir: 'web/src',
    generatedAt: generatedAt || new Date().toISOString(),
    fileCount: files.length,
    totalBytes: files.reduce((sum, file) => sum + file.bytes, 0),
    files
  };
}

export function scanArtifacts(dir, { rules = SECURITY_SCAN_RULES } = {}) {
  const root = path.resolve(dir);
  const files = walkFiles(root);
  const findings = [];
  let scannedFiles = 0;
  for (const rel of files) {
    const ext = path.extname(rel).toLowerCase();
    if (!TEXT_EXTENSIONS.has(ext)) continue;
    const full = path.join(root, rel);
    const buffer = fs.readFileSync(full);
    if (buffer.includes(0)) continue;
    scannedFiles += 1;
    const lines = buffer.toString('utf8').split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      for (const rule of rules) {
        if (rule.pattern.test(line)) {
          findings.push({ file: rel, line: i + 1, ruleId: rule.id, message: rule.message });
        }
      }
    }
  }
  return { passed: findings.length === 0, scannedFiles, findings };
}

export function verifyManifest(distDir, { required = REQUIRED_ARTIFACTS } = {}) {
  const dist = path.resolve(distDir);
  const errors = [];
  const manifestPath = path.join(dist, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    return { ok: false, errors: ['缺少 dist/manifest.json'] };
  }
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch {
    return { ok: false, errors: ['manifest.json 不是合法 JSON'] };
  }
  if (!manifest || typeof manifest !== 'object' || !Array.isArray(manifest.files)) {
    return { ok: false, errors: ['manifest.json 缺少 files 数组'] };
  }
  const actual = new Set(walkFiles(dist).filter((rel) => rel !== 'manifest.json'));
  const listed = new Set();
  for (const entry of manifest.files) {
    if (!entry || typeof entry.path !== 'string' || typeof entry.sha256 !== 'string') {
      errors.push('manifest.json 条目缺少 path 或 sha256');
      continue;
    }
    if (listed.has(entry.path)) errors.push(`manifest 重复条目：${entry.path}`);
    listed.add(entry.path);
    const full = path.join(dist, entry.path);
    if (!fs.existsSync(full)) {
      errors.push(`manifest 列出的文件不存在：${entry.path}`);
      continue;
    }
    const buffer = fs.readFileSync(full);
    if (sha256Buffer(buffer) !== entry.sha256) errors.push(`SHA-256 不匹配：${entry.path}`);
    if (buffer.length !== entry.bytes) errors.push(`字节数不匹配：${entry.path}`);
  }
  for (const rel of actual) {
    if (!listed.has(rel)) errors.push(`dist 中存在未写入 manifest 的文件：${rel}`);
  }
  for (const rel of required) {
    if (!fs.existsSync(path.join(dist, rel))) errors.push(`缺少必需产物：${rel}`);
  }
  return { ok: errors.length === 0, errors, fileCount: manifest.files.length, buildVersion: manifest.buildVersion };
}

export function build({ sourceDir = DEFAULT_SOURCE_DIR, distDir = DEFAULT_DIST_DIR, buildVersion = BUILD_VERSION, generatedAt } = {}) {
  const files = copyDirectoryClean(sourceDir, distDir);
  const manifest = generateManifest(distDir, { buildVersion, generatedAt });
  fs.writeFileSync(path.join(distDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  const scan = scanArtifacts(distDir);
  const verification = verifyManifest(distDir);
  const ok = scan.passed && verification.ok;
  return { ok, files, manifest, scan, verification };
}

function resolveGeneratedAt() {
  const epoch = process.env.SOURCE_DATE_EPOCH;
  if (epoch && /^\d+$/.test(epoch)) return new Date(Number(epoch) * 1000).toISOString();
  return undefined;
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return path.resolve(process.argv[1]) === __filename;
  } catch {
    return false;
  }
}

if (isMainModule()) {
  const args = process.argv.slice(2);
  const checkMode = args.includes('--check');
  try {
    const result = build({ generatedAt: resolveGeneratedAt() });
    const summary = {
      ok: result.ok,
      mode: checkMode ? 'build:check' : 'build',
      buildVersion: result.manifest.buildVersion,
      fileCount: result.manifest.fileCount,
      totalBytes: result.manifest.totalBytes,
      manifest: 'dist/manifest.json',
      securityScan: { passed: result.scan.passed, scannedFiles: result.scan.scannedFiles, findings: result.scan.findings },
      verification: result.verification
    };
    console.log(JSON.stringify(summary, null, 2));
    if (!result.ok) {
      console.error('构建校验失败：请修复安全扫描或 manifest 校验问题。');
      process.exit(1);
    }
  } catch (error) {
    console.error(`构建失败：${error && error.message ? error.message : '未知错误'}`);
    process.exit(1);
  }
}
