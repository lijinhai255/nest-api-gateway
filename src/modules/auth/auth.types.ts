/** 本人认证资料白名单，禁止加入管理员备注、密码或会话凭证；管理字段须由独立DTO显式投影。 */
export interface GatewayUser {
  /** 数据库主键，保证为 JS 安全整数。 */
  id: number;
  /** 唯一登录名。 */
  username: string;
  /** 用户界面显示名称。 */
  display_name: string;
  /** 1 普通用户、10 管理员、100 root。 */
  role: number;
  /** 1 启用、2 禁用；鉴权每次读取最新值。 */
  status: number;
  /** 可用额度整数，500000 单位等于 1 USD。 */
  quota: number;
  /** 历史使用额度整数。 */
  used_quota: number;
  /** 成功请求累计数量。 */
  request_count: number;
  /** 已邀请用户数，对应 users.aff_count 的安全整数。 */
  aff_count: number;
  /** 当前可转入钱包的邀请额度，对应 users.aff_quota。 */
  aff_quota: number;
  /** 累计邀请额度，对应 users.aff_history_quota。 */
  aff_history_quota: number;
  /** API 输出字段，对应 SQL group_name。 */
  group: string;
  /** 联系邮箱，不参与当前登录。 */
  email: string;
  /** 仅公开兼容绑定标识，不含GitHub token或凭证。 */ github_id: string;
  /** 已过滤通知凭证的 Go 兼容偏好 JSON。 */
  setting: string;
  /** 从 setting 提取的个人侧栏设置，不改变后端授权。 */
  sidebar_modules: string;
  /** 当前密码已配置，允许前端选择口令验证。 */
  has_password: boolean;
  /** 异步本人投影读取的当前权限视图；受保护业务仍须同事务重验当前规则。 */
  permissions: { sidebar_settings: boolean; admin_permissions: Record<string, Record<string, boolean>> };
}

/** 已验证 Bearer 对应的用户与会话，供业务模块执行授权。 */
export interface AuthContext {
  /** 由数据库白名单序列化的当前用户。 */
  user: GatewayUser;
  /** 当前有效的服务器会话主键。 */
  sessionId: string;
  /** 当前凭证类型；PAT 不得提升为浏览器会话。 */ credentialKind?: 'session' | 'access_token';
  /** 仅长期凭证身份携带的数据库主键。 */ accessTokenId?: number;
  /** 鉴权时观察到的认证版本，用于 proof/敏感事务重验。 */ authVersion?: number;
  /** 仅已验证PAT的SHA256引用，安全审计写op.params使用；不出现在本人DTO。 */ accessTokenRef?: string;
  /** 单次proof实际存储的验证方法，仅供已授权操作审计，不来自header/body。 */ proofMethod?: string;
  /** PAT 数据库原始授予的 resource:action 集合；不得替换成有效权限交集，否则锁内凭证绑定会失真。 */ scopes?: string[];
}

/** 敏感事务只需要原凭证事实；不将钱包/权限UI快照带入生命周期内核。 */
export interface SecurityActorIdentity {
  /** 原已认证身份的最小标量快照；不能由请求body构造。 */ readonly user:Readonly<Pick<GatewayUser,'id'|'username'|'role'>>;
  /** 浏览器session或PAT内部标识，与原认证上下文相同。 */ readonly sessionId:string;
  /** PAT不可在重验中升级为浏览器。 */ readonly credentialKind?:'session'|'access_token';
  /** 原PAT主键，browser省略。 */ readonly accessTokenId?:number;
  /** 入场认证版本；等待后必须仍匹配。 */ readonly authVersion?:number;
  /** 数据库原grant顺序/值，绝不替换成有效权限交集。 */ readonly scopes?:readonly string[];
}

/** 前端要求的登录会话展示字段，所有时间均为 Unix 秒。 */
export interface LoginSession {
  /** 不可猜测会话标识，不作为独立认证凭证。 */
  sid: string;
  /** 表示当前签发的会话。 */
  current: boolean;
  /** 真实主认证方式password/github，刷新和MFA后不改写。 */
  login_method: string;
  /** 直接 socket 来源，不信任任意转发头。 */
  ip: string;
  /** 浏览器用户代理，限制存储长度。 */
  user_agent: string;
  /** 创建时间，Unix 秒。 */
  created_at: number;
  /** 上次登录/刷新时间，Unix 秒。 */
  last_active_at: number;
  /** 绝对会话过期时间，Unix 秒。 */
  expires_at: number;
}

/** 登录/刷新响应中的严格客户端契约。 */
export interface AuthBundle {
  /** 仅在返回时出现的随机访问凭证，数据库只保存散列。 */
  access_token: string;
  /** 客户端 Authorization 头的协议。 */
  token_type: 'Bearer';
  /** 访问凭证到期时间，Unix 秒，最长十分钟。 */
  access_expires_at: number;
  /** 当前可见用户资料。 */
  user: GatewayUser;
  /** 当前会话展示资料。 */
  session: LoginSession;
}
