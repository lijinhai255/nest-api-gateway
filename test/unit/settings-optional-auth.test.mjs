import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import {UnauthorizedException,ForbiddenException} from '@nestjs/common';
const base=process.env.SETTINGS_TEST_DIST??'../../dist';
const {SettingsService}=await import(`${base}/modules/settings/settings.service.js`);
/** 按Go TryUserAuth区分已知过期PAT和未知/scope不足凭证，不静默切换已过期身份的折扣组。 */
test('optional authentication preserves known expired PAT errors and permits unknown or ungranted tokens anonymously',async()=>{
 let expires=String(Math.floor(Date.now()/1000)-1),known=true,denied=401;
 const database={query:async sql=>({rows:sql.includes('user_access_tokens')&&known?[{expires_at:expires}]:[]})},auth={requireUser:async()=>{throw denied===401?new UnauthorizedException('Invalid access token'):new ForbiddenException('Scope required');}},service=new SettingsService(database,{decrypt:value=>value},auth,{}),request={headers:{authorization:'Bearer nap_'+'A'.repeat(43)}};
 await assert.rejects(service.headerContext(request,'square'),error=>error.getStatus()===401);
 known=false;assert.equal(await service.headerContext(request,'square'),undefined);
 known=true;expires='0';denied=403;assert.equal(await service.headerContext(request,'square'),undefined);
});
