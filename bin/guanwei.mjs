#!/usr/bin/env node
/**
 * 观微（Guanwei）M1 本地 CLI 入口。
 * M1-R1 提供：collector preview（Dry-Run）、collector serve（本机 OTLP Relay）、store migrate（PG 迁移）。
 * 退出码约定：0 成功；2 配置/参数/指纹/环境类错误；1 未预期内部错误。
 */

import process from 'node:process';
import { ActorKeyError, requireActorHash, resolveActorHash } from '../src/config/actor.mjs';
import { buildDryRunReport } from '../src/config/dry-run.mjs';
import { computeFingerprints } from '../src/config/fingerprint.mjs';
import { ConfigError, loadGuanweiConfig } from '../src/config/guanwei-config.mjs';
import { RelayError, assertLocalBindHost, createRelayServer, RELAY_DEFAULT_PORT } from '../src/relay/server.mjs';
import { MigrationError, runMigrations } from '../src/storage/migrations.mjs';
import { MemoryTraceStore } from '../src/storage/memory-store.mjs';
import { PgTraceStore } from '../src/storage/pg-store.mjs';
import { PgClientError, loadPgPool } from '../src/storage/pg-client.mjs';

const HELP_TEXT = `观微（Guanwei）M1 本地 CLI

用法:
  guanwei collector preview [--root <dir>] [--config <.guanwei.yaml>]
      本地 Dry-Run：输出 .guanwei.yaml 解析结果、确定性版本指纹与 actor_hash（零源码/零路径/零正文）。
  guanwei collector serve [--host 127.0.0.1] [--port 4318] [--root <dir>] [--config <.guanwei.yaml>] [--store memory|pg]
      启动本机 OTLP/HTTP Protobuf Relay（DEPLOY_MODE=local，仅允许绑定 127.0.0.1）。
  guanwei store migrate --up|--down [--dir <migrations-dir>]
      对 GUANWEI_PG_URL 指向的 PostgreSQL 执行前向/回滚迁移。
  guanwei --help | --version`;

function parseFlags(argv) {
  const flags = {};
  const positionals = [];
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const eq = token.indexOf('=');
      if (eq > 0) {
        flags[token.slice(2, eq)] = token.slice(eq + 1);
      } else {
        const key = token.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('--')) {
          flags[key] = next;
          i += 1;
        } else {
          flags[key] = true;
        }
      }
    } else {
      positionals.push(token);
    }
  }
  return { flags, positionals };
}

function parsePortFlag(raw) {
  if (raw === undefined || raw === null || raw === '') return RELAY_DEFAULT_PORT;
  const text = String(raw).trim();
  if (!/^\d+$/.test(text)) throw new RelayError('INVALID_PORT', `非法端口 ${text}`, 400);
  const port = Number(text);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new RelayError('INVALID_PORT', `非法端口 ${text}`, 400);
  return port;
}

async function commandPreview(flags) {
  const report = buildDryRunReport({
    root: flags.root || process.cwd(),
    configPath: flags.config || '.guanwei.yaml',
    env: process.env
  });
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  return 0;
}

async function commandServe(flags) {
  const host = flags.host === undefined ? '127.0.0.1' : String(flags.host);
  assertLocalBindHost(host, { deployMode: process.env.DEPLOY_MODE || 'local' });
  const port = parsePortFlag(flags.port !== undefined ? flags.port : process.env.GUANWEI_RELAY_PORT);
  const root = flags.root || process.cwd();
  const configPath = flags.config || '.guanwei.yaml';
  const { config, rootReal } = loadGuanweiConfig({ root, configPath });
  const actor = resolveActorHash({ rootReal, config, env: process.env });
  if (actor.error) throw new ActorKeyError(actor.error.code, actor.error.message);

  const storeKind = String(flags.store || 'memory');
  let store;
  let pool = null;
  if (storeKind === 'memory') {
    store = new MemoryTraceStore();
  } else if (storeKind === 'pg') {
    pool = await loadPgPool(process.env.GUANWEI_PG_URL);
    store = new PgTraceStore({ client: pool });
  } else {
    throw new ConfigError('INVALID_STORE', '--store 仅支持 memory 或 pg');
  }

  const relay = createRelayServer({
    store,
    projectId: config.project_id,
    collectorId: config.collector.id,
    host,
    port,
    deployMode: process.env.DEPLOY_MODE || 'local',
    enrichment: () => ({
      actor_hash: requireActorHash({ rootReal, config, env: process.env }),
      fingerprints: computeFingerprints({ rootReal, config }).fingerprints
    })
  });
  const address = await relay.listen();
  process.stdout.write(`观微 Relay 已启动: http://${address.address}:${address.port}（DEPLOY_MODE=local · metadata-only · store=${storeKind}）\n`);
  await new Promise((resolve) => {
    const shutdown = () => {
      relay
        .close()
        .then(() => (pool ? pool.end() : null))
        .then(resolve)
        .catch(resolve);
    };
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
  });
  return 0;
}

async function commandMigrate(flags) {
  const direction = flags.down ? 'down' : 'up';
  const pool = await loadPgPool(process.env.GUANWEI_PG_URL);
  try {
    const result = await runMigrations(pool, { direction, ...(flags.dir ? { dir: flags.dir } : {}) });
    process.stdout.write(`${JSON.stringify({ ok: true, ...result })}\n`);
    return 0;
  } finally {
    await pool.end();
  }
}

export async function runCli(argv = process.argv.slice(2)) {
  const { flags, positionals } = parseFlags(argv);
  if (flags.help || positionals[0] === 'help' || positionals.length === 0) {
    process.stdout.write(`${HELP_TEXT}\n`);
    return 0;
  }
  if (flags.version) {
    process.stdout.write('guanwei 0.3.0-m1\n');
    return 0;
  }
  const [group, action] = positionals;
  if (group === 'collector' && action === 'preview') return commandPreview(flags);
  if (group === 'collector' && action === 'serve') return commandServe(flags);
  if (group === 'store' && action === 'migrate') return commandMigrate(flags);
  process.stderr.write(`未知命令: ${positionals.join(' ')}\n${HELP_TEXT}\n`);
  return 2;
}

const KNOWN_ERRORS = [ConfigError, ActorKeyError, RelayError, PgClientError, MigrationError];

const isMain = process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href;
if (isMain) {
  runCli()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      const known = KNOWN_ERRORS.some((Cls) => error instanceof Cls);
      process.stderr.write(`${error && error.code ? error.code : 'CLI_ERROR'}: ${error && error.message ? error.message : String(error)}\n`);
      process.exitCode = known ? 2 : 1;
    });
}
