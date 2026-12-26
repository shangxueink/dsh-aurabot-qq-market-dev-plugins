import { installReturnLikes } from './return-likes.js'
import { Schema, type Ctx } from 'aurabot'

export const toolNames = ['qq_profile_like']

export const reusable = true
export const name = 'QQ 回赞'
export const usage =
  '可以请机器人给自己的 QQ 资料点赞。收到资料卡点赞事件时立即回赞，每人每天最多一次。网关支持查询时每 5 分钟补查漏掉的赞。'
export const config = Schema.object({
  autoReturn: Schema.boolean().default(true).description('是否自动回赞'),
})
export const reloadOnConfig = true

interface LikeResult {
  ok: boolean
  confirmed: number
  message: string
}

export function apply(ctx: Ctx) {
  installReturnLikes(ctx)
  const pending = new Map<string, Promise<LikeResult>>()
  const recent = new Map<string, LikeResult>()

  ctx.tool((turn) => {
    const { target } = turn
    if (
      !target ||
      !(target.platform === 'qq' || target.platform === 'onebot') ||
      (target.type !== 'private' && target.type !== 'group')
    )
      return []
    const bot = ctx.bots.get(target.botId, target.platform)
    if (
      !bot ||
      bot.status !== 'online' ||
      !bot.selfId ||
      (turn.selfId && turn.selfId !== bot.selfId)
    )
      return []
    const protocol = 'protocol' in bot ? bot.protocol : undefined
    if (protocol && protocol !== 'onebot') return []
    const supportsLike = () =>
      bot.nativeActions?.includes('send_like') ??
      (protocol === 'onebot' ||
        target.platform === 'onebot' ||
        Boolean(bot.replyElements?.['onebot:poke']))
    if (!supportsLike()) return []
    const selfId = bot.selfId
    const connected = () =>
      ctx.scope.isActive &&
      supportsLike() &&
      ctx.bots.get(target.botId, target.platform) === bot &&
      bot.status === 'online' &&
      bot.selfId === selfId

    const send = async (userId: string, times: number): Promise<LikeResult> => {
      let confirmed = 0
      while (confirmed < times) {
        if (!connected())
          return { ok: false, confirmed, message: `机器人连接已变化，已确认 ${confirmed} 个赞。` }
        const batch = Math.min(20, times - confirmed)
        try {
          const options = { timeoutMs: 10000, retries: 0 }
          await bot.internal('send_like', { user_id: Number(userId), times: batch }, options)
          confirmed += batch
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error)
          return {
            ok: false,
            confirmed,
            message: `已确认 ${confirmed} 个赞，本批未获确认：${reason}`,
          }
        }
      }
      return { ok: true, confirmed, message: `已给 QQ ${userId} 的资料点了 ${confirmed} 个赞。` }
    }

    return {
      name: 'qq_profile_like',
      description:
        '有人明确想让你给自己的 QQ 资料卡点赞或回赞时调用。群聊多人发言时，使用提出请求的那个人的 userId。从工具回执读取已确认的数量。',
      properties: {
        userId: { type: 'string', description: '请求者的 QQ 号，只有一个发言人时可省略。' },
        times: {
          type: 'integer',
          minimum: 1,
          maximum: 50,
          description: '点赞次数，默认 10，最多 50。',
        },
      },
      async execute({ userId, times = 10 }) {
        const fail = (message: string): LikeResult => ({ ok: false, confirmed: 0, message })
        if (!connected()) return fail('当前 QQ 账号已离线或切换。')
        const actors: string[] =
          'actors' in turn && typeof turn.actors === 'function'
            ? turn.actors()
            : ctx.chat.turnSenders(turn.sessionId)
        const senders = [...new Set(actors)]
        const session = turn.session
        if (
          !senders.length &&
          session &&
          'userId' in session &&
          typeof session.userId === 'string' &&
          session.userId
        )
          senders.push(session.userId)
        if (!senders.length && target.type === 'private') senders.push(target.id)
        const uid = userId ?? (senders.length === 1 ? senders[0] : undefined)
        if (
          typeof uid !== 'string' ||
          !senders.includes(uid) ||
          (target.type === 'private' && uid !== target.id)
        )
          return fail('请从本轮发言人中指定请求回赞的用户。')
        const id = Number(uid)
        if (!Number.isSafeInteger(id) || id <= 0 || String(id) !== uid || uid === selfId)
          return fail('需要有效的请求者 QQ 号。')
        if (!Number.isInteger(times) || times < 1 || times > 50)
          return fail('点赞次数应为 1 到 50 的整数。')

        const messageId =
          session && 'messageId' in session && typeof session.messageId === 'string'
            ? session.messageId
            : undefined
        const key = JSON.stringify([bot.id, selfId, target.type, target.id, uid, messageId || ''])
        const known = pending.get(key) ?? recent.get(key)
        if (known) return known
        const attempt = send(uid, times)
        pending.set(key, attempt)
        try {
          const result = await attempt
          if (messageId && messageId !== '0') {
            recent.set(key, result)
            if (recent.size > 512) recent.delete(recent.keys().next().value!)
          }
          return result
        } finally {
          pending.delete(key)
        }
      },
    }
  })
}
