import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';

/**
 * 从已装配控制器生成接口契约，提供 Swagger 页面及可导出的 JSON。
 * @param app 已创建、尚未监听的 HTTP 应用；文档路由注册在同一服务。
 * @returns 无返回值；增加 /docs 和 /docs-json，不持久保存调试凭证。
 */
export function setupOpenApi(app: INestApplication): void {
  // configuration 使用相对服务器地址，适配本地与服务器反向代理。
  const configuration = new DocumentBuilder()
    .setTitle('Nest API Gateway')
    .setDescription('NestJS 网关已实现接口。仅列出当前可调用的路由；功能范围与 New API 兼容进度见项目 README。')
    .setVersion('0.1.0')
    .addServer('/')
    .addBearerAuth({ type: 'http', scheme: 'bearer', description: '管理端登录返回的短期 access_token。' }, 'session')
    .addBearerAuth({ type: 'http', scheme: 'bearer', description: '用户创建的网关 API Key，仅用于 /v1 模型调用。' }, 'api-key')
    .build();
  // document 是运行时路由与 DTO 生成的 OpenAPI 对象，不包含环境中的秘密。
  const document = SwaggerModule.createDocument(app, configuration);
  SwaggerModule.setup('docs', app, document, {
    jsonDocumentUrl: 'docs-json',
    swaggerOptions: { persistAuthorization: false, displayRequestDuration: true },
  });
}
