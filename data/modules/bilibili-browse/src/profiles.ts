import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Ctx } from 'aurabot'
import { type schedule, online, home, currentCard, topics } from './schedule.js'
import type { Client } from './client.js'
import type { Library } from './video.js'
import { Journal } from './journal.js'
import { frames } from './frames.js'
import { sharing } from './share.js'
import { browse } from './browse.js'
import { accountKey, archiveLegacy, adoptLegacy, type Account, type Legacy } from './migration.js'

const settings = [
  'autoBrowse',
  'perRun',
  'minViews',
  'maxAgeDays',
  'vision',
  'visionFrames',
  'shotLibrary',
  'shareLimit',
  'autoContext',
  'shareHistory',
]

export function createProfiles(
  ctx: Ctx,
  api: Client,
  videos: Library,
  scheduler: ReturnType<typeof schedule>,
  active: () => boolean,
) {
  const findBot = (a: Account) => {
    const b = scheduler.selected()
    return b && b.platform === a.platform && b.selfId === a.selfId ? b : undefined
  }
  const dirs = (...parts: string[]) => ctx.dataDir(...parts)
  const archive = dirs('legacy')
  const known = new Map<string, ReturnType<typeof open>>()
  function open(account: Account, key: string) {
    const journal = new Journal(dirs('account-' + key + '.json'))
    if (!journal.data.account) {
      journal.data.account = { platform: account.platform, selfId: account.selfId }
      journal.save()
    }
    const shots = frames(ctx, api, key)
    const share = sharing(ctx, journal, active, account, scheduler.selected)
    const scope = () => {
      const bot = findBot(account)
      if (!bot) throw Error('请先选择在线的冲浪机器人并保存')
      return { bot, target: home(bot) }
    }
    const card = () => currentCard(ctx, scope().bot)
    const duty = browse(ctx, videos, journal, shots, share, () => active() && !!findBot(account), {
      card,
      interests: () => topics(ctx, card().id, journal.data.interests),
      due: scheduler.due,
      claim: (now) => scheduler.claim(now, scope().bot),
      think(prompt) {
        const { bot, target } = scope()
        return ctx.think(bot, target, prompt, {
          key: 'bilibili-browse',
          title: '网上冲浪',
          noTools: true,
          timeoutMs: 120000,
        })
      },
      cooldown() {
        const { bot, target } = scope()
        return ctx.thinkCooldown(bot, target, 'bilibili-browse')
      },
    })
    return { journal, shots, share, duty }
  }
  function profile(account: Account): ReturnType<typeof open> {
    if (!account?.selfId || !account.platform) throw Error('请选择机器人账号')
    const key = accountKey(account)
    let result = known.get(key)
    if (!result) {
      result = open({ platform: account.platform, selfId: account.selfId }, key)
      known.set(key, result)
    }
    const legacyFile = join(archive, 'journal.json')
    if (!result.journal.data.migrated && existsSync(archive)) {
      const info = new Journal(dirs('migration.json')).data
      const old = new Journal(legacyFile)

      adoptLegacy(
        result.journal,
        old,
        account,
        info.interests || [],
        archive,
        dirs('frames-' + key),
      )
    }
    return result
  }
  function accounts() {
    const list = new Map<string, Account>()
    for (const bot of online(ctx))
      list.set(accountKey(bot), { platform: bot.platform, selfId: bot.selfId })
    for (const name of readdirSync(dirs())) {
      if (!/^account-[a-f0-9]{64}\.json$/.test(name)) continue
      const a = new Journal(dirs(name)).data.account
      if (a && !list.has(accountKey(a))) list.set(accountKey(a), a)
    }
    return [...list.values()]
  }
  ctx.inject(['bilibili-legacy-browsing'], () => {
    const old = ctx.get<Legacy>('bilibili-legacy-browsing')!
    const prior = old.settings()
    const marker = new Journal(dirs('migration.json'))
    if (marker.data.migrated) return
    archiveLegacy(old, archive)
    const saved = ctx.root.config.ext?.[ctx.id] || {}
    const patch = Object.fromEntries(
      settings
        .filter((key) => key in prior && !(key in saved))
        .map((key) => [key, key === 'perRun' ? Math.min(3, Number(prior[key]) || 3) : prior[key]]),
    )
    marker.data.interests = Array.isArray(prior.keywords)
      ? prior.keywords.filter((k) => typeof k === 'string')
      : []
    if (Object.keys(patch).length) ctx.updateConfig(patch)
    marker.data.migrated = true
    marker.save()
  })

  return { findBot, profile, accounts }
}
