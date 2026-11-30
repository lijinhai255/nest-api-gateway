import { Injectable, BadRequestException } from '@nestjs/common';
import { DatabaseService } from '../../infrastructure/database/database.service.js';
import { integer } from '../../common/input.js';

/** 渠道派生的模型目录及网关计费规则；默认单价是演示费率，不是厂商报价。 */
@Injectable()
export class ModelsService {
  /**
   * 注入模型与价格查询所用数据库。
   * @param database 实际 PostgreSQL 存储。
   */
  constructor(private readonly database: DatabaseService) {}

  /**
   * 查询当前启用渠道的唯一模型名称。
   * @param group 当前只支持 default 分组。
   * @returns 按名称排序的模型名；没有已启用渠道时返回空数组。
   */
  async list(group = 'default'): Promise<string[]> {
    if (group !== 'default') throw new BadRequestException('Only default group is supported');
    // records 从启用渠道的 models 数组提取去重项，不把禁用渠道暴露给用户。
    const records = await this.database.query('SELECT DISTINCT unnest(models) AS name FROM channels WHERE status=1 AND $1=ANY(group_names) ORDER BY name', [group]);
    return records.rows.map((row) => String(row.name));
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
    if (!(await this.list()).includes(model)) throw new BadRequestException('Unknown enabled model');
    // input/output 限制为整数以避免浮点金额误差，边界同时受数据库约束。
    const input = integer(inputRate, 0, 1, 1000000);
    const output = integer(outputRate, 0, 1, 1000000);
    await this.database.query('INSERT INTO model_prices(model_name,input_rate,output_rate) VALUES($1,$2,$3) ON CONFLICT(model_name) DO UPDATE SET input_rate=excluded.input_rate,output_rate=excluded.output_rate', [model, input, output]);
    return { model_name: model, input_rate: input, output_rate: output };
  }
}
