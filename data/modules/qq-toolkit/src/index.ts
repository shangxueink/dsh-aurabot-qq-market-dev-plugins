import type { Ctx } from '@aurabot/plugin-api'
import { useAdmin } from './admin.js'
import { useApi } from './api.js'
import { useCards } from './cards.js'
import { useProfile } from './profile.js'
import { useRequests } from './requests.js'

export { config } from './config.js'
export const name = 'QQ 工具箱'
export const botScoped = false
export const usage =
  '仅权限等级 4 及以上可用。群管理还需目标群在白名单内且机器人有管理权限。好友、加群申请默认仅限主人私聊，主动申请需要网关扩展支持。'

export function apply(ctx: Ctx) {
  const roles = useAdmin(ctx)
  useApi(ctx, roles)
  useCards(ctx)
  useProfile(ctx)
  useRequests(ctx)
}
