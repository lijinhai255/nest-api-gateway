import { PluginsModule } from '../plugins/plugins.module.js';
import { Module } from '@nestjs/common';
import { CommonModule } from '../../common/common.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { CatalogService } from './catalog.service.js';
import { VendorService } from './vendor.service.js';
import { MetadataSyncService } from './metadata-sync.service.js';
import { CatalogController } from './catalog.controller.js';

/** Go模型/供应商/预填元数据闭环；唯一DataSource及实体注册由root统一装配。 */
@Module({ imports: [AuthModule, CommonModule, PluginsModule], controllers: [CatalogController], providers: [CatalogService, VendorService, MetadataSyncService], exports: [CatalogService] })
export class CatalogModule {}
