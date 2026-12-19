import type { ConnectedBot as Bot, Ctx } from 'aurabot'
import {
  destinationAllowed,
  done,
  fail,
  isOneBot,
  liveBot,
  resolve,
  supportsAction,
  type Where,
} from './shared.js'

type Role = 'owner' | 'admin' | 'member' | ''
const ROLE_TTL = 10 * 60_000
const LABEL: Record<string, string> = { owner: '群主', admin: '管理员', member: '普通成员' }
export const canManage = (role: Role) => role === 'owner' || role === 'admin'

export function createRoles(ctx: Ctx) {
  const cache = new Map<string, { role: Role; at: number }>()
  const pending = new Map<string, Promise<Role>>()
  const key = (bot: Bot, groupId: string) =>
    JSON.stringify([bot.platform, bot.id, bot.selfId, groupId])

  async function fetchRole(bot: Bot, groupId: string): Promise<Role> {
    if (!supportsAction(bot, 'get_group_member_info')) return ''
    const info = await bot.internal<{ role?: string }>(
      'get_group_member_info',
      { group_id: Number(groupId), user_id: Number(bot.selfId), no_cache: true },
      { timeoutMs: 8000 },
    )
    const role = (
      ['owner', 'admin', 'member'].includes(info?.role ?? '') ? info.role : 'member'
    ) as Role
    cache.set(key(bot, groupId), { role, at: Date.now() })
    return role
  }

  function get(bot: Bot, groupId: string, fresh = false): Promise<Role> {
    const id = key(bot, groupId)
    const hit = cache.get(id)
    if (!fresh && hit && Date.now() - hit.at < ROLE_TTL) return Promise.resolve(hit.role)
    if (!pending.has(id))
      pending.set(
        id,
        fetchRole(bot, groupId)
          .catch((error): Role => {
            cache.delete(id)
            ctx.logger.debug(`查群 ${groupId} 里的身份失败：`, error.message)
            return ''
          })
          .finally(() => pending.delete(id)),
      )
    return pending.get(id)!
  }

  function peek(bot: Bot, groupId: string): Role {
    const hit = cache.get(key(bot, groupId))
    if (hit && Date.now() - hit.at < ROLE_TTL) return hit.role
    void get(bot, groupId)
    return ''
  }

  return { get, peek, label: (role: Role) => LABEL[role] || '不清楚' }
}

export type Roles = ReturnType<typeof createRoles>
const ACTIONS = ['ban', 'unban', 'whole_ban', 'whole_unban', 'kick', 'title', 'notice'] as const
type Action = (typeof ACTIONS)[number]
const actionLabels: Record<Action, string> = {
  ban: '禁言',
  unban: '解除禁言',
  whole_ban: '全体禁言',
  whole_unban: '解除全体禁言',
  kick: '踢出',
  title: '改专属头衔',
  notice: '发公告',
}
const methods: Record<Action, string> = {
  ban: 'set_group_ban',
  unban: 'set_group_ban',
  whole_ban: 'set_group_whole_ban',
  whole_unban: 'set_group_whole_ban',
  kick: 'set_group_kick',
  title: 'set_group_special_title',
  notice: '_send_group_notice',
}
interface Args {
  action?: Action
  group_id?: string
  user_id?: string
  minutes?: number
  seconds?: number
  text?: string
}

export async function runAdmin(ctx: Ctx, roles: Roles, where: Where, args: Args) {
  const { bot, target } = where
  if (!where.current()) return fail('机器人连接已经变化')
  if (target.type !== 'group' || !ctx.config.groupAdmin) return fail('当前会话未开放群管理')
  if (!((where.session?.authority ?? 0) >= 4)) return fail('只有主人能让我做群管操作')
  const groupId = String(args.group_id || (target.type === 'group' ? target.id : '')).replace(
    /\D/g,
    '',
  )
  if (!groupId) return fail('不知道是哪个群')
  if (!destinationAllowed(ctx, bot, 'group', groupId)) return fail('这个群不在白名单里')
  const action = args.action
  if (!action || !ACTIONS.includes(action)) return fail('不认识的操作')
  if (!supportsAction(bot, 'get_group_member_info') || !supportsAction(bot, methods[action]))
    return fail('当前网关没有公布此群管操作')
  const userId = String(args.user_id || '').replace(/\D/g, '')
  const whole = action === 'whole_ban' || action === 'whole_unban'
  if (!whole && action !== 'notice' && !userId) return fail('要说清楚对谁（QQ 号）')
  const role = await roles.get(bot, groupId, true)
  if (!where.current()) return fail('机器人连接已经变化')
  if (!role) return fail('查不到我在这个群的权限')
  if (!canManage(role)) return fail('我在这个群只是普通成员，没有管理权限')
  if (role === 'admin' && action === 'title') return fail('改专属头衔要群主才行，我只是管理员')
  const group_id = Number(groupId)
  const user_id = Number(userId)
  const params: Record<Action, Record<string, unknown>> = {
    ban: {
      group_id,
      user_id,
      duration: Math.max(
        1,
        Math.min(2592000, Math.trunc(Number(args.seconds) || (Number(args.minutes) || 10) * 60)),
      ),
    },
    unban: { group_id, user_id, duration: 0 },
    whole_ban: { group_id, enable: true },
    whole_unban: { group_id, enable: false },
    kick: { group_id, user_id, reject_add_request: false },
    title: { group_id, user_id, special_title: String(args.text || '') },
    notice: { group_id, content: String(args.text || '') },
  }
  await bot.internal(methods[action], params[action])
  return done('做好了')
}

export function useAdmin(ctx: Ctx) {
  const roles = createRoles(ctx)
  ctx.middleware(async (session, next) => {
    if (ctx.config.groupAdmin && session.type === 'group' && session.authority >= 4) {
      const bot = liveBot(ctx, session.bot, session.platform)
      if (bot && destinationAllowed(ctx, bot, 'group', session.channelId))
        await roles.get(bot, session.channelId)
    }
    return next()
  })
  ctx.prompt.turn('group-admin', (context) => {
    const where = ctx.config.groupAdmin && resolve(ctx, context)
    if (
      !where ||
      where.target.type !== 'group' ||
      (where.session?.authority ?? 0) < 4 ||
      !destinationAllowed(ctx, where.bot, 'group', where.target.id)
    )
      return ''
    const role = roles.peek(where.bot, where.target.id)
    if (!role) return ''
    return canManage(role)
      ? `你在这个群是${roles.label(role)}，主人要求时可以用群管工具。`
      : '你在这个群只是普通成员，没有管理权限：禁言、踢人这些做不了，主人要求时直接说明。'
  })
  ctx.tool((context) => {
    const where = ctx.config.groupAdmin && resolve(ctx, context)
    if (
      !where ||
      where.target.type !== 'group' ||
      (where.session?.authority ?? 0) < 4 ||
      !destinationAllowed(ctx, where.bot, 'group', where.target.id)
    )
      return []
    const role = roles.peek(where.bot, where.target.id)
    const direct = 'viaCommand' in context && context.viaCommand === true
    if (!direct && !canManage(role)) return []
    const actions = ACTIONS.filter(
      (action) =>
        (direct || action !== 'title' || role === 'owner') &&
        supportsAction(where.bot, methods[action]),
    )
    if (!actions.length || !supportsAction(where.bot, 'get_group_member_info')) return []
    return [
      {
        name: 'qq_group_admin',
        description: '按管理者的明确要求执行群管理，默认当前群。只支持 action 所列操作。',
        properties: {
          action: {
            type: 'string',
            enum: actions,
            description: actions.map((action) => action + ' ' + actionLabels[action]).join('，'),
          },
          group_id: { type: 'string', description: '群号；在群里用时可省略，默认当前群' },
          user_id: { type: 'string', description: '对象 QQ 号（notice、全体禁言不需要）' },
          seconds: {
            type: 'integer',
            minimum: 1,
            maximum: 2592000,
            description: '禁言秒数，优先于分钟',
          },
          minutes: { type: 'integer', description: '禁言分钟数，默认 10' },
          text: { type: 'string', description: '头衔内容或公告内容' },
        },
        required: ['action'],
        execute: (args: Args) => runAdmin(ctx, roles, where, args),
      },
    ]
  })
  async function allowedGroups(bot: Bot): Promise<string[]> {
    const cfg = ctx.root.config
    const gate = cfg.inboundAccess
    if (!gate) return (cfg.allow?.groups || []).map(String)
    const applies = (row: { platform: string; botId?: string }) =>
      (row.platform === '*' || row.platform === bot.platform) &&
      (!row.botId || row.botId === bot.id)
    const ids: string[] = gate.groups.filter(applies).map((row: { id: string }) => row.id)
    const groups = new Set(ids.filter((id) => !id.includes('*')))
    if (
      (gate.allBots?.some(applies) || ids.some((id) => id.endsWith('*'))) &&
      supportsAction(bot, 'get_group_list')
    ) {
      for (const group of await bot.getGuildList()) groups.add(group.id)
    }
    return [...groups].filter((id) => destinationAllowed(ctx, bot, 'group', id))
  }
  ctx.server.get('/roles', async () => {
    const bots = ctx.bots
      .list()
      .filter(
        (bot) =>
          isOneBot(bot) && bot.status === 'online' && supportsAction(bot, 'get_group_member_info'),
      )
    const byBot = await Promise.all(
      bots.map(async (bot) =>
        Promise.all(
          (await allowedGroups(bot)).map(async (groupId) => {
            const role = await roles.get(bot, groupId, true)
            return {
              botId: bot.id,
              platform: bot.platform,
              groupId,
              role,
              label: role ? roles.label(role) : '查不到',
              canManage: canManage(role),
            }
          }),
        ),
      ),
    )
    return { ok: true, list: byBot.flat() }
  })
  return roles
}
