import { All, Controller, Get, Module } from '@nestjs/common';
import { ApiExcludeController, ApiOperation, ApiTags } from '@nestjs/swagger';
import { unsupported } from '../../common/input.js';

/** 公开功能发现接口，控制前端登录方式与导航可见性。 */
@Controller('api')
@ApiTags('status')
export class StatusController {
  /**
   * 返回当前实现能力；未接入的模块明确关闭，不让前端误认为可用。
   * @returns New API 管理端状态信封，不返回服务器秘密。
   */
  @Get('status')
  @ApiOperation({ summary: '读取站点能力与前端导航配置' })
  status() {
    return { success: true, message: '', data: {
      system_name: 'Nest API Gateway', version: '0.2.0-compat-preview', start_time: Math.floor(Date.now() / 1000 - process.uptime()),
      // footer_html只接受部署者明确配置的公开HTML，复用前端现有署名/源码下载入口。
      footer_html: process.env.PUBLIC_FOOTER_HTML ?? '',
      password_login_enabled: true, password_login_encryption_enabled: false,
      register_enabled: false, password_register_enabled: false, oauth_register_enabled: false,
      github_oauth: false, discord_oauth: false, oidc_enabled: false, linuxdo_oauth: false, telegram_oauth: false,
      wechat_login: false, passkey_login: false, turnstile_check: false, custom_oauth_providers: [],
      demo_site_enabled: false, self_use_mode_enabled: false,
      api_info_enabled: false, announcements_enabled: false, faq_enabled: false, uptime_kuma_enabled: false,
      quota_per_unit: 500000, display_in_currency: true, quota_display_type: 'USD', usd_exchange_rate: 1,
      HeaderNavModules: JSON.stringify({ home: true, console: true, pricing: { enabled: true, requireAuth: true }, rankings: false, docs: false, about: false }),
      SidebarModulesAdmin: JSON.stringify({
        chat: { enabled: true, playground: true, chat: false },
        console: { enabled: true, detail: true, token: true, log: true, audit: false, midjourney: false, task: false },
        personal: { enabled: false, topup: false, personal: false, security: false },
        admin: { enabled: true, channel: true, user: true, models: false, redemption: false, setting: false, subscription: false },
      }),
    } };
  }

  /**
   * 公开站点公告；只有明确设置 PUBLIC_NOTICE 时显示内容。
   * @returns 配置的公开公告或空字符串，不读取服务器其他环境信息。
   */
  @Get('notice')
  @ApiOperation({ summary: '读取公开公告' })
  notice() { return { success: true, data: process.env.PUBLIC_NOTICE ?? '' }; }

  /**
   * 提供默认首页模式所需的空自定义内容，前端据此使用内建首页。
   * @returns 当前没有定制首页时的空字符串。
   */
  @Get('home_page_content')
  @ApiOperation({ summary: '读取自定义首页内容；当前使用内建首页' })
  home() { return { success: true, data: '' }; }
}

/** 兼容路由范围的最终降级；不把未实现能力伪装为成功或列入 Swagger。 */
@Controller()
@ApiExcludeController()
export class UnsupportedController {
  /** 未实现的 New API/模型/图片任务路由返回明确501，不读取或修改业务数据。 */
  @All(['api/*path', 'v1/*path', 'pg/*path', 'mj/*path'])
  fallback(): never { return unsupported('This endpoint is not implemented in the NestJS compatibility preview'); }
}

/** 状态接口独立于数据库和厂商，不参与认证。 */
@Module({ controllers: [StatusController, UnsupportedController] })
export class StatusModule {}
