#!/usr/bin/env node
/**
 * 观微（Guanwei）M1 Ground Truth — 公开 CC BY 4.0 轨迹脱敏转换脚本（YOU-6）。
 *
 * 输入：`scripts/fetch-public-gt-sample.py` 生成的本地原始 JSON（含原始轨迹正文，严禁入仓，转换后立即删除）。
 * 输出：`fixtures/ground-truth/public-derived.json` —— 仅包含白名单结构化脱敏事件与透明 Ground Truth 标签：
 *   - 不输出任何消息正文、工具参数、源码、相对/绝对路径、repo/instance/trajectory 原始标识、tool_call_id；
 *   - 工具名仅映射为匿名规范类别（shell/editor/think/finish/task/search/other）；
 *   - 文件标识仅输出匿名哈希（sha256('guanwei-gt-anon-v1:' + path)[:12]）；
 *   - 观测文本仅在内存中分类为粗粒度状态/错误类别，原文立即丢弃；
 *   - 逐样品执行 raw→sanitized 泄漏断言（原始敏感片段 0 出现）。
 *
 * 标签口径（透明、可复现、不针对规则算法调参）：
 *   - REPEAT_FAILURE_LOOP：数据集 exit_status 为 AgentStuckInLoopError 或 maximum iteration（迭代上限）。
 *   - FINISH_REASON_LENGTH：数据集 exit_status 为 maximum iteration（映射为派生事件最终 llm Span 的 finish_reason='length'；
 *     诚实说明：这是对 OpenHands 迭代上限的派生代理，并非模型供应商原生 finish_reason）。
 *   - REPEATED_FILE_OR_FANOUT：同一匿名文件标识在连续 60 次工具调用窗口内出现 ≥3 次（公共样本为单 Agent，无扇出场景）。
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

export const TRANSFORM_VERSION = 'import-public-gt@1.1.0';
export const ANON_SALT = 'guanwei-gt-anon-v1';
export const ACTION_SALT = 'guanwei-gt-action-v1';
export const RULE_IDS = Object.freeze(['REPEAT_FAILURE_LOOP', 'FINISH_REASON_LENGTH', 'REPEATED_FILE_OR_FANOUT']);
export const EXPECTED_DATASET = 'nebius/SWE-rebench-openhands-trajectories';
const BASE_MS = Date.UTC(2026, 0, 1, 0, 0, 0);

export function sha256(text) {
  return crypto.createHash('sha256').update(String(text), 'utf8').digest('hex');
}

export function canonicalTool(name) {
  const n = String(name || '').toLowerCase();
  if (/bash|shell|terminal|command|exec/.test(n)) return 'shell';
  if (/editor|str_replace|edit|write|apply_patch|create|patch/.test(n)) return 'editor';
  if (/think|thought/.test(n)) return 'think';
  if (/finish|submit|done/.test(n)) return 'finish';
  if (/task|todo/.test(n)) return 'task';
  if (/search|grep|find|browse|web/.test(n)) return 'search';
  return 'other';
}

/**
 * 仅在内存中分类工具观测文本：输出粗粒度 status 与 error_category，不保留任何原文。
 */
export function classifyObservation(text) {
  const low = String(text || '').toLowerCase();
  if (!low.trim()) return { status: 'ok', error_category: null };
  if (/timed out|timeout exceeded|etimedout|request timed out/.test(low)) return { status: 'error', error_category: 'TIMEOUT' };
  if (/output is truncated|characters truncated|chars truncated|\btruncated\b.*(characters|chars|bytes|lines|output)/.test(low)) {
    return { status: 'error', error_category: 'TRUNCATED' };
  }
  if (/traceback \(most recent call last\)/.test(low) || /\bexit code\s*[1-9]\d*\b/.test(low) || /command exited with (?:code|status) [1-9]\d*/.test(low)) {
    return { status: 'error', error_category: 'COMMAND_FAILED' };
  }
  if (/permission denied/.test(low)) return { status: 'error', error_category: 'PERMISSION_DENIED' };
  if (/no such file or directory|file not found/.test(low)) return { status: 'error', error_category: 'FILE_NOT_FOUND' };
  if (/command not found/.test(low)) return { status: 'error', error_category: 'COMMAND_NOT_FOUND' };
  if (/^\s*(?:error|fatal|exception)\b/m.test(low) || /\berror:/.test(low)) {
    return { status: 'error', error_category: 'TOOL_ERROR' };
  }
  return { status: 'ok', error_category: null };
}

function canonicalArgs(args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return '{}';
  const keys = Object.keys(args).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${JSON.stringify(args[key])}`).join(',')}}`;
}

/** 工具动作匿名指纹：仅用于重复相同动作（循环）检测，原参数/路径/命令永不输出。 */
export function anonymizeActionId(toolKind, args) {
  return `a_${sha256(`${ACTION_SALT}:${toolKind}:${canonicalArgs(args)}`).slice(0, 12)}`;
}

export function anonymizeFileId(filePath) {
  if (typeof filePath !== 'string' || !filePath.trim()) return null;
  return `f_${sha256(`${ANON_SALT}:${filePath}`).slice(0, 12)}`;
}

function exitStatusClass(exitStatus) {
  const text = String(exitStatus || '');
  if (text.includes('AgentStuckInLoopError')) return 'stuck_in_loop';
  if (text.includes('maximum iteration')) return 'max_iteration';
  if (text.includes('Timeout')) return 'timeout';
  if (text.startsWith('submit')) return 'submit';
  return 'other_error';
}

function isoAt(offsetMs) {
  return new Date(BASE_MS + offsetMs).toISOString();
}

/**
 * 将单条原始轨迹行转换为脱敏 Guanwei 事件样本。纯函数：输出只含白名单字段。
 */
export function derivePublicSample(rawRow, meta) {
  const exitClass = exitStatusClass(rawRow.exit_status);
  const trajectory = Array.isArray(rawRow.trajectory) ? rawRow.trajectory : [];
  const rowHash = `sha256:${sha256(`${meta.dataset}|${meta.revision}|rg=${meta.row_group}|idx=${rawRow.row_index_in_row_group}|${rawRow.trajectory_id}`)}`;
  const id = `pub-${rowHash.slice(7, 17)}`;

  const spans = [];
  let assistantIndex = 0;
  let toolCallIndex = 0;
  let lastLlmSpanId = null;
  let lastToolSpanId = null;
  const fileOccurrences = new Map(); // fileId -> [{spanId, callIndex}]
  const toolErrorGroups = new Map(); // `${tool}::${category}` -> [spanIds]
  const anomalySpanIds = [];

  let pendingToolCalls = [];
  let pendingToolSpans = [];
  let assistantCount = 0;
  for (const message of trajectory) {
    if (message && message.role === 'assistant') assistantCount += 1;
  }

  const flushObservation = (message) => {
    // 将紧随其后的 tool 消息按顺序配对到当前 assistant 的 tool_calls
    if (!pendingToolSpans.length) return;
    const span = pendingToolSpans[0];
    const { status, error_category } = classifyObservation(message.content);
    span.status = status;
    span.error_category = error_category;
    span.field_sources = { ...(span.field_sources || {}), status: 'relay_enriched', error_category: error_category ? 'relay_enriched' : 'missing' };
    if (status === 'error' && error_category) {
      const key = `${span.tool_name}::${error_category}`;
      if (!toolErrorGroups.has(key)) toolErrorGroups.set(key, []);
      toolErrorGroups.get(key).push(span.span_id);
      if (/^(INVALID_ARGUMENT|ARGUMENT|SCHEMA|TOOL_ARGS|TOOL_PARAMS|PARAMS?)/i.test(error_category)) anomalySpanIds.push(span.span_id);
    }
    pendingToolSpans.shift();
  };

  for (const message of trajectory) {
    if (!message || typeof message !== 'object') continue;
    if (message.role === 'assistant') {
      assistantIndex += 1;
      const llmSpanId = sha256(`span|${rowHash}|llm|${assistantIndex}`).slice(0, 16);
      const isFinalAssistant = assistantIndex === assistantCount;
      let finishReason = null;
      if (isFinalAssistant) {
        if (exitClass === 'max_iteration') finishReason = 'length';
        else if (exitClass === 'submit') finishReason = 'stop';
      }
      spans.push({
        span_id: llmSpanId,
        parent_span_id: null,
        kind: 'llm',
        name: 'derived.llm_turn',
        tool_name: null,
        status: 'ok',
        error_category: null,
        started_at: isoAt(assistantIndex * 1000),
        duration_ms: 1000,
        finish_reason: finishReason,
        tokens: { input: null, output: null, cache_read: null, cache_write: null, reasoning: null },
        attributes: {},
        field_sources: { kind: 'heuristic_inferred', finish_reason: finishReason ? 'heuristic_inferred' : 'missing', started_at: 'heuristic_inferred' }
      });
      lastLlmSpanId = llmSpanId;
      pendingToolCalls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
      pendingToolSpans = [];
      for (const call of pendingToolCalls) {
        toolCallIndex += 1;
        const fn = call && call.function ? call.function : {};
        const toolKind = canonicalTool(fn.name);
        let args = {};
        try {
          const parsed = JSON.parse(fn.arguments || '{}');
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) args = parsed;
        } catch {
          args = {};
        }
        const fileId = typeof args.path === 'string' ? anonymizeFileId(args.path) : null;
        const toolSpanId = sha256(`span|${rowHash}|tool|${toolCallIndex}`).slice(0, 16);
        const attributes = { action_hash: anonymizeActionId(toolKind, args) };
        if (fileId) attributes.anonymous_file_id = fileId;
        const span = {
          span_id: toolSpanId,
          parent_span_id: llmSpanId,
          kind: 'tool',
          name: `derived.tool.${toolKind}`,
          tool_name: toolKind,
          status: 'ok',
          error_category: null,
          started_at: isoAt(toolCallIndex * 1000),
          duration_ms: 100,
          finish_reason: null,
          tokens: { input: null, output: null, cache_read: null, cache_write: null, reasoning: null },
          attributes,
          field_sources: { kind: 'heuristic_inferred', tool_name: 'relay_enriched', status: 'missing', started_at: 'heuristic_inferred' }
        };
        spans.push(span);
        pendingToolSpans.push(span);
        lastToolSpanId = toolSpanId;
        if (fileId) {
          if (!fileOccurrences.has(fileId)) fileOccurrences.set(fileId, []);
          fileOccurrences.get(fileId).push({ spanId: toolSpanId, callIndex: toolCallIndex });
        }
      }
      continue;
    }
    if (message.role === 'tool') {
      flushObservation(message);
    }
  }
  // 未配对观测的工具 Span 保持 status ok，并补齐 error_category 来源标注
  for (const span of pendingToolSpans) {
    span.field_sources = { ...(span.field_sources || {}), error_category: 'missing' };
  }

  // ---------- Ground Truth 标签（透明口径，见文件头） ----------
  const repeatLoopPositive = exitClass === 'stuck_in_loop' || exitClass === 'max_iteration';
  const lengthTruncationPositive = exitClass === 'max_iteration';
  const repeatedFileEvidence = [];
  for (const occurrences of fileOccurrences.values()) {
    for (let i = 0; i + 2 < occurrences.length; i += 1) {
      const windowMs = (occurrences[i + 2].callIndex - occurrences[i].callIndex) * 1000;
      if (windowMs <= 60000) {
        repeatedFileEvidence.push([occurrences[i].spanId, occurrences[i + 1].spanId, occurrences[i + 2].spanId]);
        break;
      }
    }
  }
  const repeatedFilePositive = repeatedFileEvidence.length > 0;

  const labels = {
    REPEAT_FAILURE_LOOP: repeatLoopPositive,
    FINISH_REASON_LENGTH: lengthTruncationPositive,
    REPEATED_FILE_OR_FANOUT: repeatedFilePositive
  };

  const expectedEvidence = {};
  if (repeatLoopPositive) {
    let loopSpans = [];
    const toolSpans = spans.filter((span) => span.kind === 'tool');
    // 1) 连续相同工具动作（匿名 action_hash）>= 4
    let runKey = null;
    let runSpans = [];
    for (const span of toolSpans) {
      const key = `${span.tool_name}|${span.attributes && span.attributes.action_hash ? span.attributes.action_hash : ''}`;
      if (key === runKey) runSpans.push(span.span_id);
      else {
        runKey = key;
        runSpans = [span.span_id];
      }
      if (runSpans.length >= 4) {
        loopSpans = runSpans.slice(-4);
        break;
      }
    }
    // 2) 同工具同错误类别连续失败（该工具自身调用序列中没有成功调用间隔）>= 3
    if (!loopSpans.length) {
      let currentKey = null;
      let currentSpans = [];
      for (const span of toolSpans) {
        if (span.status !== 'error' || !span.error_category) continue;
        const key = `${span.tool_name}::${span.error_category}`;
        if (currentKey && currentKey.split('::')[0] === span.tool_name) {
          if (key === currentKey) currentSpans.push(span.span_id);
          else {
            currentKey = key;
            currentSpans = [span.span_id];
          }
        } else {
          currentKey = key;
          currentSpans = [span.span_id];
        }
        if (currentSpans.length >= 3) {
          loopSpans = currentSpans.slice(-3);
          break;
        }
      }
    }
    if (!loopSpans.length && anomalySpanIds.length) loopSpans = [anomalySpanIds[0]];
    if (!loopSpans.length) loopSpans = lastToolSpanId ? [lastToolSpanId] : lastLlmSpanId ? [lastLlmSpanId] : [];
    if (loopSpans.length) expectedEvidence.REPEAT_FAILURE_LOOP = loopSpans;
  }
  if (lengthTruncationPositive && lastLlmSpanId) expectedEvidence.FINISH_REASON_LENGTH = [lastLlmSpanId];
  if (repeatedFilePositive) expectedEvidence.REPEATED_FILE_OR_FANOUT = repeatedFileEvidence[0];

  return {
    id,
    source_group: 'public_derived',
    provenance: {
      dataset: meta.dataset,
      license: meta.license,
      license_url: meta.license_url,
      revision: meta.revision,
      row_group: meta.row_group,
      row_index: rawRow.row_index_in_row_group,
      row_hash: rowHash,
      exit_status_class: exitClass,
      resolved: rawRow.resolved === 1 || rawRow.resolved === true ? 1 : 0,
      transform_version: TRANSFORM_VERSION
    },
    labels,
    expected_evidence: expectedEvidence,
    spans
  };
}

function collectRawSentinels(rawRow) {
  const sentinels = new Set();
  for (const field of [rawRow.trajectory_id, rawRow.instance_id, rawRow.repo]) {
    if (typeof field === 'string' && field.trim().length >= 4) sentinels.add(field.trim());
  }
  const addSlices = (text) => {
    if (typeof text !== 'string') return;
    const compact = text.replace(/\s+/g, ' ').trim();
    if (compact.length >= 24) {
      sentinels.add(compact.slice(0, 24));
      sentinels.add(compact.slice(Math.floor((compact.length - 24) / 2), Math.floor((compact.length - 24) / 2) + 24));
    }
  };
  for (const message of rawRow.trajectory || []) {
    addSlices(message?.content);
    for (const call of message?.tool_calls || []) {
      addSlices(call?.function?.arguments);
      addSlices(call?.id);
    }
    addSlices(message?.tool_call_id);
  }
  return Array.from(sentinels).filter((s) => s.length >= 4);
}

/**
 * 泄漏断言：原始行的标识/正文切片与常见敏感模式不得出现在脱敏输出中。
 */
export function assertNoRawLeakage(sanitized, rawRow) {
  const text = JSON.stringify(sanitized);
  for (const sentinel of collectRawSentinels(rawRow)) {
    if (text.includes(sentinel)) {
      throw new Error(`脱敏泄漏检测失败：输出包含原始片段（长度 ${sentinel.length}）`);
    }
  }
  const forbidden = [/\/Users\//, /\/home\//, /[A-Za-z]:\\\\Users\\\\/, /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/, /AKIA[0-9A-Z]{16}/, /ghp_[A-Za-z0-9]{36}/, /sk-(?:live|proj|ant)-[A-Za-z0-9_-]{16,}/];
  for (const pattern of forbidden) {
    if (pattern.test(text)) throw new Error(`脱敏输出命中禁止模式：${pattern}`);
  }
  return true;
}

export function transformRawSample(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('原始样本必须为 JSON 对象');
  if (raw.dataset !== EXPECTED_DATASET) throw new Error(`数据集不匹配：${raw.dataset}`);
  if (!/CC BY 4\.0/i.test(String(raw.license || ''))) throw new Error('许可证必须为 CC BY 4.0');
  if (!raw.revision || typeof raw.revision !== 'string') throw new Error('缺少数据集 revision');
  if (!Array.isArray(raw.rows) || !raw.rows.length) throw new Error('原始样本缺少 rows');
  const meta = {
    dataset: raw.dataset,
    license: raw.license,
    license_url: raw.license_url || 'https://creativecommons.org/licenses/by/4.0/',
    revision: raw.revision,
    row_group: raw.row_group
  };
  const samples = [];
  for (const row of raw.rows) {
    const sample = derivePublicSample(row, meta);
    assertNoRawLeakage(sample, row);
    samples.push(sample);
  }
  samples.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return {
    schema_version: '1.0',
    source_group: 'public_derived',
    provenance: {
      dataset: meta.dataset,
      license: meta.license,
      license_url: meta.license_url,
      revision: meta.revision,
      row_group: meta.row_group,
      sample_count: samples.length,
      transform_script: 'scripts/import-public-gt.mjs',
      transform_version: TRANSFORM_VERSION,
      raw_handling: '原始样本仅本地临时读取并在内存中派生特征，输出仅含白名单结构化字段，转换后原始文件须立即删除',
      notes: [
        '公开派生事件的时间戳/耗时/部分字段为确定性派生值（每步 1s 合成时钟），并非宿主原生 OTel 记录',
        'finish_reason=length 为 OpenHands maximum iteration 的派生代理，非模型供应商原生 finish_reason',
        '工具名仅保留匿名规范类别；文件标识与动作指纹仅保留匿名哈希，用于重复文件/重复动作检测；零正文/源码/路径/身份字段'
      ]
    },
    samples
  };
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i].startsWith('--')) {
      args[argv[i].slice(2)] = argv[i + 1];
      i += 1;
    }
  }
  return args;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = parseArgs(process.argv.slice(2));
  const rawPath = args.raw;
  const outPath = path.resolve(args.out || path.join(ROOT, 'fixtures', 'ground-truth', 'public-derived.json'));
  if (!rawPath) {
    process.stderr.write('用法：node scripts/import-public-gt.mjs --raw <本地临时原始JSON> [--out fixtures/ground-truth/public-derived.json]\n');
    process.exit(2);
  }
  try {
    const raw = JSON.parse(fs.readFileSync(rawPath, 'utf8'));
    const fixture = transformRawSample(raw);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, `${JSON.stringify(fixture, null, 1)}\n`, 'utf8');
    process.stdout.write(`${JSON.stringify({ ok: true, samples: fixture.samples.length, out: path.relative(ROOT, outPath), revision: fixture.provenance.revision, note: '请立即删除本地原始样本文件' })}\n`);
  } catch (error) {
    process.stderr.write(`IMPORT_FAILED: ${error && error.message ? error.message : String(error)}\n`);
    process.exit(1);
  }
}
