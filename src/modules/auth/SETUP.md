# 首次Root初始化

024将首次Root资金与普通注册奖励分开：新Root先以quota0、role100/status1和display_name `Root User`插入，Billing在同一活动QueryRunner内固定授予100000000（200 USD额度单位），写唯一`root_bootstrap_receipts`；不读QuotaForNewUser、不发邀请奖励、不创建默认Key/会话，也不伪造signup日志或actor。

固定锁顺序为GO_OPTIONS独占锁→原setup/import互斥锁→新Root行→固定资金收据→两项加密Go模式→system_setup单例marker。模式写`go.option.SelfUseModeEnabled`与`go.option.DemoSiteEnabled`，不再仅写legacy usage_mode。任何资金、模式、marker失败整笔回滚。金融UPDATE必须真实影响一行并RETURNING实际100M，收据必须真实落盘；两项模式单独解密回读核对、marker校验实际存在，数据库触发器静默丢弃/改写不能伪装成成功。Billing同时要求Root由当前事务新插入、初始余额/计数0且库内没有其它用户；原收据同Root重试只返回初始事实，不把已消费余额重置100M。

Auth.onModuleInit显式await唯一DatabaseService.onModuleInit；后者合并并发初始化并执行SQL迁移，然后Auth才做Go CheckSetup等效检查。已有未软删Root（含disabled）而无marker时仅补版本/时间marker，不改余额或模式、不生成资金收据。旧/导入Root额度0也不补钱。重复启动不改原marker。迁移SQL本身不创建marker或补发任何用户资产。

Go GetSetup精确字段：marker存在返回`{status:true,root_init:false,database_type:''}`；无marker时返回status=false、真实未软删Root存在性和database_type='postgres'。运行中外部插入Root后、下次启动前可以出现root_init=true；后续匿名setup只修marker并409，不能重设模式或补款。已有marker但Root后来不存在时仍初始化完成。POST成功data:null，不返回凭证。

保留两个安全边界差异：只允许空users库首次新建Root（Go允许普通用户库新Root）；拒绝空白/控制/首尾空白用户名（Go setup仅检查UTF8十二字节上限、可能接受空名）。其余有效名字保持12字节上限，密码沿用Go8–128字符策略。已初始化/非空仍按Nest既有409，不把这些安全拒绝伪装成创建成功；Origin策略保持不变。

本基线Go的DemoSiteEnabled仅声明、保存和公开flag，前端读取后改变footer署名；没有写保护middleware。此模式不是安全只读模式，不限制业务写入。SelfUse/Demo的最终公开设置能力由Root Settings接线，不以写入flag冒充未实现宿主。

Root装配需将`SystemSetupEntity`（setup-state.ts）与`RootBootstrapReceiptEntity`（billing/root-bootstrap.entity.ts）加入唯一DataSource；不改Wallet事件类型或其它历史迁移。023默认注册Key与本初始化完全独立。
