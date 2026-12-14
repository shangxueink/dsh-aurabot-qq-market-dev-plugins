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
  type ToolSpec,
  type Target,
  type SubscriptionSubject,
  type Session,
} from 'aurabot'
import { steam, Problem, mentionsGroup, verifyInput, type Player } from './steam.js'
import { render } from './card.js'

export const toolNames = ['steam_subscription', 'steam_player_status']
export const toolSummary =
  '凭主页或好友码批量查询 Steam 玩家当前游戏状态，添加、查看或取消本机器人群聊和本人私聊的播报。'

export const name = 'Steam 好友状态订阅'
export const inject = ['database', 'http', 'subscriptions']
export const usage =
  '先填写 [Steam Web API Key](https://steamcommunity.com/dev/apikey)，不要在群里发送密钥。权限 4 及以上可 @机器人 说「把这两位 Steam 好友的游戏状态订阅到本群」，附上个人主页或好友码。也可以说「推送到群 123456」「发到我的私聊」「查看本群订阅」或「取消订阅」。只查询时说「这两个人现在在玩什么？」并附主页，不会创建订阅。只播报公开的游戏变化。同一来源订阅到多个群时，请明确选择全部推送、每次随机一群或只改到指定群。群主或权限 4 及以上的用户可直接引用一条播报说「以后别播这个了」，只取消当前群的这个来源。没有原消息时，可以先问「本群有哪些订阅？最近播报了什么？」'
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
function summary(player: Player) {
  if (!player.visible) return '资料未公开'
  return player.game ? '正在玩 ' + player.game : player.online ? '在线，未显示游戏' : '离线或隐身'
}
function change(row: Subscription, p: Player) {
  const old = row.game
  if (old === p.game && (!old || !p.gameId || !row.gameId || row.gameId === p.gameId)) return
  const minutes = row.started ? Math.floor((Date.now() - row.started) / 60000) : 0
  const duration = minutes > 0 ? '（约 ' + minutes + ' 分钟）' : ''
  if (!old) return '开始玩 ' + p.game
  if (!p.game) return '结束了 ' + old + duration
  return '切换到 ' + p.game + '，刚刚结束了 ' + old + duration
}
export function apply(ctx: Ctx) {
  const db = ctx.database!
  const api = steam(ctx)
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
  const scope = ctx.instanceId
  const router = ctx.subscriptions!
  const playerId = (steamId: string) => 'steam:' + steamId
  router.register({
    name: 'Steam 好友状态',
    emptyHint: '先在群里说「订阅 Steam 好友码 123456 的游戏状态」，再刷新查看玩家。',
    cancel({ feature, target, binding, valid }) {
      return serial(async () => {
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
      const rows = await db.get(
        table,
        id ? { scope, steamId: id.slice('steam:'.length) } : { scope },
      )
      for (const row of rows) {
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
        entries
          .get(feature)!
          .origins.push({ ...recipient(row), selfId: row.selfId, binding: row.id, mode: row.mode })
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
      active() &&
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
      else if (/浏览器服务未启用|浏览器服务已停用/.test(message))
        reason = '浏览器服务未启用'
      else if (/gaming\.png|unknown_avatar\.jpg/.test(message))
        reason = '卡片素材无法读取，请重新安装 Steam 插件'
      else if (/timeout|timed out|超时/i.test(message))
        reason = '浏览器启动或截图超时'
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
  async function poll() {
    const records = (await db.get(table, { scope })).filter(allowed)
    const byPlayer = new Map<string, Subscription[]>()
    for (const row of records) {
      if (!byPlayer.has(row.steamId)) byPlayer.set(row.steamId, [])
      byPlayer.get(row.steamId)!.push(row)
    }
    const ids = [...byPlayer.keys()]
    for (let start = 0; start < ids.length && active(); start += 100) {
      let players
      try {
        players = await api.players(ids.slice(start, start + 100))
      } catch (e) {
        ctx.logger.warn(
          e instanceof Problem ? e.message : 'Steam 状态查询失败，本批次等待下次检查。',
        )
        continue
      }
      const cards = new Map<string, Awaited<ReturnType<typeof render>>>()
      for (const [steamId, p] of players) {
        const rows = byPlayer.get(steamId)
        if (!rows?.length || !p.visible || !active()) continue
        const feature = playerId(steamId)
        const changed = rows.filter((row) => change(row, p) && allowed(row))
        const distribution = {
          event: JSON.stringify([
            p.gameId,
            p.game,
            changed.map((row) => [row.id, row.revision]).sort(),
          ]),
          candidates: changed.map((row) => row.id),
        }
        for (const row of rows) {
          if (!allowed(row)) continue
          const update = change(row, p)
          if (!update) {
            if (row.steamName !== p.name || p.gameId !== row.gameId)
              await db.set(table, { id: row.id }, { steamName: p.name, gameId: p.gameId })
            continue
          }
          const cacheKey = JSON.stringify([p.steamId, row.game])
          if (!cards.has(cacheKey)) cards.set(cacheKey, await renderCard(p, row.game))
          const card = cards.get(cacheKey)
          await serial(async () => {
            const [current] = await db.get(table, { id: row.id })
            if (
              !current ||
              !active() ||
              current.revision !== row.revision ||
              current.mode !== row.mode ||
              !allowed(current)
            )
              return
            const content = 'Steam · ' + p.name + ' ' + update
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
                started: p.game ? Date.now() : 0,
              },
            )
          }).catch(() => ctx.logger.warn('Steam 群播报未确认，将在下次检查时重新核对。'))
        }
      }
    }
  }
  let busy = false
  ctx.setInterval(
    async () => {
      if (!active() || busy || !String(ctx.config.SteamApiKey ?? '').trim()) return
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

  async function manage(turn: Turn, args: Record<string, unknown>, decide?: SubscriptionDecision) {
    const selection = await resolveSubscriptionTarget(ctx, turn, args)
    if (!selection.ok) throw new Problem(selection.message)
    const { request, target, selfId, label, valid } = selection
    const action = String(args.action)
    if (action === 'unsubscribe' && request.replyId)
      throw new Problem('引用播报请使用 subscription_cancel，只传当前请求的 messageId。')
    const room = {
      scope,
      platform: target.platform,
      botId: target.botId,
      selfId,
      groupId: target.type === 'group' ? target.id : target.type + ':' + target.id,
      kind: target.type,
    }
    function check() {
      if (!active() || !valid()) throw new Problem('当前请求已失效。')
    }
    check()
    if (!['list', 'subscribe', 'unsubscribe', 'status'].includes(action))
      throw new Problem('请选择有效操作。')
    const inputs = args.players ?? (args.player ? [args.player] : [])
    if (!Array.isArray(inputs) || inputs.length > 20 || (args.players && args.player))
      throw new Problem('一次最多提供 20 位玩家，请勿混用 player 和 players。')
    if (action === 'list' || (action === 'status' && !inputs.length)) {
      const rows = await db.get(table, room)
      check()
      if (!rows.length) return label + ' 尚未订阅 Steam 玩家。'
      if (action === 'list')
        return (
          label + ' 的 Steam 订阅：\n' + rows.map((r) => r.steamName + ' · ' + r.steamId).join('\n')
        )
      const lines: string[] = []
      for (let i = 0; i < rows.length; i += 100) {
        const batch = rows.slice(i, i + 100)
        const players = await api.players(batch.map((r) => r.steamId))
        check()
        for (const r of batch) {
          const p = players.get(r.steamId)
          lines.push((p?.name || r.steamName) + ' · ' + (p ? summary(p) : '暂时无法查询'))
        }
      }
      return label + ' 的 Steam 状态：\n' + lines.join('\n')
    }
    if (!inputs.length) throw new Problem('请提供 Steam 玩家主页或好友码。')
    const identities = inputs.map((value) => {
      const input = String(value).trim()
      if (
        args.groupId &&
        target.id !== turn.target?.id &&
        !mentionsGroup(request.text, target.id, input)
      )
        throw new Problem('请将好友码与目标群号分开写明。')
      return verifyInput(input, request.text)
    })
    const ids = new Set<string>()
    for (const identity of identities) {
      ids.add(identity.steamId ?? (await api.resolve(identity.vanity!)))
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
    const players = await api.players([...ids])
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
      const here = (r: Subscription) => r.kind === room.kind && r.groupId === room.groupId
      const existing = new Set(bound.filter(here).map((r) => r.steamId))
      const pool = bound.filter((r) => target.type !== 'private' && r.kind !== 'private')
      const others = pool.filter((r) => !here(r))
      const strategy =
        target.type === 'private'
          ? undefined
          : decide!(
              '该 Steam 玩家',
              JSON.stringify([[...ids].sort(), pool.map((r) => [r.id, r.mode]).sort()]),
              others.some((r) => !existing.has(r.steamId)),
            )
      check()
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
      return (
        label +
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
    if (
      active() &&
      s.userId !== s.bot.selfId &&
      (subscriptionReply(ctx, s) ||
        (/steam|好友码/i.test(s.content) &&
          /订阅|取消|退订|推送|播报|提醒|关注|状态|在玩|绑定/.test(s.content)))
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
    const execute = (args: Record<string, unknown>) =>
      (args.action === 'subscribe'
        ? subscriptionChange(ctx, turn, args, manage)
        : manage(turn, args)
      ).then(
        (message) => (typeof message === 'string' ? { ok: true, message } : message),
        (e) => ({
          ok: false,
          message:
            e instanceof Problem
              ? e.message
              : 'Steam 操作未确认，请检查网络与数据库，或查询订阅名单。',
        }),
      )
    return [
      {
        name: 'steam_subscription',
        description:
          '仅按用户明确要求添加、取消、列出 Steam 游戏播报订阅。权限 4 起，仅当前机器人。不要仅因分享链接就订阅。不要索要 API 密钥。',
        properties: {
          action: {
            type: 'string',
            enum: ['subscribe', 'unsubscribe', 'list'],
            description:
              '订阅、退订或列出订阅。首次订阅和退订必须提供玩家。确认多群策略时仍用 subscribe，无需重填玩家。',
          },
          ...subscriptionTargetFields,
          ...subscriptionStrategyFields(ctx, turn),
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
