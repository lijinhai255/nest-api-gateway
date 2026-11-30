import {UnauthorizedException} from '@nestjs/common';

/** @param header 外部Authorization原文。 @returns 仅内部认证用canonicalKey及Go控制器形态标记，不记录/返回凭证到HTTP。 */
export function readOnlyKeyAuthorization(header:unknown):{key:string;bearer:boolean;exact:boolean}{
 if(typeof header!=='string'||!header||header.length>4096)throw new UnauthorizedException('Invalid API key');
 // Go只剥离这两种scheme；无scheme的原始Key仅专用ReadOnly允许。
 let key=header.startsWith('Bearer ')||header.startsWith('bearer ')?header.slice(7).trim():header;
 if(key.startsWith('sk-'))key=key.slice(3);
 const parts=header.split(' '),bearer=parts.length===2&&parts[0]!.toLowerCase()==='bearer';
 // 原Go48位Key允许附加旧路由后缀；Node43位base64url本身可含'-'，绝不切断它。
 const legacy=/^([A-Za-z0-9]{48})(?:-.*)?$/u.exec(key);
 if(legacy)return{key:`sk-${legacy[1]}`,bearer,exact:key===legacy[1]};
 if(!/^[A-Za-z0-9_-]{43}$/u.test(key))throw new UnauthorizedException('Invalid API key');
 return{key:`sk-${key}`,bearer,exact:true};
}
