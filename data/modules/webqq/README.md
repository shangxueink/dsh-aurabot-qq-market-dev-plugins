# WebQQ

在 AuraBot V2 的「浏览 → WebQQ」打开 Stapxs QQ Lite 3.5.2。启用插件后，WebQQ 由框架按全局服务地址启动，系统自动分配空闲端口。在 WebQQ 登录页填写你的 OneBot 服务地址及对应凭据。浏览器按地址保存客户端设置。

构建时从[上游 v3.5.2 发行页](https://github.com/Stapxs/Stapxs-QQ-Lite-2.0/releases/tag/v3.5.2)获取 web.zip，并校验 SHA-256。离线构建可将 WEBQQ_ARCHIVE 指向同一份 ZIP。安装后的静态文件随插件提供。前端作者为 Stapxs 和上游贡献者，[对应源代码](https://github.com/Stapxs/Stapxs-QQ-Lite-2.0/tree/v3.5.2)采用 AGPL-3.0 许可。

## 聊天工具

聊天面板负责收发平台消息，不注册模型工具。

## 性能与构建验证

登录后才加载拼音库。联系人索引只取名称前 128 个字符，全拼和首字母各保留最多 16 种组合。多音字特别多时，部分读音组合可能搜不到，可以用原名查找。

会话列表合并刷新，前台窗口为 80 毫秒，后台为 500 毫秒。登录时每批最多请求 8 个会话的最近一条消息，批次间隔 120 毫秒。会话较多时预览会陆续出现，打开聊天仍单独获取历史。侧栏只展示消息前 128 个字符，聊天正文保留完整。

执行 `pnpm build` 后运行 `node --test test/performance.test.mjs`。构建补丁位于 `scripts/web-performance.mjs`，依赖指定的上游版本。升级时请检查每个替换点，并在浏览器复测登录、会话排序、未读标记和切换群聊。
