import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SCRIPT = path.join(ROOT, 'scripts', 'test-pg-live.mjs');

test('[AC-004.2] PG 一键实库脚本：未设置 GUANWEI_TEST_PG_URL 时干净跳过并明示未执行，设置后覆盖迁移/CRUD/分页/截断/回滚', () => {
  const env = { ...process.env };
  delete env.GUANWEI_TEST_PG_URL;
  const skipped = spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8', timeout: 15000, env });
  assert.equal(skipped.status, 0, skipped.stderr);
  const json = JSON.parse(skipped.stdout);
  assert.equal(json.executed, false);
  assert.equal(json.skipped, true);
  assert.equal(json.ok, true);
  assert.equal(json.reason, 'GUANWEI_TEST_PG_URL_NOT_SET');
  assert.ok(json.message.includes('未执行（非通过）'), '跳过时必须明示未执行而非通过');
  assert.ok(json.message.includes('docker compose -f compose.local.yml up -d'));
  assert.ok(
    json.message.includes('export GUANWEI_TEST_PG_URL=postgres://guanwei:guanwei_local_dev@127.0.0.1:5433/guanwei'),
    '跳过提示给出的环境变量必须与门控变量 GUANWEI_TEST_PG_URL 一致（不得写成 GUANWEI_PG_URL）'
  );
  assert.equal(json.message.includes('export GUANWEI_PG_URL='), false, '不得给出错误的环境变量名');
  const source = fs.readFileSync(SCRIPT, 'utf8');
  const instructions = source.split('\n').filter((line) => line.includes('export GUANWEI_PG_URL='));
  assert.deepEqual(instructions, [], '脚本头部/提示说明不得出现错误的 GUANWEI_PG_URL 导出指令');

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.scripts['test:pg-live'], 'node scripts/test-pg-live.mjs');
  for (const marker of [
    'GUANWEI_TEST_PG_URL',
    'loadPgPool',
    'runMigrations(pool, { direction: \'up\' })',
    'migrate_up_idempotent',
    'tables_exist',
    'insert_fresh',
    'insert_idempotent',
    'get_trace',
    'get_missing_trace_null',
    'list_traces_cursor',
    'list_spans_cursor',
    'trace_truncation',
    "runMigrations(pool, { direction: 'down' })",
    'migrate_down'
  ]) {
    assert.ok(source.includes(marker), `真实 PG 脚本缺少验证标记: ${marker}`);
  }
  assert.equal(source.includes('process.exitCode = 1'), true, '真实 PG 测试失败应返回非 0 退出码');

  const afterDownMatch = source.match(/const afterDown = await pool\.query\("([^"]+)"\)/);
  assert.ok(afterDownMatch, '迁移回滚校验应查询 information_schema');
  assert.ok(afterDownMatch[1].includes("'gw_spans'") && afterDownMatch[1].includes("'gw_traces'"), '回滚后应校验业务表 gw_spans/gw_traces 已删除');
  assert.equal(afterDownMatch[1].includes('gw_schema_migrations'), false, '回滚按迁移契约保留迁移记录表 gw_schema_migrations，不得断言其被删除');
  const downBlock = source.slice(source.indexOf("const down = await runMigrations(pool, { direction: 'down' })"), source.indexOf("return { executed: true, ok: true, project_id: projectId, checks }"));
  assert.ok(downBlock.includes("'migrate_down'"), '应记录 migrate_down 校验结果');
});
