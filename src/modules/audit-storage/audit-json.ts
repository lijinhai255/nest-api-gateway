/** JSON语法树保留每一项及其顺序，已知struct的重复键不能被JSON.parse先吞掉。 */
type JsonNode=
  | {kind:'null'}
  | {kind:'string';value:string}
  | {kind:'boolean';value:boolean}
  | {kind:'number';lexeme:string}
  | {kind:'array';items:JsonNode[]}
  | {kind:'object';fields:{key:string;value:JsonNode}[]};
/** Node24仅对数字使用rawJSON；对象仍按JSON数据契约序列化，不承诺字节/空白/键序相同。 */
const nativeJSON=JSON as unknown as {rawJSON(text:string):unknown};
/** Go当前64位服务的struct int边界；不先把原始数字转换成浮点。 */
const MIN_INT64=-(1n<<63n),MAX_INT64=(1n<<63n)-1n,MAX_SAFE=BigInt(Number.MAX_SAFE_INTEGER);
/** @returns 不包含原文或字段值的固定内部解码错误。 */
function invalid():never{throw new Error('Invalid stored audit metadata');}

/** 有顺序、重复键和数字词法的JSON读取器；未知struct字段也必须满足JSON语法。 */
class AuditJSONParser{
  /** 当前原始文本偏移，只由本解析器推进。 */
  private index=0;
  /** @param source 已从数据库text读取的原JSON；不读取环境或进行I/O。 */
  constructor(private readonly source:string){}
  /** @returns 完整单JSON语法树；尾随值/非法空白/坏转义均拒绝。 */
  parse():JsonNode{const value=this.value();this.space();if(this.index!==this.source.length)invalid();return value;}
  /** 只消费JSON允许的ASCII空白，不能用JS更宽的Unicode空白规则。 */
  private space():void{while(/[\x20\x09\x0a\x0d]/u.test(this.source[this.index]??'!'))this.index++;}
  /** @returns 当前JSON string的解码值；保持孤立surrogate，是否替换由Go目标类型决定。 */
  private text():string{
    // start固定本字符串起点；JSON.parse只用于此单一string，不丢失任何object字段。
    const start=this.index;
    if(this.source[this.index++]!=='"')invalid();
    while(this.index<this.source.length){
      const character=this.source[this.index++]!;
      if(character==='\\'){this.index++;continue;}
      if(character==='"')return JSON.parse(this.source.slice(start,this.index)) as string;
    }
    return invalid();
  }
  /** @returns 下一完整JSON值；对象fields保留重复项，number只保留原词法。 */
  private value():JsonNode{
    this.space();
    const character=this.source[this.index];
    if(character==='"')return{kind:'string',value:this.text()};
    if(character==='{'){
      this.index++;this.space();const fields:{key:string;value:JsonNode}[]=[];
      if(this.source[this.index]==='}'){this.index++;return{kind:'object',fields};}
      while(true){this.space();const key=this.text();this.space();if(this.source[this.index++]!==':')invalid();fields.push({key,value:this.value()});this.space();const separator=this.source[this.index++];if(separator==='}')break;if(separator!==',')invalid();}
      return{kind:'object',fields};
    }
    if(character==='['){
      this.index++;this.space();const items:JsonNode[]=[];
      if(this.source[this.index]===']'){this.index++;return{kind:'array',items};}
      while(true){items.push(this.value());this.space();const separator=this.source[this.index++];if(separator===']')break;if(separator!==',')invalid();}
      return{kind:'array',items};
    }
    for(const [literal,value]of [['true',true],['false',false],['null',null]]as const){if(this.source.startsWith(literal,this.index)){this.index+=literal.length;return value===null?{kind:'null'}:{kind:'boolean',value};}}
    // match只允许JSON数值语法；边界由父级分隔符或parse的EOF检查验证。
    const match=/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/u.exec(this.source.slice(this.index));
    if(!match)return invalid();this.index+=match[0].length;return{kind:'number',lexeme:match[0]};
  }
}

/** @param text JSON string解码后的UTF16。 @returns Go解码到string或map key时的wellformed Unicode；有效代理对保留。 */
export function goAuditText(text:string):string{
  // for-of把有效代理对作为一个字符，只替换仍落在surrogate区间的孤立单元。
  return Array.from(text,character=>{const point=character.codePointAt(0)!;return point>=0xd800&&point<=0xdfff?'\ufffd':character;}).join('');
}
/** @param key Go已知struct的JSON tag名。 @returns 该ASCII tag目录的Go SimpleFold匹配键；不用于任意map键。 */
function foldedField(key:string):string{
  // 本域tag全为ASCII；能SimpleFold进ASCII的非ASCII字符只有长s与Kelvin K，不使用会扩展ß的upperCase。
  return goAuditText(key).replace(/\u017f/gu,'s').replace(/\u212a/gu,'k').toLowerCase();
}
/** @param node struct输入值。 @returns 原顺序字段；null由各pointer/primitive宿主先处理。 */
function fields(node:JsonNode):{key:string;value:JsonNode}[]{if(node.kind!=='object')invalid();return node.fields;}
/** @param node Go string字段的新值。 @param previous 已解码值，null对struct原始字段不覆盖。 @returns Go解码后的文本。 */
function textValue(node:JsonNode,previous=''):string{if(node.kind==='null')return previous;if(node.kind!=='string')invalid();return goAuditText(node.value);}
/** @param node Go bool字段的新值。 @param previous 原始字段值，null保留。 @returns bool，不做JS真值强转。 */
function boolValue(node:JsonNode,previous=false):boolean{if(node.kind==='null')return previous;if(node.kind!=='boolean')invalid();return node.value;}
/** @param node Go struct int的新值。 @param previous 原始字段值，null保留。 @returns 原始有符号64位整数；小数/指数/字符串不接受。 */
function intValue(node:JsonNode,previous=0n):bigint{
  if(node.kind==='null')return previous;if(node.kind!=='number'||! /^-?(?:0|[1-9]\d*)$/u.test(node.lexeme))invalid();
  const number=BigInt(node.lexeme);if(number<MIN_INT64||number>MAX_INT64)invalid();return number;
}
/** @param number 已验证int64。 @returns 小整数或Node24精确数字，不把大整数改成JSON string。 */
function encodedInteger(number:bigint):unknown{return number>=-MAX_SAFE&&number<=MAX_SAFE?Number(number):nativeJSON.rawJSON(number.toString());}
/** @param node AuditFields内RawMessage值；不做struct folding或任何递归wellFormed。 @returns 原JSON数据/数字词法，不解析业务含义。 */
function rawValue(node:JsonNode):unknown{
  switch(node.kind){
    case'null':return null;
    case'boolean':case'string':return node.value;
    case'number':return nativeJSON.rawJSON(node.lexeme);
    case'array':return node.items.map(rawValue);
    case'object':{
      const value:Record<string,unknown>=Object.create(null) as Record<string,unknown>;
      for(const field of node.fields)value[field.key]=rawValue(field.value);return value;
    }
  }
}
/** @param node Go AuditFields新值；其自定义UnmarshalJSON每次替换整个map。 @returns null/空map为undefined；map外层key按Go string解码，内部RawMessage不改写。 */
function rawMap(node:JsonNode):Record<string,unknown>|undefined{
  if(node.kind==='null')return undefined;
  const output:Record<string,unknown>=Object.create(null) as Record<string,unknown>;
  for(const field of fields(node))output[goAuditText(field.key)]=rawValue(field.value);
  return Object.keys(output).length?output:undefined;
}
/** @param node Go map[string]string新值。 @param previous 先前map，重复object会合并而null会清空。 @returns 真实map；每个null值解码为新string零值。 */
function stringMap(node:JsonNode,previous?:Record<string,string>):Record<string,string>|undefined{
  if(node.kind==='null')return undefined;
  const output=previous??Object.create(null) as Record<string,string>;
  for(const field of fields(node))output[goAuditText(field.key)]=textValue(field.value);
  return Object.keys(output).length?output:undefined;
}
/** Go指针struct的解码状态；零值与未出现pointer必须分开。 */
interface Operation{/** action无omitempty。 */action:string;/** 自定义RawMessage map。 */params?:Record<string,unknown>}
interface Admin{/** 可省略的Go int。 */id:bigint;/** 可省略的用户名。 */username:string;/** 事件角色。 */role:bigint;/** 原认证方法。 */method:string}
interface RequestInfo{/** HTTP方法。 */method:string;/** 模板路由。 */route:string;/** 已去敏路径。 */path:string;/** Go int状态。 */status:bigint;/** 原结果布尔。 */success:boolean;/** 字符串路由参数map。 */params?:Record<string,string>}
/** @param node op pointer新值。 @param previous 同一指针的已有字段。 @returns null清pointer，object逐字段合并；每次遇到坏类型立即失败，后续值不能掩盖。 */
function operation(node:JsonNode,previous?:Operation):Operation|undefined{
  if(node.kind==='null')return undefined;const output=previous??{action:''};
  for(const field of fields(node)){switch(foldedField(field.key)){case'action':output.action=textValue(field.value,output.action);break;case'params':output.params=rawMap(field.value);break;}}
  return output;
}
/** @param node admin_info pointer新值。 @param previous 已有字段。 @returns 解码状态；投影前仍校验所有已知字段。 */
function administrator(node:JsonNode,previous?:Admin):Admin|undefined{
  if(node.kind==='null')return undefined;const output=previous??{id:0n,username:'',role:0n,method:''};
  for(const field of fields(node)){switch(foldedField(field.key)){case'admin_id':output.id=intValue(field.value,output.id);break;case'admin_username':output.username=textValue(field.value,output.username);break;case'admin_role':output.role=intValue(field.value,output.role);break;case'auth_method':output.method=textValue(field.value,output.method);break;}}
  return output;
}
/** @param node audit_info pointer新值。 @param previous 已有字段。 @returns 保留Go非omitempty零值以及普通map的合并语义。 */
function requestInfo(node:JsonNode,previous?:RequestInfo):RequestInfo|undefined{
  if(node.kind==='null')return undefined;const output=previous??{method:'',route:'',path:'',status:0n,success:false};
  for(const field of fields(node)){switch(foldedField(field.key)){case'method':output.method=textValue(field.value,output.method);break;case'route':output.route=textValue(field.value,output.route);break;case'path':output.path=textValue(field.value,output.path);break;case'status':output.status=intValue(field.value,output.status);break;case'success':output.success=boolValue(field.value,output.success);break;case'params':output.params=stringMap(field.value,output.params);break;}}
  return output;
}

/**
 * 按真实Go AuditOther.Scan→common.Marshal解码完整已知struct，未做可见性剥离。
 * @param source SQL text/null；Go Scan对空driver字符串与null均给零struct，纯空白仍非法。
 * @returns 已知字段的公开JSON值；未知struct字段丢弃，RawMessage数字和字符串不泛化。
 * @throws 任一语法/已知字段类型/整数溢出错误；即使后续重复字段覆盖或self最后剥离也不会放过错误。
 */
export function decodeGoAuditOther(source:string|null):Record<string,unknown>{
  if(typeof nativeJSON.rawJSON!=='function')invalid();if(source===null||source==='')return{};
  const node=new AuditJSONParser(source).parse();if(node.kind==='null')return{};
  // op/admin/audit是可空pointer；root/login/agent分别具有map和primitive自己的null规则。
  let op:Operation|undefined,admin:Admin|undefined,audit:RequestInfo|undefined,root:Record<string,unknown>|undefined,login='',agent='';
  for(const field of fields(node)){switch(foldedField(field.key)){case'op':op=operation(field.value,op);break;case'admin_info':admin=administrator(field.value,admin);break;case'audit_info':audit=requestInfo(field.value,audit);break;case'root_info':root=rawMap(field.value);break;case'login_method':login=textValue(field.value,login);break;case'user_agent':agent=textValue(field.value,agent);break;}}
  const output:Record<string,unknown>={};
  if(op)output.op={action:op.action,...(op.params?{params:op.params}:{})};
  if(admin)output.admin_info={...(admin.id!==0n?{admin_id:encodedInteger(admin.id)}:{}),...(admin.username?{admin_username:admin.username}:{}),...(admin.role!==0n?{admin_role:encodedInteger(admin.role)}:{}),...(admin.method?{auth_method:admin.method}:{})};
  if(audit)output.audit_info={method:audit.method,route:audit.route,path:audit.path,status:encodedInteger(audit.status),success:audit.success,...(audit.params?{params:audit.params}:{})};
  if(root)output.root_info=root;if(login)output.login_method=login;if(agent)output.user_agent=agent;return output;
}
