# X-Wallet V9.3 — 指定问题修复（2026-12-19）

## 基础版本
严格以本轮上传的 `X-Wallet-Railway-V9.2-WINDOWS-COMPATIBLE-20261219.zip` 为基础修改。

## 本轮仅修改
1. **电脑启动页 Login Wallet**：检测到已有钱包密码时，桌面端仅显示 Login Wallet，并将按钮水平居中放在钱包图案下方；没有密码时 Create New Wallet 与 Login Wallet 继续左右并排。手机端原有定位和布局规则不变。
2. **Google 翻译工具栏**：保留现有语言切换/翻译初始化逻辑，仅隐藏 Google 翻译横幅、气泡及菜单框，并重置其可能注入的页面顶部偏移。
3. **账户菜单和弹窗主题**：为右上角菜单、钱包列表、设置/语言、编辑钱包名、连接钱包、Referral Rewards、VIP、Price Alerts、Notifications 等界面补充统一深蓝色主题覆盖，避免恢复成灰黑背景。
4. **Market 快速行情**：将原先带完整 symbol 列表参数的行情请求改为一次获取公开 24 小时 ticker 快照，再按本页实际支持的交易对映射；优先 Binance.US，失败时再尝试 Binance.com。现有 CoinGecko 轮询及 WebSocket 作为补充/后备保留。
5. **Trade 桌面端等高**：桌面端 Buy/Sell 容器和 K 线容器统一为两列等宽、640px 等高；K 线内容限制在右侧自身边框内。手机端断点规则不变。

## 修改文件
- `public/wallet.html`
- `public/pages/market.html`
- `public/pages/trade.html`
- 其他 `public/pages/*.html` 中包含现有 Google Translate 初始化逻辑的页面：仅增加隐藏翻译横幅的 CSS。

没有修改 server.js、数据库、余额、充值/提款、钱包密码校验、佣金、签到、交易提交或收益计算逻辑。

## 检查
- 已检查 ZIP 内容并在此版本基础上修改。
- 60 段页面内联 JavaScript 通过 Node.js 语法检查。
- 未连接用户的 Railway 实例；Binance.US 在美国网络中的实际可用性、Google 翻译第三方脚本、桌面/手机真实浏览器显示仍需部署后验收。

## 部署
将本 ZIP 作为前端服务部署源。部署后在电脑和手机浏览器执行强制刷新（Ctrl+F5 / 清除该站点缓存后重开），再验证语言切换、启动页、菜单弹窗、Market 行情和 Trade 等高。不要覆盖现有数据库或更改 Railway 环境变量。
