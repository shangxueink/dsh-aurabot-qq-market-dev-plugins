import {
  h,
  resolveSubscriptionTarget,
  subscriptionTargetFields,
  subscriptionChange,
  subscriptionReply,
  subscriptionStrategyFields,
  type SubscriptionDecision,
} from 'aurabot'

import type {} from 'minato'
import { createHash, randomUUID } from 'node:crypto'
import {
  Schema,
  type Ctx,
  type Session,
  type SubscriptionSelection,
  type ToolContext,
  type ToolSpec,
  type Target,
} from 'aurabot'
import { render } from './card.js'
import { clock, createShop, defaults } from './shop.js'

export const toolNames = [
  'roco_merchant_current',
  'roco_merchant_subscribe',
  'roco_merchant_unsubscribe',
  'roco_merchant_list',
]
export const toolSummary = ({ tools }: { tools: readonly string[] }) =>
  tools.includes('roco_merchant_subscribe')
    ? '查询洛克王国远行商人商品，查看、添加或取消群聊和本人私聊播报订阅。'
    : '查询洛克王国远行商人当前商品、价格与限购。'

export const name = '洛克王国购买订阅插件'
export const inject = ['database', 'http', 'subscriptions']
export const usage =
  '权限 4 及以上可在群里 @机器人 说「在本群开启洛克王国商店播报」。也可以指定当前机器人的白名单群或说「发到我的私聊」。说「取消本群商店播报」即可退订。查询「商店现在卖什么」不会添加订阅。在订阅推送中心查看接收范围。同一来源订阅到多个群时，请明确选择全部推送、每次随机一群或只改到指定群。群主或权限 4 及以上的用户可直接引用一条播报说「以后别播这个了」，只取消当前群的这个来源。没有原消息时，可以先问「本群有哪些订阅？最近播报了什么？」'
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
  kind: Target['type']
  groupId: string
  lastRound: string
  since: number
  binding?: string
  mode?: 'all' | 'one'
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
      kind: { type: 'string', initial: 'group' },
      groupId: 'string',
      lastRound: 'string',
      since: 'double',
      binding: 'string',
      mode: { type: 'string', initial: 'all' },
    },
    { primary: 'id' },
  )
  const storage = (target: Target) => ctx.profileScope?.(target).storageKey ?? ctx.instanceId
  function scoped<T>(target: Target, fn: () => T): T {
    return ctx.withProfile ? ctx.withProfile(target, fn) : fn()
  }
  const scopes = () => ctx.storageScopes?.() ?? [ctx.instanceId]
  const recipient = (row: Group): Target => ({
    platform: row.platform, botId: row.botId, type: row.kind || 'group', id: row.groupId,
  })
  async function subscriptions() {
    const keys = scopes()
    const rows = await db.get(table, { scope: keys.length === 1 ? keys[0] : keys })
    return rows.filter(g => g.scope === storage(recipient(g)))
  }
  const router = ctx.subscriptions!
  router.register({
    name: '洛克王国',
    features: [{ id: 'shop', name: '远行商人', description: '商店刷新后发布本轮在售商品' }],
    cancel({ feature, target, binding, valid }) {
      return serial(async () => {
        const { id, scope } = group(target, target.selfId, target.id)
        const [row] = await db.get(table, { scope, id })
        if (
          feature !== 'shop' ||
          !row ||
          (row.binding || String(row.since)) !== binding ||
          !allowed(row) ||
          !valid()
        )
          return refuse('商店的原订阅已失效，未修改。')
        await db.remove(table, { scope, id })
        return done('已取消本会话的洛克王国远行商人播报。')
      })
    },
    origins: async () =>
      (await subscriptions()).map((g) => ({
        platform: g.platform,
        botId: g.botId,
        selfId: g.selfId,
        type: g.kind || 'group',
        mode: g.mode,
        binding: g.binding || String(g.since),
        id: g.groupId,
      })),
  })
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
    if (row.scope !== storage(recipient(row)) || !active() || !bot || bot.status !== 'online' || bot.selfId !== row.selfId) return
    if (
      ctx.accessOf({
        bot,
        type: row.kind || 'group',
        channelId: row.groupId,
        userId: row.kind === 'private' ? row.groupId : '',
        authority: 1,
      } as Parameters<Ctx['accessOf']>[0]) === 'whitelisted'
    )
      return bot
  }
  function timesForProfile() {
    const times = new Set<number>()
    for (const value of ctx.config.scheduleTimes ?? defaults) {
      if (!/^(0[89]|1\d|2[0-3]):[0-5]\d$/.test(value)) {
        ctx.logger.warn('忽略无效商店播报时间：' + value)
        continue
      }
      const [hour, minute] = value.split(':').map(Number)
      times.add(hour * 60 + minute)
    }
    return times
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
    if (!active()) return
    const batches = new Map<string, Group[]>()
    for (const row of await subscriptions()) {
      if (row.lastRound === round.key || !allowed(row)) continue
      const key = JSON.stringify([row.platform, row.botId, ctx.profileScope?.(recipient(row)).id])
      if (!batches.has(key)) batches.set(key, [])
      batches.get(key)!.push(row)
    }
    const candidates = new Map<string, string[]>()
    const pending = []
    for (const rows of batches.values()) {
      const batch = scoped(recipient(rows[0]), () => dueBatch(rows, now, round))
      if (!batch) continue
      pending.push(batch)
      const scope = batch.groups[0].scope
      if (!candidates.has(scope)) candidates.set(scope, [])
      for (const g of batch.groups) candidates.get(scope)!.push(g.binding || String(g.since))
    }
    for (const { groups, scheduled } of pending) {
      await scoped(recipient(groups[0]), () =>
        tickBatch(groups, scheduled, round, candidates.get(groups[0].scope)!),
      ).catch(() => ctx.logger.warn('远行商人播报检查失败，将在本次播报窗口内重试。'))
    }
  }
  function dueBatch(rows: Group[], now: number, round: ReturnType<typeof clock>) {
    const due = [...timesForProfile()].filter(
      (time) =>
        time <= round.minute &&
        time + 10 > round.minute &&
        Math.floor(time / 240) === Math.floor(round.minute / 240),
    )
    if (!active() || !due.length) return
    const scheduled = Math.floor(now / 60000) * 60000 - (round.minute - Math.max(...due)) * 60000
    const groups = rows.filter(
      (g) => g.lastRound !== round.key && g.since < scheduled + 60000 && allowed(g),
    )
    if (groups.length) return { groups, scheduled }
  }
  async function tickBatch(groups: Group[], scheduled: number, round: ReturnType<typeof clock>, candidates: string[]) {
    const result = await shop()
    if (result.key !== round.key) return
    const card = await render(ctx, result).catch(() => {
      ctx.logger.warn('商店卡片渲染失败，本轮使用文字播报。')
      return undefined
    })
    const distribution = {
      event: groups[0].scope === ctx.instanceId ? round.key : JSON.stringify([groups[0].scope, round.key]),
      candidates,
    }
    for (const g of groups)
      await serial(async () => {
        const [row] = await db.get(table, { id: g.id })
        if (
          !row ||
          row.since !== g.since ||
          row.binding !== g.binding ||
          row.mode !== g.mode ||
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
            type: row.kind || 'group',
            id: row.groupId,
          }
          const content =
            card && bot.supports?.('image', target.type) !== false ? [card] : [h.text(result.text)]
          const receipt = await router.publish({
            feature: 'shop',
            distribution,
            source: { ...target, selfId: row.selfId },
            content,
            key: 'shop:' + distribution.event,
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
    if (!active() || session.userId === session.bot.selfId) return
    if (subscriptionReply(ctx, session)) return void ctx.requestTurn?.(session)
    if (
      /远行商人|流动商人|洛克王国/.test(session.content) &&
      /订阅|取消|推送|播报|提醒|在售|卖什么|商店/.test(session.content)
    )
      ctx.requestTurn?.(session)
  })
  function group(target: Target, selfId: string, groupId: string): Group {
    const { platform, botId } = target
    const scope = storage({ ...target, id: groupId })
    const id = createHash('sha256')
      .update(
        JSON.stringify([
          scope,
          platform,
          botId,
          selfId,
          groupId,
          ...(target.type === 'group' ? [] : [target.type]),
        ]),
      )
      .digest('hex')
    return {
      id,
      scope,
      platform,
      botId,
      selfId,
      kind: target.type,
      groupId,
      since: Date.now(),
      binding: randomUUID(),
      lastRound: '',
    }
  }
  async function manage(
    where: Turn,
    op: string,
    args: Record<string, unknown>,
    decide?: SubscriptionDecision,
  ) {
    if (!active()) return refuse('插件已停用。')
    const ids = String(args.groupIds ?? '').trim()
    if (ids && args.groupId) return refuse('请只填写一种群号参数。')
    const groups = ids ? [...new Set(ids.split(/[,，]/).map((s) => s.trim()))] : [args.groupId]
    if (groups.length > 20 || (ids && groups.includes('')))
      return refuse('请提供 1 到 20 个有效群号。')
    const selections: SubscriptionSelection[] = []
    for (const groupId of groups) {
      const selected = await resolveSubscriptionTarget(ctx, where, { ...args, groupId })
      if (!selected.ok) return refuse(selected.message)
      if (op === 'unsubscribe' && selected.request.replyId)
        return refuse('引用播报请使用 subscription_cancel，只传当前请求的 messageId。')
      selections.push(selected)
    }
    const authorized = () => active() && selections.every((s) => s.valid())
    const rows = selections.map((s) => group(s.target, s.selfId, s.target.id))
    const keys = rows.map((g) => g.id)
    const existing = await db.get(table, { id: keys })
    if (!authorized()) return refuse('权限或会话已变更。')
    if (op === 'list')
      return done(
        rows
          .map(
            (row, i) =>
              selections[i].label + (existing.some((g) => g.id === row.id) ? ' 已订阅' : ' 未订阅'),
          )
          .join('、'),
      )
    if (op === 'unsubscribe') {
      if (existing.length) await db.remove(table, { id: keys })
      return done('已移除 ' + existing.length + ' 个会话的远行商人播报订阅。')
    }
    if (rows.some((row) => !allowed(row)))
      return refuse('请确认机器人在线、所有目标群均允许接收消息。本次未添加订阅。')
    const added = rows.filter((row) => !existing.some((g) => g.id === row.id))
    const { botId, platform, selfId, scope } = rows[0]
    if (rows.some(r => r.scope !== scope)) return refuse('目标群使用不同的独立订阅库，请分别订阅。')
    const pool = (await db.get(table, { scope, botId, platform, selfId })).filter(
      (g) => g.kind !== 'private' && g.scope === storage(recipient(g)),
    )
    const others = pool.filter((g) => !keys.includes(g.id))
    const strategy =
      rows[0].kind === 'private'
        ? undefined
        : decide!(
            '远行商人播报',
            JSON.stringify(pool.map((g) => [g.id, g.binding, g.mode]).sort()),
            added.length > 0 && (others.length > 0 || rows.length > 1),
          )
    if (strategy === 'one') for (const row of added) row.mode = 'one'
    await db.withTransaction(async (tx) => {
      if (added.length) await tx.upsert(table, added)
      if (strategy === 'replace' && others.length)
        await tx.remove(table, { id: others.map((g) => g.id) })
      if (strategy && pool.length) {
        const retained = strategy === 'replace' ? existing : pool
        if (retained.length)
          await tx.set(
            table,
            { id: retained.map((g) => g.id) },
            { mode: strategy === 'one' ? 'one' : 'all' },
          )
      }
      if (!authorized()) throw Error('请求已失效')
    })
    return done(
      selections.map((s) => s.label).join('、') +
        (strategy === 'replace'
          ? ' 已更换目标。'
          : strategy === 'one'
            ? ' 每次随机一处。'
            : strategy
              ? ' 全部推送。'
              : '') +
        ' 已订阅远行商人播报，本次新增 ' +
        added.length +
        ' 个会话。',
    )
  }
  ctx.tool((where: Turn) => {
    if (!where.target || !where.session?.platformTurn || !active()) return null
    const tool = (op: string, desc: string): ToolSpec => ({
      name: 'roco_merchant_' + op,
      description:
        desc +
        '。仅按用户明确要求操作。权限 4 起可管理当前机器人上的群或本人私聊。权限不足时如实说明。',
      properties: {
        ...subscriptionTargetFields,
        ...(op === 'subscribe' ? subscriptionStrategyFields(ctx, where) : {}),
        groupIds: {
          type: 'string',
          description: '多个目标群号用逗号分隔，不与 groupId 混用。',
        },
      },
      required: ['messageId'],
      execute: (args) =>
        serial(() =>
          op === 'subscribe'
            ? subscriptionChange(ctx, where, args, (turn, input, decide) =>
                manage(turn, op, input, decide),
              )
            : manage(where, op, args),
        ).catch(() => refuse('订阅数据库操作未确认，请查询订阅状态。')),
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
      tool('subscribe', '订阅洛克王国远行商人商品列表定时播报'),
      tool('unsubscribe', '取消目标会话的洛克王国远行商人播报'),
      tool('list', '查询目标会话的远行商人订阅状态'),
    ]
  })
}
