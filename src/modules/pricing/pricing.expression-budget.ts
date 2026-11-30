import { BadRequestException } from '@nestjs/common';
import { compileBillingExpression } from './expression/parser.js';
import { readRequestPath, timeInBillingZone } from './expression/runtime.js';
import { TIME_FUNCTIONS, type ExpressionNode, type TimeFunction } from './expression/types.js';
import { decimal, multiply, quota } from './pricing.decimal.js';
import type { PriceSnapshot, QuoteInput } from './pricing.types.js';
import type { TaskUsageBounds } from './task-pricing.types.js';

/** 数值区间覆盖输入范围内所有结果；undefined表示未知布尔条件。 */
type Range={lo:number;hi:number};
/** 区间求值只允许标量，禁止对象/数组作为价格操作数。 */
type Value=Range|string|boolean|null|undefined;
/** @param value 求值标量。 @returns 是否为闭合数值区间。 */
function isRange(value:Value):value is Range{return!!value&&typeof value==='object';}
/** @param value 求值标量。 @returns 数值区间，否则拒绝出站。 */
function numeric(value:Value):Range{if(!isRange(value))throw new BadRequestException('Billing expression has no numeric budget');return value;}
/** @param lo 区间下界。 @param hi 区间上界。 @returns 经过有限数验证的区间。 */
function range(lo:number,hi=lo):Range{if(!Number.isFinite(lo)||!Number.isFinite(hi))throw new BadRequestException('Billing expression budget is unbounded');return{lo,hi};}
/** @param value 求值标量。 @returns 已知单值；undefined表示数值区间/未知条件。 */
function scalar(value:Value):string|number|boolean|null|undefined{return isRange(value)?value.lo===value.hi?value.lo:undefined:value;}
/** @param node 待输出的安全AST。 @returns 只包含受支持语法的表达式，不执行JavaScript。 */
function render(node:ExpressionNode):string {
  if(node.kind==='literal')return JSON.stringify(node.value);
  if(node.kind==='variable')return node.name;
  if(node.kind==='unary')return`(${node.operator}${render(node.operand)})`;
  if(node.kind==='binary')return`(${render(node.left)} ${node.operator} ${render(node.right)})`;
  if(node.kind==='conditional')return`(${render(node.condition)} ? ${render(node.yes)} : ${render(node.no)})`;
  return`${node.name}(${node.args.map(render).join(',')})`;
}
/**
 * 用区间而非端点估计表达式最大费用，保证非单调分支也被预算覆盖。
 * @param snapshot 已编译前的价格快照。
 * @param input Relay出站上界和需要冻结的请求/时间。
 * @returns 上界额度和仅含必要标量定价事实的快照，不保存完整请求。
 * @throws 无法安全界定的除法、未知usage、敏感头引用或非标量上下文返回400。
 */
export function expressionBudget(snapshot:PriceSnapshot,input:QuoteInput,task?:{bounds:TaskUsageBounds}):{amount:number;snapshot:PriceSnapshot} {
  const compiled=compileBillingExpression(snapshot.expression??'');if(compiled.status!=='ready')throw new BadRequestException('Invalid billing expression');
  // requestStrings跟踪请求派生字符串节点；只有折叠为布尔/数值后才能进入持久化快照。
  const requestStrings = new WeakSet<ExpressionNode>();
  /** @param node 当前AST。 @returns 是否依赖用量或必须保留的tier/fixed标注，不检查字符串字面量中的单词。 */
  const dependsOnUsage=(node:ExpressionNode):boolean=>node.kind==='variable'||node.kind==='call'&&(['u','tier','fixed'].includes(node.name)||node.args.some(dependsOnUsage))||node.kind==='unary'&&dependsOnUsage(node.operand)||node.kind==='binary'&&(dependsOnUsage(node.left)||dependsOnUsage(node.right))||node.kind==='conditional'&&(dependsOnUsage(node.condition)||dependsOnUsage(node.yes)||dependsOnUsage(node.no));
  /** @param node 绑定后AST。 @returns 是否仍直接保留请求原字符串，发现即拒绝预留。 */
  const containsRequestString=(node:ExpressionNode):boolean=>requestStrings.has(node)||node.kind==='call'&&node.args.some(containsRequestString)||node.kind==='unary'&&containsRequestString(node.operand)||node.kind==='binary'&&(containsRequestString(node.left)||containsRequestString(node.right))||node.kind==='conditional'&&(containsRequestString(node.condition)||containsRequestString(node.yes)||containsRequestString(node.no));
  // now 在预留时冻结，结算跨越峰时边界也保持原价格。
  const now=input.now??new Date();
  /** @param node 原AST。 @returns 请求/时间函数绑定为必要标量后的AST。 */
  const bind=(node:ExpressionNode):ExpressionNode=>{
    if(node.kind==='literal'||node.kind==='variable')return node;
    let bound:ExpressionNode;
    if(node.kind==='call'){
      if(node.name==='u'){
        if(!task)throw new BadRequestException('Usage-dependent task pricing requires a task budget contract');
        const key=node.args[0];if(key.kind!=='literal'||typeof key.value!=='string'||!Object.hasOwn(task.bounds,key.value))throw new BadRequestException('Task usage pricing requires a declared bound');
        return node;
      }
      if(node.name==='tier'&&node.args[0]?.kind!=='literal')throw new BadRequestException('Billing tier labels must be static');
      const args=node.args.map(bind);bound={...node,args};
      if(['param','header',...TIME_FUNCTIONS].includes(node.name)){
        const argument=args[0];if(argument?.kind!=='literal'||typeof argument.value!=='string')throw new BadRequestException('Billing context path must be static');
        const path=argument.value;let value:unknown;
        if(node.name==='param'||node.name==='header'){
          if(!input.request)throw new BadRequestException('Billing request context is required');
          if(/(?:authorization|cookie|password|secret|api[-_]?key|access[-_]?token)/iu.test(path))throw new BadRequestException('Sensitive credentials cannot be billing context');
          if(node.name==='param')value=readRequestPath(input.request.body,path);
          else value=Object.entries(input.request.headers??{}).find(([name])=>name.trim().toLowerCase()===path.trim().toLowerCase())?.[1]?.trim()??'';
        }else value=timeInBillingZone(now,path)[node.name as TimeFunction];
        if(value!==null&&!['number','boolean','string'].includes(typeof value)||typeof value==='number'&&!Number.isFinite(value))throw new BadRequestException('Billing context must be a finite scalar');
        // literal记录来源节点，后续折叠会替换节点；残留请求字符串不会被渲染进持久化表达式。
        const literal:ExpressionNode={kind:'literal',value:value as number|string|boolean|null,start:node.start,end:node.end};
        if(typeof value==='string'&&(node.name==='param'||node.name==='header'))requestStrings.add(literal);
        return literal;
      }
    }else if(node.kind==='unary')bound={...node,operand:bind(node.operand)};
    else if(node.kind==='binary')bound={...node,left:bind(node.left),right:bind(node.right)};
    else bound={...node,condition:bind(node.condition),yes:bind(node.yes),no:bind(node.no)};
    // 不含token的条件折叠为bool/number，避免把请求字符串存进账本。
    if(!dependsOnUsage(bound)){
      try{const evaluated=scalar(evaluate(bound));if(evaluated!==undefined)return{kind:'literal',value:evaluated,start:node.start,end:node.end};}catch{/* 由预算求值给出统一错误，不能把异常当零价。 */}
    }
    return bound;
  };
  /** @param node 安全AST。 @returns 该节点在全部token范围内的保守标量/区间。 */
  const evaluate=(node:ExpressionNode):Value=>{
    if(node.kind==='literal')return typeof node.value==='number'?range(node.value):node.value;
    if(node.kind==='variable'){
      if(node.name==='image_count')return range(1);
      // p也可能包含未单独定价的缓存TTL权重；Claude合并读/写/1h后最多3.6倍输入上界。
      return range(0,['c','ao','img_o'].includes(node.name)?input.maxOutputTokens:node.name==='p'?input.promptTokens*4:['cc','len'].includes(node.name)?input.promptTokens*3:input.promptTokens);
    }
    if(node.kind==='conditional'){
      const condition=scalar(evaluate(node.condition));
      if(typeof condition==='boolean')return evaluate(condition?node.yes:node.no);
      const a=numeric(evaluate(node.yes)),b=numeric(evaluate(node.no));return range(Math.min(a.lo,b.lo),Math.max(a.hi,b.hi));
    }
    if(node.kind==='unary'){
      const operand=evaluate(node.operand);if(node.operator==='!'){const value=scalar(operand);return typeof value==='boolean'?!value:undefined;}
      const value=numeric(operand);return node.operator==='-'?range(-value.hi,-value.lo):value;
    }
    if(node.kind==='call'){
      if(node.name==='u'&&task){
        const key=node.args[0];if(key.kind!=='literal'||typeof key.value!=='string')throw new BadRequestException('Task usage field must be static');
        const bound=task.bounds[key.value];if(!bound)throw new BadRequestException('Task usage bound is missing');
        return'min'in bound?range(bound.min,bound.max):bound.values.length===1?bound.values[0]:undefined;
      }
      if(node.name==='tier')return evaluate(node.args[1]);
      if(node.name==='fixed'){const value=numeric(evaluate(node.args[0]));return range(value.lo*1000000,value.hi*1000000);}
      if(node.name==='has'){const a=scalar(evaluate(node.args[0])),b=scalar(evaluate(node.args[1]));return a===undefined||b===undefined?undefined:String(a).includes(String(b));}
      const a=numeric(evaluate(node.args[0]));
      if(node.name==='abs')return range(a.lo<=0&&a.hi>=0?0:Math.min(Math.abs(a.lo),Math.abs(a.hi)),Math.max(Math.abs(a.lo),Math.abs(a.hi)));
      if(node.name==='ceil'||node.name==='floor'){const fn=node.name==='ceil'?Math.ceil:Math.floor;return range(fn(a.lo),fn(a.hi));}
      if(node.name==='min'||node.name==='max'){const b=numeric(evaluate(node.args[1])),fn=node.name==='min'?Math.min:Math.max;return range(fn(a.lo,b.lo),fn(a.hi,b.hi));}
      throw new BadRequestException('Billing expression context was not bound');
    }
    const a=evaluate(node.left),av=scalar(a);
    if(node.operator==='&&'&&av===false)return false;if(node.operator==='||'&&av===true)return true;
    const b=evaluate(node.right),bv=scalar(b);
    if(node.operator==='&&'||node.operator==='||')return typeof av==='boolean'&&typeof bv==='boolean'?(node.operator==='&&'?av&&bv:av||bv):undefined;
    if(['==','!=','<','<=','>','>='].includes(node.operator)){
      if(av!==undefined&&bv!==undefined){
        if(node.operator==='==')return av===bv;if(node.operator==='!=')return av!==bv;
        if(typeof av==='number'&&typeof bv==='number'||typeof av==='string'&&typeof bv==='string'){
          if(node.operator==='<')return av<bv;if(node.operator==='<=')return av<=bv;if(node.operator==='>')return av>bv;return av>=bv;
        }
      }
      return undefined;
    }
    const left=numeric(a),right=numeric(b);
    if(node.operator==='+')return range(left.lo+right.lo,left.hi+right.hi);
    if(node.operator==='-')return range(left.lo-right.hi,left.hi-right.lo);
    if(node.operator==='*'){const products=[left.lo*right.lo,left.lo*right.hi,left.hi*right.lo,left.hi*right.hi];return range(Math.min(...products),Math.max(...products));}
    if(node.operator==='/'){
      if(right.lo<=0&&right.hi>=0)throw new BadRequestException('Billing expression division has no finite budget');
      const quotients=[left.lo/right.lo,left.lo/right.hi,left.hi/right.lo,left.hi/right.hi];return range(Math.min(...quotients),Math.max(...quotients));
    }
    if(node.operator==='%'){if(right.lo<=0)throw new BadRequestException('Billing modulo budget is unbounded');return range(-Math.max(Math.abs(right.lo),Math.abs(right.hi)),Math.max(Math.abs(right.lo),Math.abs(right.hi)));}
    throw new BadRequestException('Unsupported billing budget operation');
  };
  const ast=bind(compiled.ast);
  if(containsRequestString(ast))throw new BadRequestException('Billing request strings must be reducible to non-sensitive pricing facts');
  const cost=numeric(evaluate(ast));
  if(cost.hi<0)throw new BadRequestException('Billing expression budget is negative');
  // 浮点表达式的上界增加机器精度余量；最终仍使用精确十进制向上取整。
  const high=Math.max(0,cost.hi),upper=high===0?0:high+Math.max(Number.EPSILON*high*64,Number.MIN_VALUE);
  const amount=quota(multiply(multiply(decimal(upper),decimal(task?500000:.5)),decimal(snapshot.groupRatio)),true);
  return{amount,snapshot:Object.freeze({...snapshot,expression:render(ast),expressionBound:true})};
}
