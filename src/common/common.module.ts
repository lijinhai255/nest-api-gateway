import { Global, Module } from '@nestjs/common';
import { SecretsService } from './secrets.service.js';

/** 全局提供凭证加密，不从控制器直接访问加密主密钥。 */
@Global()
@Module({ providers: [SecretsService], exports: [SecretsService] })
export class CommonModule {}
