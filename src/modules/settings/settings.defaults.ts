/** 固定Go基线的已接入设置默认值；实际配置覆盖它们，秘密字段仍只走加密存储。 */
export const SETTING_DEFAULTS: Readonly<Record<string,string>> = Object.freeze({
  SystemName:'New API',Logo:'',Footer:'',Notice:'',About:'',HomePageContent:'',ServerAddress:'http://localhost:3000',
  'legal.user_agreement':'','legal.privacy_policy':'',
  GitHubOAuthEnabled:'false',GitHubClientId:'',GitHubClientSecret:'',
  PasswordLoginEnabled:'true',PasswordRegisterEnabled:'true',RegisterEnabled:'true',EmailVerificationEnabled:'false',
  EmailDomainRestrictionEnabled:'false',EmailAliasRestrictionEnabled:'false',EmailDomainWhitelist:'gmail.com,163.com,126.com,qq.com,outlook.com,hotmail.com,icloud.com,yahoo.com,foxmail.com',
  EmailProvider:'smtp',SMTPServer:'',SMTPFrom:'',SMTPPort:'587',SMTPAccount:'',SMTPToken:'',SMTPSSLEnabled:'false',SMTPStartTLSEnabled:'false',SMTPInsecureSkipVerify:'false',SMTPForceAuthLogin:'false',ResendApiKey:'',ResendFrom:'',
  GroupRatio:'{"default":1,"vip":1,"svip":1}',UserUsableGroups:'{"default":"Default group","vip":"VIP group"}',GroupGroupRatio:'{"vip":{"edit_this":0.9}}',AutoGroups:'["default"]','group_ratio_setting.group_special_usable_group':'{}',
  QuotaForNewUser:'0',QuotaForInviter:'0',QuotaForInvitee:'0',QuotaPerUnit:'500000',USDExchangeRate:'7.3',Price:'7.3',MinTopUp:'1',
  DefaultUseAutoGroup:'false',DemoSiteEnabled:'false',TaskPluginEnabled:'true',SelfUseModeEnabled:'false',AutomaticDisableChannelEnabled:'false',AutomaticDisableStatusCodes:'401',
  'quota_setting.enable_free_model_pre_consume':'true','log_setting.user_export_enabled':'true','log_setting.max_range_days':'365',
  'general_setting.docs_link':'https://docs.newapi.pro','general_setting.quota_display_type':'USD','general_setting.custom_currency_symbol':'¤','general_setting.custom_currency_exchange_rate':'1',
  'console_setting.api_info':'','console_setting.announcements':'','console_setting.faq':'','console_setting.uptime_kuma_groups':'',
  'console_setting.api_info_enabled':'true','console_setting.announcements_enabled':'true','console_setting.faq_enabled':'true','console_setting.uptime_kuma_enabled':'true',
  HeaderNavModules:'{}',SidebarModulesAdmin:'{}',
  'payment_setting.compliance_confirmed':'false','payment_setting.compliance_terms_version':'','payment_setting.compliance_confirmed_at':'0','payment_setting.compliance_confirmed_by':'0','payment_setting.compliance_confirmed_ip':'',
  'payment_setting.amount_options':'[10,20,50,100,200,500]','payment_setting.amount_discount':'{}',
});

/** 布尔值采用Go已序列化的true/false，不把任意非空字符串误当true。 */
export const BOOLEAN_SETTINGS = new Set([
  'GitHubOAuthEnabled','PasswordLoginEnabled','PasswordRegisterEnabled','RegisterEnabled','EmailVerificationEnabled','EmailDomainRestrictionEnabled','EmailAliasRestrictionEnabled',
  'quota_setting.enable_free_model_pre_consume','DefaultUseAutoGroup','DemoSiteEnabled','TaskPluginEnabled','SMTPSSLEnabled','SMTPStartTLSEnabled','SMTPInsecureSkipVerify','SMTPForceAuthLogin','SelfUseModeEnabled','AutomaticDisableChannelEnabled','log_setting.user_export_enabled',
  'console_setting.api_info_enabled','console_setting.announcements_enabled','console_setting.faq_enabled','console_setting.uptime_kuma_enabled',
]);
