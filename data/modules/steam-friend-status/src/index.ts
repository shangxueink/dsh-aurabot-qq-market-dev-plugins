import { h } from 'aurabot'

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

export const toolNames = ['steam_subscription']
export const toolSummary = '查询已订阅 Steam 好友的游戏状态，管理群内游戏状态订阅。'

export const name = 'Steam 好友状态订阅'
export const inject = ['database', 'http', 'subscriptions']
export const usage =
  '在内置「订阅推送中心」按玩家调整接收范围。同一玩家开始、切换和结束游戏时共用连线，不影响其他玩家。先在此处填写 [Steam Web API Key](https://steamcommunity.com/dev/apikey)，不要在群里发送密钥。权限 4 可在群内说「订阅 Steam 好友码 123456 的游戏状态」，也可以发个人主页链接。主人可明确指定其他获准群。默认没有订阅，只有公开的游戏状态变化才会播报。'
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
type Room = { scope: string; platform: string; botId: string; selfId: string; groupId: string }
type Subscription = Room & {
  id: string
  steamId: string
  requestedBy: string
  steamName: string
  game: string
  gameId: string
  started: number
  revision?: number
}
declare module 'minato' {
  interface Tables {
    steam_game_subscription: Subscription
  }
}
const table = 'steam_game_subscription'
const group = (r: Room): Target => ({
  type: 'group',
  id: r.groupId,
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
  if (!old) return { headline: '开始玩 ' + p.game, detail: 'Steam 游戏状态更新' }
  if (!p.game) return { headline: '结束了 ' + old + duration, detail: '当前未显示正在玩的游戏' }
  return { headline: '切换到 ' + p.game, detail: '刚刚结束了 ' + old + duration }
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
      groupId: 'string',
      steamId: 'string',
      requestedBy: 'string',
      steamName: 'string',
      game: 'string',
      gameId: 'string',
      started: 'double',
      revision: 'double',
    },
    { primary: 'id', unique: [['scope', 'platform', 'botId', 'selfId', 'groupId', 'steamId']] },
  )
  const scope = ctx.instanceId
  const router = ctx.subscriptions!
  const playerId = (steamId: string) => 'steam:' + steamId
  router.register({
    name: 'Steam 好友状态',
    emptyHint: '先在群里说「订阅 Steam 好友码 123456 的游戏状态」，再刷新查看玩家。',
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
        entries.get(feature)!.origins.push({ ...group(row), selfId: row.selfId, binding: row.id })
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
    const bot = ctx.bots.get(r.botId, r.platform)
    return (
      active() &&
      bot?.status === 'online' &&
      bot.selfId === r.selfId &&
      ctx.accessOf({
        bot,
        type: 'group',
        userId: '',
        channelId: r.groupId,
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
  async function poll() {
    const records = (await db.get(table, { scope })).filter((r) => {
      const custom = router.configured(playerId(r.steamId))
      return custom === true || (custom === undefined && allowed(r))
    })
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
        const configured = router.configured(feature)
        if (configured === false) continue
        const groups = configured ? [rows] : rows.map((r) => [r])
        for (const batch of groups) {
          const row = batch.find((r) => change(r, p)) ?? batch[0]
          if (!configured && !allowed(row)) continue
          const update = change(row, p)
          const bindings = batch.map((r) => r.id)
          if (!update) {
            if (batch.some((r) => r.steamName !== p.name || p.gameId !== r.gameId))
              await db.set(table, { id: bindings }, { steamName: p.name, gameId: p.gameId })
            continue
          }
          const cacheKey = JSON.stringify([p.steamId, update])
          if (!cards.has(cacheKey))
            cards.set(
              cacheKey,
              await render(ctx, p, update.headline, update.detail).catch(() => undefined),
            )
          const card = cards.get(cacheKey)
          await serial(async () => {
            const [current] = await db.get(table, { id: row.id })
            if (
              !current ||
              !active() ||
              current.revision !== row.revision ||
              router.configured(feature) !== configured ||
              (configured === undefined && !allowed(current))
            )
              return
            const content =
              'Steam · ' +
              p.name +
              ' ' +
              update.headline +
              (row.game && p.game ? '，' + update.detail : '')
            const parts = [h.text(content)]
            if (card) parts.push(card)
            const revision = configured
              ? Math.min(...batch.map((r) => r.revision || 0))
              : current.revision
            const receipt = await router.publish({
              feature,
              source: { ...group(current), selfId: current.selfId },
              content: parts,
              key: JSON.stringify([
                configured ? row.steamId : row.id,
                revision,
                row.game,
                p.gameId,
                p.game,
              ]),
            })
            if (!receipt.ok) throw Error('平台未确认')
            await db.set(
              table,
              { id: configured && router.configured(feature) !== true ? [row.id] : bindings },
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

  async function manage(turn: Turn, args: Record<string, unknown>) {
    const target = turn.target
    const mid = String(args.messageId ?? '')
    const source = turn.sourceMessage?.(mid)
    if (
      !active() ||
      target?.type !== 'group' ||
      !turn.selfId ||
      !turn.session?.platformTurn ||
      !source?.userId
    )
      throw new Problem('请在群聊中使用本轮真实用户消息 ID。')
    const groupId = String(args.groupId || target.id).trim()
    const cross = groupId !== target.id
    const action = args.action
    if (
      !['subscribe', 'unsubscribe', 'list', 'status'].includes(String(action)) ||
      typeof action !== 'string'
    )
      throw new Problem('请选择订阅、退订、查看订阅或查询游戏状态。')
    const input = String(args.player ?? '').trim()
    const room = {
      scope,
      platform: target.platform,
      botId: target.botId,
      selfId: turn.selfId,
      groupId,
    }
    function check() {
      const msg = turn.sourceMessage?.(mid)
      if (
        !active() ||
        !turn.session?.platformTurn ||
        !msg ||
        msg.userId !== source?.userId ||
        msg.text !== source.text
      )
        throw new Problem('当前请求已失效。')
      if (!(Math.min(turn.session.authority, msg.authority) >= (cross ? 5 : 4)))
        throw new Problem(
          cross ? '只有主人可以指定其他群。' : '权限不足，管理本群 Steam 订阅需要权限 4 或以上。',
        )
      if (cross && !mentionsGroup(msg.text, groupId, input))
        throw new Problem('请在发言中明确提供目标群 ID。')
      if (action !== 'unsubscribe' && !allowed(room))
        throw new Problem('请确认机器人在线，且目标群可接收消息。')
    }
    check()
    const prefix = '群 ' + groupId
    if (action === 'list' || action === 'status') {
      const rows = await db.get(table, room)
      check()
      if (!rows.length) return prefix + ' 尚未订阅 Steam 玩家。'
      if (action === 'list')
        return (
          prefix +
          ' 的 Steam 订阅：\n' +
          rows.map((r) => r.steamName + ' · ' + r.steamId).join('\n')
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
      return prefix + ' 的 Steam 状态：\n' + lines.join('\n')
    }
    const identity = verifyInput(input, source.text)
    const steamId = identity.steamId ?? (await api.resolve(identity.vanity!))
    check()
    const query = { ...room, steamId }
    if (action === 'unsubscribe')
      return serial(async () => {
        const [row] = await db.get(table, query)
        check()
        if (!row) return prefix + ' 未订阅此玩家。'
        await db.remove(table, { id: row.id })
        return '已取消' + prefix + ' 对 ' + row.steamName + ' 的游戏状态订阅。'
      })
    const player = (await api.players([steamId])).get(steamId)
    if (!player) throw new Problem('未找到该玩家，请核对 Steam 个人主页或好友码。')
    if (!player.visible) throw new Problem('该玩家的 Steam 资料未公开，无法建立状态基线，未订阅。')
    return serial(async () => {
      const [row] = await db.get(table, query)
      check()
      if (row) return prefix + ' 已订阅 ' + player.name + '，无需重复添加。'
      await db.create(table, {
        ...query,
        id: randomUUID(),
        requestedBy: source.userId,
        steamName: player.name,
        game: player.game,
        gameId: player.gameId,
        started: 0,
        revision: Date.now(),
      })
      return (
        '已为' +
        prefix +
        ' 订阅 ' +
        player.name +
        '（' +
        steamId +
        '），' +
        summary(player) +
        '。后续游戏状态变化时播报。'
      )
    })
  }
  ctx.on('message', (s: Session) => {
    if (
      active() &&
      s.type === 'group' &&
      s.userId !== s.bot.selfId &&
      /steam|好友码/i.test(s.content) &&
      /订阅|取消|退订|推送|播报|提醒|关注|状态|在玩|绑定/.test(s.content)
    )
      ctx.requestTurn?.(s)
  })
  ctx.tool((turn: Turn): ToolSpec | null => {
    if (
      turn.target?.type !== 'group' ||
      !turn.session?.platformTurn ||
      !(turn.session.authority >= 4) ||
      !turn.selfId ||
      !active()
    )
      return null
    return {
      name: 'steam_subscription',
      description:
        '管理群里的 Steam 好友游戏状态订阅。仅根据本轮发言者明确要求操作，不能仅因分享链接就订阅。权限 4 管本群，5 可指定其他群。拒绝时如实说明。不要索要 API 密钥。',
      properties: {
        action: {
          type: 'string',
          enum: ['subscribe', 'unsubscribe', 'list', 'status'],
          description: '订阅、取消订阅、查看群订阅名单、查看订阅玩家当前游戏状态',
        },
        messageId: { type: 'string', description: '本轮提出要求的用户消息 ID' },
        player: {
          type: 'string',
          description:
            '订阅及退订必填。原样传用户提供的 Steam 个人主页链接、数字好友码或 SteamID64，不自行换算。',
        },
        groupId: {
          type: 'string',
          description: '默认省略表示本群，仅当主人明确指定其他群 ID 时填写。',
        },
      },
      required: ['action', 'messageId'],
      execute: (args) =>
        manage(turn, args).then(
          (message) => ({ ok: true, message }),
          (e) => ({
            ok: false,
            message:
              e instanceof Problem
                ? e.message
                : 'Steam 操作未确认，请检查网络与数据库，或查询订阅名单。',
          }),
        ),
    }
  })
}
