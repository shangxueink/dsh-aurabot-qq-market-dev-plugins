# 说人话 · 系统提示词

在插件市场的「系统提示词」分类安装，启用后添加一行。左侧从在线机器人中单选，右侧多选 Markdown 文件。保存后应用到该适配器的私聊和群聊。绑定按平台和适配器实例保存，换号或暂时离线不会清除配置。

- human.md 提供中文表达规则和 20 组改写示例。
- nsfw-agents.md 是可独立选择的第二份提示词。

升级原「说人话」后，请为需要继续使用的机器人勾选 human.md。没有匹配行或未选择文件时不注入。重复行合并，每份文件只注入一次，顺序固定为上面列出的顺序。使用同一实例的多个群共享该选择。

文件在插件内的 data/ 目录。首次使用时读取，修改文件后重新加载插件。通过 ctx.prompt.section() 注册独立分区，不联网、不额外调用模型。选中的正文会进入模型请求，可能出现在宿主的请求记录中。请勿存放密钥。

## 说人话提示词来源

human.md 来自 [L2OI/human](https://github.com/L2OI/human) 的 [SKILL.md](https://github.com/L2OI/human/blob/ff24ecbf2338a3630b837cbe2fe67a2fe8917833/SKILL.md) 和 [references/rewrites.md](https://github.com/L2OI/human/blob/ff24ecbf2338a3630b837cbe2fe67a2fe8917833/references/rewrites.md)。合并时去掉技能文件的 YAML 元信息和指向示例的阅读提示，将示例完整放在正文后。插件在末尾补充适用范围，明确遇到不确定的事实先说明已知情况。

本目录的 MIT 许可适用于插件代码。提示词原文归原作者所有，所引用的版本未见单独的许可文件，公开分发前请确认授权。
