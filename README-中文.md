# X-Wallet Railway 前端迁移包（第一版）

## 当前包的内容
- `public/index.html`：新的深蓝色品牌首页，桌面/手机响应式布局。
- `public/wallet.html`：从上传的 `X-Wallet代码.zip` 的「页眉代码.txt」保留的完整用户端代码；把原来写死的旧 Railway API 域名改为同源请求。
- `public/marketing/`：广告网站 ZIP 中的原始介绍页面。
- `public/assets/`：广告网站图片资源。
- `public/vip-reference.html`：VIP代码单独保留，作为对照版本，不与页眉重复叠加。
- `source/components/`：原 ZIP 中各功能代码原样备份。
- `backend-patch/server.js`：推荐关系修复候选后端文件（需要部署到旧后台才会生效）。

## Railway 前端部署
1. 新建一个 Railway Service，上传本项目目录（不需要 GitHub）。
2. Start Command 使用 `npm start`。
3. 设置环境变量 `BACKEND_API_URL=https://crypto-management-production-5e04.up.railway.app`。
4. 先使用 Railway 自动生成域名测试 `/health`、首页、`/wallet.html`。
5. 确认旧后台域名确实是当前运行的 Crypto-Management 域名后，再绑定正式域名。

前端服务把 `/api/*` 和 `/wallet/*` 代理到旧后台，因此浏览器请求是同源的，不需要先改旧后台 CORS。

## 重要限制 / 上线前必须测试
- 当前 ZIP 中的广告页面原本是多个独立 HTML 页面；本包将它们保留在 `/marketing/`，并提供统一的新首页入口。不是把所有交易组件代码粗暴拼成一个 HTML 文件，以免重复 ID、脚本冲突和覆盖现有交易逻辑。
- `source/components/` 保留了原有 Plan、Loan、Swap、Deposit、Withdraw、Market、Trade、AI Bot、底部导航等片段。它们仍需按实际页面结构逐个挂载到新应用路由，不能仅凭片段文件安全地自动注入。
- 原前端的用户 2FA/Face ID 模块使用浏览器 localStorage 保存状态/密钥；这不等同于服务端强制验证。上传的后台中可见的 `generate-2fa` / `verify-2fa` 路由是管理员路径。不要把当前用户端模块当作已完成的服务端安全 2FA。
- 旧后台 `/api/bind-inviter` 与 `/api/referrals/:uid` 修复版放在 `backend-patch/server.js`。仅部署新前端不会自动修复旧后台数据库中的推荐关系。部署前先备份旧后台文件和数据库。
- 请先在测试账号验证注册、登录、余额、充值、提现、Plan、Trade、AI Bot、推荐绑定和下级列表，再切正式域名。

## 当前后端默认地址
源代码中原先硬编码的地址为：
`https://crypto-management-production-5e04.up.railway.app`
请在 Railway Variables 中确认当前服务的真实域名；如不同，更新 `BACKEND_API_URL`。
