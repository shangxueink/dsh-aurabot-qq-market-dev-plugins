# TTS 服务

在当前插件所在的分组生成语音，供其他插件使用。合成过程不会向机器人或沙盒发消息。

启用本插件，并在调用方所在组或其祖先组中启用语音渲染器。多个分组可以分别提供 TTS 服务，每个分组只能注册一份同名服务。此版本需要支持 `ctx.renderer.renderOnly` 的 Canvas 框架。

```ts
import type { Ctx } from 'aurabot'

export const inject = ['tts']

export function apply(ctx: Ctx) {
  ctx.command('试听', async () => {
    const audio = await ctx.tts!.say('早上好')
    return audio
  })
}
```

命令返回音频元素后由调用方决定是否发送。直接使用 `ctx.tts!.render(text)` 时会返回所有音频元素，按祖先到本组排列，没有匹配时返回空数组。`say(text)` 只接受一个匹配的渲染器，匹配数量不符时在请求合成前报错。音频由目标适配器在实际发送时编码。
