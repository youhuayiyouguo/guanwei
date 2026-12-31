/**
 * 观微（Guanwei）M1 — `guanwei collector preview` Dry-Run 报告。
 * 仅输出哈希、计数、原因码与脱敏策略概要；绝不包含绝对路径、文件名、源码或提示词正文。
 */

import { resolveActorHash } from './actor.mjs';
import { computeFingerprints } from './fingerprint.mjs';
import { loadGuanweiConfig } from './guanwei-config.mjs';
import { SENSITIVE_CONTENT_KEYS, IDENTITY_KEYS } from '../relay/allowlist.mjs';

export const DRY_RUN_REDACTION_SUMMARY = Object.freeze({
  content_policy: 'metadata-only',
  stripped_content_keys: Array.from(SENSITIVE_CONTENT_KEYS).sort(),
  stripped_identity_keys: Array.from(IDENTITY_KEYS).sort(),
  unknown_keys: 'unparsed_meta_only'
});

export function buildDryRunReport({ root = process.cwd(), configPath = '.guanwei.yaml', env = process.env } = {}) {
  const { config, exists, rootReal } = loadGuanweiConfig({ root, configPath });
  const { fingerprints, details } = computeFingerprints({ rootReal, config });
  const actor = resolveActorHash({ rootReal, config, env });
  return {
    dry_run: true,
    config_found: exists,
    project_id: config.project_id,
    collector_id: config.collector.id,
    actor_hash: actor.actor_hash,
    actor_key: { source: actor.key_source, error_code: actor.error ? actor.error.code : null },
    fingerprints,
    details: {
      git: details.git,
      sets: details.sets,
      skipped: details.skipped
    },
    redaction: DRY_RUN_REDACTION_SUMMARY
  };
}
