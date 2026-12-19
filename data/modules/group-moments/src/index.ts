import type { Ctx, Target, ToolContext } from 'aurabot'
import { capture, type Line } from './card.js'

export const inject = ['puppeteer']
export const name = '群聊黑历史'
export const toolNames = ['capture_group_moment']
export const toolSummary = '群聊接梗，按本群真实消息 ID 制作手机聊天截图发回本群。'
export const usage =
  '只在群聊中启用。可说「把刚才这段截个图」。仅截取最近十分钟内一至六条连续发言，收到撤回或编辑通知后移除，每群每分钟最多一张。'
const prompt =
  '群聊黑历史：大家主动演小剧场、玩评论区反转时，可以顺势追问一句，例如「然后呢，你当时原话怎么说的？」。碰上自嘲名场面，偶尔接一句「已收录」并调用 capture_group_moment 截下本群原话，成功后再说截到了。保留前因和反转，别断章取义。有人拒绝、在认真求助或涉及隐私和羞辱时不截图，不诱导泄露秘密。'
const roomKey = (t: Target, self: string) =>
  JSON.stringify([t.platform, t.botId, self, t.type, t.id])
type Room = { title: string; lines: Line[]; sent: number; busy: boolean }
const ttl = 10 * 60000

export function apply(ctx: Ctx) {
  const scopedRoom = (t: Target, self: string) =>
    JSON.stringify([roomKey(t, self), ctx.profileScope?.(t).partition || ''])
  const rooms = new Map<string, Room>()
  const fresh = (l: Line) => Date.now() - l.at <= ttl
  ctx.setInterval(() => {
    for (const [key, room] of rooms) {
      room.lines = room.lines.filter(fresh)
      if (!room.lines.length && !room.busy && Date.now() - room.sent >= 60000) rooms.delete(key)
    }
  }, 60000)
  ctx.prompt.section('moments', ({ target }) => (target?.type === 'group' ? prompt : ''))
  ctx.on('message', (s) => {
    const { target, bot, messageId: id, userId: uid } = s
    if (target?.type !== 'group' || !id || id === '0' || !uid || !bot.selfId || uid === bot.selfId)
      return
    const key = scopedRoom(target, bot.selfId)
    const room: Room = rooms.get(key) || { title: '', lines: [], sent: 0, busy: false }
    if (room.lines.some((l) => l.id === id)) return
    const text = s.elements
      .map((el) =>
        el.type === 'text'
          ? String(el.attrs.content ?? '')
          : el.type === 'at'
            ? '@' + String(el.attrs.name || el.attrs.id || '群友')
            : el.type === 'quote'
              ? ''
              : '[附件]',
      )
      .join('')
      .trim()
    room.title = s.channelName || room.title
    room.lines.push({
      id,
      uid,
      name: (s.userName || uid).slice(0, 48),
      text: text.length <= 400 ? text : '',
      at: s.timestamp || Date.now(),
    })
    if (room.lines.length > 80) room.lines.shift()
    rooms.delete(key)
    rooms.set(key, room)
    if (rooms.size > 128) rooms.delete(rooms.keys().next().value!)
  })
  for (const event of ['message-deleted', 'message-updated'] as const)
    ctx.on(event, (e) => {
      if (!e.channelId || !e.messageId) return
      const key = roomKey(
        { platform: e.platform, botId: e.botId, type: 'group', id: e.channelId },
        e.selfId,
      )
      // A withdrawal also invalidates the previous profile after a binding change.
      for (const [scoped, room] of rooms)
        if (JSON.parse(scoped)[0] === key) room.lines = room.lines.filter((l) => l.id !== e.messageId)
    })
  ctx.tool(({ target, selfId }: ToolContext) => {
    if (!target || target.type !== 'group') return []
    const bot = ctx.bots.get(target.botId, target.platform)
    if (!bot?.selfId || (selfId && bot.selfId !== selfId)) return []
    const self = bot.selfId
    const key = scopedRoom(target, self)
    return {
      name: toolNames[0],
      description:
        '用本群一条或多条连续原话生成手机聊天摘录，直接发送到本群。只用消息的实际 ID，首尾之间的消息会一并保留。不可用于私密内容。',
      properties: {
        messageIds: {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
          maxItems: 6,
          description: '按时间顺序的消息 ID，单条传一个',
        },
      },
      required: ['messageIds'],
      async execute({ messageIds: ids }) {
        const room = rooms.get(key)
        if (!room || !Array.isArray(ids) || !ids.length || ids.length > 6)
          return { ok: false, message: '请核对本群最近的消息 ID' }
        const positions = ids.map((id) => room.lines.findIndex((l) => l.id === id))
        if (positions.some((i, n) => i < 0 || (n > 0 && i <= positions[n - 1])))
          return { ok: false, message: '消息已失效或顺序不对' }
        const lines = room.lines.slice(positions[0], positions.at(-1)! + 1)
        const valid = () =>
          ctx.scope.isActive &&
          ctx.bots.get(target.botId, target.platform) === bot &&
          bot.selfId === self &&
          bot.status === 'online' &&
          key === scopedRoom(target, self) && rooms.get(key) === room &&
          lines.every((l) => l.text && fresh(l) && room.lines.includes(l))
        if (!valid() || lines.length > 6 || lines.reduce((n, l) => n + l.text.length, 0) > 700)
          return { ok: false, message: '消息过长、已失效或不在本群' }
        if (room.busy || Date.now() - room.sent < 60000)
          return { ok: false, message: '本群正在截图或刚刚发过' }
        room.busy = true
        try {
          const image = await capture(ctx, lines, room.title)
          if (!valid()) return { ok: false, message: '账号或原消息已变化，取消发送' }
          const receipt = await bot.sendMessage(target.id, [image])
          if (!ctx.text.sent(receipt)) return { ok: false, message: '未确认送达' }
          room.sent = Date.now()
          return { ok: true, message: '已发回本群，无需重发' }
        } catch (err) {
          ctx.logger.warn('群聊截图失败', err)
          return { ok: false, message: '未能完成截图，请检查浏览器和图片发送能力' }
        } finally {
          room.busy = false
        }
      },
    }
  })
}
