# X-Wallet V9.2 — 新一轮指定修复（2026-12-19）

## 唯一基础版本
本包严格以用户本轮上传的 `X-Wallet-Railway-V9.2-TARGETED-REPAIR-20261219(3).zip` 为基础。
没有继承此前修复包的补丁实现；没有使用其他版本作为代码基础。

## 本轮修改范围
1. **Trade 桌面端**：Buy/Sell 面板与 K 线面板保持 50/50 两列；右侧 K 线容器拉伸至与左侧完整交易/持仓卡片相同的网格行高度；图表限制在自身边框内。移动端规则未改。
2. **Featured Pools**：桌面和手机端所有 Featured Pools 卡片统一进入 Market 的 All 页面，不再带币种筛选参数，也不再进入 Deposit。
3. **启动与密码入口**：页面加载不再自动弹出密码输入。必须先点击 Login Wallet 或 Create New Wallet 才进入相应密码流程；已有有效密码只显示 Login Wallet，没有密码时显示两个入口。
4. **启动图片桌面位置**：仅桌面端将钱包图向左、向上微调，按钮仍与钱包图视觉居中；手机端位置不变。
5. **Market 快速行情**：Market 首屏并行请求 Binance REST 行情，不必等待 WebSocket 多轮重连；Dashboard Featured Pools 同时先取一次 REST 快照，再连接 WebSocket。
6. **Daily Check-in**：顶部返回箭头与标题增加安全区/顶栏间距，恢复完整可见；面板使用深蓝主题。
7. **页面切换白闪**：主 iframe 在导航切换/加载期间使用 X-Wallet 深蓝底色，避免空白 iframe 显示白底。
8. **右上角菜单**：选择菜单项目后自动收起主菜单；账户菜单、Referral Rewards、VIP、Price Alerts、Notifications 等弹出面板统一深蓝主题。
9. **Plan A 提款限制**：
   - 第一次成功（approved/success/completed）提款后，后续提款申请必须先完成一次 Plan A。
   - Plan A 需要有真实 Plan A 订单，并且该订单在首次成功提款之后创建、且已在 `settled_plans` 中完成结算。
   - 后端 `/api/order/withdraw` 强制校验；前端另有 eligibility 预检查和 X-Wallet 深蓝主题英文弹窗。
   - 未满足条件时提款按钮保持原有视觉样式，不会通过灰化按钮假装完成拦截。
   - 后台批准提款时会记录 `approvedAt`，用于确定 Plan A 的时间先后关系。

## 修改文件
- `public/wallet.html`
- `public/pages/dashboard.html`
- `public/pages/trade.html`
- `public/pages/market.html`
- `public/pages/withdraw.html`
- `backend-patch/server.js`

其他文件与原有资源保留。没有修改数据库结构、现有用户余额、存款订单、钱包地址生成、交易下单、签到奖励、佣金计算或 Plan 收益算法。

## 部署注意
- 前端：将本包作为 X-Wallet 前端服务的部署源。
- **Plan A 服务端拦截**：还必须把本包中的 `backend-patch/server.js` 合并/部署到实际承载 `https://crypto-management-production.up.railway.app` API 的后端服务。仅部署前端不会启用服务器端提款限制。
- 保留现有 Railway 环境变量与数据库，不要新建空数据库覆盖旧数据。

## 验证结果与限制
- ZIP 完整性已检查。
- 本轮修改涉及的 HTML 内联 JavaScript 和后端 JavaScript 已通过 Node.js 语法检查。
- 未连接用户的 Railway 实例，未执行真实登录、行情网络请求、交易、提款审批或 Plan A 实际结算测试；部署后仍需在真实桌面与手机浏览器验收。
