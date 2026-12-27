import type { Ctx, Target, SubscriptionSubject } from 'aurabot'
import { Problem } from './steam.js'

import type {} from 'minato'

type Room = {
  scope: string
  platform: string
  botId: string
  selfId: string
  kind: Target['type']
  groupId: string
}
export type Subscription = Room & {
  id: string
  steamId: string
  requestedBy: string
  memberId?: string
  steamName: string
  game: string
  gameId: string
  started: number
  revision?: number
  mode?: 'all' | 'one'
}
declare module 'minato' {
  interface Tables {
    steam_game_subscription: Subscription
  }
}
export const table = 'steam_game_subscription'
export const recipient = (r: Room): Target => ({
  type: r.kind || 'group',
  id: !r.kind || r.kind === 'group' ? r.groupId : r.groupId.slice(r.kind.length + 1),
  botId: r.botId,
  platform: r.platform,
})
function priority(a: Subscription, b: Subscription) {
  return (
    (b.revision || 0) - (a.revision || 0) ||
    Number(!!b.memberId) - Number(!!a.memberId) ||
    a.id.localeCompare(b.id)
  )
}

export function distinct(rows: Subscription[], includeDuplicates = false) {
  const selected = new Map<string, Subscription>()
  for (const row of rows) {
    const key = JSON.stringify([
      row.platform,
      row.botId,
      row.selfId,
      row.kind || 'group',
      row.groupId,
      row.steamId,
    ])
    const current = selected.get(key)
    if (!current || priority(row, current) < 0) selected.set(key, row)
  }
  const result = [...selected.values()]
  if (includeDuplicates && result.length < rows.length) {
    const retained = new Set(result)
    result.push(...rows.filter((r) => !retained.has(r)))
  }
  return result
}

export function createSubscriptionStore(ctx: Ctx, db: NonNullable<Ctx['database']>) {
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
      steamId: 'string',
      requestedBy: 'string',
      memberId: { type: 'string', initial: '' },
      steamName: 'string',
      game: 'string',
      gameId: 'string',
      started: 'double',
      revision: 'double',
      mode: { type: 'string', initial: 'all' },
    },
    {
      primary: 'id',
      unique: [['scope', 'platform', 'botId', 'selfId', 'kind', 'groupId', 'steamId']],
    },
  )
  const instance = ctx.instanceUuid ?? ctx.instanceId
  async function subscriptions(steamId?: string) {
    return db.get(table, { scope: instance, ...(steamId ? { steamId } : {}) })
  }
  const router = ctx.subscriptions!
  const playerId = (steamId: string) => 'steam:' + steamId
  router.register({
    name: 'Steam 好友状态',
    emptyHint: '先在群里说「订阅 Steam 好友码 123456 的游戏状态」，再刷新查看玩家。',
    deduplicate({ feature, target, bindings, valid }) {
      return serial(async () => {
        const failed = { ok: false, removed: 0 }
        if (!valid() || bindings.length < 2 || !feature.startsWith('steam:')) return failed
        let removed = 0
        await db.withTransaction(async (tx) => {
          const query = {
            scope: instance,
            platform: target.platform,
            botId: target.botId,
            selfId: target.selfId,
            steamId: feature.slice('steam:'.length),
            groupId: target.type === 'group' ? target.id : target.type + ':' + target.id,
          }
          const rows = (await tx.get(table, query))
            .filter((r) => (r.kind || 'group') === target.type)
            .sort(priority)
          const expected = new Set(bindings)
          const members = new Set(rows.map((r) => r.memberId).filter(Boolean))
          if (
            expected.size !== bindings.length ||
            rows.length !== bindings.length ||
            !rows.every((r) => expected.delete(r.id) && allowed(r)) ||
            members.size > 1 ||
            new Set(rows.map((r) => r.mode || 'all')).size !== 1 ||
            !valid()
          )
            return
          const [keep, ...extra] = rows
          await tx.remove(table, { ...query, id: extra.map((r) => r.id) })
          if (!valid() || !allowed(keep)) throw new Problem('订阅请求已失效。')
          if (!keep.kind || (!keep.memberId && members.size))
            await tx.set(
              table,
              { ...query, id: keep.id },
              {
                kind: target.type,
                memberId: keep.memberId || [...members][0] || '',
              },
            )
          removed = extra.length
        })
        return { ok: removed > 0, removed }
      })
    },
    cancel({ feature, target, binding, valid }) {
      return serial(async () => {
        const scope = instance
        const [row] = await db.get(table, { scope, id: binding })
        const dest = row && recipient(row)
        if (
          !row ||
          !dest ||
          playerId(row.steamId) !== feature ||
          row.selfId !== target.selfId ||
          dest.type !== target.type ||
          dest.id !== target.id ||
          dest.botId !== target.botId ||
          dest.platform !== target.platform ||
          !allowed(row) ||
          !valid()
        )
          return { ok: false, message: '该玩家的原订阅已失效，未修改。' }
        await db.remove(table, { scope, id: binding })
        return {
          ok: true,
          message: '已取消本会话对 ' + row.steamName + '（' + row.steamId + '）的游戏状态播报。',
        }
      })
    },
    async features(id) {
      const entries = new Map<string, SubscriptionSubject>()
      const rows = await subscriptions(id?.slice('steam:'.length))
      for (const row of distinct(rows, true)) {
        const feature = playerId(row.steamId)
        if (id && id !== feature) continue
        if (!entries.has(feature))
          entries.set(feature, {
            id: feature,
            name: row.steamName || row.steamId,
            identity: 'SteamID64 ' + row.steamId,
            description: '开始、切换和结束游戏',
            origins: [],
          })
        entries.get(feature)!.origins.push({
          ...recipient(row),
          selfId: row.selfId,
          binding: row.id,
          mode: row.mode,
          memberId: row.memberId || undefined,
        })
      }
      return [...entries.values()]
    },
  })
  let chain = Promise.resolve()
  let stopped = false
  ctx.on('dispose', () => {
    stopped = true
    return chain
  })
  const active = () => !stopped && ctx.root.config.enabled && !ctx.root.config.debug
  function allowed(r: Room) {
    const target = recipient(r)
    const bot = ctx.bots.get(r.botId, r.platform)
    return (
      r.scope === instance && active() &&
      bot?.status === 'online' &&
      bot.selfId === r.selfId &&
      ctx.accessOf({
        bot,
        type: target.type,
        userId: target.type === 'private' ? target.id : '',
        channelId: target.id,
        authority: 1,
      } as Parameters<Ctx['accessOf']>[0]) === 'whitelisted'
    )
  }
  function serial<T>(fn: () => Promise<T>) {
    const task = chain.then(fn)
    chain = task.then(
      () => {},
      () => {},
    )
    return task
  }

  return { db, router, instance, active, serial, playerId, subscriptions, allowed }
}
