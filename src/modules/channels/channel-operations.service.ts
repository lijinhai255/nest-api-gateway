import {channelAuditResult} from './channel-management-audit.service.js';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../../infrastructure/database/database.service.js';
import { integer, object, string, unsupported, type Input } from '../../common/input.js';
import { planPriorityMove, priorityRevision, type PriorityItem, type PriorityMove } from './channel-priority.js';
import { channelConfigured, editableChannel, parseChannelInput } from './channel.input.js';
import {ChannelAuthorizationService} from './channel-authorization.service.js';
import type {AuthContext} from '../auth/auth.types.js';
import type {SqlTransaction} from '../../infrastructure/database/database.types.js';
import {channelTagSensitive} from './channel-permission.policy.js';
import {assertChannelStored,readChannelStored,readChannelCollection,persistChannelSource} from './channel-write-integrity.js';
import {decodeChannelSourceForm,projectChannelSource,CHANNEL_SOURCE_FIELDS,type KnownSourceValues} from '../../common/channel-source-form.js';
import {readGoOptions} from '../../infrastructure/settings/go-options.js';
import { SecretsService } from '../../common/secrets.service.js';

/** 不涉及协议调用的渠道管理事务：优先级、批量、标签、复制和一致性检查。 */
@Injectable()
export class ChannelOperationsService {
  /**
   * 注入同一数据库服务，避免批量操作跨独立连接造成部分成功。
   * @param database 带事务的PostgreSQL访问服务。
   * @param secrets 仅供重新校验配置时保留现有密文，不将明文带入批量响应。
   */
  constructor(private readonly database: DatabaseService, private readonly secrets: SecretsService,private readonly management:ChannelAuthorizationService) {}

  /**
   * 返回当前真实的无重试/鉴权失败禁用策略，支持渠道auto_ban叠加。
   * @param query 前端可选auto_ban布尔文本。
   * @returns 当前执行策略，不伪称存在尚未接入的通用重试规则引擎。
   */
  async ops(query:Record<string,string>,client?:SqlTransaction){
    // 来源ParseBool的正反别名；省略auto_ban只显示全局策略。
    const booleans:Record<string,boolean>={'1':true,t:true,T:true,true:true,TRUE:true,True:true,'0':false,f:false,F:false,false:false,FALSE:false,False:false};
    if(query.auto_ban!==undefined&&!Object.hasOwn(booleans,query.auto_ban))throw new BadRequestException('Invalid auto_ban');
    const options=await readGoOptions(client??this.database,this.secrets),enabled=options.AutomaticDisableChannelEnabled==='true',provided=query.auto_ban!==undefined,autoBan=provided?booleans[query.auto_ban!]:true;
    return{retry_times:0,request_policy:{automatic_disable:enabled&&autoBan,source:enabled&&provided?(autoBan?'global_and_channel':'channel'):'global'}};
  }

  /**
   * 读取全局优先级版本，不包含密钥或其他渠道配置。
   * @returns 按ID升序排列的完整快照和空changes。
   */
  async priorityOrder(client?:SqlTransaction) {
    // records 仅选路由优先级；BIGINT安全转换在生成revision之前完成。
    const records = await (client??this.database).query('SELECT id,priority FROM channels ORDER BY id');
    const items = this.priorityItems(records.rows);
    return { revision: priorityRevision(items), items, changes: [] };
  }

  /**
   * 规范化数据库快照，空优先级保持null。
   * @param rows SELECT id,priority的原始结果。
   * @returns 可无损序列化的ID/优先级数组。
   */
  private priorityItems(rows: Record<string, unknown>[]): PriorityItem[] {
    return rows.map(row => ({ id: integer(Number(row.id), 0, 1), priority: row.priority === null ? null : integer(Number(row.priority), 0, -Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER) }));
  }

  /**
   * 在事务中检查完整revision，预览只计算，提交锁定所有现存渠道并原子写入。
   * @param input 前端PriorityMove请求，包含revision和移动或restore。
   * @returns 新快照及可逆修改；预览和相同提交产生完全相同结果。
   * @throws ConflictException 版本或撤销previous过时；BadRequestException 输入非法。
   */
  async reorder(input:Input,identity:AuthContext){
    const frozen=structuredClone(input);
    return this.management.run(identity,[{resource:'channel',action:'write'}],async({client})=>{
    input=frozen;
    // move 保持Go原字段语义，禁止将字符串布尔值当作preview执行。
    if (input.preview !== undefined && typeof input.preview !== 'boolean') throw new BadRequestException('Invalid priority preview');
    const move: PriorityMove = { revision: string(input, 'revision', undefined, 128), preview: input.preview === true };
    if (input.id !== undefined) move.id = integer(input.id, 0, 1);
    if (input.target_id !== undefined) move.target_id = integer(input.target_id, 0, 1);
    if (input.position !== undefined) move.position = string(input, 'position');
    if (input.restore !== undefined) {
      if (!Array.isArray(input.restore) || input.restore.length > 10000) throw new BadRequestException('Invalid priority restore');
      move.restore = input.restore.map(value => {
        const change = object(value);
        if (change.previous === undefined || change.priority === undefined) throw new BadRequestException('Invalid priority restore');
        return { id: integer(change.id, 0, 1), previous: change.previous === null ? null : integer(change.previous, 0, -Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER), priority: change.priority === null ? null : integer(change.priority, 0, -Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER) };
      });
    }
      // preview不取行锁；写入时行锁串行化两个相同revision的并发提交。
      // DB内摘要避免优先级操作把全表密钥/大配置载入Node；摘要只用于同交易终态守恒。
      const snapshotSQL="SELECT id,priority,encode(sha256(convert_to((to_jsonb(channels)-'priority')::text,'UTF8')),'hex')AS config_fingerprint FROM channels ORDER BY id";
      const records=await client.query(move.preview?'SELECT id,priority FROM channels ORDER BY id':snapshotSQL+' FOR UPDATE');
      const items = this.priorityItems(records.rows);
      if (move.revision !== priorityRevision(items)) throw new ConflictException('Channel priorities changed. Refresh and try again.');
      const changes = planPriorityMove(items, move);
      const byId = new Map(items.map(item => [item.id, item]));
      for (const change of changes) {
        byId.get(change.id)!.priority = change.priority;
        if(!move.preview){const result=await client.query('UPDATE channels SET priority=$2 WHERE id=$1 RETURNING id,priority',[change.id,change.priority]);if(result.rowCount!==1||Number(result.rows[0]?.id)!==change.id||(change.priority===null?result.rows[0]?.priority!==null:Number(result.rows[0]?.priority)!==change.priority))throw new Error('Channel priority was not applied');}
      }
      if(!move.preview){const final=(await client.query(snapshotSQL)).rows,stored=this.priorityItems(final);if(priorityRevision(stored)!==priorityRevision(items))throw new Error('Channel priority persistence mismatch');
        const initial=new Map(records.rows.map(row=>[Number(row.id),row.config_fingerprint]));for(const row of final){assertChannelStored({id:row.id,priority:byId.get(Number(row.id))!.priority},row);if(row.config_fingerprint!==initial.get(Number(row.id)))throw new Error('Channel priority configuration mismatch');}
      }
      return { revision: priorityRevision(items), items, changes };
    });
  }

  /**
   * 校验有界主键列表，重复项只处理一次。
   * @param input 前端ids字段。
   * @returns 非空唯一正整数列表，最多1000项。
   */
  private ids(input: unknown): number[] {
    if (!Array.isArray(input) || input.length < 1 || input.length > 1000) throw new BadRequestException('ids must contain 1..1000 channels');
    return [...new Set(input.map(value => integer(value, 0, 1)))];
  }

  /**
   * 批量启停、设标签或删除，只在所有目标存在时原子执行。
   * @param input 包含ids和对应status/tag的前端请求。
   * @param action 控制器固定选择的操作，不来自任意客户端SQL。
   * @returns 实际修改的唯一渠道数量。
   */
  async batch(input:Input,action:'status'|'tag'|'delete',identity:AuthContext):Promise<number>{
    const frozen=structuredClone(input);
    return this.management.run(identity,[{resource:'channel',action:action==='status'?'operate':action==='tag'?'write':'sensitive_write'}],async({client})=>{
      const ids=this.ids(frozen.ids).sort((a,b)=>a-b),status=action==='status'?(frozen.status===0?2:integer(frozen.status,-1,1,2)):undefined,tag=action==='tag'?string({tag:frozen.tag??''},'tag','',128):undefined;
      const records=await client.query('SELECT * FROM channels WHERE id=ANY($1::bigint[]) ORDER BY id FOR UPDATE',[ids]);if(records.rowCount!==ids.length)throw new NotFoundException('One or more channels were not found');
      let changed=0;const planned:Input[]=[];
      for(const old of records.rows){
        // 同Go只计真正状态变化；其它批量动作仍返回实际目标数量。
        if(action==='status'&&Number(old.status)===status){planned.push(old);continue;}
        if(action==='delete'){const result=await client.query('DELETE FROM channels WHERE id=$1 RETURNING id',[old.id]);if(result.rowCount!==1||(await client.query('SELECT id FROM channels WHERE id=$1',[old.id])).rowCount)throw new Error('Channel deletion was not applied');}
        else{const expected:Input=action==='status'?{...old,status}:{...old,payload:{...object(old.payload),tag}};
          const result=action==='status'?await client.query('UPDATE channels SET status=$2 WHERE id=$1 RETURNING *',[old.id,status]):await client.query('UPDATE channels SET payload=$2::jsonb WHERE id=$1 RETURNING *',[old.id,JSON.stringify(expected.payload)]);
          if(result.rowCount!==1)throw new Error('Channel batch write was not applied');assertChannelStored(expected,result.rows[0]);await readChannelStored(client,expected);planned.push(expected);
        }
        changed++;
      }
      // 后续行的AFTER trigger仍可能回改先前行或重建已删除行，最后统一核验。
      if(action==='delete'){if((await client.query('SELECT id FROM channels WHERE id=ANY($1::bigint[])',[ids])).rowCount)throw new Error('Channel batch deletion persistence mismatch');}else await readChannelCollection(client,planned);
      return action==='status'?changed:ids.length;
    });
  }

  /**
   * 删除全部手动或自动禁用渠道，保留历史账务引用ID。
   * @returns 实际删除条数；没有禁用渠道时为0。
   */
  async deleteDisabled(identity:AuthContext):Promise<number>{return this.management.run(identity,[{resource:'channel',action:'sensitive_write'}],async({client})=>{
    const records=await client.query('SELECT id FROM channels WHERE status<>1 ORDER BY id FOR UPDATE');
    if(!records.rows.length)return 0;const ids=records.rows.map(row=>Number(row.id));
    const removed=await client.query('DELETE FROM channels WHERE id=ANY($1::bigint[]) RETURNING id',[ids]);if(removed.rowCount!==ids.length||(await client.query('SELECT id FROM channels WHERE id=ANY($1::bigint[])',[ids])).rowCount)throw new Error('Channel deletion was not applied');return ids.length;
  });}

  /**
   * 复制渠道和加密凭证，默认重置余额与用量；不向响应暴露密文。
   * @param channelId root明确指定的源渠道。
   * @param query 可选suffix和reset_balance。
   * @returns 新渠道主键。
   */
  async copy(channelId:number,query:Record<string,string>,identity:AuthContext):Promise<{id:number}>{
    const frozen=structuredClone(query);
    return this.management.run(identity,[{resource:'channel',action:'sensitive_write'}],async access=>{
      const {client}=access,suffix=string(frozen,'suffix','_copy',64);
      if(frozen.reset_balance!==undefined&&!['true','false'].includes(frozen.reset_balance))throw new BadRequestException('Invalid reset_balance');
      const old=(await client.query('SELECT * FROM channels WHERE id=$1 FOR UPDATE',[channelId])).rows[0];if(!old)throw new NotFoundException('Channel not found');
      const settings=object(object(old.payload).setting??{});
      if(old.type===61||settings.task_plugin_key||Array.isArray(settings.task_extend_plugin_keys)&&settings.task_extend_plugin_keys.length)await this.management.require(access,[{resource:'task_plugin',action:'bind'}]);
      const name=String(old.name)+suffix;if(name.length>128)throw new BadRequestException('Copied channel name is too long');
      const previous=decodeChannelSourceForm(old.go_form_ciphertext as string|null,{channelId:Number(old.id),createdTime:Number(old.created_time)},projectChannelSource(old as unknown as {base_url:string;payload:Input}),this.secrets);
      const payload=frozen.reset_balance!=='false'?{...object(old.payload),balance:0,used_quota:0,balance_detail:null}:old.payload;
      const result=await client.query('INSERT INTO channels(type,name,status,key_ciphertext,base_url,models,group_names,priority,payload)VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)RETURNING *',[old.type,name,old.status,old.key_ciphertext,old.base_url,old.models,old.group_names,old.priority,JSON.stringify(payload)]);
      if(result.rowCount!==1||!result.rows[0])throw new Error('Channel copy was not applied');
      const expected={...old,go_form_ciphertext:null,id:result.rows[0].id,created_time:result.rows[0].created_time,test_time:0,response_time:0,balance_updated_time:0,name,payload};assertChannelStored(expected,result.rows[0]);
      const stored=await readChannelStored(client,expected),known=Object.fromEntries(CHANNEL_SOURCE_FIELDS.filter(field=>previous[field].state==='known').map(field=>[field,{value:(previous[field] as {state:'known';value:string|null}).value}])) as KnownSourceValues;
      await persistChannelSource(client,stored,known,this.secrets);await readChannelStored(client,old);return channelAuditResult({id:Number(stored.id)},'channel.copy',{sourceId:channelId,id:Number(stored.id),name});
    });
  }

  /**
   * 返回标签下模型数最多渠道的CSV，沿用Go原接口的最长列表语义。
   * @param tag 非空标签名。
   * @returns CSV模型字符串，无匹配渠道为空字符串。
   */
  async tagModels(tag:string,client?:SqlTransaction):Promise<string>{
    string({ tag }, 'tag', undefined, 128);
    const row = (await (client??this.database).query("SELECT models FROM channels WHERE payload->>'tag'=$1 ORDER BY cardinality(models) DESC,id ASC LIMIT 1", [tag])).rows[0];
    return row ? (row.models as string[]).join(',') : '';
  }

  /**
   * 启停标签下全部渠道。
   * @param tag 标签名。
   * @param status 控制器固定Go状态2或1。
   * @returns 实际更新数量，不存在标签时为0。
   */
  async tagStatus(tag:string,status:2|1,identity:AuthContext):Promise<number>{
    return this.management.run(identity,[{resource:'channel',action:'operate'}],async({client})=>{
      string({tag},'tag',undefined,128);const records=await client.query("SELECT * FROM channels WHERE payload->>'tag'=$1 ORDER BY id FOR UPDATE",[tag]);
      const planned:Input[]=[];for(const old of records.rows){const expected={...old,status},result=await client.query('UPDATE channels SET status=$2 WHERE id=$1 RETURNING *',[old.id,status]);if(result.rowCount!==1)throw new Error('Channel status was not applied');assertChannelStored(expected,result.rows[0]);await readChannelStored(client,expected);planned.push(expected);}await readChannelCollection(client,planned);return records.rows.length;
    });
  }

  /**
   * 原子编辑同标签渠道的模型/分组/优先级/权重/映射或标签名，沿用前端TagOperationParams。
   * @param input tag及可选new_tag、priority、weight、models、groups、model_mapping。
   * @returns 实际更新数量；无匹配标签时为0。
   * @throws 不支持字段501，配置非法400，所有修改在任一步失败时回滚。
   */
  async editTag(input:Input,identity:AuthContext):Promise<number>{
    const frozen=structuredClone(input);
    return this.management.run(identity,[{resource:'channel',action:'write'}],async access=>{
    const {client}=access;input=frozen;
    if(channelTagSensitive(input))await this.management.require(access,[{resource:'channel',action:'sensitive_write'}]);
    if(['param_override','header_override'].some(field=>Object.hasOwn(input,field)&&input[field]!==null))unsupported('Tag override changes are not supported');
    const tag = string(input, 'tag', undefined, 128);
    const allowed = new Set(['tag', 'new_tag', 'priority', 'weight', 'models', 'groups', 'model_mapping']);
    for (const [field, value] of Object.entries(input)) if (!allowed.has(field) && channelConfigured(value)) unsupported(`Tag option ${field} is not supported`);
    // updates 只携带管理员实际提交的可编辑字段；groups是Go批量接口中的字段名。
    const updates: Input = {};
    for (const field of ['priority', 'weight', 'models', 'model_mapping']) if (input[field] !== undefined) updates[field] = input[field];
    if (input.new_tag !== undefined) updates.tag = string(input, 'new_tag', '', 128);
    if (input.groups !== undefined) updates.group = input.groups;
      const records = await client.query("SELECT * FROM channels WHERE payload->>'tag'=$1 ORDER BY id FOR UPDATE", [tag]);
      const planned:Input[]=[];
      for (const row of records.rows) {
        const channel = parseChannelInput({ ...editableChannel(row), ...updates }, this.secrets, String(row.key_ciphertext), Number(row.status) === 3);
        const expected={...row,priority:channel.priority,models:channel.models,group_names:channel.group_names,payload:{...object(row.payload),...channel.payload}},result=await client.query('UPDATE channels SET priority=$2,models=$3,group_names=$4,payload=$5::jsonb WHERE id=$1 RETURNING *',[row.id,channel.priority,channel.models,channel.group_names,JSON.stringify(expected.payload)]);if(result.rowCount!==1)throw new Error('Channel tag write was not applied');assertChannelStored(expected,result.rows[0]);await readChannelStored(client,expected);planned.push(expected);
      }
      await readChannelCollection(client,planned);return records.rows.length;
    });
  }

  /**
   * 验证直接从channels派生的路由配置；本实现没有可失同步的abilities副本。
   * @returns success为有效渠道数，fails为缺少模型/分组的真实异常记录数。
   */
  async verifyRouting(identity:AuthContext){return this.management.run(identity,[{resource:'channel',action:'operate'}],async({client})=>{
    const row = (await client.query('SELECT count(*) FILTER(WHERE cardinality(models)>0 AND cardinality(group_names)>0)::int AS success,count(*) FILTER(WHERE cardinality(models)=0 OR cardinality(group_names)=0)::int AS fails FROM channels')).rows[0];
    return { success: Number(row.success), fails: Number(row.fails) };
    });
  }
}
