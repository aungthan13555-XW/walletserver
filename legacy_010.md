X-WALLET v7 – 2026-12-18

本次只修改以下前端布局、主题和导航：
1. Wallet 页面桌面端公告栏/顶部区域宽度与主内容区对齐；保留手机原有布局。
2. Trade 页面 Order Book 容器恢复纵向内容结构，避免桌面端各行横向错位；订单簿、行情列表与交易区统一容器宽度，移除手机端缩放导致的宽度不一致。
3. 手机底部 Wallet 按钮直接进入 /pages/dashboard.html，不再打开头像/钱包选择弹窗。
4. Profile/头像选择弹窗、Connect Wallet、Settings 与相关全屏设置子页面改为深蓝主题。
5. Settings/Connect Wallet 顶部导航增加安全区和顶部间距，避免被固定顶栏遮挡。
6. VIP 标签默认蓝白中性样式；打开右上角菜单时显示蓝色选中边框。
7. Help & Support 链接改为站内 FAQ 路由 /wallet.html?view=faq。

没有修改服务端、数据库结构、API 地址、充值/提现/交易/佣金业务逻辑及 Railway 环境变量。

部署：先备份当前项目，再替换部署本 ZIP。保留现有 Railway PostgreSQL 和环境变量。部署后需在实际桌面浏览器与手机浏览器验收布局。
