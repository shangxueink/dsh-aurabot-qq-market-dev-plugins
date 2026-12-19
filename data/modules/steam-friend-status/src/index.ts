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
import { randomUUID } from 'node:crypto'
import {
  Schema,
  type Ctx,
  type ToolContext,
  type ToolSourceMessage,
  type ToolSpec,
  type Target,
  type SubscriptionSubject,
  type Session,
} from 'aurabot'
import { steam, Problem, identity, mentionsGroup, verifyInput, type Player } from './steam.js'
import { friend, friendPages, render, renderFriends } from './card.js'
import { followups, friendCode, mine } from './followup.js'

export const toolNames = ['steam_subscription', 'steam_player_status', 'steam_group_friends']
export const toolSummary =
  '查看本群 Steam 好友列表图片，凭主页或好友码批量查询 Steam 玩家当前游戏状态，添加、查看或取消本机器人群聊和本人私聊的播报。'

export const name = 'Steam 好友状态订阅'
export const inject = ['database', 'http', 'subscriptions']
export const usage =
  '先填写 [Steam Web API Key](https://steamcommunity.com/dev/apikey)，不要在群里发送密钥。权限 4 及以上可 @机器人 说「把这两位 Steam 好友的游戏状态订阅到本群」，附上个人主页或好友码。也可以说「推送到群 123456」「发到我的私聊」「查看本群订阅」或「取消订阅」。在群内说「看看本群 Steam 好友列表」按游戏和在线状态分组查看所有已订阅玩家。只查询时说「这两个人现在在玩什么？」并附主页，不会创建订阅。只播报公开的游戏变化。说「订阅我的 Steam 好友码 123456」或「绑定 @群友 的 Steam 账号 123456」可按接收群的群名片播报，已有订阅也能补绑。同一来源订阅到多个群时，请明确选择全部推送、每次随机一群或只改到指定群。群主或权限 4 及以上的用户可直接引用一条播报说「以后别播这个了」，只取消当前群的这个来源。没有原消息时，可以先问「本群有哪些订阅？最近播报了什么？」'
export const config = Schema.object({
  SteamApiKey: Schema.string()
    .role('secret')
    .required()
    .title('Steam Web API Key')
    .description('Steam Web API Key，仅供后台查询公开玩家信息。'),
  interval: Schema.number()
    .min(10)
    .step(1)
    .default(60)
    .description('状态检查间隔（秒），没有可投递的订阅时不请求 Steam。'),
  broadcastWithImage: Schema.boolean()
    .default(true)
    .description('播报附带游戏状态卡片。未启用浏览器服务或渲染失败时只发文字。'),
})
type Turn = ToolContext
type Room = {
  scope: string
  platform: string
  botId: string
  selfId: string
  kind: Target['type']
  groupId: string
}
type Subscription = Room & {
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
const table = 'steam_game_subscription'
const recipient = (r: Room): Target => ({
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

function distinct(rows: Subscription[], includeDuplicates = false) {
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

function summary(player: Player) {
  if (!player.visible) return '资料未公开'
  return player.game ? '正在玩 ' + player.game : player.online ? '在线，未显示游戏' : '离线或隐身'
}
function change(row: Subscription, p: Player, observedAt: number) {
  const old = row.game
  if (old === p.game && (!old || !p.gameId || !row.gameId || row.gameId === p.gameId)) return
  const minutes = row.started ? Math.floor((observedAt - row.started) / 60000) : 0
  const hours = Math.floor(minutes / 60)
  const time = (hours ? hours + '小时' : '') + (minutes % 60 ? (minutes % 60) + '分钟' : '')
  const duration = minutes > 0 ? '，玩了 ' + time : ''
  const stopped = old ? '不玩 ' + old + ' 了' + duration : ''
  const started = p.game ? '开始玩 ' + p.game + ' 了' : ''
  return [stopped, started].filter(Boolean).join('，')
}

function binding(request: ToolSourceMessage, value: unknown, count: number, selfId: string, own: boolean) {
  if (value == null && (!own || count !== 1 || request.mentionIds?.length)) return
  if (count !== 1) throw new Problem('绑定群名片时，请一次只提供一个 Steam 玩家。')
  if (value == null || value === 'self') {
    if (!own) throw new Problem('群名片归属还不明确。若只是订阅可省略 memberId；需要绑定时简短问「这个是你的吗？」即可，不要求重复号码或固定句式。')
    return request.userId
  }
  if (value === 'none' && /解除绑定|解绑|取消绑定|使用\s*Steam\s*(?:昵称|名)/i.test(request.text))
    return ''
  if (typeof value === 'string' && value && value !== selfId && request.mentionIds?.includes(value))
    return value
  throw new Problem('绑定其他玩家时，请在原消息中直接 @ 对应的群友。')
}

export function apply(ctx: Ctx) {
  const db = ctx.database!
  const api = steam(ctx)
  const replies = followups(t => ctx.profileScope?.(t).partition || '')
  ctx.on('message-deleted', notice => replies.revoke(notice))
  ctx.on('message-updated', notice => replies.revoke(notice))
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
  const storage = (target: Target) => ctx.profileScope?.(target).storageKey ?? ctx.instanceId
  function scoped<T>(target: Target, fn: () => T): T {
    return ctx.withProfile ? ctx.withProfile(target, fn) : fn()
  }
  const scopes = () => ctx.storageScopes?.() ?? [ctx.instanceId]
  async function subscriptions(steamId?: string) {
    const keys = scopes()
    const rows = await db.get(table, { scope: keys.length === 1 ? keys[0] : keys, ...(steamId ? { steamId } : {}) })
    return rows.filter(r => r.scope === storage(recipient(r)))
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
            scope: storage(target),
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
        const scope = storage(target)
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
      r.scope === storage(target) && active() &&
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
  let lastCardWarning = ''
  let lastCardWarningAt = 0
  async function renderCard(player: Player, previousGame: string) {
    try {
      const card = await render(ctx, player, previousGame)
      if (card) lastCardWarning = ''
      return card
    } catch (error) {
      const message = error instanceof Error ? error.message : ''
      let reason = '渲染失败，请在「服务 → 浏览器」中测试服务'
      if (/debug_\d+\.default|浏览器依赖 debug/.test(message))
        reason = '浏览器依赖 debug 加载冲突，请更新 AuraBot 后重启 DSH'
      else if (/浏览器服务未启用|浏览器服务已停用/.test(message)) reason = '浏览器服务未启用'
      else if (/gaming\.png|unknown_avatar\.jpg/.test(message))
        reason = '卡片素材无法读取，请重新安装 Steam 插件'
      else if (/timeout|timed out|超时/i.test(message)) reason = '浏览器启动或截图超时'
      else if (/浏览器未安装|可执行|未找到浏览器|failed to launch/i.test(message))
        reason = '无法启动浏览器，请检查浏览器路径和运行权限'
      if (active() && (reason !== lastCardWarning || Date.now() - lastCardWarningAt >= 300000)) {
        lastCardWarning = reason
        lastCardWarningAt = Date.now()
        ctx.logger.warn('Steam 播报已降级为纯文本。' + reason + '。')
      }
      return undefined
    }
  }
  async function lookupGroupName(row: Subscription, deadline: AbortSignal) {
    if (deadline.aborted || !row.memberId || !allowed(row) || recipient(row).type !== 'group')
      return
    const bot = ctx.bots.get(row.botId, row.platform)
    if (!bot?.getGuildMember || bot.supportsApi?.('getGuildMember') === false) return
    let expire: () => void
    const timeout = new Promise<undefined>((resolve) => {
      expire = () => resolve(undefined)
      deadline.addEventListener('abort', expire, { once: true })
    })
    try {
      const member = await Promise.race([bot.getGuildMember(row.groupId, row.memberId), timeout])
      if (member?.user.id === row.memberId)
        return member.nick?.trim() || member.user.nick?.trim() || member.user.name?.trim()
    } catch {
      return undefined
    } finally {
      deadline.removeEventListener('abort', expire!)
    }
  }
  async function memberNames(rows: Subscription[]) {
    const groups = new Map<string, Subscription[]>()
    const result = new Map<string, string>()
    for (const row of rows) {
      if (!row.memberId || row.kind === 'private') continue
      const key = JSON.stringify([row.platform, row.botId])
      if (!groups.has(key)) groups.set(key, [])
      groups.get(key)!.push(row)
    }
    let deadline: AbortSignal | undefined
    for (const batch of groups.values()) {
      const { platform, botId } = batch[0]
      const ids = [...new Set(batch.map((r) => r.memberId!))]
      const users = await db.get('user', { platform, botId, kind: 'user', id: ids }, [
        'id',
        'channelNicknames',
      ])
      const names = new Map(users.map((user) => [user.id, user.channelNicknames]))
      for (const row of batch) {
        const target = recipient(row)
        const card = names
          .get(row.memberId!)
          ?.find((item) => item.type === target.type && item.channelId === target.id)
        const nickname =
          card?.nickname?.trim() ||
          (await lookupGroupName(row, (deadline ??= AbortSignal.timeout(3000))))
        if (nickname && nickname !== row.memberId) result.set(row.id, nickname)
      }
    }
    return result
  }

  async function poll() {
    const batches = new Map<string, Subscription[]>()
    for (const row of distinct((await subscriptions()).filter(allowed))) {
      const key = JSON.stringify([row.platform, row.botId, ctx.profileScope?.(recipient(row)).id])
      if (!batches.has(key)) batches.set(key, [])
      batches.get(key)!.push(row)
    }
    // 查询按方案走各自的密钥和代理。共用订阅库的同一事件只抽取一次投递目标。
    const candidates = new Map<string, Subscription[]>()
    const deliveries: Array<() => Promise<void>> = []
    for (const rows of batches.values()) {
      await scoped(recipient(rows[0]), async () => {
        if (String(ctx.config.SteamApiKey ?? '').trim()) await pollBatch(rows, candidates, deliveries)
      })
    }
    for (const deliver of deliveries) await deliver()
  }
  async function pollBatch(
    records: Subscription[],
    candidates: Map<string, Subscription[]>,
    deliveries: Array<() => Promise<void>>,
  ) {
    const byPlayer = new Map<string, Subscription[]>()
    for (const row of records) {
      if (!byPlayer.has(row.steamId)) byPlayer.set(row.steamId, [])
      byPlayer.get(row.steamId)!.push(row)
    }
    const ids = [...byPlayer.keys()]
    for (let start = 0; start < ids.length && active(); start += 100) {
      let players: Map<string, Player>
      try {
        players = await api.players(ids.slice(start, start + 100))
      } catch (e) {
        ctx.logger.warn(
          e instanceof Problem ? e.message : 'Steam 状态查询失败，本批次等待下次检查。',
        )
        continue
      }
      const observedAt = Date.now()
      const updates = new Map<string, string>()
      const changedRows: Subscription[] = []
      for (const [id, player] of players) {
        if (!player.visible) continue
        for (const row of byPlayer.get(id) ?? []) {
          const update = change(row, player, observedAt)
          if (!update || !allowed(row)) continue
          updates.set(row.id, update)
          changedRows.push(row)
        }
      }
      const eventKey = (row: Subscription, p: Player) =>
        JSON.stringify([row.scope, row.platform, row.botId, row.selfId, row.steamId, p.gameId, p.game])
      for (const row of changedRows) {
        const key = eventKey(row, players.get(row.steamId)!)
        if (!candidates.has(key)) candidates.set(key, [])
        candidates.get(key)!.push(row)
      }
      const target = recipient(records[0])
      const route = ctx.profileScope?.(target).id
      deliveries.push(() => scoped(target, async () => {
        if (route !== ctx.profileScope?.(target).id) return
        const names = await memberNames(changedRows)
        const cards = new Map<string, Awaited<ReturnType<typeof render>>>()
        for (const [steamId, p] of players) {
          const rows = byPlayer.get(steamId)
          if (!rows?.length || !p.visible || !active()) continue
          const feature = playerId(steamId)
          const changed = candidates.get(eventKey(rows[0], p)) ?? []
          const distribution = {
            event: JSON.stringify([
              p.gameId,
              p.game,
              changed.map((row) => [row.id, row.revision]).sort(),
            ]),
            candidates: changed.map((row) => row.id),
          }
          for (const row of rows) {
            if (!allowed(row) || ctx.profileScope?.(recipient(row)).id !== route) continue
            const update = updates.get(row.id)
            if (!update) {
              if (row.steamName !== p.name || p.gameId !== row.gameId)
                await db.set(table, { id: row.id }, { steamName: p.name, gameId: p.gameId })
              continue
            }
            const displayName = names.get(row.id) || p.name
            const cacheKey = JSON.stringify([p.steamId, row.game, displayName])
            if (!cards.has(cacheKey))
              cards.set(cacheKey, await renderCard({ ...p, name: displayName }, row.game))
            const card = cards.get(cacheKey)
            await serial(async () => {
              const [current] = await db.get(table, { id: row.id })
              if (
                !current ||
                !active() ||
                current.revision !== row.revision ||
                current.mode !== row.mode ||
                current.memberId !== row.memberId ||
                !allowed(current)
              )
                return
              const content = displayName + ' ' + update
              const parts = [h.text(content)]
              if (card) parts.push(card)
              const receipt = await router.publish({
                feature,
                distribution,
                source: { ...recipient(current), selfId: current.selfId },
                content: parts,
                key: JSON.stringify([row.id, current.revision, row.game, p.gameId, p.game]),
              })
              if (!receipt.ok) throw Error('平台未确认')
              await db.set(
                table,
                { id: row.id },
                {
                  steamName: p.name,
                  game: p.game,
                  gameId: p.gameId,
                  revision: Date.now(),
                  started: p.game ? observedAt : 0,
                },
              )
            }).catch(() => ctx.logger.warn('Steam 群播报未确认，将在下次检查时重新核对。'))
          }
        }
      }))
    }
  }
  let busy = false
  ctx.setInterval(
    async () => {
      if (!active() || busy) return
      busy = true
      try {
        await poll()
      } catch {
        ctx.logger.warn('Steam 订阅状态检查失败。')
      } finally {
        busy = false
      }
    },
    Math.max(10, Number(ctx.config.interval) || 60) * 1000,
    '检查 Steam 好友状态',
  )

  async function showFriends(turn: Turn, args: Record<string, unknown>) {
    if (turn.target?.type !== 'group' || Object.keys(args).some((k) => k !== 'messageId'))
      throw new Problem('好友列表只能在当前群查看。')
    const selection = await resolveSubscriptionTarget(ctx, turn, args)
    if (!selection.ok) throw new Problem(selection.message)
    const { target, selfId, valid } = selection
    const check = () => {
      if (!active() || !valid()) throw new Problem('当前群请求已失效。')
    }
    check()
    const rows = distinct(
      (
        await db.get(table, {
          scope: storage(target),
          platform: target.platform,
          botId: target.botId,
          selfId,
          groupId: target.id,
        })
      ).filter((r) => !r.kind || r.kind === 'group'),
    )
    check()
    if (!rows.length) return '本群尚未订阅 Steam 玩家。'
    const names = await memberNames(rows)
    const friends = []
    for (let i = 0; i < rows.length; i += 100) {
      check()
      const batch = rows.slice(i, i + 100)
      const players = await scoped(target, () => api.players(batch.map((r) => r.steamId)))
      for (const row of batch) {
        const p = players.get(row.steamId)
        friends.push(friend(names.get(row.id) || p?.name || row.steamName || row.steamId, p))
      }
    }
    const pages = friendPages(friends)
    for (const [index, page] of pages.entries()) {
      check()
      const title =
        '本群 · ' +
        rows.length +
        ' 人' +
        (pages.length > 1 ? ' · ' + (index + 1) + '/' + pages.length : '')
      let part
      try {
        part = await renderFriends(ctx, page, title)
      } catch {
        part = h.text(
          'Steam 好友列表 · ' +
            title +
            '\n' +
            page.map((f) => f.name + ' · ' + f.detail).join('\n'),
        )
      }
      check()
      const [receipt] = await ctx.broadcastTo([target], [part])
      if (!receipt?.ok)
        throw new Problem('好友列表第 ' + (index + 1) + ' 页发送未确认，请勿重复发送。')
    }
    return '已向本群发送 Steam 好友列表，共 ' + rows.length + ' 人。无需重复发送。'
  }

  async function manage(turn: Turn, args: Record<string, unknown>, decide?: SubscriptionDecision) {
    const selection = await resolveSubscriptionTarget(ctx, turn, args)
    if (!selection.ok) throw new Problem(selection.message)
    const { request, target, selfId, label, valid } = selection
    const action = String(args.action)
    if (action === 'unsubscribe' && request.replyId)
      throw new Problem('引用播报请使用 subscription_cancel，只传当前请求的 messageId。')
    const scope = storage(target)
    const room = {
      scope,
      platform: target.platform,
      botId: target.botId,
      selfId,
      groupId: target.type === 'group' ? target.id : target.type + ':' + target.id,
      kind: target.type,
    }
    const personal = action === 'subscribe' && target.type === 'group' &&
      turn.target?.type === 'group' && turn.target.id === target.id &&
      !request.mentionIds?.length && (args.memberId == null || args.memberId === 'self')
    const reply = personal ? replies.find(target, selfId, request, String(args.steamRequestId)) : undefined
    function check() {
      if (!active() || !valid() || scope !== storage(target) || (reply && !reply.valid())) throw new Problem('当前请求已失效。')
    }
    check()
    if (!['list', 'subscribe', 'unsubscribe', 'status'].includes(action))
      throw new Problem('请选择有效操作。')
    const provided = args.players ?? (args.player ? [args.player] : [])
    if (!Array.isArray(provided) || provided.length > 20 || (args.players && args.player))
      throw new Problem('一次最多提供 20 位玩家，请勿混用 player 和 players。')
    if (action === 'list' || (action === 'status' && !provided.length)) {
      const rows = distinct(await db.get(table, room))
      check()
      if (!rows.length) return label + ' 尚未订阅 Steam 玩家。'
      if (action === 'list')
        return (
          label + ' 的 Steam 订阅：\n' + rows.map((r) => r.steamName + ' · ' + r.steamId).join('\n')
        )
      const lines: string[] = []
      for (let i = 0; i < rows.length; i += 100) {
        const batch = rows.slice(i, i + 100)
        const players = await scoped(target, () => api.players(batch.map((r) => r.steamId)))
        check()
        for (const r of batch) {
          const p = players.get(r.steamId)
          lines.push((p?.name || r.steamName) + ' · ' + (p ? summary(p) : '暂时无法查询'))
        }
      }
      return label + ' 的 Steam 状态：\n' + lines.join('\n')
    }
    const own = !!reply || (!request.mentionIds?.length && mine(request.text))
    const code = reply?.code || (personal && own ? friendCode(request.text) : undefined)
    const inputs = code && provided.length <= 2 && provided.every(value => {
      const input = String(value).trim()
      return input === code || verifyInput(input, request.text).vanity
    }) ? [code] : provided
    if (!inputs.length) throw new Problem('请提供 Steam 玩家主页或好友码。')
    const identities = inputs.map((value) => {
      const input = String(value).trim()
      if (
        args.groupId &&
        target.id !== turn.target?.id &&
        !mentionsGroup(request.text, target.id, input)
      )
        throw new Problem('请将好友码与目标群号分开写明。')
      if (reply && inputs.length === 1 && input === reply.code) return identity(reply.code)
      return verifyInput(input, request.text)
    })
    const ids = new Set<string>()
    for (const identity of identities) {
      ids.add(identity.steamId ?? (await scoped(target, () => api.resolve(identity.vanity!))))
      check()
    }
    const query = { ...room, steamId: [...ids] }
    if (action === 'unsubscribe')
      return serial(async () => {
        const rows = await db.get(table, query)
        check()
        if (!rows.length) return label + ' 未订阅这些玩家。'
        await db.remove(table, { id: rows.map((r) => r.id) })
        return (
          '已取消' + label + ' 对 ' + rows.map((r) => r.steamName).join('、') + ' 的游戏状态订阅。'
        )
      })
    const memberId =
      action === 'subscribe' && target.type !== 'private'
        ? binding(request, args.memberId, inputs.length, selfId, own)
        : undefined
    const players = await scoped(target, () => api.players([...ids]))
    check()
    const lines = [...ids].map((id) => {
      const player = players.get(id)
      return player ? player.name + '（' + id + '）· ' + summary(player) : id + ' · 未找到'
    })
    if (action === 'status') return lines.join('\n')
    if ([...ids].some((id) => !players.get(id)?.visible))
      throw new Problem('有玩家未找到或资料未公开，本次均未添加。\n' + lines.join('\n'))
    return serial(async () => {
      const bound = await db.get(table, {
        scope,
        platform: target.platform,
        botId: target.botId,
        selfId,
        steamId: [...ids],
      })
      const here = (r: Subscription) =>
        (r.kind || 'group') === room.kind && r.groupId === room.groupId
      const existing = new Set(bound.filter(here).map((r) => r.steamId))
      if (memberId === '' && !existing.size) throw new Problem('当前会话尚未订阅这位玩家。')
      const pool = bound.filter((r) => target.type !== 'private' && r.kind !== 'private' && r.scope === storage(recipient(r)))
      const others = pool.filter((r) => !here(r))
      const strategy =
        target.type === 'private'
          ? undefined
          : decide!(
              '该 Steam 玩家',
              JSON.stringify([[...ids].sort(), pool.map((r) => [r.id, r.mode, r.memberId]).sort()]),
              others.some((r) => !existing.has(r.steamId)),
            )
      check()
      function existingMember(steamId: string) {
        const members = new Set(
          pool.filter((r) => r.steamId === steamId && r.memberId).map((r) => r.memberId),
        )
        return members.size === 1 ? [...members][0] : ''
      }
      const added = [...ids]
        .filter((id) => !existing.has(id))
        .map((steamId) => {
          const player = players.get(steamId)!
          return {
            ...room,
            steamId,
            id: randomUUID(),
            mode: strategy === 'one' ? ('one' as const) : ('all' as const),
            requestedBy: request.userId,
            memberId: memberId ?? existingMember(steamId) ?? '',
            steamName: player.name,
            game: player.game,
            gameId: player.gameId,
            started: 0,
            revision: Date.now(),
          }
        })
      check()
      await db.withTransaction(async (tx) => {
        if (added.length) await tx.upsert(table, added)
        if (memberId !== undefined && existing.size)
          await tx.set(table, query, { memberId, revision: Date.now() })
        if (strategy === 'replace' && others.length)
          await tx.remove(table, { id: others.map((r) => r.id) })
        if (strategy && pool.length) {
          const retained = strategy === 'replace' ? pool.filter(here) : pool
          if (retained.length)
            await tx.set(
              table,
              { id: retained.map((r) => r.id) },
              { mode: strategy === 'one' ? 'one' : 'all' },
            )
        }
        check()
      })
      reply?.done()
      return (
        label +
        (memberId === undefined
          ? ''
          : memberId
            ? ' 已绑定该玩家的群名片。'
            : ' 已改用 Steam 昵称。') +
        (strategy === 'one'
          ? ' 已设为随机选一。'
          : strategy === 'replace'
            ? ' 已更换推送群。'
            : strategy
              ? ' 已设为全部推送。'
              : '') +
        ' 已订阅，新增 ' +
        added.length +
        ' 位，已有 ' +
        existing.size +
        ' 位。\n' +
        lines.join('\n')
      )
    })
  }
  ctx.on('message', (s: Session) => {
    if (!active() || s.userId === s.bot.selfId) return
    const followup = replies.observe(s)
    if (
      subscriptionReply(ctx, s) || followup ||
      (/steam|好友码/i.test(s.content) &&
        /订阅|取消|退订|推送|播报|提醒|关注|状态|在玩|绑定|好友列表|好友名单|在线/.test(s.content))
    )
      ctx.requestTurn?.(s)
  })
  ctx.tool((turn: Turn): ToolSpec[] | null => {
    if (
      !turn.target ||
      !turn.session?.platformTurn ||
      !(turn.session.authority >= 4) ||
      !turn.selfId ||
      !active()
    )
      return null
    const playerFields = {
      player: {
        type: 'string',
        description: '单人可用，原样传 Steam 主页链接、好友码或 SteamID64。',
      },
      players: {
        type: 'array',
        items: { type: 'string' },
        minItems: 1,
        maxItems: 20,
        description:
          '同一条消息中的一个或多个 Steam 主页链接、好友码或 SteamID64，原样传入。与 player 二选一。',
      },
    }
    const respond = (task: ReturnType<typeof subscriptionChange>) =>
      task.then(
        (message) => (typeof message === 'string' ? { ok: true, message } : message),
        (e) => ({
          ok: false,
          message:
            e instanceof Problem
              ? e.message
              : 'Steam 操作未确认，请检查网络与数据库，或查询订阅名单。',
        }),
      )
    const execute = (args: Record<string, unknown>) =>
      respond(
        args.action === 'subscribe'
          // 多群策略确认时框架会替换 messageId，保留发起请求的消息 ID 用来校验分条补充。
          ? subscriptionChange(ctx, turn, { ...args, steamRequestId: args.messageId }, manage)
          : manage(turn, args),
      )
    const groupTools: ToolSpec[] =
      turn.target.type === 'group'
        ? [
            {
              name: 'steam_group_friends',
              description:
                '用户要看本群 Steam 好友列表或谁在线、谁在玩时调用。直接向本群发送所有订阅玩家分组状态图，无法渲染时发文字。无需重复发送。',
              properties: { messageId: subscriptionTargetFields.messageId },
              required: ['messageId'],
              execute: (args) => respond(showFriends(turn, args)),
            },
          ]
        : []
    return [
      ...groupTools,
      {
        name: 'steam_subscription',
        description:
          '仅按用户明确要求添加、取消、列出 Steam 游戏播报订阅。权限 4 起，仅当前机器人。仅分享链接不订阅。不要索要 API 密钥。本人同时提供自定义主页和好友码时优先传好友码。同一人分条补充或引用确认时，用最新回复的 messageId，可省略 player 让插件核对最近的好友码，不要求照念或重发。',
        properties: {
          action: {
            type: 'string',
            enum: ['subscribe', 'unsubscribe', 'list'],
            description:
              '订阅、退订或列出订阅。首次请求和退订须提供玩家。分条确认本人好友码或多群策略时仍用 subscribe，可省略玩家。',
          },
          ...subscriptionTargetFields,
          ...subscriptionStrategyFields(ctx, turn),
          memberId: {
            type: 'string',
            description:
              '仅单人群订阅时可用。「那我呢，我也要订阅」「是我的好友码」等本人表达填 self。绑定原消息中 @ 的群友时填该群友的平台 ID；解绑改用 Steam 昵称填 none。其余省略，代订不绑定发起人。已有订阅也用 subscribe 补绑或解绑，解绑保留订阅。',
          },
          ...playerFields,
        },
        required: ['action', 'messageId'],
        execute,
      },
      {
        name: 'steam_player_status',
        description:
          '只查当前正在玩的游戏，不写入订阅。可查本条消息提供的玩家，未指定玩家时查目标会话已订阅的所有玩家。',
        properties: { ...subscriptionTargetFields, ...playerFields },
        required: ['messageId'],
        execute: (args) => execute({ ...args, action: 'status' }),
      },
    ]
  })
}
