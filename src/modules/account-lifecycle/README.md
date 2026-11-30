# Account lifecycle core

本模块是U4低层事务宿主，核心专属26项真实/纯合同验证通过，最终固定源码回归与外审仍是发布门；不包含公开删除路由、proof签发/消费、Cookie、审计、外部provider注销或Root装配。Auth/Users由B接入，Entity/读取投影/TaskJobs/在途Billing综合由Root接入，不能以本Module存在宣称全量删除已上线。

`AccountLifecycleService.execute(input,recheck)`首次await前冻结最低原credential及scopes；callback必须由服务器调用原Auth同client重验。`preflightAccountDeletion`和`AccountLifecycleBusinessError`从policy文件导出，宿主显式映射Go业务200；其它认证/状态/固定identity409保留，DB/trigger失败去敏500，已消费proof不恢复。

软删保留完整身份、状态、Key密文/额度/策略、factor/OAuth/所有金融行，原首次deleted_at不变而每次成功delete都再增auth_version；删除PAT、撤browser并核FK真实级联。self proof的Root403由Auth先执行，core只当前身份后备保护，不用已故意销毁的self凭证作末尾认证。

硬删除在内部使用不可认证的user/Key金融空壳，与Go物理行删除是明确存储差异：用户身份/密码/设置/绑定/邀请码清空；所有实际本地session/PAT/proof/flow/factor/claim/验证材料purge；每个模型Key的hash和cipher真正NULL，disabled/deleted/purged且策略scrub。保留用户/Key ID、钱包/used/affiliate计数和023默认Key收据FK，以便原reserved/pending对账继续，但不会复活任何credential或伪造退款。用户username部分唯一释放硬删身份，soft继续占名。GET/认证不得返回私有空壳；外部provider账号/token、Passkey/自定义OAuth等未实现宿主不伪称已清理。

锁序：GO shared→policy exclusive→旧规范邮箱→原GitHub subject→affiliate分配namespace→升序actor/target用户→原credential；与既有namespace相同。不在user锁后取job/ledger锁，不跨网络持锁。preview身份变化固定409；所有DML结束后核完整用户/认证/Key集合、同client原规则计划和原金融投影。SQL JSON文本保留timestamp微秒与旧NUMERIC/int64，不用Number舍入来掩盖改写；日志合法postcommit性能采样列及无费用任务进度不作财务变更。

所有验证仅合成随机PG schema/本地样本，正式接线/发布另由Root验收；本模块已随aa31aaa受控发布，完整481unit/16contract/842PGHTTP/5smoke及实际030/源码验证见[U4记录](../../../docs/releases/2026-12-01-preview-aa31aaa.md)；未执行真实账号删除。
