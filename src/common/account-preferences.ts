/**
 * 生成Go普通新账号的最终默认偏好：UserSetting零值再完成FinishInsert普通侧栏。
 * 只供已决定创建role1的宿主使用，不接受角色参数、不处理Root/Admin/历史或导入账号。
 * @returns 每次确定的JSON字符串；中间对象不逃逸，调用方不能共享或篡改其它账号默认值。
 */
export function ordinaryAccountPreferencesJSON():string {
  // sidebarModules逐项来自固定Go f756 generateDefaultSidebarConfigForRole(1)，普通用户没有admin块。
  const sidebarModules={
    /** 所有普通用户的聊天菜单默认值，键序与Go Marshal实际golden一致。 */
    chat:{chat:true,enabled:true,playground:true},
    /** 控制台偏好不替代服务端鉴权/真实宿主能力过滤。 */
    console:{detail:true,enabled:true,log:true,midjourney:true,task:true,token:true},
    /** 个人中心菜单偏好，不赋予任何管理员/资金权限。 */
    personal:{enabled:true,personal:true,topup:true},
  };
  // gotify_priority没有omitempty，Go零值也必须保留；其它零值字段按源省略。
  return JSON.stringify({gotify_priority:0,sidebar_modules:JSON.stringify(sidebarModules)});
}

/**
 * 生成Go新Admin账号的最终默认偏好，只供服务器已决定创建role10的宿主使用。
 * 不接受角色参数、不用于Root100，不更改ordinary默认值或回填历史/导入账号。
 * @returns 每次独立生成的确定JSON字符串；菜单偏好不赋予管理员权限。
 */
export function administratorAccountPreferencesJSON():string {
  // sidebarModules来自真实Go InsertWithTx→FinishInsert(10)读回；admin块必须先于公共菜单。
  const sidebarModules={
    /** Admin可见菜单，系统设置固定false；子键顺序逐字匹配Go黄金字符串。 */
    admin:{channel:true,enabled:true,models:true,redemption:true,setting:false,user:true},
    /** Go所有新账号共享的聊天菜单值，此处每次独立创建对象。 */
    chat:{chat:true,enabled:true,playground:true},
    /** 控制台菜单偏好，不替代服务端凭证/权限/宿主能力检查。 */
    console:{detail:true,enabled:true,log:true,midjourney:true,task:true,token:true},
    /** 个人中心偏好不修改钱包或授予财务动作。 */
    personal:{enabled:true,personal:true,topup:true},
  };
  // gotify_priority零值仍保留，sidebar_modules按源保持内层JSON字符串。
  return JSON.stringify({gotify_priority:0,sidebar_modules:JSON.stringify(sidebarModules)});
}
