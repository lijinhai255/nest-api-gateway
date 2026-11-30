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
