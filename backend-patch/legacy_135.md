# 旧后台推荐关系修复补丁

这个 `server.js` 是基于上传的 `X-Wallet代码.zip` 中 `server (8).js` 修改的完整副本，仅替换了：
- `POST /api/bind-inviter`
- `GET /api/referrals/:uid`

修复点：
1. 同一用户重复绑定同一个邀请人时，不会直接跳过，而是补写缺失的 `referrals/{inviterId}/{uid}`。
2. 用户已经绑定其他邀请人时，返回 409，不覆盖原关系。
3. 验证邀请人和被邀请用户均存在，禁止自邀。
4. 下级列表读取时按 `users/{uid}/invitedBy` 反查并修复遗漏的 referral index。
5. 返回字段仅包含下级 UID 和创建时间，不把用户完整资料暴露给邀请人。

部署前必须：
- 备份 Railway 当前正在运行的完整后台代码。
- 备份 Firebase Realtime Database。
- 确认当前后台项目使用的数据库路径与本文件一致。
- 先用测试用户验证新注册绑定、已绑定重复请求、错误邀请人、下级列表、佣金统计。
- 如果 Firebase 数据库规则/索引限制 `orderByChild('invitedBy')`，需给 `users` 节点的 `invitedBy` 配置索引，或先在测试环境验证查询行为。

注意：本补丁不会自动部署，也不会自动修改 Railway 上的旧后台。仅部署前端不会让推荐关系修复生效。
