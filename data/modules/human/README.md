# 说人话

为 AuraBot 的中文聊天补充表达规则和 20 组改写示例。比如问「在吗」，可以直接回「在，你说。」。角色的称呼、口吻、是否接话和消息格式继续由原有设置决定。

## 使用

在插件管理中启用「说人话」后，所有机器人共用这份规则，私聊、普通群聊和主人在群里的对话都会加载。建议新建会话对比效果。停用插件即可移除补充规则，无需改动人格文件。

插件在启动时读取一次 `assets/human.md`，用 `ctx.rule(markdown)` 注册到系统提示词。修改文件后请停用再启用。它会增加每次请求的系统提示词长度，不会额外调用模型或联网下载规则。实际措辞取决于模型和当前人格。

## 提示词来源

正文来自 [L2OI/human](https://github.com/L2OI/human) 的 [SKILL.md](https://github.com/L2OI/human/blob/ff24ecbf2338a3630b837cbe2fe67a2fe8917833/SKILL.md) 和 [references/rewrites.md](https://github.com/L2OI/human/blob/ff24ecbf2338a3630b837cbe2fe67a2fe8917833/references/rewrites.md)。合并时去掉技能文件的 YAML 元信息和指向示例的阅读提示，将示例完整放在正文后。插件在末尾补充适用范围，明确遇到不确定的事实先说明已知情况。

本目录的 MIT 许可适用于插件代码。提示词原文归原作者所有，所引用的版本未见单独的许可文件，公开分发前请确认授权。
