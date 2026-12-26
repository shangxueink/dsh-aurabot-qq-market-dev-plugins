import type { Ctx, Element, TtsFacade } from 'aurabot'

export const name = 'TTS 服务'
export const toolNames: string[] = []
export const reusable = true
export const usage = '需要同组或上级分组启用语音渲染器。提供 ctx.tts.render 和 ctx.tts.say，只合成，不发消息。'

export function apply(ctx: Ctx) {
  if (!ctx.renderer?.renderOnly) throw Error('请升级到支持内容渲染的 Canvas 版本')
  async function synthesize(text: string, singleVoice: boolean) {
    if (typeof text !== 'string' || !text.trim()) throw Error('请提供朗读文本')
    const input = ctx.h('voice', { text })
    const nodes = await ctx.renderer.renderOnly(input, { singleVoice })
    return nodes.filter((node: Element) => node.type === 'voice')
  }
  const service: TtsFacade = {
    render: text => synthesize(text, false),
    async say(text) {
      const [audio] = await synthesize(text, true)
      if (!audio) throw Error('没有合成语音')
      return audio
    },
  }
  ctx.provide('tts', service)
}
