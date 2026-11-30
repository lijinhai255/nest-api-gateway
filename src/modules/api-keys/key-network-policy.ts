import { BlockList, isIP } from 'node:net';

/** mappedIPv4只识别IPv4映射前缀，不代表允许规则；用于复现Go IP.To4的地址族语义。 */
const mappedIPv4 = new BlockList();
mappedIPv4.addSubnet('::ffff:0:0', 96, 'ipv6');

/**
 * 复现Go Token.GetIpLimits：删除ASCII空格，按换行分段，TrimSpace后移除逗号。
 * @param raw 数据库保存的原始allow_ips文本，不按CSV解析。
 * @returns 有顺序的非空规则；空数组表示Go无IP限制，非法非空项仍保留供匹配失败。
 */
export function keyIpRules(raw: string): string[] {
  // entries保留非法规则，不能在清洗时把损坏白名单变为无限制。
  const entries = raw.replaceAll(' ', '').split('\n');
  return entries.map((entry) => entry.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '').replaceAll(',', '')).filter(Boolean);
}

/**
 * 用Node网络原语匹配Go单IP/CIDR白名单，非法规则逐项忽略，非空无匹配拒绝。
 * @param raw 原始allow_ips；清洗后没有规则时不要求客户端地址。
 * @param clientIP Express可信代理策略计算的req.ip，不自行读取转发头。
 * @returns 客户端属于至少一条有效规则时true；非法客户端/全部非法/未命中均false。
 */
export function keyIpAllowed(raw: string, clientIP: string | undefined): boolean {
  // rules决定是否启用限制；Go ParseIP拒绝zone，Node isIP则接受部分zone，故显式排除。
  const rules = keyIpRules(raw);
  if (!rules.length) return true;
  if (typeof clientIP !== 'string' || clientIP.includes('%')) return false;
  const clientFamily = isIP(clientIP);
  if (!clientFamily) return false;
  const clientType = clientFamily === 4 ? 'ipv4' : 'ipv6';
  const clientV4 = clientFamily === 4 || mappedIPv4.check(clientIP, clientType);
  for (const rule of rules) {
    // parts最多为地址和前缀；prefix按原地址族验证，再判掩码后的Go网络是否可To4。
    const parts = rule.split('/');
    const address = parts[0];
    const family = address.includes('%') ? 0 : isIP(address);
    if (!family || parts.length > 2) continue;
    const width = family === 4 ? 32 : 128;
    if (parts.length === 2 && !/^\d+$/u.test(parts[1])) continue;
    const prefix = parts.length === 2 ? Number(parts[1]) : width;
    if (!Number.isSafeInteger(prefix) || prefix < 0 || prefix > width) continue;
    const type = family === 4 ? 'ipv4' : 'ipv6';
    const networkV4 = family === 4 || prefix >= 96 && mappedIPv4.check(address, type);
    // Go IPNet.Contains先To4再比长度；Node会让IPv6 ::/0包含IPv4，必须先收窄地址族。
    if (networkV4 !== clientV4) continue;
    const allowed = new BlockList();
    try {
      if (parts.length === 2) allowed.addSubnet(address, prefix, type);
      else allowed.addAddress(address, type);
      if (allowed.check(clientIP, clientType)) return true;
    } catch { /* Go同样忽略无法解析的单项，而非当作允许全部。 */ }
  }
  return false;
}
