import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from 'pg';

/** PostgreSQL 连接与有序迁移入口，所有调用都使用显式 DATABASE_URL。 */
@Injectable()
export class DatabaseService implements OnModuleInit, OnModuleDestroy {
  /** pool 仅供需要显式连接的事务入口使用，普通查询使用 query。 */
  readonly pool: Pool;

  /** 创建连接池；缺少连接字符串时拒绝使用 pg 的系统默认数据库。 */
  constructor() {
    // connectionString 来自受控部署环境，不提供任何隐式数据库回退。
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) throw new Error('DATABASE_URL is required');
    this.pool = new Pool({ connectionString, max: 10, connectionTimeoutMillis: 5000 });
  }

  /**
   * 执行带参数的 SQL，参数必须独立传递，不能拼入 SQL。
   * @param sql 调用方定义的参数化查询。
   * @param params 查询参数，省略时为空数组。
   * @returns PostgreSQL 原始查询结果；BIGINT 由业务序列化时做安全转换。
   * @throws 数据库拒绝查询或连接失败时抛出。
   */
  query<T extends QueryResultRow = QueryResultRow>(sql: string, params: unknown[] = []): Promise<QueryResult<T>> {
    return this.pool.query<T>(sql, params);
  }

  /**
   * 在独立连接中执行事务，异常时回滚，最终一定归还连接。
   * @param work 依赖同一事务连接的业务步骤。
   * @returns work 的结果，仅 COMMIT 完成后返回。
   * @throws 回调或提交失败时抛出原始异常。
   */
  async transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    // client 是本次事务独占连接，不能跨事务复用。
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      // value 保存业务回调结果，确保提交前不对外宣布成功。
      const value = await work(client);
      await client.query('COMMIT');
      return value;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * 顺序执行尚未登记的 SQL 迁移；同一数据库迁移被事务 advisory lock 串行化。
   * @returns 全部迁移提交后完成；任意迁移失败则整个批次回滚。
   * @throws 迁移缺失、迁移内容变化或数据库错误时阻止应用启动。
   */
  async onModuleInit(): Promise<void> {
    // directory 是仓库根目录中的固定迁移目录，不接受外部请求路径。
    const directory = resolve(process.cwd(), 'database/migrations');
    // files 按前缀编号排序，非 .sql 文档不参与迁移。
    const files = (await readdir(directory)).filter((file) => /^\d[\w-]*\.sql$/.test(file)).sort();
    await this.transaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(739201001)');
      await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, source TEXT NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())');
      for (const file of files) {
        // source 是原始 SQL；record 用于防止已执行迁移被静默改写。
        const source = await readFile(resolve(directory, file), 'utf8');
        const record = await client.query<{ source: string }>('SELECT source FROM schema_migrations WHERE name=$1', [file]);
        if (record.rows[0]) {
          if (record.rows[0].source !== source) throw new Error(`Applied migration changed: ${file}`);
          continue;
        }
        await client.query(source);
        await client.query('INSERT INTO schema_migrations(name,source) VALUES($1,$2)', [file, source]);
      }
    });
  }

  /** 关闭连接池；Nest 优雅关闭与隔离测试结束时调用。 */
  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}
