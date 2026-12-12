# AuraBot 社区插件

本仓库开发并发布以下模块。市场以各模块目录下的 package.json 收录发行版本。

- 哔哩哔哩 · bilibili
- 哔哩哔哩动态订阅 · bilibili-dynamic
- 洛克王国购买订阅插件 · roco-merchant
- Steam 好友状态订阅 · steam-friend-status
- 网上冲浪 · bilibili-browse
- 操作设备 · device-control
- 谁提到了我 · mentions-catchup
- QQ 空间 · qzone
- QQ 工具箱 · qq-toolkit
- QQ 回赞 · autolike
- 消息表情回应 · emoji-react
- 查余额 · balance
- WebQQ · webqq
- 语音点歌 · playmusic
- 转告主人反馈 · tell-owner
- 主人命令 · commands
- 指令切换模型 · model-switch
- 网页搜索 · web-search
- GIF 图片倒放 · reverse-gif

## 目录约定

单文件脚本位于 `data/scripts/`，人格与其参考图位于 `data/personas/<id>/`。市场发行包仅由 GitHub Actions 构建。

```
.github/workflows/release.yml   # push 后构建 + 发 Release + 回写 artifact
scripts/release.mjs             # workflow 调用的脚本
tsconfig.panel.json             # 所有面板共享的 JSX 和浏览器类型选项
data/modules/<name>/
├─ package.json      # 唯一清单：name(包名本身) / version / aurabot 段
├─ tsconfig.json     # 后台：NodeNext，src → lib
├─ tsconfig.client.json  # 面板的 TypeScript 类型检查
├─ src/index.ts      # 后端入口，具名导出 apply 等
├─ client/tsconfig.json # VS Code 自动发现的面板项目入口
├─ client/client.ts  # 自定义面板入口，打包为 dist/panel.js
├─ client/Panel.tsx  # React 组件
├─ client/panel.css  # 面板样式
├─ test/             # 不进发布包
├─ README.md
└─ LICENSE
```

官方社区插件在 `package.json` 的 `name` 中填写完整的 `@aurabot-plugin/name`。服务插件按提供的服务命名，例如 JSONL 数据库使用 `@aurabot-plugin/database-jsonl`。各类别前缀见[社区服务插件命名](https://aureth-labs.github.io/dsh-aurabot-qq-docs/dev/market-publish#社区服务插件命名)。`type` 必须是 `module`。

## 加自己的插件

1. 复制 `data/modules/tell-owner` 整个目录，改名
2. 改 `package.json` 的 `name`、`version`、`description`、`aurabot.*`
3. 在本仓库根目录运行 `pnpm dev`，在沙盒验证后再推送。Actions 会构建并发布。
4. 想进市场：把 `https://raw.githubusercontent.com/<你>/<仓库>/main/data/modules/<模块>/package.json` 提交到插件市场的收录表

## 启动开发环境

准备 DeepSeek Harness、Node.js 22.18 或更高版本和 pnpm 11.1.2。克隆[主框架 v2](https://github.com/aureth-labs/dsh-aurabot/tree/v2)，在主框架根目录运行 `pnpm install --frozen-lockfile`。

在主框架根目录运行 `pnpm clone shangxueink/dsh-aurabot-qq-market-dev-plugins`，再运行 `pnpm dev`。插件仓库位于 `plugins/shangxueink/dsh-aurabot-qq-market-dev-plugins`。

在插件仓库根目录执行 `pnpm install --frozen-lockfile`，安装脚本会将 `aurabot` 链接到主框架的 `packages/sdk`。刚用 `pnpm new` 添加插件或修改依赖时，改用 `pnpm install` 并提交更新后的锁文件。

### 已有独立仓库

也可将插件仓库与主框架 `dsh-aurabot` 放在同一父目录，在插件仓库根目录安装依赖并执行 `pnpm dev`。其他布局请在安装前设置 `AURABOT_FRAMEWORK_DIR` 为主框架绝对路径。更换路径或跳过安装脚本后，执行 `pnpm run link:framework`。

启动器复用主框架的 Harness Web、配置和热重载，额外加载当前仓库的插件源码。打开终端打印的完整登录链接，在「Aurabot」里用聊天沙盒验证。只运行可信仓库。同一数据目录只启动一个实例，切换入口前用 Ctrl+C 停掉原实例。自定义 Harness 安装位置可运行 `pnpm dev --configure`。

保存 `src/` 下的源码后，在终端查看带有 `hmr` 的文件名和耗时。改 `client/client.ts` 或它引用的面板组件时，已打开的面板自动更新，后台订阅保持运行。检查配置时，在 WebUI 按 Ctrl+S，再触发一次指令。重复保存相同设置应只收到一条回复。

在 `apply` 内通过 `ctx` 注册指令、监听和定时器。异步任务要返回 Promise，并在收到 `ctx.signal` 的取消信号后停止发送。自行创建的资源通过 `ctx.on('dispose', ...)` 关闭，异步关闭也要返回 Promise。配置决定指令名或定时间隔时，在 `package.json` 的 `aurabot` 中设置 `reloadOnConfig: true`。

保存 `src/index.ts` 后插件自动重载，自定义面板从 `client/client.ts` 加载。无需预先构建发行包。若变更没有生效，检查安全模式、插件开关和已安装的同 ID 插件。额外的第三方依赖需在对应插件工程安装。

本仓库的插件在 `data/modules/<名称>/`。例如修改 `data/modules/playmusic/src/index.ts` 后可以直接在沙盒验证。备用数据库驱动默认不抢占当前数据库，需通过数据库管理切换。

## 编辑器与单插件测试

可以在 VS Code 中打开插件目录、整个仓库或仓库的上级目录。编辑面板时，语言服务会从源文件向上找到 `client/tsconfig.json`。各插件通过 `extends` 使用仓库的 `tsconfig.panel.json`，可以在自己的配置里覆盖选项。构建时 React 由宿主提供。要把面板单独复制到另一个仓库，请一并带上共享配置和 `scripts/host-react.js`，或直接使用自带这两部分的 auto-reply 模板。

以下命令只用于单独测试点歌插件，日常联调只需在仓库根目录使用 `pnpm dev`。

```bash
pnpm install --frozen-lockfile
pnpm --dir data/modules/playmusic test
```

## 发版

改 `data/modules/<name>/package.json` 的 `version`，push 即可。CI 检出主框架 `v2`，安装两边的锁定依赖，运行类型检查、测试并打包全部插件。仅发布版本有变化的插件。发布成功后，脚本只提交仓库根目录的 `.aurabot/versions.json`，按包名记录版本、ZIP 地址、字节数和 SHA-256。市场按清单中的包名和版本查找对应记录。
