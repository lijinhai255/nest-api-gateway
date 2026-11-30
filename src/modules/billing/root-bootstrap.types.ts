/** 沿用原setup/import互斥域；所有setup事务在此之前先取GO_OPTIONS_LOCK。 */
export const ROOT_SETUP_LOCK=739201002;
/** 固定Go首次Root额度，单位1/500000 USD，不读取注册奖励或客户端字段。 */
export const ROOT_BOOTSTRAP_QUOTA=100000000;
/** RootBootstrapInput仅由首次初始化宿主传真实新Root，不接受外部金额。 */
export interface RootBootstrapInput { /** 同一事务刚插入的Root主键。 */ userId:number }
/** RootBootstrapReceipt是可幂等读取的原始资金事实；不包含操作者或密钥。 */
export interface RootBootstrapReceipt { /** 原Root安全整数主键。 */ userId:number; /** 固定首次授额。 */ amount:number; /** 原始零余额。 */ balanceBefore:number; /** 首次入账余额，不表示当前可用余额。 */ balanceAfter:number }
