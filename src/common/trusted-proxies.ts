import type { Application } from 'express';

/** defaultProxies与Go common/trusted_proxies.go一致，仅这些来源允许提供转发地址。 */
const defaultProxies=['127.0.0.0/8','::1/128','10.0.0.0/8','172.16.0.0/12','192.168.0.0/16','fc00::/7'];
/**
 * 在HTTP开始监听前固定Express可信代理链，限流不直接信任任意X-Forwarded-For。
 * @param app Nest底层Express实例。
 * @param raw 部署者TRUSTED_PROXIES；none关闭，省略使用Go默认私网CIDR，其他为逗号分隔CIDR。
 * @returns 无返回；非法地址由Express编译策略时拒绝启动。
 */
export function configureTrustedProxies(app:Pick<Application,'set'>,raw?:string):void {
 // ranges仅来自服务端部署环境，req.ip按由右至左的可信链计算。
 const ranges=raw?.trim();
 app.set('trust proxy',ranges?.toLowerCase()==='none'?false:ranges?ranges.split(',').map(value=>value.trim()).filter(Boolean):defaultProxies);
}
