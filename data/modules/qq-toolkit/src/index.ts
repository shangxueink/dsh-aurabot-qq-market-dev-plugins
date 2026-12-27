import type { Ctx } from 'aurabot'
import { useAdmin } from './admin.js'
import { useApi } from './api.js'
import { useCards } from './cards.js'
import { useProfile } from './profile.js'
import { useRequests } from './requests.js'

export { config } from './config.js'
export const toolGroups = {
  qq_api: {
    summary: '检索或调用 QQ 接口',
    actions: {
      find: 'qq_api_find',
      call: 'qq_api_call',
    },
  },
  qq_profile: {
    summary: 'QQ 资料、头像和名片',
    actions: {
      send_card: 'qq_send_card',
      get_profile: 'qq_get_profile',
      send_avatar: 'qq_send_avatar',
      set_nickname: 'qq_set_nickname',
      set_signature: 'qq_set_signature',
      set_avatar: 'qq_set_avatar',
    },
  },
  qq_requests: {
    summary: '管理好友和群申请',
    actions: {
      request_friend: 'qq_request_friend',
      request_group: 'qq_request_group',
      approve_all_friends: 'qq_approve_all_friends',
      list_friend_requests: 'qq_list_friend_requests',
      handle_friend_request: 'qq_handle_friend_request',
      list_group_requests: 'qq_list_group_requests',
      handle_group_request: 'qq_handle_group_request',
    },
  },
}
export const toolNames = [
  ...Object.values(toolGroups).flatMap(group => Object.values(group.actions)),
  'qq_group_admin',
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
