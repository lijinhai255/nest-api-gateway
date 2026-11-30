import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';

/**
 * 从已装配控制器生成接口契约，提供 Swagger 页面及可导出的 JSON。
 * @param app 已创建、尚未监听的 HTTP 应用；文档路由注册在同一服务。
 * @returns 无返回值；增加 /docs 和 /docs-json，不持久保存调试凭证。
 */
export function setupOpenApi(app: INestApplication): void {
  // sourceUrl仅部署者显式配置的公开源码包链接；默认不产生本机不存在的下载入口。
  const sourceUrl = process.env.PUBLIC_SOURCE_URL;
  if (sourceUrl && !/^\/source\/[A-Za-z0-9._-]+\.tar\.gz$/u.test(sourceUrl)) throw new Error('PUBLIC_SOURCE_URL must name a public source archive under /source/');
  // configuration 使用相对服务器地址，适配本地与服务器反向代理。
  const configuration = new DocumentBuilder()
    .setTitle('Nest API Gateway')
    .setDescription('NestJS 网关已实现接口；全量 Go 迁移仍在进行。部分代码基于 New API（QuantumNous及贡献者），许可及附加条款见源码 LICENSE/NOTICE。功能范围见 README。' + (sourceUrl ? ` [本版本源码](${sourceUrl})。` : ''))
    .setLicense('GNU AGPLv3', 'https://www.gnu.org/licenses/agpl-3.0.html')
    .setVersion('0.3.0-compat-preview')
    .addServer('/')
    .addBearerAuth({ type: 'http', scheme: 'bearer', description: '管理端短期 access_token；允许PAT的路由也可使用具备精确scope的nap_凭证。' }, 'session')
    .addBearerAuth({ type: 'http', scheme: 'bearer', description: '用户创建的网关 API Key，用于模型和任务协议接口。' }, 'api-key')
    .build();
  // document 是运行时路由与 DTO 生成的 OpenAPI 对象，不包含环境中的秘密。
  const document = SwaggerModule.createDocument(app, configuration);
  SwaggerModule.setup('docs', app, document, {
    jsonDocumentUrl: 'docs-json',
    swaggerOptions: { persistAuthorization: false, displayRequestDuration: true },
  });
}
