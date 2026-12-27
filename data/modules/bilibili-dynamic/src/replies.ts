import { subscriptionReply, type Ctx, type Session, type Target } from 'aurabot'
import type { openStore } from './store.js'

export function registerDynamicReplies(
  ctx: Ctx,
  store: Awaited<ReturnType<typeof openStore>>,
  active: () => boolean,
) {
  ctx.on(
    'chat/quote-source',
    ({ target, selfId, messageId }: { target: Target; selfId: string; messageId: string }) => {
      const s = store.quote(target, selfId, messageId)
      if (s)
        return {
          at: s.at,
          text:
            '哔哩哔哩动态订阅推送，作者 ' +
            s.author +
            '（UID ' +
            s.uid +
            '），动态 ' +
            s.dynamicId +
            '。如要求取消，使用 bili_dynamic(actions=unsubscribe) 并省略 uid。',
        }
    },
  )
  ctx.on('message', (session: Session) => {
    if (!active() || session.userId === session.bot.selfId) return
    if (subscriptionReply(ctx, session)) return void ctx.requestTurn?.(session)
    const text = session.content.trim()
    const replyId =
      session.quote?.id || session.elements?.find((el) => el.type === 'quote')?.attrs.id
    const quoted = replyId && store.quote(session.target, session.bot.selfId, String(replyId))
    if (
      (quoted && /取关|取消|别.{0,4}推|不要.{0,4}推|停推/.test(text)) ||
      (/订阅|取关|关注|推送/.test(text) &&
        /哔哩哔哩|B站|UID\s*[:：]?\s*\d+|博主.{0,12}动态|动态.{0,12}博主/i.test(text))
    )
      ctx.requestTurn?.(session)
  })
}
