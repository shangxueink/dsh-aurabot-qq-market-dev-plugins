import type { Config } from './config.js'

export function supportsQzone(bot: { platform?: string; nativeActions?: readonly string[] }): boolean {
  return bot.platform === 'qq' && bot.nativeActions?.includes('send_qzone_msg') === true
}

export type Profile = Config & { enabled: boolean }
export type Settings = Partial<Config> & { profiles?: Profile[] }

export const sections = [
  { title: '指令与消息', fields: ['commands', 'middlewareEnabled'] },
  { title: '日记与发布', fields: ['diary', 'timesPerDay', 'windowStart', 'windowEnd', 'minGapMinutes', 'minChars', 'maxChars', 'visibility', 'audienceQQs'] },
  { title: '图片与素材', fields: ['attachImage', 'rich', 'browsing', 'stickers', 'local', 'folder', 'maxImages', 'archive', 'archiveFolder'] },
  { title: '浏览与互动', fields: ['social', 'replyOwn', 'commentFriends', 'like', 'friendChance', 'ownerChance', 'maxPerDay', 'intervalMin', 'awakeFrom', 'awakeTo'] },
]

export function accountProfiles(config: Settings, botIds: string[], defaults: Omit<Config, 'botId'>): Profile[] {
  if (config.profiles?.length) return config.profiles
  const botId = config.botId || (botIds.length === 1 ? botIds[0] : '')
  if (!botId) return []
  const legacy = { ...defaults }
  for (const key of Object.keys(defaults) as (keyof typeof defaults)[]) {
    if (config[key] !== undefined) Object.assign(legacy, { [key]: config[key] })
  }
  return [{ ...legacy, botId, enabled: true }]
}

export function accountHint(config: Settings, qqCount: number, candidates: readonly { id: string }[]): string {
  if (!candidates.length) return '请连接 QQ 机器人，并确认宿主和网关能报告 send_qzone_msg 发布能力。'
  if (!config.profiles?.length && config.botId && !candidates.some(bot => bot.id === config.botId))
    return `旧配置绑定的账号 ${config.botId} 尚未报告空间发布能力。请核对该账号的连接与网关。`
  if (!config.profiles?.length && !config.botId && qqCount > 1)
    return `有 ${candidates.length} 个可选账号。请确认原设置所属的机器人，勾选启用并保存；确认前不会执行空间任务。`
  return ''
}
