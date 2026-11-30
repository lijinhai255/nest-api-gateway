# Usage 模块

请求用量、任务用量、账单查询和统计；业务日志不记录密钥和原始人物图片。

当前文件仅声明 Nest 模块边界。实现时按需要增加 controller、service、dto 和 repository，避免预先创建空业务类。


## 逐行导出

`GET /api/log/export` 对role10/100全站导出，`GET /api/log/self/export` 始终固定当前用户（包括root本人）；PAT遵循原scope。筛选与列表共用，分页参数不截断导出。所有角色的导出均受最长日期窗口约束，普通用户另受user_export_enabled开关控制。输出application/x-ndjson、no-store、X-Accel-Buffering=no，逐行是Go Log；完整导出末行是 `{success:true,message:"",data:{count}}`，不能只以HTTP200判断完整。

每用户使用域隔离64位PG advisory transaction锁，跨进程互斥；REPEATABLE READ/READ ONLY事务及cursor一次只读取一条，写出等待背压，不持有整个结果。客户端断开（包括认证等待期间已断开）停止读取并释放cursor/事务/锁。单SQL10秒界限，已开始流的数据库错误只追加去敏失败末行，不伪造success；未发送头的原Go策略失败返回HTTP200业务信封。SQL失败不会更改用户或账务。

历史与新live记录优先读保存的用户名/Key名，重命名不改变原名筛选或导出。旧未存source_username的live记录才兼容回退关联当前名；新Playground的真实空token_name不会误用后来的Key名。新live身份由admission冻结，经Billing预留时保存并在首次日志写入时转存，后续对账保持不变。
