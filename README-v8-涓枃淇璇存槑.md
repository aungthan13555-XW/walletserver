X-WALLET v8 修复说明 — 2026-12-18

基于 v7 完整项目继续修复，仅涉及前端页面导航、主题、翻译覆盖、交易布局、行情刷新与前端服务健康检查。

本次修改：
1. Lucky Roulette、Price Alerts、Rewards、Daily Check-in 等弹层在切换主页面或打开其他菜单工具时自动关闭，避免多个全屏页面叠加。
2. Price Alerts、Referral Rewards、Invite Friends 等弹窗背景统一为深蓝色主题。
3. 语言设置由父页面同步到 iframe 内的 Wallet、Market、Deposit、Withdraw、Trade、Plan、Swap、Loan、FAQ 等页面；加入常用页面术语的法语、韩语、意大利语翻译映射，并监听动态内容；切换语言时会恢复原始英文再应用新语言。未纳入词典的长段落/新增文案仍需补充翻译词条。
4. 电脑版 Trade 买卖表单与 K 线图改为等宽双栏、统一高度；手机版原有单栏布局保留。
5. Wallet Featured Pools 点击后在当前应用中打开 Market，不再新开 Deposit 页面。
6. Market 行情优先连接 Binance.US WebSocket；加入 Binance.US REST 5 秒轮询备用，并保留 CoinGecko 备用行情。
7. Deposit、Withdraw、Trade、Plan、Swap、Loan 等 iframe 页面统一深蓝背景、表单控件和主要按钮主题。
8. Welcome Bonus 横幅电脑版宽度收敛至主操作区宽度，降低视觉突出程度。
9. 前端服务增加本地 /health 与 /healthz 健康检查，并为后端代理设置超时和错误响应。

重要说明：
- 本版本未修改数据库结构、充值/提现/交易/佣金业务逻辑、API 地址及 Railway 环境变量。
- Market 的 Binance.US 行情通道是面向美国网络环境的优先通道；实际可用性仍取决于 Binance.US 服务状态、浏览器网络与当地合规限制。不能仅凭静态代码保证所有地区/所有网络均可访问。
- 本环境完成了 ZIP 完整性与 49 个原有/更新后内联脚本的 JavaScript 语法检查；npm 依赖安装在当前环境超时，因此未完成真实 Node/浏览器运行验收。Railway 的 “Application failed to respond” 必须结合部署日志确认具体原因。

部署建议：先备份线上版本与数据库，再部署本 ZIP；保留现有 PostgreSQL、环境变量与 API 配置。部署后先访问 /health，确认返回 ok:true，再逐页检查 Market、Trade、Deposit、Withdraw、Plan、Swap、Loan、FAQ。若 /health 仍无法打开，请检查 Railway Deploy Logs 中 npm install / npm start 的报错。
