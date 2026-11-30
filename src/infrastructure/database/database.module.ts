import { Global, Module } from '@nestjs/common';
import { DatabaseService } from './database.service.js';

/** 全局提供唯一 TypeORM DataSource 服务及原 SQL 迁移生命周期。 */
@Global()
@Module({ providers: [DatabaseService], exports: [DatabaseService] })
export class DatabaseModule {}
