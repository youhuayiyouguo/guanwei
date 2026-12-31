/**
 * 观微（Guanwei）M1 — PostgreSQL 客户端懒加载。
 * `pg` 声明为 optionalDependencies：零依赖单测无需安装；本地启用 PG 存储时再执行 `npm install`。
 */

export class PgClientError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'PgClientError';
    this.code = code;
  }
}

export const PG_LOCAL_EXAMPLE_URL = 'postgres://guanwei:guanwei_local_dev@127.0.0.1:5433/guanwei';

export async function loadPgPool(connectionString = process.env.GUANWEI_PG_URL) {
  if (typeof connectionString !== 'string' || !connectionString.trim()) {
    throw new PgClientError('PG_URL_MISSING', `未设置 GUANWEI_PG_URL，示例：${PG_LOCAL_EXAMPLE_URL}`);
  }
  let pg;
  try {
    pg = await import('pg');
  } catch {
    throw new PgClientError('PG_DRIVER_MISSING', '未安装 pg 驱动，请先在仓库根执行 npm install（pg 为 optionalDependencies）');
  }
  const mod = pg.default || pg;
  const PoolCtor = mod.Pool;
  if (typeof PoolCtor !== 'function') throw new PgClientError('PG_DRIVER_INVALID', 'pg 驱动缺少 Pool 构造函数');
  return new PoolCtor({ connectionString: connectionString.trim(), max: 5 });
}
