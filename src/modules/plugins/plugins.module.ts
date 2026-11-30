import { Module } from '@nestjs/common';
import {ChannelsModule} from '../channels/channels.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { CommonModule } from '../../common/common.module.js';
import { PluginEngineService } from './runtime/plugin-engine.service.js';
import { PluginRegistryService } from './plugin-registry.service.js';
import { PluginsService } from './plugins.service.js';
import { PluginsController } from './plugins.controller.js';
import { TaskHistoryService } from '../task-runtime/task-history.service.js';

/** 插件管理、真实隔离编译及任务历史；根应用自行装配，不修改旧TasksModule。 */
@Module({ imports: [AuthModule, CommonModule, ChannelsModule], controllers: [PluginsController], providers: [PluginEngineService, PluginRegistryService, PluginsService, TaskHistoryService], exports: [PluginEngineService, PluginRegistryService, PluginsService, TaskHistoryService] })
export class PluginsModule {}
