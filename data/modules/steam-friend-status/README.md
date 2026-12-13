# Steam 好友状态订阅

在聊天里 @机器人 添加、查询或取消订阅。在内置「订阅推送中心」查看来源和接收会话。默认推送到当前会话，权限 4 及以上可指定当前机器人的其他白名单群，或要求推送到自己的私聊。不能跨平台、跨机器人或代他人订阅私聊。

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
| 把 https://steamcommunity.com/profiles/76561197960389184/ 的游戏状态推送到群 654321 | 推送到指定白名单群 |
| 这个群订阅了哪些 Steam 玩家？ | 列出本群订阅的昵称和 SteamID64 |
| 看看本群 Steam 好友都在玩什么 | 查询本群已订阅玩家的实时状态 |
| 取消本群对 Steam 好友码 123456 的订阅 | 仅删除本群对该玩家的订阅 |

同一条消息可以提供最多 20 位玩家的主页链接、好友码或 SteamID64。例如「把这两位好友的状态订阅到本群」，也可以只问「这两个人在玩什么」。有玩家资料未公开或未找到时，整批不添加。

模型通过 `steam_subscription` 添加、取消或列出订阅，通过 `steam_player_status` 单独查询当前状态。未提供玩家时，查询目标会话的已订阅玩家。两个工具都要传本轮请求消息 ID。

## 播报与网络

- 默认每 60 秒检查一次，最短间隔为 10 秒。没有可投递的订阅时不向 Steam 发起轮询。相同玩家跨群共用一次查询，每批最多 100 位，参见 [Steam 用户接口](https://partner.steamgames.com/doc/webapi/ISteamUser)。
- 插件通过 `ctx.database` 的 `steam_game_subscription` 表保存授权发起者、Steam 玩家和各会话独立的游戏状态。为兼容旧表的唯一索引，群号保持原值，私聊和频道在存储时分别加上 `private:` 和 `channel:` 前缀，投递时使用原始 ID。平台确认送达后才更新该会话的播报记录。发送失败时下次检查会重新比对最新状态，已成功的群不重发。重启会保留订阅，退订后不再投递到该群。
- 游戏时长按观察到的变化估算。首次订阅时已经在玩的游戏不推算开始时间。短于轮询间隔的游戏可能错过。玩家需公开资料及游戏详情，切换隐私设置可能使游戏从公开状态消失。接口出错、漏返玩家或资料转为私密时跳过该玩家的更新。
- 默认附带 Steam 风格的通知卡片。绿色头像框表示开始或切换游戏，蓝色头像框表示结束游戏。完整游戏名和估算时长保留在文字播报中。关闭图片、未启用浏览器服务或渲染失败时只发文字。
- 通过框架 `ctx.http` 请求 Steam 和头像。需要代理时，在「服务 → HTTP 请求」为本插件设置 HTTP 或 SOCKS 代理。框架的 GitHub 下载镜像仅适用于公开 GitHub 文件。插件没有独立的公共转发服务，密钥按 [Steam 鉴权说明](https://partner.steamgames.com/doc/webapi_overview/auth) 放在 API 请求头中。

## 聊天工具

默认按需。查询 Steam 玩家游戏状态，管理群聊或本人私聊的订阅。仅展示当前会话有权使用的能力。加载工具本身不会执行操作。
