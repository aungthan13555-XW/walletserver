# X-Wallet Railway 完整前端 v2

## 部署
1. 将本目录内容解压后，作为独立 Railway Service 部署（不要覆盖旧 Crypto-Management Service）。
2. Variables 设置 `BACKEND_API_URL=https://crypto-management-production-5e04.up.railway.app`。
3. 启动命令 `npm start`。
4. Railway 生成测试域名后先检查 `/health`，再访问 `/` 与 `/wallet.html`。

## 页面
- `/`：广告官网，原始广告网站 1、2、4、5、7、9 页面通过 iframe 原样呈现，素材位于 `/marketing/`。
- `/wallet.html`：X-Wallet 用户工作台壳层，包含桌面导航与手机固定底部导航。
- `/pages/dashboard.html`：余额、充值地址/币种详情、Bonus、快捷入口、行情池等原始组件。
- `/pages/deposit.html`、`withdraw.html`、`swap.html`、`loan.html`、`plan.html`、`trade.html`、`market.html`、`faq.html`：原始页面组件独立页面。

## 重要限制
- 本版本将原始代码组件独立页面化并接入前端路由，不等于已完成真实生产环境端到端验收。
- 旧后台未被修改；推荐关系、用户级服务端 2FA、余额/充值地址数据是否正常，仍需使用测试账户联调。
- 原始代码中的第三方 SDK、API、图片地址仍依赖其原服务可用性。
- 不要将任何 Token、Firebase Service Account 或管理员密码放进前端 Variables/源码。
