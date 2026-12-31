import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

test('[AC-001.1] 阶段 0 补测记录：Claude Code 只读工具 Span 父子链、共 7 Span 与零属性值口径已写入矩阵文档', () => {
  const matrix = fs.readFileSync(path.join(ROOT, 'docs/stage0-host-otel-matrix.md'), 'utf8');
  for (const marker of ['六、补充实测', '2026-12-31', 'claude_code.tool', 'claude_code.tool.execution', 'claude_code.tool.blocked_on_user', '共 **7 个 Span**', 'gen_ai.usage.reasoning.output_tokens', 'user_prompt', '零属性值']) {
    assert.ok(matrix.includes(marker), `阶段 0 矩阵文档缺少实测结论标记: ${marker}`);
  }
  assert.ok(matrix.includes('临时目录已删除'), '应声明临时目录清理');
  assert.equal(/sk-(?:live|proj|ant)-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{36}|AKIA[0-9A-Z]{16}/.test(matrix), false, '矩阵文档不得包含任何凭据样式内容');
  assert.equal(matrix.includes('SECRET_PROMPT'), false, '矩阵文档不得包含任何属性值样例');
  const relayAllowlist = fs.readFileSync(path.join(ROOT, 'src/relay/allowlist.mjs'), 'utf8');
  for (const key of ['user_prompt', 'response', 'user.email', 'user.account_id', 'user.id']) {
    assert.ok(relayAllowlist.includes(`'${key}'`), `补测发现的敏感键 ${key} 必须纳入入口剥离清单`);
  }
});

test('[AC-001.2] 环境先验与无 Docker 回退：PG 驱动为可选依赖，集成测试由环境变量门控并在文档说明', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(typeof pkg.optionalDependencies?.pg, 'string', 'pg 应声明为 optionalDependencies，保证零依赖单测无需安装');
  assert.equal(pkg.dependencies === undefined || Object.keys(pkg.dependencies).length === 0, true, '运行期核心不引入强制第三方依赖');
  assert.equal(typeof pkg.bin?.guanwei, 'string');
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  for (const marker of ['compose.local.yml', 'collector preview', 'collector serve', 'store migrate', '--store pg', '--store memory', 'GUANWEI_PG_URL', 'metadata-only']) {
    assert.ok(readme.includes(marker), `README 缺少 M1 运行说明标记: ${marker}`);
  }
  const smokeTest = fs.readFileSync(path.join(ROOT, 'tests/pg-store.test.mjs'), 'utf8');
  assert.ok(smokeTest.includes('GUANWEI_TEST_PG_URL'), '真实 PG 集成测试应由 GUANWEI_TEST_PG_URL 门控');
  assert.ok(smokeTest.includes('PG_DRIVER_MISSING'), '未安装可选 pg 驱动时应给出结构化错误码');
  const compose = fs.readFileSync(path.join(ROOT, 'compose.local.yml'), 'utf8');
  assert.ok(compose.includes('healthcheck:') && compose.includes('127.0.0.1:'), 'compose.local.yml 应提供回环端口与健康检查');
});
