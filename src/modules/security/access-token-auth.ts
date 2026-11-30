import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import { keyHash } from '../../common/secrets.service.js';
import { DatabaseService } from '../../infrastructure/database/database.service.js';
import type { AuthContext, GatewayUser } from '../auth/auth.types.js';
import { accessTokenRouteRule } from './access-token-policy.js';

/**
 * 校验宿主代码传入的角色下限，禁止0/NaN等内部配置悄悄关闭角色门。
 * @param minRole 服务端路由需要的正安全整数角色下限，不来自HTTP输入。
 * @returns 合法时无返回值；不触及数据库或客户端凭证。
 * @throws 内部参数非法时抛配置错误，交由宿主500处理。
 */
export function assertMinimumRole(minRole: number): void {
  if (!Number.isSafeInteger(minRole) || minRole < 1) throw new Error('Invalid dashboard minimum role');
}

/**
 * 按来源nap_格式校验长期凭证并执行请求scope，不产生浏览器会话。
 * @param database 唯一TypeORM数据库入口。
 * @param req Express真实请求；不从body读取伪造的路由/角色。
 * @param serialize 同步基础白名单或异步本人权限投影，禁止泄漏u.*的密码/设置秘密；原scope向量不交给该函数裁剪。
 * @param minRole 宿主角色下限，缺省1；当前角色门先于静态route scope。
 * @returns PAT actor及当前用户，不包含原始token。
 */
export async function authenticatePersonalToken(database: DatabaseService, req: Request, serialize: (row: Record<string, unknown>) => GatewayUser | Promise<GatewayUser>, minRole = 1): Promise<AuthContext> {
  assertMinimumRole(minRole);
  const raw = req.headers.authorization?.slice(7);
  if (!raw || !/^nap_[A-Za-z0-9]{43}$/u.test(raw)) throw new UnauthorizedException('Invalid access token');
  const now = Math.floor(Date.now() / 1000);
  const row = (await database.query('SELECT u.*,t.id AS personal_token_id,t.scopes AS token_scopes FROM user_access_tokens t JOIN users u ON u.id=t.user_id WHERE t.token_hash=$1 AND (t.expires_at=0 OR t.expires_at>$2) AND u.status=1 AND u.deleted_at IS NULL', [keyHash(raw), now])).rows[0];
  if (!row) throw new UnauthorizedException('Invalid access token');
  // Go authHelper先当前角色、再PAT route scope；双失败不能泄露成scope错误或更新访问元数据。
  if (Number(row.role) < minRole) throw new ForbiddenException({ code: 'AUTH_INSUFFICIENT_PRIVILEGE', message: 'Unauthorized, insufficient privileges' });
  if (!Array.isArray(row.token_scopes) || row.token_scopes.length === 0 || row.token_scopes.some((scope) => typeof scope !== 'string')) throw new ForbiddenException({ code: 'ACCESS_TOKEN_SCOPE_DENIED', message: 'Access token has no valid permissions' });
  const rule = accessTokenRouteRule(req);
  if (!rule) throw new ForbiddenException({ code: 'ACCESS_TOKEN_ROUTE_UNDECLARED', message: 'Unauthorized, insufficient privileges' });
  if (rule.kind === 'session') throw new ForbiddenException({ code: 'AUTH_SESSION_REQUIRED', message: 'A dashboard login session is required' });
  if (rule.kind === 'scope' && !row.token_scopes.includes(rule.scope)) throw new ForbiddenException({ code: 'ACCESS_TOKEN_SCOPE_DENIED', message: `The access token lacks the required permission: ${rule.scope}` });
  const tokenId = Number(row.personal_token_id); const authVersion = Number(row.auth_version);
  if (!Number.isSafeInteger(tokenId) || tokenId < 1 || !Number.isSafeInteger(authVersion)) throw new Error('Unsafe token identity');
  // 只有通过scope规则后更新访问元数据；IP通过入口可信代理策略的req.ip解析，不手动信任转发头。
  await database.query('UPDATE user_access_tokens SET last_used_at=$2,last_used_ip=$3 WHERE id=$1 AND (last_used_at=0 OR last_used_at<$2-60)', [tokenId, now, String(req.ip ?? req.socket?.remoteAddress ?? '').slice(0, 64)]);
  return { user: await serialize(row), sessionId: `pat:${tokenId}`, credentialKind: 'access_token', accessTokenRef: keyHash(raw), accessTokenId: tokenId, authVersion, scopes: row.token_scopes };
}
