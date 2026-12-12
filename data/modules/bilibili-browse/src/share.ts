import type { Ctx, Target, RoomTimeline, RoomMemory, PersonaService } from 'aurabot'
import { Journal, type Entry } from './journal.js'
import { link } from './video.js'
import { ranges } from './settings.js'
import type { Account } from './migration.js'
import { robotKey, type schedule } from './schedule.js'

type Robot = NonNullable<ReturnType<ReturnType<typeof schedule>['selected']>>
type Member = { platform: string; botId?: string; id: string }
type Person = { qq: string; affinity?: number; tags?: string[]; text?: string; stale?: boolean }
type Profiles = {
  forBot(bot: Member | { platform: string; botId: string }): {
    personaOverview(): Person[]
    dislikes?(id: string): boolean
  }
}
type Group = { id: string; type: 'group' | 'channel'; topics?: string; vibe?: string }
type Interests = { list(account: { platform: string; botId: string; selfId: string }): Group[] }
const same = (a: Target, b: Target) =>
  a.platform === b.platform && a.botId === b.botId && a.id === b.id && a.type === b.type
const matches = (b: Robot, row: { platform: string; botId?: string }) =>
  (row.platform === b.platform || row.platform === '*') && (!row.botId || row.botId === b.id)
export function recipients(ctx: Ctx, bot: Robot): Target[] {
  const root = ctx.root.config
  const enabled: string[] = ctx.config.pushTo ?? [ranges[0]]
  const targets: Target[] = []
  const add = (id: string, type: 'private' | 'group', owner = false) => {
    if (!id || id.includes('*') || (type === 'private' && id === bot.selfId)) return
    if (bot.supports && !bot.supports('text', type)) return
    const target = { platform: bot.platform, botId: bot.id, type, id }
    const access = ctx.accessOf({
      bot,
      authority: owner ? 5 : 1,
      type,
      channelId: id,
      userId: type === 'private' ? id : '',
    })
    if (access !== 'whitelisted' && !(owner && access === 'owner')) return
    if (!targets.some((t) => same(t, target))) targets.push(target)
  }
  const owners = new Set<string>()
  for (const row of root.owners || []) {
    if (row.platform !== bot.platform || !matches(bot, row) || row.role === 4 || !row.userId)
      continue
    const id = String(row.userId)
    owners.add(id)
    const level = ctx.services
      .get('identity-directory')
      ?.level({ kind: 'user', platform: bot.platform, botId: bot.id, id })
    if (enabled.includes(ranges[0]) && (level === undefined || level >= 4)) add(id, 'private', true)
  }
  const gate = root.inboundAccess
  if (enabled.includes(ranges[1]))
    for (const row of gate?.privateUsers || []) {
      if (matches(bot, row) && !owners.has(row.id)) add(row.id, 'private')
    }
  if (enabled.includes(ranges[2]))
    for (const row of gate?.groups || []) {
      if (matches(bot, row)) add(row.id, 'group')
    }
  return targets
}

// 只在本地算权重，人物资料不会进入浏览提示词或分享正文。
export function relevance(item: Entry, interest: string) {
  const words =
    (item.title + ' ' + item.author + ' ' + item.desc)
      .toLowerCase()
      .match(/[a-z0-9]{2,}|[\p{Script=Han}]{2,}/gu) || []
  const terms = new Set<string>()
  for (const word of words) {
    if (/^[a-z0-9]/.test(word)) terms.add(word)
    else for (let i = 0; i < word.length - 1; i++) terms.add(word.slice(i, i + 2))
  }
  let score = 0
  const haystack = interest.toLowerCase()
  for (const term of terms) if (haystack.includes(term)) score++
  return Math.min(5, score)
}

export function sharing(
  ctx: Ctx,
  journal: Journal,
  active: () => boolean,
  account: Account,
  selected: () => Robot | undefined,
) {
  const onlineBot = () => {
    const b = selected()
    return b && b.platform === account.platform && b.selfId === account.selfId ? b : undefined
  }
  async function choose(item: Entry) {
    const bot = onlineBot()
    if (!bot) return
    const ref = { platform: bot.platform, botId: bot.id, selfId: bot.selfId }
    let targets = recipients(ctx, bot)
    if (targets.some((t) => t.type === 'group') && typeof bot.getChannelList === 'function') {
      const key = robotKey(bot)
      try {
        const channels = await bot.getChannelList('')
        const joined = new Set(
          channels.filter((c) => c.type === 'text' && c.guildId === c.id).map((c) => c.id),
        )
        targets = targets.filter((t) => t.type !== 'group' || joined.has(t.id))
      } catch (error) {
        // 没有枚举能力的平台仍可使用显式白名单。查询出错时本轮仅考虑私聊。
        if ((error as { code?: string })?.code !== 'UNSUPPORTED_API')
          targets = targets.filter((t) => t.type !== 'group')
      }
      const current = onlineBot()
      if (!active() || !current || robotKey(current) !== key) return
    }
    if (!targets.length) return
    const memory =
      targets.some((t) => t.type === 'private') && ctx.root.config.memory?.enabled !== false
        ? ctx.get<Profiles>('memory')?.forBot?.(ref)
        : undefined
    const people = new Map((memory?.personaOverview?.() || []).map((p) => [p.qq, p]))
    const groups = targets.some((t) => t.type === 'group')
      ? ctx.get<Interests>('group-interests')?.list(ref) || []
      : []
    const choices = targets.flatMap((target) => {
      if (journal.hasShared(target, bot.selfId, item)) return []
      const person = target.type === 'private' ? people.get(target.id) : undefined
      if (target.type === 'private' && memory?.dislikes?.(target.id)) return []
      const group =
        target.type === 'group'
          ? groups.find((g) => g.type === 'group' && g.id === target.id)
          : undefined
      const topics = [
        person?.tags?.join(' '),
        person?.stale ? '' : person?.text,
        group?.topics,
        group?.vibe,
      ]
        .filter(Boolean)
        .join(' ')
      const affinity = Math.max(0.1, Math.min(2, (Number(person?.affinity ?? 60) + 10) / 70))
      const recent = journal.data.deliveries.filter(
        (d) => same(d.target, target) && Date.now() - d.at < 86400000,
      ).length
      const weight = (affinity * (1 + 2 * relevance(item, topics))) / (1 + recent)
      return [{ target, weight }]
    })
    let draw = Math.random() * choices.reduce((n, c) => n + c.weight, 0)
    return choices.find((c) => (draw -= c.weight) < 0)?.target
  }

  async function send(target: Target, item: Entry, selfId?: string) {
    const bot = onlineBot()
    if (
      !active() ||
      !bot ||
      ctx.root.config.debug ||
      !selfId ||
      bot.selfId !== selfId ||
      !recipients(ctx, bot).some((t) => same(t, target))
    )
      throw Error('机器人或推送范围已变更')
    const senderId = bot.selfId
    if (journal.hasShared(target, senderId, item)) return false
    if (!journal.take('share', Number(ctx.config.shareLimit ?? 3))) return false
    const message = [
      ctx.h('text', { content: [item.thought, item.title, link(item)].filter(Boolean).join('\n') }),
    ]
    if (item.cover && bot.supports?.('image', target.type)) message.push(ctx.h.image(item.cover))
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
      if (!card || !timeline?.enabled()) return true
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
    return true
  }
  async function offer(item: Entry) {
    if (!active() || !item.thought || ctx.root.config.debug) return false
    const chosen = await choose(item)
    return chosen ? send(chosen, item, account.selfId) : false
  }

  // 仅处理升级前留下的待审项，送达前仍须符合当前范围。
  const approving = new Set<string>()
  async function decide(id: string, accept: boolean) {
    const entry = journal.pending().find((p) => p.id === id)
    if (!entry) throw Error('审批已处理或过期')
    if (approving.has(id)) throw Error('正在处理这条分享')
    approving.add(id)
    try {
      if (accept && !(await send(entry.target, entry.item, entry.selfId)))
        throw Error('已发过或已达分享上限')
      journal.remove(id)
      return { ok: true }
    } finally {
      approving.delete(id)
    }
  }
  async function previewShare(target: Target, item: Entry) {
    const bot = onlineBot()
    if (!bot || target.type !== 'group' || !recipients(ctx, bot).some((t) => same(t, target)))
      return '请先打开白名单群推送，并核对群白名单和框架会话权限。'
    if (!(await send(target, item, account.selfId))) return '已向该群分享过或已达分享上限。'
    return '已向群 ' + target.id + ' 发送《' + item.title + '》。'
  }
  return { offer, decide, previewShare }
}
