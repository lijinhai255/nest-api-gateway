import { Injectable, BadRequestException, ForbiddenException } from '@nestjs/common';
import { DatabaseService } from '../../infrastructure/database/database.service.js';
import { integer, type Input } from '../../common/input.js';
import { SecretsService } from '../../common/secrets.service.js';
import { readGoOptions } from '../../infrastructure/settings/go-options.js';
import { resolveGroupPolicy, type GroupPolicy } from '../../infrastructure/settings/group-policy.js';
import { PricingService } from '../pricing/pricing.service.js';
import { PRICING_KEYS } from '../pricing/pricing.types.js';
import { matches } from '../catalog/catalog.helpers.js';

/** 渠道派生的模型目录及网关计费规则；默认单价是演示费率，不是厂商报价。 */
@Injectable()
export class ModelsService {
  /**
   * 注入模型与价格查询所用数据库。
   * @param database 实际 PostgreSQL 存储。
   * @param secrets 解密Go可用组与定价设置。
   * @param pricing 与Relay结算共用的价格版本与配置解析。
   */
  constructor(private readonly database: DatabaseService, private readonly secrets: SecretsService, private readonly pricing: PricingService) {}

  /**
   * 查询当前启用渠道的唯一模型名称。
   * @param group 已由调用方授权的具体分组，内部调用省略时使用default。
   * @returns 按名称排序的模型名；没有已启用渠道时返回空数组。
   */
  async list(group = 'default'): Promise<string[]> {
    if (typeof group !== 'string' || !group || group.length > 256) throw new BadRequestException('Invalid group');
    // records 从启用渠道的 models 数组提取去重项，不把禁用渠道暴露给用户。
    const records = await this.database.query('SELECT DISTINCT unnest(models) AS name FROM channels WHERE status=1 AND $1=ANY(group_names) ORDER BY name', [group]);
    return records.rows.map((row) => String(row.name));
  }

  /**
   * 读取与Go相同的用户可用组和实际倍率，role不提供绕过。
   * @param userGroup 数据库当前用户组，匿名目录传空字符串。
   * @returns 当前配置快照，不包含设置秘密。
   */
  async groupPolicy(userGroup: string): Promise<GroupPolicy> { return resolveGroupPolicy(await readGoOptions(this.database, this.secrets), userGroup); }

  /**
   * 返回前端选择器需要的组描述和倍率。
   * @param userGroup 当前所属组；匿名公开列表为空。
   * @returns 具体组及显式启用的auto组。
   */
  async groups(userGroup: string) { return (await this.groupPolicy(userGroup)).groups; }

  /**
   * 出站前验证使用组，不能靠root身份或请求正文绕过Go策略。
   * @param userGroup 数据库用户组。
   * @param group 已选定的具体出站组。
   * @returns 验证通过后完成。
   * @throws ForbiddenException 组不可用或已经被移除时拒绝。
   */
  async assertGroup(userGroup: string, group: string): Promise<void> {
    if (group === 'auto' || !Object.hasOwn((await this.groupPolicy(userGroup)).descriptions, group)) throw new ForbiddenException('Group is not available to this user');
  }

  /**
   * 按Go模型目录语义读取所有可用组、具体组或auto组；未授权查询返回空集合。
   * @param userGroup 当前用户所属组。
   * @param group HTTP选择；省略查询全部可用组，auto使用过滤后的候选。
   * @returns 去重排序后的实际启用模型名称。
   */
  async listForUser(userGroup: string, group?: string): Promise<string[]> {
    // policy/groups 只根据服务端配置授权，不直接将外部任意组送入查询。
    const policy = await this.groupPolicy(userGroup);
    const groups = !group ? Object.keys(policy.descriptions).filter((name) => name !== 'auto') : group === 'auto' ? Object.hasOwn(policy.groups, 'auto') ? policy.autoGroups : [] : Object.hasOwn(policy.descriptions, group) ? [group] : [];
    if (!groups.length) return [];
    const records = await this.database.query('SELECT DISTINCT unnest(models) AS name FROM channels WHERE status=1 AND group_names && $1::text[] ORDER BY name', [groups]);
    return records.rows.map((row) => String(row.name));
  }

  /**
   * 从真实渠道、元数据与同一计价引擎构造Go价格页，不再显示过期演示倍率。
   * @param userGroup 已登录用户所属组，用于过滤可见组与专属倍率。
   * @returns 原版顶层价格协议；usable_group为描述字符串而非/self/groups对象。
   */
  async publicPricing(userGroup: string) {
    // policy/names 先决定可见性；管理员身份不直接暴露其它用户组。
    const policy = await this.groupPolicy(userGroup);
    const names = await this.listForUser(userGroup);
    // config/descriptions分别保存同一价格版本的编辑器结果及按模型名索引。
    const config = await this.pricing.config(names);
    const descriptions = new Map(config.entries.map((entry) => [entry.model_name, entry]));
    // channels/metadata/vendors分别提供启用能力、模型说明匹配与厂商公开展示字段。
    const channels = (await this.database.query('SELECT type,models,group_names FROM channels WHERE status=1')).rows;
    const metadata = (await this.database.query('SELECT * FROM models WHERE deleted_at IS NULL ORDER BY id')).rows;
    const vendors = (await this.database.query('SELECT id,name,description,icon FROM vendors WHERE deleted_at IS NULL ORDER BY id')).rows.map((row) => ({ ...row, id: Number(row.id) }));
    // options只在内存解密；legacyEnabled/legacyPrices仅维护未导入Go的旧预览价格，data收集最终公开行。
    const options = await readGoOptions(this.database, this.secrets);
    const legacyEnabled = !PRICING_KEYS.some((key) => Object.hasOwn(options, key)) && !(await this.database.query('SELECT 1 FROM go_imports LIMIT 1')).rowCount;
    const legacyPrices = (await this.database.query('SELECT * FROM model_prices')).rows;
    const data: Input[] = [];
    // name/description/effective关联当前模型与实际价格；meta为首个精确/规则匹配的可见说明。
    for (const name of names) {
      // exact→prefix→suffix→contains与Go一致；隐藏元数据不影响路由，但不进入价格广场。
      const meta = [0, 1, 3, 2].flatMap((rule) => metadata.filter((row) => row.name_rule === rule && matches(row, name)))[0];
      if (meta && meta.status !== 1) continue;
      const description = descriptions.get(name)!;
      const effective = description.effective;
      // fixed/expression选择Go价格类型；legacy为旧预览整数价，两种来源互斥。
      const fixed = !legacyEnabled && Object.hasOwn(effective, 'ModelPrice');
      const expression = !legacyEnabled && effective['billing_setting.billing_mode'] === 'tiered_expr';
      const legacy = legacyEnabled ? legacyPrices.find((row) => row.model_name === name) ?? { input_rate: 1, output_rate: 1 } : undefined;
      // serving/groups/endpoints限定真实配置与当前可见范围；row只组装公开价格字段。
      const serving = channels.filter((row) => (row.models as string[]).includes(name));
      const groups = [...new Set(serving.flatMap((row) => row.group_names as string[]))].filter((group) => Object.hasOwn(policy.descriptions, group)).sort();
      const endpoints = [...new Set(serving.flatMap((row) => Number(row.type) === 24 ? ['openai', 'gemini'] : ['openai']))].sort();
      const row: Input = { model_name: name, description: meta?.description ?? '', icon: meta?.icon ?? '', tags: meta?.tags ?? '', capabilities: meta?.capabilities ?? [], vendor_id: Number(meta?.vendor_id ?? 0), owner_by: '', quota_type: fixed ? 1 : 0, model_ratio: fixed ? 0 : legacy ? Number(legacy.input_rate) : Number(effective.ModelRatio ?? 37.5), completion_ratio: fixed ? 0 : legacy ? Number(legacy.output_rate) / Math.max(Number(legacy.input_rate), 1) : Number(effective.CompletionRatio ?? 1), model_price: fixed ? Number(effective.ModelPrice) : 0, enable_groups: groups, supported_endpoint_types: endpoints, pricing_version: description.version };
      for (const [key, field] of [['CacheRatio', 'cache_ratio'], ['CreateCacheRatio', 'create_cache_ratio'], ['ImageRatio', 'image_ratio'], ['AudioRatio', 'audio_ratio'], ['AudioCompletionRatio', 'audio_completion_ratio']] as const) if (!legacy && effective[key] !== undefined) row[field] = Number(effective[key]);
      if (expression) { row.billing_mode = 'tiered_expr'; row.billing_expr = effective['billing_setting.billing_expr']; }
      data.push(row);
    }
    return { success: true, data, vendors, group_ratio: Object.fromEntries(policy.selectable.map((group) => [group, policy.ratios[group]])), usable_group: policy.descriptions, supported_endpoint: { openai: { path: '/v1/chat/completions', method: 'POST' }, gemini: { path: '/v1beta/models/{model}:generateContent', method: 'POST' } }, auto_groups: policy.autoGroups, pricing_version: 'a42d372ccf0b5dd13ecf71203521f9d2' };
  }

  /**
   * 读取一次请求使用的整数价格快照。
   * @param model 对外模型名。
   * @returns 每 token 的额度单位；未配置时输入、输出均为 1 单位的测试费率。
   */
  async price(model: string): Promise<{ inputRate: number; outputRate: number; configured: boolean }> {
    // row 为空表示管理员尚未配置价格，此时文档与目录明确标注测试费率。
    const row = (await this.database.query('SELECT input_rate,output_rate FROM model_prices WHERE model_name=$1', [model])).rows[0];
    return { inputRate: Number(row?.input_rate ?? 1), outputRate: Number(row?.output_rate ?? 1), configured: !!row };
  }

  /**
   * 设置后续请求的网关收费规则；已预留请求继续使用原快照。
   * @param model 渠道中存在的对外模型名。
   * @param inputRate 输入 token 单价，整数额度单位，1..1000000。
   * @param outputRate 输出 token 单价，同样为整数额度单位。
   * @returns 已提交的计费规则。
   */
  async setPrice(model: string, inputRate: unknown, outputRate: unknown) {
    // 旧扩展只为尚未采用Go配置的预览库保留，避免更新一张真实计费不会读取的表后假报成功。
    const options = await readGoOptions(this.database, this.secrets);
    if (PRICING_KEYS.some((key) => Object.hasOwn(options, key)) || (await this.database.query('SELECT 1 FROM go_imports LIMIT 1')).rowCount) throw new BadRequestException('Use /api/option/model_pricing to change Go-compatible pricing');
    if (!(await this.list()).includes(model)) throw new BadRequestException('Unknown enabled model');
    // input/output 限制为整数以避免浮点金额误差，边界同时受数据库约束。
    const input = integer(inputRate, 0, 1, 1000000);
    const output = integer(outputRate, 0, 1, 1000000);
    await this.database.query('INSERT INTO model_prices(model_name,input_rate,output_rate) VALUES($1,$2,$3) ON CONFLICT(model_name) DO UPDATE SET input_rate=excluded.input_rate,output_rate=excluded.output_rate', [model, input, output]);
    return { model_name: model, input_rate: input, output_rate: output };
  }
}
