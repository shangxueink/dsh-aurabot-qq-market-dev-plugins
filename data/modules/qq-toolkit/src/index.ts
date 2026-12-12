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
  '在对应 QQ 账号的会话里使用群管理、资料和申请处理工具。请先设置资料修改权限；处理群管理请求前，确认机器人在目标群具有相应权限。'

export function apply(ctx: Ctx) {
  const roles = useAdmin(ctx)
  useApi(ctx, roles)
  useCards(ctx)
  useProfile(ctx)
  useRequests(ctx)
}
