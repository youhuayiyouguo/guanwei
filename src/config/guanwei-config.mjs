/**
 * 观微（Guanwei）M1 — `.guanwei.yaml` 本地配置解析与路径安全。
 *
 * 零依赖：仅实现 `.guanwei.yaml` 所需的 YAML 子集（嵌套映射、标量、行内列表 `[a, b]` 与块列表 `- item`）。
 * 安全约束（ADR-003）：
 * - 配置仅本机读取；任何 glob / 路径必须为仓库内相对 POSIX 路径，拒绝绝对路径、反斜杠与 `..` 穿越；
 * - 匹配到的 symlink 经 realpath 校验，指向仓库外即跳过并记入 Dry-Run 跳过报告，不阻塞 Trace 转发；
 * - 所有输出与报告仅含哈希、计数与原因码，绝不包含文件名、绝对路径或文件内容。
 */

import fs from 'node:fs';
import path from 'node:path';

export class ConfigError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ConfigError';
    this.code = code;
  }
}

export const DEFAULT_CONFIG = Object.freeze({
  version: 1,
  project_id: 'guanwei-local',
  git_root: '.',
  prompt_templates: [],
  rendered_prompts: [],
  agent_configs: [],
  tool_schemas: [],
  actor: { key_env: 'GUANWEI_ACTOR_KEY', key_file: '.guanwei/actor.key' },
  collector: { id: 'local' }
});

/* ------------------------- Minimal YAML subset parser ------------------------- */

function stripComment(line) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (ch === '#' && !inSingle && !inDouble && (i === 0 || /\s/.test(line[i - 1]))) return line.slice(0, i);
  }
  return line;
}

function parseScalar(raw) {
  const text = raw.trim();
  if (text === '') return '';
  if (text.startsWith('"') && text.endsWith('"') && text.length >= 2) {
    return text.slice(1, -1).replace(/\\"/g, '"').replace(/\\n/g, '\n').replace(/\\\\/g, '\\');
  }
  if (text.startsWith("'") && text.endsWith("'") && text.length >= 2) return text.slice(1, -1).replace(/''/g, "'");
  if (text === 'true') return true;
  if (text === 'false') return false;
  if (text === 'null' || text === '~') return null;
  if (/^-?\d+(?:\.\d+)?$/.test(text)) return Number(text);
  if (text.startsWith('[') && text.endsWith(']')) {
    const inner = text.slice(1, -1).trim();
    if (!inner) return [];
    return splitInlineList(inner).map((part) => parseScalar(part));
  }
  return text;
}

function splitInlineList(inner) {
  const parts = [];
  let current = '';
  let quote = null;
  for (const ch of inner) {
    if (quote) {
      current += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
    } else if (ch === ',') {
      parts.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim().length) parts.push(current);
  return parts;
}

/**
 * 解析 YAML 子集为普通对象。仅支持映射嵌套、块列表（标量项）、行内列表与标量值。
 */
export function parseYaml(text) {
  const tokens = [];
  const lines = String(text || '')
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/);
  for (const rawLine of lines) {
    const withoutComment = stripComment(rawLine);
    if (!withoutComment.trim()) continue;
    const indent = withoutComment.match(/^ */)[0].length;
    const content = withoutComment.trim();
    if (content === '---' || content === '...') continue;
    tokens.push({ indent, content });
  }
  if (!tokens.length) return {};
  const parsed = parseBlock(tokens, 0, tokens[0].indent);
  if (parsed.next !== tokens.length) throw new ConfigError('CONFIG_PARSE_ERROR', 'YAML 缩进结构不合法');
  return parsed.value;
}

function parseBlock(tokens, start, indent) {
  if (tokens[start].content.startsWith('- ')) {
    const list = [];
    let i = start;
    while (i < tokens.length && tokens[i].indent === indent && tokens[i].content.startsWith('- ')) {
      list.push(parseScalar(tokens[i].content.slice(2)));
      i += 1;
    }
    return { value: list, next: i };
  }
  const obj = {};
  let i = start;
  while (i < tokens.length && tokens[i].indent === indent && !tokens[i].content.startsWith('- ')) {
    const token = tokens[i];
    const colon = token.content.indexOf(':');
    if (colon <= 0) throw new ConfigError('CONFIG_PARSE_ERROR', 'YAML 行缺少 key: value 结构');
    const key = token.content.slice(0, colon).trim();
    const rest = token.content.slice(colon + 1).trim();
    if (rest === '') {
      const nextToken = tokens[i + 1];
      if (nextToken && nextToken.indent > indent) {
        const child = parseBlock(tokens, i + 1, nextToken.indent);
        obj[key] = child.value;
        i = child.next;
      } else {
        obj[key] = {};
        i += 1;
      }
    } else {
      obj[key] = parseScalar(rest);
      i += 1;
    }
  }
  return { value: obj, next: i };
}

/* ------------------------- Path safety ------------------------- */

export function assertSafeRelativePath(input, { field = 'path', allowGlob = true } = {}) {
  if (typeof input !== 'string' || input.trim() === '') {
    throw new ConfigError('PATH_EMPTY', `${field} 不能为空`);
  }
  const value = input.trim();
  if (value.includes('\\')) throw new ConfigError('PATH_BACKSLASH', `${field} 必须使用 POSIX 分隔符`);
  if (value.includes('\0')) throw new ConfigError('PATH_INVALID', `${field} 含非法字符`);
  if (value.startsWith('/') || /^[A-Za-z]:/.test(value)) throw new ConfigError('PATH_ABSOLUTE', `${field} 必须为仓库内相对路径`);
  const segments = value.split('/');
  if (segments.includes('..')) throw new ConfigError('PATH_TRAVERSAL', `${field} 禁止包含 .. 路径穿越`);
  if (!allowGlob && (value.includes('*') || value.includes('?') || value.includes('['))) {
    throw new ConfigError('PATH_INVALID', `${field} 不允许通配符`);
  }
  return value.replace(/^\.\//, '').replace(/\/+$/, '') || '.';
}

function isWithin(rootReal, candidateReal) {
  return candidateReal === rootReal || candidateReal.startsWith(`${rootReal}${path.sep}`);
}

/**
 * 解析仓库内相对路径为真实路径并校验不逃逸仓库根（symlink 逃逸抛 PATH_OUTSIDE_REPO）。
 */
export function resolveInsideRoot(rootReal, relPath, { allowMissing = false } = {}) {
  const safeRel = assertSafeRelativePath(relPath, { allowGlob: false });
  const candidate = path.resolve(rootReal, safeRel);
  if (!isWithin(rootReal, candidate)) throw new ConfigError('PATH_OUTSIDE_REPO', '路径越出仓库根目录');
  if (!fs.existsSync(candidate)) {
    if (allowMissing) return { full: candidate, real: candidate };
    throw new ConfigError('PATH_NOT_FOUND', '路径不存在');
  }
  const real = fs.realpathSync(candidate);
  if (!isWithin(rootReal, real)) throw new ConfigError('PATH_OUTSIDE_REPO', 'symlink 指向仓库外，已拒绝');
  return { full: candidate, real };
}

/* ------------------------- Config loading ------------------------- */

function ensureStringArray(value, field) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new ConfigError('CONFIG_INVALID', `${field} 必须为字符串数组`);
  }
  return value.map((item) => assertSafeRelativePath(item, { field, allowGlob: true }));
}

export function normalizeConfig(raw = {}) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ConfigError('CONFIG_INVALID', '.guanwei.yaml 根节点必须为映射');
  }
  const projectId = raw.project_id === undefined ? DEFAULT_CONFIG.project_id : String(raw.project_id);
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(projectId)) {
    throw new ConfigError('CONFIG_INVALID', 'project_id 仅允许字母、数字、点、下划线与连字符（1-64 字符）');
  }
  const gitRoot = assertSafeRelativePath(raw.git_root === undefined ? '.' : String(raw.git_root), { field: 'git_root', allowGlob: false });
  const actorRaw = raw.actor && typeof raw.actor === 'object' ? raw.actor : {};
  const keyEnv = actorRaw.key_env === undefined ? DEFAULT_CONFIG.actor.key_env : String(actorRaw.key_env);
  const keyFile = assertSafeRelativePath(actorRaw.key_file === undefined ? DEFAULT_CONFIG.actor.key_file : String(actorRaw.key_file), {
    field: 'actor.key_file',
    allowGlob: false
  });
  const collectorRaw = raw.collector && typeof raw.collector === 'object' ? raw.collector : {};
  const collectorId = collectorRaw.id === undefined ? DEFAULT_CONFIG.collector.id : String(collectorRaw.id);
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(collectorId)) throw new ConfigError('CONFIG_INVALID', 'collector.id 仅允许字母、数字、点、下划线与连字符');
  return {
    version: raw.version === undefined ? 1 : Number(raw.version),
    project_id: projectId,
    git_root: gitRoot,
    prompt_templates: ensureStringArray(raw.prompt_templates, 'prompt_templates'),
    rendered_prompts: ensureStringArray(raw.rendered_prompts, 'rendered_prompts'),
    agent_configs: ensureStringArray(raw.agent_configs, 'agent_configs'),
    tool_schemas: ensureStringArray(raw.tool_schemas, 'tool_schemas'),
    actor: { key_env: keyEnv, key_file: keyFile },
    collector: { id: collectorId }
  };
}

/**
 * 加载并校验 `.guanwei.yaml`。不存在时返回默认配置（exists=false）。
 */
export function loadGuanweiConfig({ root = process.cwd(), configPath = '.guanwei.yaml' } = {}) {
  const rootReal = fs.realpathSync(path.resolve(root));
  const safeConfigPath = assertSafeRelativePath(configPath, { field: 'configPath', allowGlob: false });
  const { full, real } = resolveInsideRoot(rootReal, safeConfigPath, { allowMissing: true });
  if (!fs.existsSync(full)) {
    return { config: normalizeConfig({}), exists: false, rootReal, configFile: real };
  }
  const raw = fs.readFileSync(full, 'utf8');
  const parsed = parseYaml(raw);
  return { config: normalizeConfig(parsed), exists: true, rootReal, configFile: real };
}

export function resolveGitRoot(rootReal, config) {
  return resolveInsideRoot(rootReal, config.git_root || '.').real;
}

/* ------------------------- Glob matching & walking ------------------------- */

export function globToRegExp(pattern) {
  let out = '^';
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === '*') {
      if (pattern[i + 1] === '*') {
        if (pattern[i + 2] === '/') {
          out += '(?:.*/)?';
          i += 2;
        } else {
          out += '.*';
          i += 1;
        }
      } else {
        out += '[^/]*';
      }
    } else if (ch === '?') {
      out += '[^/]';
    } else if ('\\^$.|+()[]{}'.includes(ch)) {
      out += `\\${ch}`;
    } else {
      out += ch;
    }
  }
  out += '$';
  return new RegExp(out);
}

const WALK_IGNORE_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', 'coverage', '.worktrees', '.sop']);

export function walkRepoFiles(rootReal, { ignoreDirs = WALK_IGNORE_DIRS } = {}) {
  const files = [];
  const visit = (dirAbs, relPrefix) => {
    let entries;
    try {
      entries = fs.readdirSync(dirAbs, { withFileTypes: true });
    } catch (error) {
      if (error && error.code === 'ENOENT') return;
      throw error;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (ignoreDirs.has(entry.name)) continue;
        visit(path.join(dirAbs, entry.name), relPrefix ? `${relPrefix}/${entry.name}` : entry.name);
      } else if (entry.isFile() || entry.isSymbolicLink()) {
        const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
        files.push(rel);
      }
    }
  };
  visit(rootReal, '');
  return files.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * 按 pattern 列表收集仓库内文件：返回 { matched: [{relPath, pattern}], skipped: [{pattern, reason}] }。
 * 指向仓库外的 symlink 不抛错，而是记入 skipped（不阻塞 Trace 转发）。
 */
export function collectMatchedFiles(rootReal, patterns = []) {
  const matched = [];
  const skipped = [];
  const allFiles = walkRepoFiles(rootReal);
  for (const pattern of patterns) {
    const safePattern = assertSafeRelativePath(pattern, { field: 'pattern', allowGlob: true });
    const regex = globToRegExp(safePattern);
    const hits = allFiles.filter((rel) => regex.test(rel));
    for (const rel of hits) {
      const abs = path.join(rootReal, rel);
      try {
        const real = fs.realpathSync(abs);
        if (!isWithin(rootReal, real)) {
          skipped.push({ pattern: safePattern, reason: 'SYMLINK_ESCAPE' });
          continue;
        }
        const stat = fs.statSync(real);
        if (!stat.isFile()) {
          skipped.push({ pattern: safePattern, reason: 'NOT_A_FILE' });
          continue;
        }
        matched.push({ relPath: rel.split(path.sep).join('/'), pattern: safePattern, realPath: real });
      } catch (error) {
        const reason = error && error.code === 'ENOENT' ? 'BROKEN_SYMLINK' : 'UNREADABLE';
        skipped.push({ pattern: safePattern, reason });
      }
    }
  }
  return { matched, skipped };
}
