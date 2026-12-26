# AuraBot 社区插件

这里维护 B 站动态订阅、Steam 好友状态、语音点歌等社区插件，也提供单文件脚本和人格预设。

**[插件源码](data/modules/)** · [脚本](data/scripts/) · [人格](data/personas/)

在 DeepSeek Harness 的「添加插件」中输入 `github:aureth-labs/dsh-aurabot` 安装并启用 AuraBot，再到「模块市场」选择想用的插件。[查看安装指南](https://aureth-labs.github.io/dsh-aurabot-qq-docs/guide/install-plugin)

## Canvas 本地开发

请核对插件 `package.json` 的 `minPluginVersion`。标记为 `2.0.0-canvas.2` 的源码需要对应的 Canvas 开发框架。仅开发分支包含的改动不代表市场已经发布。

每份配置使用自己的 `ctx.dataDir()`。多个实例共用数据库时，用 `ctx.instanceUuid` 区分记录。同名重建会分配新 UUID。按业务需要再记录平台、适配器、登录账号和会话目标。哔哩哔哩动态还要核对事件的 `sourceInstance` 与 `ctx.bilibili.instanceId`，防止同一 UID 的不同登录服务互相投递。停用时通过 `ctx.on('dispose', cleanup)` 取消在途操作。

## 开发与贡献

[本地调试](https://aureth-labs.github.io/dsh-aurabot-qq-docs/dev/module-quickstart) · [编写插件](https://aureth-labs.github.io/dsh-aurabot-qq-docs/dev/first-plugin) · [构建与发布](https://aureth-labs.github.io/dsh-aurabot-qq-docs/dev/build-release) · [投稿到市场](https://aureth-labs.github.io/dsh-aurabot-qq-docs/dev/market-publish)
