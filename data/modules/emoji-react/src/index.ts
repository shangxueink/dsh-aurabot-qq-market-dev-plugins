import type { Ctx, ToolContext } from '@aurabot/plugin-api'

export const toolNames = ['qq_react_message']

export const name = '表情回应'
export const usage =
  '在支持消息表情的 QQ 或 OneBot 会话中，说「给这条消息贴个 👍」。可以指定原消息 ID 和单个 emoji 或 QQ 表情编号。'

type Turn = ToolContext & {
  sourceMessage?: (id: string) => unknown
  session?: { messageId?: string; sourceMessage?: (id: string) => unknown }
}

function emojiId(value: unknown) {
  const input = String(value ?? '').trim()
  if (/^[1-9]\d{0,8}$/.test(input)) return input
  if (/^\p{Extended_Pictographic}\uFE0F?$/u.test(input)) return String(input.codePointAt(0))
  return ''
}
const fail = (message: string) => ({ ok: false, message })

export function apply(ctx: Ctx) {
  const attempts = new Map<string, Promise<{ ok: boolean; message: string }>>()
  ctx.tool((turn: Turn) => {
    const { target, session } = turn
    if (
      !target ||
      (session && 'platform' in session && session.platform !== target.platform) ||
      !['qq', 'onebot'].includes(target.platform) ||
      !['group', 'private'].includes(target.type)
    )
      return []
    const bot = ctx.bots.get(target.botId, target.platform)
    if (
      !bot ||
      bot.platform !== target.platform ||
      !bot.selfId ||
      (turn.selfId && turn.selfId !== bot.selfId)
    )
      return []
    const self = bot.selfId
    const live = () =>
      ctx.scope.isActive &&
      ctx.bots.get(target.botId, target.platform) === bot &&
      bot.selfId === self &&
      bot.status === 'online' &&
      bot.supports('reaction', target.type) &&
      (!bot.nativeActions ||
        bot.nativeActions.includes('set_msg_emoji_like') ||
        (target.type === 'group' && bot.nativeActions.includes('set_group_reaction')))
    if (!live()) return []
    return {
      name: 'qq_react_message',
      description:
        '对方想让你给某条消息贴表情时调用，使用原始消息 ID，成功后只回 [沉默]，不再发送文字或图片。',
      properties: {
        messageId: { type: 'string', description: '本会话原消息 ID，保留负号' },
        emoji: { type: 'string', description: '单个 emoji（例如 👍）或数字编号（例如 66）' },
      },
      required: ['messageId', 'emoji'],
      async execute({ messageId, emoji }) {
        const id = String(messageId ?? '').trim()
        const code = emojiId(emoji)
        if (!live()) return fail('机器人已切换或当前会话不支持回应')
        if (!id || id === '0' || id.length > 128 || !code)
          return fail('请指定有效消息 ID 和单个表情或数字编号')
        const key = JSON.stringify([
          target.platform,
          target.botId,
          self,
          target.type,
          target.id,
          id,
          code,
        ])
        const existing = attempts.get(key)
        if (existing) return existing
        const send = async () => {
          if (session?.messageId !== id && !(turn.sourceMessage ?? session?.sourceMessage)?.(id)) {
            try {
              const msg = await bot.getMessage(target.id, id)
              if (!msg || msg.channelId !== target.id || msg.channelType !== target.type)
                return fail('只能回应当前会话内的消息')
            } catch {
              return fail('无法核实原消息属于当前会话')
            }
          }
          if (!live()) return fail('机器人已离线或切换')
          try {
            await bot.createReaction(
              target.id,
              id,
              code,
              target.type === 'private' ? 'private' : 'group',
            )
            return { ok: true, message: '已贴表情，请保持沉默。' }
          } catch {
            return fail('平台未确认回应，请检查消息和编号是否可用')
          }
        }
        const pending = send()
        attempts.set(key, pending)
        if (attempts.size > 512) attempts.delete(attempts.keys().next().value!)
        const result = await pending
        if (!result.ok) attempts.delete(key)
        return result
      },
    }
  })
}
