import type { Config } from './config.js'

export function qqPlatform(platform?: string) {
  return platform === 'qq' || platform === 'onebot'
}

export function isOneBotAccount(bot: {
  platform?: string
  protocol?: string
  nativeActions?: readonly string[]
  replyElements?: Readonly<Record<string, unknown>>
}): boolean {
  if (!qqPlatform(bot.platform) || (bot.protocol && bot.protocol !== 'onebot')) return false
  if (bot.nativeActions) return bot.nativeActions.includes('get_cookies')
  return bot.platform === 'onebot' || bot.protocol === 'onebot' || Boolean(bot.replyElements?.['onebot:poke'])
}

export type Profile = Config & { enabled: boolean; platform?: string }
export type Settings = Partial<Config> & { profiles?: Profile[] }

export function matchesProfile(row: Profile, bot: { id: string; platform?: string }) {
  // Older releases only discovered QQ accounts. An offline QQ bot must never
  // transfer its settings to a bot with the same ID under another platform.
  return row.botId === bot.id && (row.platform || 'qq') === bot.platform
}

export const sections = [
  { title: '指令与消息', fields: ['commands', 'middlewareEnabled'] },
  {
    title: '日记与发布',
    fields: [
      'diary',
      'timesPerDay',
      'windowStart',
      'windowEnd',
      'minGapMinutes',
      'minChars',
      'maxChars',
      'visibility',
      'audienceQQs',
    ],
  },
  {
    title: '图片与素材',
    fields: [
      'attachImage',
      'rich',
      'browsing',
      'stickers',
      'local',
      'folder',
      'maxImages',
      'archive',
      'archiveFolder',
    ],
  },
  {
    title: '浏览与互动',
    fields: [
      'social',
      'replyOwn',
      'commentFriends',
      'like',
      'friendChance',
      'ownerChance',
      'maxPerDay',
      'intervalMin',
      'awakeFrom',
      'awakeTo',
    ],
  },
]

export function accountProfiles(
  config: Settings,
  botIds: string[],
  defaults: Omit<Config, 'botId'>,
): Profile[] {
  if (config.profiles?.length) return config.profiles
  const botId = config.botId || (botIds.length === 1 ? botIds[0] : '')
  const keys = Object.keys(defaults) as (keyof typeof defaults)[]
  if (
    !botId ||
    (!config.botId &&
      !keys.some((key) => config[key] !== undefined && config[key] !== defaults[key]))
  )
    return []
  const legacy = { ...defaults }
  for (const key of keys) {
    if (config[key] !== undefined) Object.assign(legacy, { [key]: config[key] })
  }
  return [{ ...legacy, botId, enabled: true }]
}

export function accountHint(
  config: Settings,
  qqCount: number,
  candidates: readonly { id: string }[],
): string {
  if (!candidates.length) return '请先在「平台 → 机器人」接入 OneBot v11 账号。'
  if (
    !config.profiles?.length &&
    config.botId &&
    !candidates.some((bot) => bot.id === config.botId)
  )
    return `旧配置绑定的账号 ${config.botId} 不在当前 OneBot 账号列表中。请核对适配器和账号。`
  if (!config.profiles?.length && !config.botId && qqCount > 1)
    return `有 ${candidates.length} 个可选账号。请确认原设置所属的机器人，勾选启用并保存；确认前不会执行空间任务。`
  return ''
}
