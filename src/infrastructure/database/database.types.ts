import type { EntityManager } from 'typeorm';

/** SqlResult 保留既有业务需要的最小查询形状，不捏造 pg command/oid/fields。 */
export interface SqlResult<T extends Record<string, unknown> = Record<string, unknown>> {
  /** SELECT/RETURNING 的原始 pg 记录；BIGINT 保持文本供既有出口转换。 */ rows: T[];
  /** PostgreSQL 返回的受影响行数，无行结果的 DDL 归一为零。 */ rowCount: number;
}

/** SqlTransaction 只暴露同一 QueryRunner 上的 SQL 与 manager，业务不依赖底层 pg 客户端。 */
export interface SqlTransaction {
  /** 本事务独占连接的实体 manager，事务内 Repository 必须从这里取得。 */ readonly manager: EntityManager;
  /**
   * 执行当前事务连接上的参数化 SQL。
   * @param sql 服务端定义的 SQL。
   * @param params 绑定值，缺省为空数组。
   * @returns 原始记录与受影响行数。
   */
  query<T extends Record<string, unknown> = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<SqlResult<T>>;
}
