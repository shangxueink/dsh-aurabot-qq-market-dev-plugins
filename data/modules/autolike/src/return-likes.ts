import type { Ctx, ConnectedBot } from '@aurabot/plugin-api'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs'
import { dirname } from 'node:path'

interface Voter {
  uin?: unknown
  user_id?: unknown
  latestTime?: unknown
  latest_time?: unknown
  count?: unknown
}
interface Profile {
  favoriteInfo?: { userInfos?: Voter[] }
  favorite_info?: { user_infos?: Voter[] }
}
interface State {
  day: string
  attempted: string[]
  seen: Record<string, number>
}

function available(bot: ConnectedBot) {
  if (!['qq', 'onebot'].includes(bot.platform) || bot.status !== 'online' || !bot.selfId)
    return false
  const protocol = 'protocol' in bot ? bot.protocol : undefined
  if (protocol && protocol !== 'onebot') return false
  if (bot.nativeActions)
    return ['send_like', 'get_profile_like'].every((a) => bot.nativeActions?.includes(a))
  return (
    protocol === 'onebot' ||
    bot.platform === 'onebot' ||
    Boolean(bot.replyElements?.['onebot:poke'])
  )
}

export function installReturnLikes(ctx: Ctx) {
  if (ctx.config?.autoReturn === false) return
  const running = new Set<string>()
  const warned = new Set<string>()
  const enabled = () =>
    ctx.scope.isActive &&
    ctx.root.config.enabled &&
    !ctx.root.config.debug &&
    ctx.config.autoReturn !== false
  async function scan(bot: ConnectedBot, only?: string) {
    if (!enabled()) return '自动回赞已关闭或处于调试模式。'
    let result = '未找到本人今天的新赞。没有时间戳时请再点赞并重新检查。'
    if (!available(bot) || ctx.configForBot?.(bot)?.autoReturn === false)
      return '当前实例未启用回赞或网关不支持查询。'
    const selfId = bot.selfId
    const key = createHash('sha256')
      .update(JSON.stringify([bot.platform, bot.id, selfId]))
      .digest('hex')
    const current = () =>
      enabled() &&
      ctx.bots.get(bot.id, bot.platform) === bot &&
      bot.selfId === selfId &&
      available(bot)
    if (running.has(key)) return '正在检查，请稍后再试。'
    running.add(key)
    try {
      const file = ctx.dataDir(key + '.json')
      const now = new Date(Date.now())
      const day = now.toDateString()
      const midnight = now.setHours(0, 0, 0, 0)
      let state: State = { day, attempted: [], seen: {} }
      try {
        const saved = JSON.parse(readFileSync(file, 'utf8')) as State
        if (saved.day === day) state = saved
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
      const persist = () => {
        mkdirSync(dirname(file), { recursive: true })
        writeFileSync(file + '.tmp', JSON.stringify(state))
        renameSync(file + '.tmp', file)
      }
      const response = await bot.internal<Profile>(
        'get_profile_like',
        { user_id: Number(selfId), start: 0, count: 50 },
        { timeoutMs: 10000 },
      )
      const rows = response?.favoriteInfo?.userInfos ?? response?.favorite_info?.user_infos
      if (!Array.isArray(rows)) throw Error('网关未返回点赞记录')
      const next: Record<string, number> = only ? { ...state.seen } : {}
      if (only && state.attempted.includes(only)) return '今天已尝试为你回赞，不重复发送。'
      for (const row of rows.slice(0, 50)) {
        if (!current() || new Date(Date.now()).toDateString() !== day) return
        const uid = String(row?.uin ?? row?.user_id ?? '')
        if (only && uid !== only) continue
        if (!/^[1-9]\d{4,11}$/.test(uid) || uid === selfId || state.attempted.includes(uid))
          continue
        const time = Number(row.latestTime ?? row.latest_time)
        const at = time > 1e12 ? time : time * 1000
        const count = Number(row.count)
        if (Number.isFinite(count)) next[uid] = count
        if (at > 0 ? at < midnight || at > Date.now() + 60000 : !(count > state.seen[uid])) continue
        state.attempted.push(uid)
        persist()
        const opts = { timeoutMs: 10000, retries: 0 }
        try {
          await bot.internal('send_like', { user_id: Number(uid), times: 1 }, opts)
          result = '已为你回赞一次。'
        } catch {
          result = '网关未确认，今天不会重复尝试。'
          ctx.logger.warn('回赞结果未获确认，今天不重复发送')
        }
      }
      state.seen = next
      persist()
      warned.delete(key)
      return result
    } catch {
      if (!warned.has(key))
        ctx.logger.warn('无法检查 QQ 点赞，请确认网关支持资料点赞查询且插件数据目录可读写')
      warned.add(key)
      return '无法检查点赞，请检查网关接口和数据目录。'
    } finally {
      running.delete(key)
    }
  }
  ctx.provide?.('profile-likes', {
    scanSelf(session: import('@aurabot/plugin-api').Session) {
      const bot = ctx.bots.get(session.bot.id, session.bot.platform)
      if (!bot || bot.selfId !== session.selfId || !(session.authority >= 5) || !session.userId)
        return '需要当前账号的主人。'
      return scan(bot, session.userId)
    },
  })
  ctx.setInterval(
    async () => {
      if (!enabled()) return
      await Promise.all(ctx.bots.list().map((bot) => scan(bot)))
    },
    300000,
    '检查 QQ 资料点赞',
  )
}
