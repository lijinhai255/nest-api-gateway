# U3 用户状态与角色迁移

基线 `0dc56eaf9c83b1d9396838103f7bb421b992a020`，具体合同以 `work/user-manage-u3/task-brief.md` 为准。

1. 固定 Go f756 model 生产文件，禁网执行零 User 的 common.Marshal 黄金；核对 ManageUser、UpdateWithTx 与 known-resource clear。
2. 新增纯协议及真实 HTTP/随机 PG 测试，在未改产品代码的基线上记录预期失败。
3. 保持 quota 分支逐字不改；四动作先前置角色/目标保护，再消费单次 proof。业务事务先 exclusive policy 锁，再稳定排序 user 锁、当前凭证复核；重验层级及软删后写目标状态/角色、版本、known overrides 与浏览器会话。
4. RETURNING 与所有副作用后的完整行、规则、会话终态核验；失败回滚业务但 proof 仍已消费。PAT/API Key 不删除，后续认证使用当前角色/权限。
5. 返回真实 Go 零 User 黄金数据，不返回目标财务/资料。成功后记录 user.manage 安全事实；审计失败不影响已提交动作。
6. 独立基线编译、定向 U3/Users/Auth/PAT/TOTP/人工额度与 smoke，冻结 owned manifest/archive，写 task-report，等 Root 独立 review，不提交。

安全偏差：外部目标 ID 必须正安全整数，不复制 Go id0 查询首行行为。仅本域新增合成账号；Root/历史/导入数据不迁移。
