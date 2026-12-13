import { h } from 'aurabot'

import type {} from 'minato'
import { createHash } from 'node:crypto'
import {
  Schema,
  type Ctx,
  type Session,
  type ToolContext,
  type ToolSpec,
  type Target,
} from 'aurabot'
import { clock, createShop, defaults } from './shop.js'

export const toolNames = [
  'roco_merchant_current',
  'roco_merchant_subscribe',
  'roco_merchant_unsubscribe',
  'roco_merchant_list',
]
export const toolSummary = ({ tools }: { tools: readonly string[] }) =>
  tools.includes('roco_merchant_subscribe')
    ? '查询洛克王国远行商人商品，查看、添加或取消群播报订阅。'
    : '查询洛克王国远行商人当前商品、价格与限购。'

export const name = '洛克王国购买订阅插件'
export const inject = ['database', 'http', 'subscriptions']
export const usage =
  '在内置「订阅推送中心」连接远行商人和接收目标即可开始推送，无需先在群聊订阅。只播报远行商人的在售商品。默认没有订阅群。权限等级 ≥ 4可在群里说「订阅本群的洛克王国远行商人播报」，也可查询或取消。主人可明确指定其他获准群，群 ID 可用 inspect 查看。'
export const config = Schema.object({
  preferredSource: Schema.union([
    Schema.const('arkmeng').description('洛克万事屋'),
    Schema.const('onebiji').description('好游快爆'),
  ])
    .default('arkmeng')
    .description('优先数据源，失败时自动尝试另一个来源。'),
  scheduleTimes: Schema.array(Schema.string())
    .default(defaults)
    .description(
      '北京时间，每轮最多发送一次。填写 08:00 至 23:59 之间的 HH:mm，清空可暂停定时推送。',
    ),
})
type Turn = ToolContext
type Group = {
  id: string
  scope: string
  platform: string
  botId: string
  selfId: string
  groupId: string
  lastRound: string
  since: number
}
declare module 'minato' {
  interface Tables {
    roco_merchant_subscription: Group
  }
}
const table = 'roco_merchant_subscription'
const refuse = (message: string) => ({ ok: false, message })
const done = (message: string) => ({ ok: true, message })
export function apply(ctx: Ctx) {
  const db = ctx.database!
  db.extend(
    table,
    {
      id: 'string',
      scope: 'string',
      platform: 'string',
      botId: 'string',
      selfId: 'string',
      groupId: 'string',
      lastRound: 'string',
      since: 'double',
    },
    { primary: 'id' },
  )
  const scope = ctx.instanceId
  const router = ctx.subscriptions!
  router.register({
    name: '洛克王国',
    features: [{ id: 'shop', name: '远行商人', description: '商店刷新后发布本轮在售商品' }],
    origins: async () =>
      (await db.get(table, { scope })).map((g) => ({
        platform: g.platform,
        botId: g.botId,
        selfId: g.selfId,
        type: 'group' as const,
        id: g.groupId,
      })),
  })
  let published = ''
  const shop = createShop(ctx)
  let chain = Promise.resolve()
  let stopped = false
  const active = () => !stopped && ctx.root.config.enabled && !ctx.root.config.debug
  ctx.on('dispose', () => {
    stopped = true
    return chain
  })
  function allowed(row: Group) {
    const bot = ctx.bots.get(row.botId, row.platform)
    if (!active() || !bot || bot.status !== 'online' || bot.selfId !== row.selfId) return
    if (
      ctx.accessOf({
        bot,
        type: 'group',
        channelId: row.groupId,
        userId: '',
        authority: 1,
      } as Parameters<Ctx['accessOf']>[0]) === 'whitelisted'
    )
      return bot
  }
  const times = new Set<number>()
  for (const value of ctx.config.scheduleTimes ?? defaults) {
    if (!/^(0[89]|1\d|2[0-3]):[0-5]\d$/.test(value)) {
      ctx.logger.warn('忽略无效商店播报时间：' + value)
      continue
    }
    const [hour, minute] = value.split(':').map(Number)
    times.add(hour * 60 + minute)
  }
  function serial<T>(fn: () => Promise<T>) {
    const result = chain.then(fn)
    chain = result.then(
      () => {},
      () => {},
    )
    return result
  }
  async function tick() {
    const now = Date.now()
    const round = clock(now)
    const due = [...times].filter(
      (time) =>
        time <= round.minute &&
        time + 10 > round.minute &&
        Math.floor(time / 240) === Math.floor(round.minute / 240),
    )
    if (!active() || !due.length) return
    const scheduled = Math.floor(now / 60000) * 60000 - (round.minute - Math.max(...due)) * 60000
    const configured = router.configured('shop')
    if (configured !== undefined) {
      if (!configured || published === round.key) return
      const result = await shop()
      if (!active() || result.key !== round.key || clock(Date.now()).key !== round.key) return
      const delivery = await router.publish({
        feature: 'shop',
        key: 'shop:' + round.key,
        content: [h.text(result.text)],
        expiresAt: scheduled + 600000,
      })
      if (delivery.ok) published = round.key
      return
    }
    const groups = (await db.get(table, { scope })).filter(
      (g) => g.lastRound !== round.key && g.since < scheduled + 60000 && allowed(g),
    )
    if (!groups.length) return
    const result = await shop()
    if (result.key !== round.key) return
    for (const g of groups)
      await serial(async () => {
        const [row] = await db.get(table, { id: g.id })
        if (
          !row ||
          row.since !== g.since ||
          row.lastRound === round.key ||
          clock(Date.now()).key !== round.key
        )
          return
        const bot = allowed(row)
        if (!bot) return
        try {
          const target: Target = {
            platform: row.platform,
            botId: row.botId,
            type: 'group',
            id: row.groupId,
          }
          const content = [h.text(result.text)]
          const receipt = await router.publish({
            feature: 'shop',
            source: { ...target, selfId: row.selfId },
            content,
            key: 'shop:' + round.key,
            expiresAt: scheduled + 600000,
          })
          if (!receipt?.ok) throw Error('未收到回执')
          await db.set(table, { id: row.id }, { lastRound: round.key })
        } catch {
          ctx.logger.warn('远行商人播报未确认，群 ' + row.groupId)
        }
      })
  }
  let busy = false
  ctx.setInterval(
    async () => {
      if (busy) return
      busy = true
      try {
        await tick()
      } catch {
        ctx.logger.warn('远行商人播报检查失败，将在本次播报窗口内重试。')
      } finally {
        busy = false
      }
    },
    30000,
    '检查商店播报窗口',
  )
  ctx.on('message', (session: Session) => {
    if (!active() || session.type !== 'group' || session.userId === session.bot.selfId) return
    if (
      /远行商人|流动商人|洛克王国/.test(session.content) &&
      /订阅|取消|推送|播报|提醒|在售|卖什么|商店/.test(session.content)
    )
      ctx.requestTurn?.(session)
  })
  function group(target: Target, selfId: string, groupId: string): Group {
    const { platform, botId } = target
    const id = createHash('sha256')
      .update(JSON.stringify([scope, platform, botId, selfId, groupId]))
      .digest('hex')
    return { id, scope, platform, botId, selfId, groupId, since: Date.now(), lastRound: '' }
  }
  async function manage(where: Turn, op: string, args: Record<string, unknown>) {
    const target = where.target
    const mid = String(args.messageId || '')
    const msg = where.sourceMessage?.(mid)
    if (
      !active() ||
      target?.type !== 'group' ||
      !where.selfId ||
      !where.session?.platformTurn ||
      !msg?.userId
    )
      return refuse('请在群聊中使用本轮用户的消息 ID。')
    const ids = String(args.groupIds ?? '').trim()
    const groups = ids ? [...new Set(ids.split(/[,，]/).map((s) => s.trim()))] : [target.id]
    const other = groups.filter((id) => id !== target.id)
    const authorized = () => {
      const current = where.sourceMessage?.(mid)
      return (
        active() &&
        where.session?.platformTurn &&
        current?.userId === msg.userId &&
        Math.min(where.session.authority, current.authority) >= (other.length ? 5 : 4)
      )
    }
    if (!authorized())
      return refuse(
        other.length
          ? '只有主人可以管理其他群的订阅。'
          : '你的权限等级不够哦，管理本群订阅需要权限 4 或以上。',
      )
    if (other.some((id) => !/^[-\w]{1,128}$/.test(id) || !msg.text.split(/[^\w-]+/).includes(id)))
      return refuse('请在本轮请求中明确写出每个目标群 ID。')
    const rows = groups.map((id) => group(target, where.selfId!, id))
    const keys = rows.map((g) => g.id)
    const existing = await db.get(table, { id: keys })
    if (!authorized()) return refuse('权限或会话已变更。')
    if (op === 'list')
      return done(
        rows
          .map(
            (row) =>
              '群 ' + row.groupId + (existing.some((g) => g.id === row.id) ? ' 已订阅' : ' 未订阅'),
          )
          .join('、'),
      )
    if (op === 'unsubscribe') {
      if (existing.length) await db.remove(table, { id: keys })
      return done('已移除 ' + existing.length + ' 个群的远行商人播报订阅。')
    }
    if (rows.some((row) => !allowed(row)))
      return refuse('请确认机器人在线、所有目标群均允许接收消息。本次未添加订阅。')
    const added = rows.filter((row) => !existing.some((g) => g.id === row.id))
    if (added.length) await db.upsert(table, added)
    return done(
      '群 ' + groups.join('、') + ' 已订阅远行商人播报，本次新增 ' + added.length + ' 个群。',
    )
  }
  ctx.tool((where: Turn) => {
    if (where.target?.type !== 'group' || !where.session?.platformTurn || !active()) return null
    const tool = (op: string, desc: string): ToolSpec => ({
      name: 'roco_merchant_' + op,
      description:
        desc + '。仅按用户明确要求操作。权限 4 管本群，5 可明确指定其他群。权限不足时如实说明。',
      properties: {
        messageId: { type: 'string', description: '本轮提出请求的用户消息 ID' },
        groupIds: {
          type: 'string',
          description: '默认省略表示本群。只有主人明确指定时填写目标群 ID，多个用逗号分隔。',
        },
      },
      required: ['messageId'],
      execute: (args) =>
        serial(() => manage(where, op, args)).catch(() =>
          refuse('订阅数据库操作未确认，请查询订阅状态。'),
        ),
    })
    const current: ToolSpec = {
      name: 'roco_merchant_current',
      description: '查询洛克王国远行商人当前的商品、价格与限购，不更改订阅，不代购。',
      properties: {},
      required: [],
      execute: async () => {
        if (!active() || !where.session?.platformTurn) return refuse('请在群中询问。')
        if (clock(Date.now()).index < 1) return done('远行商人当前休息，北京时间 08:00 开始营业。')
        try {
          return done((await shop()).text)
        } catch {
          return refuse('暂时无法确认本轮商品，请稍后再试。')
        }
      },
    }
    if (!where.selfId || !(where.session.authority >= 4)) return [current]
    return [
      current,
      tool('subscribe', '为群添加洛克王国远行商人商品列表定时播报'),
      tool('unsubscribe', '取消群内的洛克王国远行商人播报'),
      tool('list', '查询本群或指定群的远行商人订阅状态'),
    ]
  })
}
