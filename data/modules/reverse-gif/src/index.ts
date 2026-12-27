import { Schema, h, type Context, type Element } from 'aurabot'
import { maxBytes, reverseGif } from './gif.js'

export const toolNames = ['reverse_gif']
export const toolSummary = '倒放 GIF 并直接发送到当前会话，不返回本地文件。'

export const reusable = false
export const name = 'GIF 图片倒放'
export const usage =
  '先确认 **FFmpeg** 服务可用。默认通过 AI 工具倒放 GIF。手动启用指令后，在聊天里发送 `倒放GIF`，收到提示后于一分钟内发一张 GIF，机器人会发回倒放后的动图。'

export const Config = Schema.object({
  commandEnabled: Schema.boolean().default(false).title('是否注册指令'),
  toolEnabled: Schema.boolean().default(true).title('是否注册 AI 工具'),
})

async function readImage(ctx: Context, image: Element) {
  const src = String(image?.attrs.url || image?.attrs.file || '')
  const inline = /^(?:data:image\/[\w.+-]+;base64,|base64:\/\/)/i.exec(src)
  if (inline) {
    if (Buffer.byteLength(src.slice(inline[0].length), 'base64') > maxBytes)
      throw Error('GIF 超过 16 MB。')
    return Buffer.from(src.slice(inline[0].length), 'base64')
  }
  if (/^https?:\/\//i.test(src)) return ctx.media.download(src, maxBytes)
  throw Error('平台未提供可读取的原图，请重新发送 GIF 原图。')
}

export function apply(ctx: Context) {
  let rendering = 0
  async function render(image: Element) {
    const service = ctx.ffmpeg
    if (!service?.path()) throw Error('请先在控制台启用并配置 FFmpeg。')
    if (rendering >= 2) throw Error('有动图正在处理，请稍后再试。')
    rendering++
    try {
      const gif = await reverseGif(service, await readImage(ctx, image))
      return h.image('data:image/gif;base64,' + gif.toString('base64'), { sticker: true })
    } finally {
      rendering--
    }
  }
  function reason(error: unknown) {
    const text = error instanceof Error ? error.message : ''
    return /^(请先|有动图|GIF 超过|这张 GIF|这是一张|图片不是|动图过大|平台未提供|暂不支持|输出帧数|FFmpeg 无法)/.test(
      text,
    )
      ? text
      : '处理失败，请确认原图可以下载、FFmpeg 可以运行。'
  }
  if (ctx.config.commandEnabled === true) {
    ctx
      .command('倒放GIF')
      .description('把下一条 GIF 动图倒放并以图片发回')
      .action(async ({ session }) => {
        if (ctx.config.commandEnabled !== true) return
        if (!ctx.ffmpeg?.path()) return session.send('请先在控制台启用并配置 FFmpeg。')
        const reply = await session.prompt(60000, { question: '请发送动图', elements: true })
        if (!reply) return
        const image = h.select(reply, 'image')[0]
        if (!image) return session.send('这个不是动图哦，请重新触发指令。')
        try {
          await session.send(await render(image))
        } catch (error) {
          if (ctx.scope.isActive) await session.send(reason(error))
        }
      })
  }
  ctx.tool(({ target }) => {
    if (ctx.config.toolEnabled === false || !target || !ctx.ffmpeg?.path()) return []
    const bot = ctx.bots.get(target.botId, target.platform)
    if (!bot || bot.status !== 'online' || !bot.supports('image', target.type)) return []
    const self = bot.selfId
    const current = () => ctx.config.toolEnabled !== false && ctx.scope.isActive && bot.status === 'online' && bot.selfId === self &&
      ctx.bots.get(target.botId, target.platform) === bot && bot.supports('image', target.type)
    return ctx.defineTool({
      name: 'reverse_gif',
      description: '倒放用户提供的 GIF 原图并把结果作为图片发送到当前聊天。',
      properties: { url: { type: 'string', description: '用户提供的 GIF 原图 URL' } },
      required: ['url'],
      async execute({ url }) {
        try {
          if (!current()) return { ok: false, message: '账号或图片发送能力已变化' }
          const image = await render(h.image(String(url)))
          if (!current()) return { ok: false, message: '账号或图片发送能力已变化' }
          const receipt =
            target.type === 'private'
              ? await bot.sendPrivateMessage(target.id, image)
              : await bot.sendMessage(target.id, image)
          const sent = ctx.text.sent(receipt)
          return { ok: sent, message: sent ? '已发送倒放动图' : '发送失败' }
        } catch (error) {
          return { ok: false, message: reason(error) }
        }
      },
    })
  })
}
