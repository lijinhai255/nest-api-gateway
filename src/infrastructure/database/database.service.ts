import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { DataSource, type EntityTarget, type ObjectLiteral, type QueryResult, type QueryRunner, type Repository } from 'typeorm';
import { gatewayEntities } from './entities/index.js';
import type { SqlResult, SqlTransaction } from './database.types.js';

/** TypeORM 唯一连接池及原有 SQL 迁移入口，构造函数绝不连接数据库。 */
@Injectable()
export class DatabaseService implements OnModuleInit, OnModuleDestroy {
  /** dataSource 是生产代码唯一连接池所有者，SQL 与 Repository 共用它。 */
  readonly dataSource: DataSource;
  /** initialization 合并并发启动；失败后清空，允许明确的生命周期重试。 */
  private initialization: Promise<void> | undefined;
  /** closing 合并并发关闭，避免重复 destroy 和关闭时初始化竞态。 */
  private closing: Promise<void> | undefined;

  /** 创建安全配置但不进行网络连接；禁止默认连入其它数据库。 */
  constructor() {
    // url 是部署者明确配置的 Nest 专用数据库连接串，不接受系统默认库回退。
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error('DATABASE_URL is required');
    this.dataSource = new DataSource({
      type: 'postgres', url, entities: gatewayEntities,
      synchronize: false, dropSchema: false, migrationsRun: false, installExtensions: false,
      logging: false, connectTimeoutMS: 5000,
      extra: { max: 10, connectionTimeoutMillis: 5000 },
      // poolErrorHandler 不打印含连接细节的驱动原始异常，异常连接由驱动移除。
      poolErrorHandler: () => { console.error('Database pool connection failed'); },
    });
  }

  /**
   * 使用已初始化的唯一 DataSource 提供实体 Repository；不在事务内调用此入口。
   * @param entity 已注册实体或 EntitySchema。
   * @returns 全局查询 Repository；事务回调应使用 client.manager.getRepository。
   * @throws 初始化尚未成功或正在关闭时拒绝使用。
   */
  repository<T extends ObjectLiteral>(entity: EntityTarget<T>): Repository<T> {
    if (!this.dataSource.isInitialized || this.closing && !this.initialization) throw new Error('Database is not initialized');
    return this.dataSource.getRepository(entity);
  }

  /**
   * 通过一个 QueryRunner 运行参数 SQL；不再创建独立 pg.Pool。
   * @param sql 服务端参数化 SQL。
   * @param params 绑定值，省略时为空数组。
   * @returns 原始 pg records 与 affected，BIGINT 不在此处转换。
   * @throws 数据库查询失败或生命周期未就绪时抛出。
   */
  async query<T extends Record<string, unknown> = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<SqlResult<T>> {
    // runner 取得唯一池中的单条连接，每次结束后归还。
    const runner = this.createRunner();
    try { return await this.runQuery<T>(runner, sql, params); }
    finally { await runner.release(); }
  }

  /**
   * 在单一 QueryRunner 连接上执行原子事务；SQL 与实体 manager 共享连接。
   * @param work 依赖事务一致性的回调，不能使用全局 Repository。
   * @returns 提交成功后的回调值；异常回滚后重新抛出。
   */
  async transaction<T>(work: (client: SqlTransaction) => Promise<T>): Promise<T> {
    const runner = this.createRunner();
    try {
      await runner.startTransaction();
      // client 只暴露本次 runner 的 manager/query，不能任意结束或换连接。
      const client: SqlTransaction = {
        manager: runner.manager,
        query: <Row extends Record<string, unknown>>(sql: string, params: unknown[] = []) => this.runQuery<Row>(runner, sql, params),
      };
      const value = await work(client);
      await runner.commitTransaction();
      return value;
    } catch (error) {
      if (runner.isTransactionActive) await runner.rollbackTransaction();
      throw error;
    } finally { await runner.release(); }
  }

  /**
   * 检查生命周期并创建未占用连接的 runner。
   * @returns 仅在首次查询/事务时才占用唯一池连接的 runner。
   * @throws DataSource 尚未初始化或正在关闭时抛出。
   */
  private createRunner(): QueryRunner {
    if (!this.dataSource.isInitialized || this.closing && !this.initialization) throw new Error('Database is not initialized');
    return this.dataSource.createQueryRunner();
  }

  /**
   * 统一提取 TypeORM 的结构化结果；不靠 SQL 文本猜测 SELECT/UPDATE 类型。
   * @param runner 当前全局查询或事务独占的连接。
   * @param sql 参数化 SQL。
   * @param params 绑定值。
   * @returns PostgreSQL 真实 records 和 affected；DDL 无行结果时分别为空数组/零。
   */
  private async runQuery<T extends Record<string, unknown>>(runner: QueryRunner, sql: string, params: unknown[]): Promise<SqlResult<T>> {
    const result: QueryResult<T> = await runner.query(sql, params, true);
    return { rows: result.records ?? [], rowCount: result.affected ?? 0 };
  }

  /**
   * 初始化 ORM 并执行原有 SQL 迁移；并发调用合并，失败销毁池且可重试。
   * @returns 元数据与全部迁移均成功后完成；不会 synchronize、dropSchema 或创建 ORM 迁移表。
   */
  async onModuleInit(): Promise<void> {
    if (this.closing) await this.closing;
    if (this.initialization) return this.initialization;
    if (this.dataSource.isInitialized) return;
    this.initialization = this.initialize();
    try { await this.initialization; }
    finally { this.initialization = undefined; }
  }

  /**
   * 先初始化连接/实体元数据，再在 advisory lock 内按原有内容指纹顺序迁移。
   * @returns 原有 schema_migrations 逐字校验完成后兑现。
   * @throws 初始化/迁移失败时关闭所有已打开连接并拒绝启动，不删业务数据。
   */
  private async initialize(): Promise<void> {
    try {
      await this.dataSource.initialize();
      // directory/files 为版本控制下的原始 SQL，不接受外部路径或内容。
      const directory = resolve(process.cwd(), 'database/migrations');
      const files = (await readdir(directory)).filter((file) => /^\d[\w-]*\.sql$/.test(file)).sort();
      await this.transaction(async (client) => {
        await client.query('SELECT pg_advisory_xact_lock(739201001)');
        await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, source TEXT NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())');
        for (const file of files) {
          // source/record 保持原有迁移指纹契约，不能通过 ORM 元数据改写历史 SQL。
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
    } catch (error) {
      if (this.dataSource.isInitialized) await this.dataSource.destroy();
      throw error;
    }
  }

  /**
   * 等待进行中的初始化，再销毁唯一池；可重复调用且不会在构造时连库。
   * @returns 全部连接关闭后完成；初始化失败已自行清理。
   */
  async onModuleDestroy(): Promise<void> {
    if (this.closing) return this.closing;
    this.closing = (async () => {
      if (this.initialization) await this.initialization.catch(() => undefined);
      if (this.dataSource.isInitialized) await this.dataSource.destroy();
    })();
    try { await this.closing; }
    finally { this.closing = undefined; }
  }
}
