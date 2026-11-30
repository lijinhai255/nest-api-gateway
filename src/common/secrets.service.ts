import { Injectable } from '@nestjs/common';
import { createCipheriv, createDecipheriv, randomBytes, createHash } from 'node:crypto';

/** 凭证落库加密；加密主密钥只从部署环境读取。 */
@Injectable()
export class SecretsService {
  /** key 是 256 位 AES 主密钥；数据库备份不能独立解密渠道凭证。 */
  private readonly key: Buffer;

  /** 缺少合法密钥时阻止服务启动，避免以明文保存秘密。 */
  constructor() {
    // configured 来自部署环境，必须是 64 位十六进制。
    const configured = process.env.ENCRYPTION_KEY;
    if (!configured || !/^[a-f\d]{64}$/iu.test(configured)) throw new Error('ENCRYPTION_KEY must be 32 random bytes encoded as hex');
    this.key = Buffer.from(configured, 'hex');
  }

  /**
   * 将渠道/API 密钥加密为包含版本、随机 nonce 和认证标签的字符串。
   * @param plaintext 仅存在于服务端内存的凭证。
   * @returns 带版本的 AES-GCM 密文，可持久化到数据库。
   */
  encrypt(plaintext: string): string {
    // nonce 每次加密随机产生 96 位；cipher 负责机密性与完整性保护。
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, nonce);
    // encrypted 合并凭证加密结果，tag 校验数据库密文是否遭到修改。
    const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return ['v1', nonce.toString('hex'), tag.toString('hex'), encrypted.toString('hex')].join(':');
  }

  /**
   * 解密服务器保存的凭证，仅在出站调用或授权查看时使用。
   * @param encrypted 本服务 encrypt 产生的密文。
   * @returns 凭证明文；密文损坏或主密钥不匹配时抛出异常。
   */
  decrypt(encrypted: string): string {
    // version/nonce/tag/payload 按固定格式恢复，版本不匹配时不尝试降级。
    const [version, nonce, tag, payload] = encrypted.split(':');
    if (version !== 'v1') throw new Error('Unsupported credential version');
    const cipher = createDecipheriv('aes-256-gcm', this.key, Buffer.from(nonce, 'hex'));
    cipher.setAuthTag(Buffer.from(tag, 'hex'));
    return Buffer.concat([cipher.update(Buffer.from(payload, 'hex')), cipher.final()]).toString('utf8');
  }
}

/**
 * 计算高熵 API Key 的不可逆索引，不适用于用户密码。
 * @param key 随机产生的 API Key 原始文本。
 * @returns SHA-256 十六进制摘要，仅用于数据库查找与比较。
 */
export function keyHash(key: string): string { return createHash('sha256').update(key).digest('hex'); }
