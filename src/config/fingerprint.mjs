/**
 * 观微（Guanwei）M1 — 确定性版本指纹规范化（ADR-003）。
 *
 * 规范化规则：
 * 1. 文件严格按仓库相对 POSIX 路径 UTF-8 字典序排序；
 * 2. 文本统一 UTF-8 解码、剥离 BOM、CRLF/CR 归一为 LF、去除每行尾随空白；
 * 3. `.json` 文件解析后按键名字典序稳定序列化（消除逻辑等价但键序不同的漂移）；
 * 4. `prompt_template_hash`（模板集合）与 `rendered_prompt_hash`（每次调用渲染后请求级文件集合）分离；
 * 5. `code_commit` 取 git HEAD 短 SHA，同时强制注入 `git_dirty`（工作区存在未提交跟踪改动即为 true）。
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { collectMatchedFiles, resolveGitRoot } from './guanwei-config.mjs';

const decoder = new TextDecoder('utf-8', { fatal: false });

export function normalizeText(input) {
  let text = Buffer.isBuffer(input) || input instanceof Uint8Array ? decoder.decode(input) : String(input ?? '');
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  text = text.replace(/\r\n?/g, '\n');
  text = text.replace(/[ \t]+$/gm, '');
  return text;
}

export function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value === undefined ? null : value);
  if (Array.isArray(value)) return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  const keys = Object.keys(value)
    .filter((key) => value[key] !== undefined)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
}

export function normalizeFileContent(relPath, buffer) {
  const text = normalizeText(buffer);
  if (relPath.toLowerCase().endsWith('.json')) {
    try {
      return stableStringify(JSON.parse(text));
    } catch {
      return text;
    }
  }
  return text;
}

function comparePaths(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * 对一个 glob 集合计算确定性哈希。返回 { hash, fileCount, skipped, patternCount }；
 * 空集合时 hash 为 null；不输出任何文件名或绝对路径。
 */
export function hashFileSet(rootReal, patterns = []) {
  const { matched, skipped } = collectMatchedFiles(rootReal, patterns);
  const unique = new Map();
  for (const entry of matched) {
    if (!unique.has(entry.relPath)) unique.set(entry.relPath, entry);
  }
  const relPaths = Array.from(unique.keys()).sort(comparePaths);
  if (!relPaths.length) {
    return { hash: null, fileCount: 0, skipped, patternCount: patterns.length };
  }
  const aggregate = crypto.createHash('sha256');
  for (const relPath of relPaths) {
    const full = unique.get(relPath).realPath;
    const normalized = normalizeFileContent(relPath, fs.readFileSync(full));
    const fileHash = crypto.createHash('sha256').update(normalized, 'utf8').digest('hex');
    aggregate.update(`file:${relPath}\n${fileHash}\n`, 'utf8');
  }
  return { hash: `sha256:${aggregate.digest('hex')}`, fileCount: relPaths.length, skipped, patternCount: patterns.length };
}

export function getGitInfo(rootReal) {
  try {
    const commit = execFileSync('git', ['-C', rootReal, 'rev-parse', '--short', 'HEAD'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    }).trim();
    const status = execFileSync('git', ['-C', rootReal, 'status', '--porcelain', '--untracked-files=no'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    });
    return { code_commit: commit || null, git_dirty: status.trim().length > 0 };
  } catch {
    return { code_commit: null, git_dirty: true, reason: 'NOT_GIT_REPO' };
  }
}

function promptVersionOf(templateHash) {
  if (!templateHash) return null;
  const hex = templateHash.replace(/^sha256:/, '');
  return `pt-${hex.slice(0, 12)}`;
}

/**
 * 计算整套版本指纹：4 类文件集合哈希 + git 信息。
 * 返回的 fingerprints 可直接注入事件；details 仅用于本地 Dry-Run（只含计数/哈希/原因码）。
 */
export function computeFingerprints({ rootReal, config }) {
  const gitRoot = resolveGitRoot(rootReal, config);
  const templates = hashFileSet(gitRoot, config.prompt_templates || []);
  const rendered = hashFileSet(gitRoot, config.rendered_prompts || []);
  const agentConfigs = hashFileSet(gitRoot, config.agent_configs || []);
  const toolSchemas = hashFileSet(gitRoot, config.tool_schemas || []);
  const git = getGitInfo(gitRoot);

  const skipped = [
    ...templates.skipped.map((s) => ({ group: 'prompt_templates', ...s })),
    ...rendered.skipped.map((s) => ({ group: 'rendered_prompts', ...s })),
    ...agentConfigs.skipped.map((s) => ({ group: 'agent_configs', ...s })),
    ...toolSchemas.skipped.map((s) => ({ group: 'tool_schemas', ...s }))
  ];

  return {
    fingerprints: {
      prompt_version: promptVersionOf(templates.hash),
      prompt_template_hash: templates.hash,
      rendered_prompt_hash: rendered.hash,
      agent_config_hash: agentConfigs.hash,
      tool_schema_hash: toolSchemas.hash,
      code_commit: git.code_commit,
      git_dirty: git.git_dirty
    },
    details: {
      git: { code_commit: git.code_commit, git_dirty: git.git_dirty, reason: git.reason || null },
      sets: {
        prompt_templates: { hash: templates.hash, file_count: templates.fileCount, pattern_count: templates.patternCount },
        rendered_prompts: { hash: rendered.hash, file_count: rendered.fileCount, pattern_count: rendered.patternCount },
        agent_configs: { hash: agentConfigs.hash, file_count: agentConfigs.fileCount, pattern_count: agentConfigs.patternCount },
        tool_schemas: { hash: toolSchemas.hash, file_count: toolSchemas.fileCount, pattern_count: toolSchemas.patternCount }
      },
      skipped
    }
  };
}

export { path };
