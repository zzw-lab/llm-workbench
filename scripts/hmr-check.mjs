#!/usr/bin/env node
/**
 * 已停用。宿主的 /plugins/<pkg>/client.js 路由需要登录态，匿名 GET 一律 404，
 * 用它判断「热更是否生效」会给出假阴性。
 *
 * 现在改用两条：
 *   node scripts/dev-sync.mjs --dry-run   # 安装副本与源码是否一致
 *   看工作台面板本身                      # 改完 lib/ 约半秒自动换界面，不用刷新
 */
console.log('scripts/hmr-check.mjs 已停用：用 `node scripts/dev-sync.mjs --dry-run` 检查同步状态。');
process.exit(0);
