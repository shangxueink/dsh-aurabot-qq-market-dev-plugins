# Steam 好友状态订阅

在群里订阅后，打开内置「订阅推送中心」并刷新，按Steam 玩家单独调整接收范围。可以按昵称、账号或目标群筛选。默认只投递到订阅该Steam 玩家的会话。修改连线、暂停或恢复默认只影响选中的来源。请同步更新主框架，旧版按事件类型配置的连线不再沿用。关闭中心后停止推送。

从 [steam-friend-status-fork](https://github.com/koishi-shangxue-plugins/koishi-shangxue-apps/tree/main/plugins/steam-friend-status-fork) 迁移到 AuraBot V2，沿用 [koishi-plugin-steam-friend-status](https://github.com/MomoiAiri/Koishi-Plugin-Steam-Friend-Status) 的游戏状态播报思路。可以按群订阅玩家开始游戏、切换游戏和结束游戏的消息。订阅只记录公开状态，不会发送 Steam 好友申请。

## 初次使用

1. 启用数据库和 HTTP 请求服务，在插件配置中填写 [Steam Web API Key](https://steamcommunity.com/dev/apikey)。此项必填，留空无法启用订阅插件。密钥只填在控制台，不需要发给聊天模型。
2. 确认目标群允许机器人收发消息，聊天模型可以使用工具。默认订阅表为空，加入框架全局白名单不会自动订阅。
3. 在群内明确提出订阅请求，附上数字好友码、SteamID64 或完整个人主页链接。无需把好友码换算成 SteamID64。机器人会查询玩家并记录当前状态，之后只在游戏变化时播报。

## 对话示例

| 在群里说 | 效果 |
| --- | --- |
| 帮我订阅 Steam 好友码 123456 的游戏状态 | 加入本群播报名单 |
| 订阅这个人的游戏动态 https://steamcommunity.com/id/example/ | 解析自定义主页并订阅 |
| 把 https://steamcommunity.com/profiles/76561197960389184/ 的游戏状态推送到群 654321 | 主人指定其他群 |
| 这个群订阅了哪些 Steam 玩家？ | 列出本群订阅的昵称和 SteamID64 |
| 看看本群 Steam 好友都在玩什么 | 查询本群已订阅玩家的实时状态 |
| 取消本群对 Steam 好友码 123456 的订阅 | 仅删除本群对该玩家的订阅 |

插件只提供一个模型工具 `steam_subscription`，支持 `subscribe`、`unsubscribe`、`list` 和 `status`。不注册聊天指令，也没有手填群名单。模型须传入本轮用户消息 ID，订阅和退订时原样传入玩家标识。权限 4 可管理和查询本群，主人（权限 5）可在群里明确指定同平台同机器人的其他获准群。群 ID 不确定时可由主人在目标群使用 `inspect` 查看。私聊不提供订阅工具。管理员可以在画布中将某个玩家的播报连到白名单内的私聊。

## 播报与网络

- 默认每 60 秒检查一次，最短间隔为 10 秒。没有可投递的订阅时不向 Steam 发起轮询。相同玩家跨群共用一次查询，每批最多 100 位，参见 [Steam 用户接口](https://partner.steamgames.com/doc/webapi/ISteamUser)。
- 插件通过 `ctx.database` 的 `steam_game_subscription` 表保存授权发起者、Steam 玩家和各群独立的游戏状态。平台确认送达后才更新该群的播报记录。发送失败时下次检查会重新比对最新状态，已成功的群不重发。重启会保留订阅，退订后不再投递到该群。
- 游戏时长按观察到的变化估算。首次订阅时已经在玩的游戏不推算开始时间。短于轮询间隔的游戏可能错过。玩家需公开资料及游戏详情，切换隐私设置可能使游戏从公开状态消失。接口出错、漏返玩家或资料转为私密时跳过该玩家的更新。
- 默认附带状态卡片，需启用浏览器服务。未启用或渲染失败时只发文字。可在插件配置中关闭图片。
- 通过框架 `ctx.http` 请求 Steam 和头像。需要代理时，在「服务 → HTTP 请求」为本插件设置 HTTP 或 SOCKS 代理。框架的 GitHub 下载镜像仅适用于公开 GitHub 文件。插件没有独立的公共转发服务，密钥按 [Steam 鉴权说明](https://partner.steamgames.com/doc/webapi_overview/auth) 放在 API 请求头中。

## 聊天工具

默认按需。查询已订阅 Steam 好友的游戏状态，管理群内游戏状态订阅。仅展示当前会话有权使用的能力。加载工具本身不会执行操作。
