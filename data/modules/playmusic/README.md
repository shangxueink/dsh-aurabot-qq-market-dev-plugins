# 语音点歌（shangxueink/playmusic）

说「点歌 晴天」会收到**语音条**，说「我想下载晴天」会收到可保存的 **MP3 文件**。两个模式都从哔哩哔哩或网易云搜索歌曲，并使用相同的音频缓存和时长设置。
只点原唱，不做翻唱 / 变声；也不需要任何 Cookie——哔哩走星之阁第三方接口，网易云走公开搜索 + Meting 直链。

## 工具

| 工具 | 作用 |
|---|---|
| `shangxue_playmusic_search` | 按歌名搜候选（只搜不下载）。每平台 5 条，「哔哩+网易云」合计最多 10 条，返回 Markdown 表格。 |
| `shangxue_playmusic_sendsong` | 按 `platform` 和 `id` 下载并提取 MP3。模型按用户意图传 `delivery`，听歌用 `voice`（默认），下载用 `file`。插件负责发送。 |

流程：用户点歌 → 主模型调 `search` → 挑最像原唱的一条 → 调 `sendsong`。用户直接给了 BV 号或歌曲 id 时可跳过搜索。
`sendsong` 的 `id` 传整条 B 站链接也能用（自动抠 `BVxxxxxxxxxx`）。

从 2.0.5 起需使用 AuraBot 2.0.0-beta.56 或更高版本。默认代理线路通过框架的 `ctx.http.apifox` 请求，搜索词和目标地址会发给 Apifox。

搜索是**四路并行**：哔哩直连 / 哔哩代理 / 网易云直连 / 网易云代理同时发出，每平台取最快的一条**有效**结果；空响应、空列表都算失败。

除了给 AI 调用的工具，还可以注册独立指令（默认关闭，启用后可用 `/music 晴天`，不吃算力、不经 AI）。

## 发送回执

工具返回 `queued` 代表插件已受理。点歌插件先在本机下载音源、用 FFmpeg 转码并缓存 MP3，再把音频数据交给适配器。语音条和文件都不需要网关访问音乐网站。缓存有效时再次点同一首歌可以复用本地文件。

插件沿用适配器的回执超时设置。新版 OneBot 默认等待 5 分钟，旧版框架需同步更新。网关未确认送达时，插件会提示先检查聊天记录，不会自动重发。若经常出现这种提示，可对照 AuraBot 日志里的「[点歌]」发送耗时、音频大小和同一时刻的 OneBot 网关日志排查。

## 配置

| 设置 | 默认 | 说明 |
|---|---|---|
| 总开关 | 开 | 关掉后不再提供点歌工具 |
| 搜索来源 | 哔哩+网易云 | 仅哔哩 / 仅网易云 / 两者 |
| 音频最长时长 | 10 分钟 | 适用于语音和文件，超出截断 |
| 仅主人可用 | 关 | 打开后只有主人能点 |
| 注册点歌指令 | 开 | 关掉就只有 AI 工具 |
| 点歌指令名 | `music` | 不带斜杠 |
| 给 AI 的提示词 | 见默认值 | 支持 `{{source}}`、`{{searchTool}}`、`{{sendTool}}`、`{{perLimit}}` |

## 安装

1. 把 CI 构建出的发布包解压到 `.../aurabot/modules/shangxueink/playmusic/`。
2. 在控制台 FFmpeg 服务页确认可执行文件位置。
   `/status` 路由能看到 `ffmpegOk`。
3. 面板里按需调配置即可。

## 问题反馈

到 [shangxueink/dsh-aurabot-qq-market-dev-plugins](https://github.com/shangxueink/dsh-aurabot-qq-market-dev-plugins/issues) 提 Issue，
正文里 `@shangxueink` 并把 **shangxueink** assign 为负责人。请附上复现步骤和 `/status` 输出。

## 开发

先按[仓库开发说明](../../../README.md#启动开发环境)准备主框架，再从插件仓库根目录执行以下命令。

```bash
pnpm install --frozen-lockfile
pnpm --dir data/modules/playmusic run build
pnpm --dir data/modules/playmusic test
pnpm --dir data/modules/playmusic run check
```

```
src/
├─ index.ts            # 插件入口与两个工具
├─ providers/          # bilibili.ts / netease.ts
├─ audio/ffmpeg.ts     # 定位 ffmpeg、抽音
├─ cache/store.ts      # mp3 缓存
└─ utils/fetch-race.ts # 直连 + 代理并行竞速的 fetch
lib/                   # 编译产物，不进仓库，CI 构建
index.mjs              # 只加载 lib/index.js
```

构建产物不带注释（`removeComments`）。`module.json` 由 `package.json` 生成，不要手改。

### 复用到别的插件

`src/utils/fetch-race.ts` 是零依赖的单文件，直接复制过去即可：

```ts
import { fetchRace } from './utils/fetch-race.js'
const data = await (await fetchRace('https://api.example.com/x')).json()
```

留空走内置 apifox；`direct` 只直连；也支持 `timeoutMs`、`channels`、`validate`（业务级判空）、`readBody`。

## License

MIT © 2026 shangxue

## 聊天工具

默认按需。搜索歌曲、发送音乐。仅展示当前会话有权使用的能力。加载工具本身不会执行操作。
