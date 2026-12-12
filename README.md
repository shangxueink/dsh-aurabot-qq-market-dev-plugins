# AuraBot 社区插件

本仓库开发并发布以下模块。市场以各模块目录下的 package.json 收录发行版本。

- 哔哩哔哩 · bilibili
- QQ 空间 · qzone
- QQ 工具箱 · qq-toolkit
- QQ 回赞 · autolike
- WebQQ · webqq
- 语音点歌 · playmusic
- 转告主人反馈 · tell-owner
- 主人命令 · commands
- 指令切换模型 · model-switch
- 网页搜索 · web-search
- GIF 图片倒放 · reverse-gif

## QQ 互动测试脚本

将 [interaction-test.js](data/scripts/interaction-test.js) 装入 V2 的 `data/modules/` 目录并启用后，使用控制台配置的指令前缀。四条指令都作用于发起者所在的当前会话。

| 指令 | 成功时可观察到的效果 |
| --- | --- |
| 戳一戳我 | 当前账号戳发指令的人 |
| 回应我表情 | 在指令消息上贴一个 QQ 表情，Lagrange 请在群里测试 |
| 纯表情回应 | 单发一张原图，空库时用脚本内置的笑脸图 |
| 为我点赞、给我点赞 | 为请求者的 QQ 资料点一次赞并返回确认 |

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
├─ src/index.ts      # 入口，默认导出插件对象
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
3. push，Actions 会构建并发布
4. 想进市场：把 `https://raw.githubusercontent.com/<你>/<仓库>/main/data/modules/<模块>/package.json` 提交到插件市场的收录表

## 本地开发

可以在 VS Code 中打开插件目录、整个仓库或仓库的上级目录。编辑面板时，语言服务会从源文件向上找到 `client/tsconfig.json`。各插件通过 `extends` 使用仓库的 `tsconfig.panel.json`，可以在自己的配置里覆盖选项。构建时 React 由宿主提供。要把面板单独复制到另一个仓库，请一并带上共享配置和 `scripts/host-react.js`，或直接使用自带这两部分的 auto-reply 模板。

```bash
cd data/modules/playmusic
npm install
npm run build      # tsc → lib/
npm test
```

## 发版

改 `data/modules/<name>/package.json` 的 `version`，push 即可。CI 会先刷新 GitHub 分支 `plugin-api-latest` 上的 SDK，用它构建插件。发布成功后，脚本只提交仓库根目录的 `.aurabot/versions.json`，按包名记录版本、ZIP 地址、字节数和 SHA-256。市场按清单中的包名和版本查找对应记录。
