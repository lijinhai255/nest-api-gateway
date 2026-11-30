import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';

/** 为 API 与 Worker 加载统一的环境配置；厂商密钥在配置层接入。 */
// isGlobal 让两个入口内的模块共享配置；envFilePath 指定本地环境文件。
@Module({ imports: [ConfigModule.forRoot({ isGlobal: true, envFilePath: '.env' })] })
export class AppConfigModule {}
