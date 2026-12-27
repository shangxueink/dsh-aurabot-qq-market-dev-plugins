import { h, resolveSubscriptionTarget, type Ctx, type ToolContext } from 'aurabot'
import { type steam, Problem, type Player } from './steam.js'
import { friend, friendPages, render, renderFriends } from './card.js'
import {
  table,
  recipient,
  distinct,
  type createSubscriptionStore,
  type Subscription,
} from './subscriptions.js'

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

export function startPolling(
  ctx: Ctx,
  store: ReturnType<typeof createSubscriptionStore>,
  api: ReturnType<typeof steam>,
) {
  const { db, router, instance, active, serial, playerId, subscriptions, allowed } = store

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
      const key = JSON.stringify([row.platform, row.botId, row.selfId])
      if (!batches.has(key)) batches.set(key, [])
      batches.get(key)!.push(row)
    }
    const candidates = new Map<string, Subscription[]>()
    const deliveries: Array<() => Promise<void>> = []
    for (const rows of batches.values()) {
      if (String(ctx.config.SteamApiKey ?? '').trim()) await pollBatch(rows, candidates, deliveries)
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
      deliveries.push(async () => {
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
            if (!allowed(row)) continue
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
      })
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

  async function showFriends(turn: ToolContext, args: Record<string, unknown>) {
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
          scope: instance,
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
      const players = await api.players(batch.map((r) => r.steamId))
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

  return showFriends
}
