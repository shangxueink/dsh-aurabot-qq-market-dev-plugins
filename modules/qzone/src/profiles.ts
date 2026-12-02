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
