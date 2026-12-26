import type { Ctx } from 'aurabot'
import { useAdmin } from './admin.js'
import { useApi } from './api.js'
import { useCards } from './cards.js'
import { useProfile } from './profile.js'
import { useRequests } from './requests.js'

export { config } from './config.js'
export const toolNames = [
  'qq_api_find',
  'qq_api_call',
  'qq_group_admin',
  'qq_send_card',
  'qq_get_profile',
  'qq_send_avatar',
  'qq_set_nickname',
  'qq_set_signature',
  'qq_set_avatar',
  'qq_request_friend',
  'qq_request_group',
  'qq_approve_all_friends',
  'qq_list_friend_requests',
  'qq_handle_friend_request',
  'qq_list_group_requests',
  'qq_handle_group_request',
]
export const toolSummary = ({ tools }: { tools: readonly string[] }) =>
  [
    tools.includes('qq_api_find') && '检索并调用 QQ 接口',
    tools.includes('qq_group_admin') && '群管理',
    tools.includes('qq_send_card') && '发送名片',
    tools.includes('qq_get_profile') && '查询资料',
    tools.includes('qq_send_avatar') && '发送头像',
    tools.includes('qq_set_avatar') && '换头像',
    tools.includes('qq_set_nickname') && '改昵称',
    tools.includes('qq_set_signature') && '改签名',
    tools.some(t => t.includes('friend')) && '好友申请',
    tools.some(t => t.includes('group_request') || t === 'qq_request_group') && '加群申请',
  ].filter(Boolean).join('、')

export const reusable = true
export const name = 'QQ 工具箱'
export const botScoped = true
export const usage =
  '仅权限等级 4 及以上可用。群管理还需目标群在白名单内且机器人有管理权限。好友、加群申请默认仅限主人私聊，主动申请需要网关扩展支持。'

export function apply(ctx: Ctx) {
  const roles = useAdmin(ctx)
  useApi(ctx, roles)
  useCards(ctx)
  useProfile(ctx)
  useRequests(ctx)
}
