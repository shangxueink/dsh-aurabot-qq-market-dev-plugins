# WebQQ

在 AuraBot V2 的「浏览 → WebQQ」打开 Stapxs QQ Lite 3.5.2。启用插件后，WebQQ 由框架按全局服务地址启动，系统自动分配空闲端口。在 WebQQ 登录页填写你的 OneBot 服务地址及对应凭据。浏览器按地址保存客户端设置。

构建时从[上游 v3.5.2 发行页](https://github.com/Stapxs/Stapxs-QQ-Lite-2.0/releases/tag/v3.5.2)获取 web.zip，并校验 SHA-256。离线构建可将 WEBQQ_ARCHIVE 指向同一份 ZIP。安装后的静态文件随插件提供。前端作者为 Stapxs 和上游贡献者，[对应源代码](https://github.com/Stapxs/Stapxs-QQ-Lite-2.0/tree/v3.5.2)采用 AGPL-3.0 许可。

## 聊天工具

聊天面板负责收发平台消息，不注册模型工具。
