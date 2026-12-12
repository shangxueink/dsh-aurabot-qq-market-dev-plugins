import type { ConnectedBot as Bot, Ctx, Target, ToolContext } from '@aurabot/plugin-api'
import type { Config, Permission } from './config.js'

export interface Where extends ToolContext {
  target: Target
  bot: Bot
  current(): boolean
}

export function isOneBot(bot: Bot & { protocol?: string }) {
  if (!(bot.platform === 'qq' || bot.platform === 'onebot')) return false
  if (bot.protocol) return bot.protocol === 'onebot'
  return (
    bot.platform === 'onebot' ||
    Boolean(bot.replyElements?.['onebot:poke']) ||
    Boolean(bot.nativeActions?.includes('get_group_member_info'))
  )
}

export function supportsAction(bot: Bot, ...actions: string[]) {
  const supported = bot.nativeActions
  return !supported || actions.some((action) => supported.includes(action))
}

export function destinationAllowed(ctx: Ctx, bot: Bot, type: 'group' | 'private', id: string) {
  const cfg = ctx.root.config
  if (!cfg.inboundAccess)
    return (cfg.allow?.[type === 'private' ? 'private' : 'groups'] || []).map(String).includes(id)
  type Subject = Pick<
    Parameters<Ctx['accessOf']>[0],
    'authority' | 'bot' | 'type' | 'channelId' | 'userId'
  >
  const check = ctx.accessOf as (subject: Subject) => ReturnType<Ctx['accessOf']>
  return (
    check({ authority: 1, bot, type, channelId: id, userId: type === 'private' ? id : '' }) ===
    'whitelisted'
  )
}

export function liveBot(ctx: Ctx, bot: Bot, platform: string) {
  if (platform !== bot.platform || !isOneBot(bot)) return
  const live = ctx.bots.get(bot.id, platform)
  if (
    live?.platform === platform &&
    live.status === 'online' &&
    live.selfId === bot.selfId &&
    (live === bot || live.internal === bot.internal)
  )
    return live
}

export function resolve(ctx: Ctx, where: ToolContext): Where | undefined {
  const allowed = () =>
    Boolean(
      where.session &&
        (!('platform' in where.session) || where.session.platform === where.target?.platform) &&
        where.session.authority >= 4 &&
        ctx.root.config.enabled &&
        !ctx.root.config.debug,
    )
  if (!allowed()) return
  const target = where.target
  if (!target || !(target.platform === 'qq' || target.platform === 'onebot')) return
  const bot = ctx.bots.get(target.botId, target.platform)
  if (!bot || !liveBot(ctx, bot, target.platform)) return
  const self = bot.selfId
  if (where.selfId && self !== where.selfId) return
  const current = () =>
    allowed() &&
    bot.selfId === self &&
    ctx.bots.get(bot.id, target.platform) === bot &&
    bot.status === 'online'
  return { ...where, target, bot, current }
}

export function visible(ctx: Ctx, where: Where, key: Permission) {
  const level = (ctx.config as Config)[key]
  if (!where.current()) return false
  if (level === 'all') return true
  return (
    level === 'owner' &&
    where.target.type === 'private' &&
    (where.session?.authority ?? 0) >= 4 &&
    ctx.turnFromOwner(where.sessionId)
  )
}

export function permits(ctx: Ctx, where: Where, key: Permission) {
  if (!where.current()) return '机器人连接已经变化'
  const level = (ctx.config as Config)[key]
  if (level === 'off') return '这个操作在插件设置里关掉了'
  if (!visible(ctx, where, key)) return '这里不能做这个操作'
  return ''
}

export const fail = (message: string) => ({ ok: false, message })
export const done = (message: string) => ({ ok: true, message })
export const textBlocks = (_args: unknown, value: unknown) => [
  { type: 'text', text: (value as { message?: string })?.message || '' },
]
export const clip = (text: string, max: number) =>
  text.length > max ? text.slice(0, max) + '…' : text

export function sendTo(bot: Bot, target: Target, content: unknown) {
  return target.type === 'private'
    ? bot.sendPrivateMessage(target.id, content)
    : bot.sendMessage(target.id, content)
}
