export const name = 'QQ 互动测试'
export const description = '从当前会话测试戳一戳、消息贴表情、单发表情包和资料卡点赞。'
export const version = '1.0.0'
export const tags = ['QQ', 'OneBot', '测试']
export const usage = '使用当前指令前缀发送「戳一戳我」「回应我表情」「纯表情回应」「为我点赞」（也可说「给我点赞」）。纯表情回应使用当前机器人图库内最近收录的可用原图，空库使用内置笑脸图。'

const sampleImage = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAAqUlEQVR42u3Zuw2DMBRAUdahoGIBaFkiM1FSMhMzsAWSaQNFIgssPj5Xei2WT2GBKQpJkqSLWsY2/BoAAAC8u7r5hO/J7hAEAOBhAP08hTsPAAAA8tpwchAAAABELVhW3WaObuDo8wAAAAAAAAAA6QDC0G8m9YtN7HoAAAC49mMo9hA7+xAFAADAvS5E9hs8e8MAAABwKQoAAIB8/xX6OwwAgCRJkiT9bQVMZPVd1rtz0QAAAABJRU5ErkJggg=='

export function apply(ctx) {
  function command(name, description, run, alias) {
    const cmd = ctx.command(name).description(description)
    if (alias) cmd.alias(alias)
    cmd.action(async ({ session }) => {
      const bot = session.bot
      if (bot.platform !== 'qq' || !bot.replyElements?.['onebot:poke'])
        return session.send('这组指令需要在 QQ OneBot 会话里测试。')
      if (!['private', 'group'].includes(session.type) || !session.userId)
        return session.send('请在私聊或群聊中发送指令。')
      try {
        const feedback = await run(session)
        if (feedback) return session.send(feedback)
      } catch (error) {
        return session.send('平台未确认操作：' + (error instanceof Error ? error.message : String(error)))
      }
    })
  }

  command('戳一戳我', '戳一下当前发指令的人', async (session) => {
    await session.send([{ type: 'onebot:poke', attrs: { id: session.userId } }])
  })
  command('回应我表情', '给当前指令消息贴一个表情回应', async (session) => {
    if (!session.messageId) return '这条消息没有可回应的消息 ID。'
    await session.bot.createReaction(session.channelId, session.messageId, '66', session.type)
  })
  command('纯表情回应', '只发送当前账号图库的一张原始表情', async (session) => {
    if (!ctx.root.config.stickers?.enabled) return '请先开启表情包功能。'
    const store = ctx.get('stickers')?.of(session.bot)
    for (const item of (store?.library().items || []).slice().reverse()) {
      const element = store.elementFor(item)
      if (element) {
        await session.send([element])
        store.markUsed?.(item.md5)
        return
      }
    }
    await session.send([{ type: 'image', attrs: { url: sampleImage, sticker: true, alt: '[笑脸]' } }])
  })
  command('为我点赞', '为当前发指令的 QQ 资料卡点一个赞', async (session) => {
    const uid = Number(session.userId)
    if (!Number.isSafeInteger(uid) || uid < 1 || String(uid) !== session.userId)
      return '需要有效的请求者 QQ 号。'
    await session.bot.internal('send_like', { user_id: uid, times: 1 }, { retries: 0, timeoutMs: 10000 })
    return '已给你的 QQ 资料点了一个赞。'
  }, '给我点赞')
}
