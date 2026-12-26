import { Schema } from 'aurabot'

const levels = [
    Schema.const('off').description('关闭'),
    Schema.const('owner').description('仅主人'),
    Schema.const('all').description('权限等级 4 及以上'),
]

export const config = Schema.object({
  api: Schema.boolean().default(true).description('开放协议扩展接口（qq_api_find / qq_api_call）'),
  groupAdmin: Schema.boolean()
    .default(true)
    .description('主人要求时可以禁言、踢人、改头衔、发公告'),
  nickname: Schema.union(levels).default('owner').description('修改 QQ 昵称'),
  signature: Schema.union(levels).default('owner').description('修改个性签名'),
  avatar: Schema.union(levels).default('owner').description('修改头像'),
  requests: Schema.union(levels).default('owner').description('处理好友与加群申请'),
  notifyRequests: Schema.boolean().default(true).description('收到申请时私聊通知主人'),
})

export interface Config {
  api: boolean
  groupAdmin: boolean
  nickname: Level
  signature: Level
  avatar: Level
  requests: Level
  notifyRequests: boolean
}

export type Level = 'off' | 'owner' | 'all'
export type Permission = 'nickname' | 'signature' | 'avatar' | 'requests'
