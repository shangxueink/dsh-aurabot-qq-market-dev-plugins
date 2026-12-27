# AuraBot 社区插件

这里维护 B 站动态订阅、Steam 好友状态、语音点歌等插件，也收录脚本和人格预设。

**[查看插件安装图解](https://aureth-labs.github.io/dsh-aurabot-qq-docs/guide/install-plugin)**

在 AuraBot 的「插件市场」搜索插件名，核对作者和所需权限后安装。打开插件配置，填写参数，保存并启用。

想修改插件？源码在 `data/modules/`。按[本地调试指南](https://aureth-labs.github.io/dsh-aurabot-qq-docs/dev/module-quickstart)加载源码，就能在沙盒里测试。

投稿前运行 `pnpm run preflight` 检查并试打包。推送插件源码到 `main` 后，Actions 会重新构建并替换同版本 Release。

预检优先使用本机相邻的市场仓库，找不到时临时拉取官方市场的 main 分支。离线时可将 `AURABOT_MARKET_VALIDATOR` 指向已构建市场的 `scripts/validate-release.mjs`。没有配置 GitHub 远端时，请设置 `AURABOT_PREVIEW_OWNER` 为仓库所有者。
