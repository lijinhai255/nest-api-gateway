import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import nodemailer, { type SMTPTransportOptions } from 'nodemailer';
import addressparser from 'nodemailer/lib/addressparser';
import { isIP } from 'node:net';
import { DatabaseService } from '../../infrastructure/database/database.service.js';
import { SecretsService } from '../../common/secrets.service.js';
import { readGoOptions } from '../../infrastructure/settings/go-options.js';

/** AccountMail是服务端生成的单封安全通知；调用方不得记录正文、验证链接或验证码。 */
export interface AccountMail {
 /** 由账号业务验证的收件邮箱；多地址采用Go分号分隔，最多50个。 */ to: string;
 /** 固定模板生成的标题，不允许CRLF/NUL。 */ subject: string;
 /** 业务模板生成并完成用户内容转义的HTML；不作为日志字段。 */ html: string;
}

/** @param input 配置或业务传来的邮箱；@returns 单一完整邮箱与可选显示名，不接受group/多地址或头注入。 */
function mailbox(input: string): { address: string; name: string } {
 if (/[\r\n\0]/u.test(input)) throw new ServiceUnavailableException('Invalid email address');
 // parsed由成熟RFC地址解析器产生；再拒绝本地地址和解析器恢复的无效域名。
 const parsed = addressparser(input.trim()); const item = parsed[0];
 if (parsed.length !== 1 || !item || item.group || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/u.test(item.address)) throw new ServiceUnavailableException('Invalid email address');
 return { address: item.address, name: item.name };
}

/** 实际SMTP/Resend传输；配置只读现有加密Go选项，不建立另一个环境配置源。 */
@Injectable()
export class AccountMailService {
 /** @param database 唯一TypeORM查询入口；@param secrets 解密当前邮件选项。 */
 constructor(private readonly database: DatabaseService, private readonly secrets: SecretsService) {}

 /**
  * 读取当前提供商并只发送一次；一个提供商失败后绝不回退另一提供商，避免重复发信。
  * @param message 服务端模板生成的收件人、标题与HTML；不会输出到日志/公开错误。
  * @returns 厂商明确受理后完成，不表示收件人已阅读。
  * @throws 配置缺失、SMTP/TLS/AUTH/RCPT失败或Resend无确认ID时503。
  */
 async send(message: AccountMail): Promise<void> {
  // options包含敏感配置，仅用于本次选择/传输；不会保存到返回值或错误里。
  const options = await readGoOptions(this.database, this.secrets);
  if (typeof message.subject !== 'string' || /[\r\n\0]/u.test(message.subject) || typeof message.html !== 'string' || Buffer.byteLength(message.html) > 1024 * 1024 || typeof message.to !== 'string') throw new ServiceUnavailableException('Invalid email message');
  // recipients保持Go分号分隔约定；调用方实际注册/绑定只使用一个规范地址。
  const recipients = message.to.split(';').map((value) => mailbox(value).address);
  if (!recipients.length || recipients.length > 50) throw new ServiceUnavailableException('Invalid email address');
  if (options.EmailProvider === 'resend') { await this.resend(options, message, recipients); return; }
  if (options.EmailProvider && options.EmailProvider !== 'smtp') throw new ServiceUnavailableException('Email sending method must be SMTP or Resend');
  await this.smtp(options, message, recipients);
 }

 /** @param options 当前Go配置；@param message 固定邮件内容；@param recipients 已解析邮箱；@returns SMTP最终DATA 250确认后完成，异常全部去敏。 */
 private async smtp(options: Record<string, string>, message: AccountMail, recipients: string[]): Promise<void> {
  // host/port/from完全来自管理员选项；Go缺省端口587，空From兼容SMTPAccount。
  const host = options.SMTPServer ?? ''; const port = Number(options.SMTPPort ?? '587'); const from = mailbox(options.SMTPFrom || options.SMTPAccount || '');
  if (!host || /[\s\r\n\0]/u.test(host) || !Number.isInteger(port) || port < 1 || port > 65535) throw new ServiceUnavailableException('SMTP server is not configured');
  // secure/startTLS严格复现Go465特例，非显式STARTTLS时不自动升级。
  const startTLS = options.SMTPStartTLSEnabled === 'true'; const secure = options.SMTPSSLEnabled === 'true' || port === 465 && !startTLS;
  // account/token只有同时配置才AUTH；LOGIN偏好沿用GoOutlook/强制及服务器清单。
  const account = options.SMTPAccount ?? ''; const token = options.SMTPToken ?? ''; const forceLogin = options.SMTPForceAuthLogin === 'true' || account.includes('outlook') || account.includes('onmicrosoft') || ['smtp.sendcloud.net', 'smtp.azurecomm.net'].includes(host);
  // transport每封独立且不池化；有界超时/响应上限，禁日志/URL/本地文件内容读取。
  const config: SMTPTransportOptions = { host, port, secure, requireTLS: startTLS && !secure, ignoreTLS: !startTLS, connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 20000, dnsTimeout: 10000, maxResponseSize: 65536, logger: false, debug: false, tls: { ...(isIP(host) ? {} : { servername: host }), rejectUnauthorized: options.SMTPInsecureSkipVerify !== 'true' } };
  if (account && token) {
   // GOAUTO使用服务器实际能力选择PLAIN优先/LOGIN；不把NTLM-only误认证为成功。
   config.auth = { type: 'custom', method: 'GOAUTO', user: account, pass: token };
   config.customAuth = { GOAUTO: async (context) => {
    // method沿用Go优先PLAIN再LOGIN；NTLM完整协商尚未装配，真实拒绝而非静默降级。
    const method = forceLogin ? 'LOGIN' : context.authMethods.includes('PLAIN') ? 'PLAIN' : context.authMethods.includes('LOGIN') ? 'LOGIN' : context.authMethods.includes('NTLM') ? 'NTLM' : 'PLAIN';
    if (method === 'NTLM') throw new Error('SMTP authentication method is unavailable');
    if (method === 'PLAIN') {
     // Go smtp.PlainAuth只允许TLS或localhost，避免配置失误明文发送远端口令。
     if (!secure && !startTLS && !['localhost', '127.0.0.1', '::1'].includes(host)) throw new Error('SMTP plaintext authentication is unavailable');
     const result = await context.sendCommand(`AUTH PLAIN ${Buffer.from(`\0${account}\0${token}`).toString('base64')}`);
     if (result.status !== 235) throw new Error('SMTP authentication failed');
    } else {
     // LOGIN三步只接受真实334/235，不把任意服务端应答当作认证成功。
     const first = await context.sendCommand('AUTH LOGIN'); if (first.status !== 334) throw new Error('SMTP authentication failed');
     const second = await context.sendCommand(Buffer.from(account).toString('base64')); if (second.status !== 334) throw new Error('SMTP authentication failed');
     const third = await context.sendCommand(Buffer.from(token).toString('base64')); if (third.status !== 235) throw new Error('SMTP authentication failed');
    }
   } };
  }
  // transport生命周期仅本次发送；不捕获/记录包含命令、地址或密钥的原始异常。
  const transport = nodemailer.createTransport(config);
  try { const sent = await transport.sendMail({ from: { name: from.name || options.SystemName || 'New API', address: from.address }, to: recipients, subject: message.subject, html: message.html, disableFileAccess: true, disableUrlAccess: true, signal: AbortSignal.timeout(20000) }); if (sent.rejected.length || sent.accepted.length !== recipients.length) throw new Error('Email was not accepted'); }
  catch { throw new ServiceUnavailableException('SMTP email delivery failed'); }
  finally { transport.close(); }
 }

 /** @param options 当前GoResend配置；@param message 固定邮件内容；@param recipients 已解析地址；@returns 完整2xx JSON且有ID后完成，不跟随重定向。 */
 private async resend(options: Record<string, string>, message: AccountMail, recipients: string[]): Promise<void> {
  // apiKey/from只从选项读取，不接受客户端URL或提供商切换重试。
  const apiKey = (options.ResendApiKey ?? '').trim();
  if (!apiKey || /[\r\n\0]/u.test(apiKey)) throw new ServiceUnavailableException('Resend API key is not configured or invalid');
  const from = mailbox(options.ResendFrom ?? '');
  // signal限制完整请求生命周期；读取最多4096字节，避免无界错误体或provider消息泄漏。
  const signal = AbortSignal.timeout(20000); let response: globalThis.Response | undefined;
  try {
   response = await fetch('https://api.resend.com/emails', { method: 'POST', redirect: 'error', signal, headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ from: `${from.name || options.SystemName || 'New API'} <${from.address}>`, to: recipients, subject: message.subject, html: message.html }) });
   if (!response.ok || !response.body) throw new Error('Email was not accepted');
   const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let bytes = 0;
   try { while (true) { const next = await reader.read(); if (next.done) break; bytes += next.value.length; if (bytes > 4096) throw new Error('Invalid delivery response'); chunks.push(next.value); } } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
   const result: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
   if (!result || typeof result !== 'object' || !('id' in result) || typeof result.id !== 'string' || !result.id.trim()) throw new Error('Invalid delivery response');
  } catch { throw new ServiceUnavailableException('Resend email delivery failed'); }
  finally { await response?.body?.cancel().catch(() => undefined); }
 }
}
