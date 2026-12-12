import { createHash, randomUUID } from 'node:crypto'
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import type { ConnectedBot as Bot, Ctx } from '@aurabot/plugin-api'
import { publishQzone, type SpacePost } from './publish.js'
import type { Config } from './config.js'

import { spaceApi } from './space-api.js'

export interface Account {
  space: ReturnType<typeof spaceApi>
  bot: Bot
  publish(post: SpacePost): Promise<{ tid: string }>
  settings(): Config
  call<T>(action: string, params: Record<string, unknown>, timeoutMs?: number): Promise<T>
  load<T>(key: string, initial: () => T): T
  save<T>(key: string, value: T): void
}

export function account(
  ctx: Ctx,
  bot: Bot,
  settings: () => Config,
  active: () => boolean,
): Account {
  const selfId = bot.selfId
  const key = createHash('sha256')
    .update(JSON.stringify(bot.platform === 'qq' ? [bot.id, selfId] : [bot.platform, bot.id, selfId]))
    .digest('hex')
  const file = (name: string) => ctx.dataDir(key + '-' + name + '.json')
  function checkActive() {
    if (
      !active() ||
      ctx.root.config.enabled === false ||
      bot.status !== 'online' ||
      bot.selfId !== selfId ||
      ctx.bots.get(bot.id, bot.platform) !== bot
    )
      throw Error('QQ 账号或插件状态已变化')
  }
  function checkAction(action: string) {
    checkActive()
    if (bot.nativeActions && !bot.nativeActions.includes(action))
      throw Error('当前网关没有公布空间所需接口 ' + action)
  }
  const session = () => {
    checkAction('get_cookies')
    return bot.internal<{ cookies: string }>('get_cookies', { domain: 'qzone.qq.com' })
  }
  return {
    bot,
    space: spaceApi(selfId, session, checkActive, ctx.signal),
    settings,
    publish(post) {
      return publishQzone(selfId, post, session, checkActive, ctx.signal)
    },
    call(action, params, timeoutMs = 20_000) {
      checkAction(action)
      return bot.internal(action, params, { timeoutMs })
    },
    load<T>(name: string, initial: () => T) {
      try {
        return JSON.parse(readFileSync(file(name), 'utf8')) as T
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return initial()
        throw error
      }
    },
    save(name, value) {
      if (!active()) return
      const path = file(name)
      const tmp = path + '.' + randomUUID()
      writeFileSync(tmp, JSON.stringify(value))
      renameSync(tmp, path)
    },
  }
}

export function today() {
  const date = new Date()
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-')
}
