import { randomUUID } from 'node:crypto'
import type { Ctx, Target, RoomTimeline, RoomMemory, PersonaService } from '@aurabot/plugin-api'
import { Journal, type Entry } from './journal.js'
import { link } from './video.js'

const same = (a: Target, b: Target) =>
  a.platform === b.platform && a.botId === b.botId && a.type === b.type && a.id === b.id
function destination(value: unknown): value is Target {
  if (!value || typeof value !== 'object') return false
  const target = value as Partial<Target>
  return !!(
    typeof target.botId === 'string' &&
    target.botId &&
    typeof target.id === 'string' &&
    target.id &&
    typeof target.platform === 'string' &&
    target.platform &&
    ['private', 'group', 'channel'].includes(String(target.type))
  )
}

interface Group {
  id: string
  type: 'group' | 'channel'
  topics?: string
  vibe?: string
}
type Interests = {
  list(account: { platform: string; botId: string; selfId: string }): Group[]
}
function relevance(item: Entry, group: Group) {
  const text = (item.title + ' ' + item.desc).toLowerCase()
  const words = (group.topics || '').toLowerCase().split(/[^\p{L}\p{N}]+/u)
  return words.reduce((score, word) => {
    if (word.length < 2) return score
    if (text.includes(word)) return score + word.length
    for (let i = 0; i < word.length - 1; i++) if (text.includes(word.slice(i, i + 2))) score++
    return score
  }, 0)
}

export function sharing(
  ctx: Ctx,
  journal: Journal,
  active: () => boolean,
  account?: { platform: string; selfId: string },
) {
  const configured = (): Target[] =>
    Array.isArray(ctx.config.destinations)
      ? ctx.config.destinations
          .filter(destination)
          .filter(
            (t: Target) =>
              !account ||
              (t.platform === account.platform &&
                ctx.bots.get(t.botId, t.platform)?.selfId === account.selfId),
          )
      : []

  const onlineBot = () =>
    account &&
    ctx.bots
      .list()
      .find(
        (b) =>
          b.platform === account.platform && b.selfId === account.selfId && b.status === 'online',
      )
  const targets = (): Target[] => {
    const result = configured()
    if (result.some((t) => t.type === 'private')) return result
    const bot = onlineBot()
    if (bot) {
      const owners = ctx.root.config.owners
      for (const owner of Array.isArray(owners) ? owners : []) {
        if (
          owner.platform === bot.platform &&
          (!owner.botId || owner.botId === bot.id) &&
          owner.userId
        )
          result.push({
            platform: bot.platform,
            botId: bot.id,
            type: 'private',
            id: String(owner.userId),
          })
      }
    }
    return result
  }
  const allowed = (target: Target) => {
    const bot = onlineBot()
    if (!bot) return false
    const ids = String(ctx.config.groupWhitelist || '')
      .split(/[,，]/)
      .map((s) => s.trim())
      .filter(Boolean)
    return (
      ctx.config.shareToGroups === true &&
      (!ids.length || ids.includes(target.id)) &&
      ctx.accessOf({
        bot,
        authority: 1,
        type: 'group',
        channelId: target.id,
        userId: '',
      } as Parameters<Ctx['accessOf']>[0]) === 'whitelisted'
    )
  }
  async function selectGroup(item: Entry) {
    const bot = onlineBot()
    if (!bot) return
    const key = { platform: bot.platform, botId: bot.id, selfId: bot.selfId }
    const groups = new Map<string, Group>()
    for (const t of configured())
      if (t.type !== 'private' && t.botId === bot.id) groups.set(t.id, { type: t.type, id: t.id })
    if (typeof bot.getChannelList === 'function') {
      const channels = await bot.getChannelList('').catch(() => [])
      for (const channel of channels)
        if (channel.id && channel.type === 'text')
          groups.set(channel.id, {
            id: channel.id,
            type: channel.guildId === channel.id ? 'group' : 'channel',
          })
    }
    const requireKnown = groups.size > 0
    for (const group of ctx.get<Interests>('group-interests')?.list(key) || [])
      if (!requireKnown || groups.has(group.id)) groups.set(group.id, group)
    return Array.from(groups.values(), (g) => ({
      target: { platform: bot.platform, botId: bot.id, id: g.id, type: g.type },
      score: relevance(item, g) + Math.random(),
    }))
      .filter((x) => allowed(x.target))
      .sort((a, b) => b.score - a.score)[0]?.target
  }
  async function send(target: Target, item: Entry, selfId?: string, automatic = false) {
    if (
      !active() ||
      (automatic
        ? !allowed(target) || onlineBot()?.id !== target.botId
        : !targets().some((t) => same(t, target)))
    )
      throw Error('分享目标已变更')
    const bot = ctx.bots
      .list()
      .find((b) => b.id === target.botId && b.platform === target.platform && b.status === 'online')
    if (!bot) throw Error('目标 Bot 未上线')
    const senderId = bot.selfId
    if (selfId && senderId !== selfId) throw Error('原分享账号已变更，请重新提议')
    if (journal.hasShared(target, senderId, item)) return
    if (!journal.take('share', Number(ctx.config.shareLimit))) throw Error('已达每日分享上限')
    const message = [
      ctx.h('text', { content: [item.thought, item.title, link(item)].filter(Boolean).join('\n') }),
    ]
    if (item.cover) message.push(ctx.h.image(item.cover))
    const receipt =
      target.type === 'private'
        ? await bot.sendPrivateMessage(target.id, message)
        : await bot.sendMessage(target.id, message)
    if (!ctx.text.sent(receipt)) throw Error('发送失败')
    try {
      journal.recordDelivery(target, senderId, receipt, item, ctx.text.sent)
    } catch (error) {
      ctx.logger.warn('分享已送达，保存引用来源失败', error)
    }
    try {
      const card = ctx.get<PersonaService>('persona')?.current(target)
      const timeline = ctx.get<RoomTimeline>('room-timeline')
      if (!card || !timeline?.enabled()) return
      const text = '向会话分享了《' + item.title.slice(0, 120) + '》 ' + link(item)
      const { room } = timeline.read(target, senderId, card.id)
      await timeline.record(target, senderId, card.id, {
        role: 'assistant',
        speaker: card.name,
        text,
        at: Date.now(),
      })
      await ctx
        .get<RoomMemory>('room-memory')
        ?.remember(
          { room, persona: card.id, user: target.type === 'private' ? target.id : senderId },
          text,
        )
    } catch (error) {
      ctx.logger.warn('分享已送达，记录记忆失败', error)
    }
  }
  async function offer(item: Entry, allowGroup = true) {
    for (const target of targets()) {
      if (!active()) return
      if (target.type === 'private') {
        if (
          ctx.services.get('identity-directory')?.level({
            kind: 'user',
            id: String(target.id),
            platform: target.platform,
            botId: target.botId,
          }) >= 4
        )
          await send(target, item)
        continue
      }
      if (ctx.config.shareToGroups !== undefined) continue
      const queue = journal.pending()
      if (
        queue.length >= Number(ctx.config.queueLimit) ||
        queue.some((p) => p.item.bvid === item.bvid && same(p.target, target))
      )
        continue
      const id = randomUUID().slice(0, 8)
      journal.data.pending.push({
        id,
        selfId: account?.selfId ?? ctx.bots.get(target.botId, target.platform)?.selfId,
        item,
        target,
        expires: Date.now() + Math.max(1, Number(ctx.config.pendingHours)) * 3600000,
      })
      journal.save()
      for (const owner of targets().filter(
        (t) =>
          t.type === 'private' &&
          ctx.services
            .get('identity-directory')
            ?.level({ kind: 'user', id: String(t.id), platform: t.platform, botId: t.botId }) >= 4,
      )) {
        const account = ctx.bots.get(owner.botId, owner.platform)
        if (!account || account.status !== 'online') continue
        await account.sendPrivateMessage(
          owner.id,
          '待批分享 ' +
            id +
            ' · ' +
            item.title +
            ' → ' +
            target.platform +
            '/' +
            target.botId +
            '/' +
            target.id +
            '\n同意请回复「分享 ' +
            id +
            '」，取消请回复「跳过 ' +
            id +
            '」。',
        )
      }
    }
    if (allowGroup && active() && ctx.config.shareToGroups === true && item.thought) {
      const chosen = await selectGroup(item)
      if (chosen) {
        await send(chosen, item, account?.selfId, true)
        return true
      }
    }
    return false
  }
  const approving = new Set<string>()
  async function decide(id: string, accept: boolean) {
    const entry = journal.pending().find((p) => p.id === id)
    if (!entry) throw Error('审批已处理或过期')
    if (approving.has(id)) throw Error('正在处理这条分享')
    approving.add(id)
    try {
      if (accept) await send(entry.target, entry.item, entry.selfId)
      journal.remove(id)
      return { ok: true }
    } finally {
      approving.delete(id)
    }
  }
  if (!account)
    ctx.middleware(async (session, next) => {
      const match = /^(分享|跳过)\s+([a-f\d]{8})$/i.exec(session.content.trim())
      if (!match || session.type !== 'private' || !(session.authority >= 4)) return next()
      try {
        await decide(match[2], match[1] === '分享')
        await session.send('已处理 ' + match[2])
      } catch (e) {
        await session.send(e instanceof Error ? e.message : '处理失败')
      }
    })
  async function previewShare(target: Target, item: Entry) {
    if (!account || target.type !== 'group' || !allowed(target) || onlineBot()?.id !== target.botId)
      return '请先打开群分享，并核对群白名单和框架会话权限。'
    if (journal.hasShared(target, account.selfId, item)) return '这条内容已向该群分享过。'
    await send(target, item, account.selfId, true)
    return '已向群 ' + target.id + ' 发送《' + item.title + '》。'
  }
  return { offer, decide, previewShare }
}
