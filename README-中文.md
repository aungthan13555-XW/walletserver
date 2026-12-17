# X-Wallet Railway Full v3 — 修复版

## 本次修改
- 用户端顶部导航按指定顺序：Wallet、Market、Deposit、Trade、Plan、Swap、Loan、Withdraw、FAQ。
- 手机底部导航调整为 Wallet、Market、Deposit、Trade、More，More 中保留 Plan、Swap、Loan、Withdraw、FAQ。
- iframe 改为按实际内容高度自动调整，避免页面被固定视口裁切、底部按钮看不到。
- FAQ 改为响应式卡片布局，移除长串等号分隔线，并将上传的 13 张 FAQ 插图按主题放入对应内容。
- Welcome Bonus 弹窗保留在 Wallet iframe 内，确保组件 CSS 生效；奖励请求通过同源 `/wallet/*` 代理访问旧后台。
- Trade 页面修复多个 `.container` 全局 CSS 冲突，调整为左侧交易表单、右侧 K 线图，下方订单簿和行情列表；手机端按顺序堆叠。
- Dashboard 行情接口增加 Binance.US 实时 ticker 备用来源，仍失败时使用本地缓存，不生成假价格。
- Landing 页面 Platform、Markets、Learn 锚点现在对应真实页面区块。
- X-Wallet 标识换成统一蓝色渐变 X 标志。
- 所有用户页面统一深蓝背景和移动端底部留白。

## 部署
使用当前 Railway `web` Service，保留旧后台不动。

Variables：
`BACKEND_API_URL=https://crypto-management-production-5e04.up.railway.app`

本地运行：
`npm install`
`npm start`

## 重要说明
本次为前端代码布局、页面路由和 FAQ 资源修复包。需要在 Railway 环境继续验证登录态、实时市场 API、充值/提现提交、Trade 下单、Plan/Loan、Swap、Bonus 领取和推荐关系等真实业务接口。没有在此包内更换旧后台数据库或重置业务数据。
