/**
 * 观微（Guanwei）M1 — SQL 迁移加载与执行器（前向/回滚）。
 * 每个迁移版本由 `<version>_<name>.up.sql` 与 `<version>_<name>.down.sql` 成对组成；
 * 全部迁移在单个事务内按版本顺序执行并写 `gw_schema_migrations`，失败整批回滚。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_MIGRATIONS_DIR = path.join(__dirname, 'migrations');

export class MigrationError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'MigrationError';
    this.code = code;
  }
}

export const CREATE_MIGRATIONS_TABLE_SQL = `CREATE TABLE IF NOT EXISTS gw_schema_migrations (
  version text PRIMARY KEY,
  name text NOT NULL,
  applied_at timestamptz NOT NULL DEFAULT now()
)`;

export function loadMigrations(dir = DEFAULT_MIGRATIONS_DIR) {
  if (!fs.existsSync(dir)) throw new MigrationError('MIGRATIONS_DIR_MISSING', `迁移目录不存在: ${dir}`);
  const files = fs.readdirSync(dir).sort();
  const byVersion = new Map();
  for (const file of files) {
    const match = file.match(/^(\d+)_([a-z0-9_]+)\.(up|down)\.sql$/i);
    if (!match) continue;
    const [, version, name, direction] = match;
    if (!byVersion.has(version)) byVersion.set(version, { version, name });
    const entry = byVersion.get(version);
    if (entry.name !== name) throw new MigrationError('MIGRATION_NAME_MISMATCH', `版本 ${version} 的 up/down 名称不一致`);
    entry[`${direction}Path`] = path.join(dir, file);
  }
  const migrations = [];
  for (const version of Array.from(byVersion.keys()).sort()) {
    const entry = byVersion.get(version);
    if (!entry.upPath || !entry.downPath) {
      throw new MigrationError('MIGRATION_PAIR_INCOMPLETE', `版本 ${version} 缺少 up 或 down 迁移脚本`);
    }
    migrations.push({
      version,
      name: entry.name,
      upSql: fs.readFileSync(entry.upPath, 'utf8'),
      downSql: fs.readFileSync(entry.downPath, 'utf8')
    });
  }
  return migrations;
}

/**
 * 执行迁移。client 需提供 `query(text, params)`。
 * @returns {Promise<{direction: string, executed: string[], applied: string[]}>}
 */
export async function runMigrations(client, { dir = DEFAULT_MIGRATIONS_DIR, direction = 'up' } = {}) {
  if (direction !== 'up' && direction !== 'down') throw new MigrationError('INVALID_DIRECTION', 'direction 仅支持 up 或 down');
  const migrations = loadMigrations(dir);
  if (!migrations.length) throw new MigrationError('NO_MIGRATIONS', '迁移目录为空');
  const executed = [];
  await client.query('BEGIN');
  try {
    await client.query(CREATE_MIGRATIONS_TABLE_SQL);
    const existing = await client.query('SELECT version FROM gw_schema_migrations ORDER BY version ASC');
    const applied = new Set((existing.rows || []).map((row) => String(row.version)));
    const pending = direction === 'up'
      ? migrations.filter((m) => !applied.has(m.version))
      : migrations.filter((m) => applied.has(m.version)).reverse();
    for (const migration of pending) {
      if (direction === 'up') {
        await client.query(migration.upSql);
        await client.query('INSERT INTO gw_schema_migrations (version, name) VALUES ($1, $2)', [migration.version, migration.name]);
        applied.add(migration.version);
      } else {
        await client.query(migration.downSql);
        await client.query('DELETE FROM gw_schema_migrations WHERE version = $1', [migration.version]);
        applied.delete(migration.version);
      }
      executed.push(migration.version);
    }
    await client.query('COMMIT');
    return { direction, executed, applied: Array.from(applied).sort() };
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // 回滚失败时保留原始异常
    }
    throw error;
  }
}
