import { registerAccountsTests } from './toolkit-accounts.cases.mjs'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { schemaDefaults } from 'aurabot'
import { config } from '../lib/config.js'
import { apply } from '../lib/index.js'

globalThis.h = { select: () => [], image: (url) => ({ type: 'image', attrs: { url } }) }
const strip = (text) => text.replace(/<tool_call>[\s\S]*?<\/tool_call>/g, '')

function host({ owner = true, settings = {}, calls = [], sent = [] } = {}) {
  const listeners = {}
  const factories = []
  const middleware = []
  const bot = {
    id: 'qq-a',
    platform: 'qq',
    selfId: '10001',
    status: 'online',
    protocol: 'onebot',
    sendPrivateMessage: async (id, content) => {
      sent.push([{ platform: 'qq', botId: 'qq-a', type: 'private', id }, content])
      return { id: 'm' }
    },
    internal: async (action, params) => {
      calls.push([action, params])
      return action === 'get_group_member_info'
        ? { role: 'admin' }
        : action === 'get_doubt_friends_add_request'
          ? []
          : {}
    },
  }
  const dir = mkdtempSync(join(tmpdir(), 'qq-toolkit-'))
  const bots = [bot]
  const routes = {}
  const ctx = {
    config: { ...schemaDefaults(config), ...settings },
    root: {
      config: {
        enabled: true,
        owners: [{ platform: 'qq', userId: '1' }],
        allow: { private: ['1', '2'], groups: ['9'] },
      },
    },
    bots: {
      get: (id, platform) => bots.find((b) => b.id === id && b.platform === platform),
      list: () => bots,
    },
    turnFromOwner: () => owner,
    text: { clean: strip, sent: (receipt) => Boolean(receipt) },
    tool: (fn) => factories.push(fn),
    prompt: { turn() {} },
    rule() {},
    middleware(fn) {
      middleware.push(fn)
    },
    on: (name, fn) => {
      listeners[name] = fn
    },
    server: {
      get: (path, fn) => {
        routes[path] = fn
      },
    },
    sendTo: async (target, content) => {
      sent.push([target, content])
      return { id: 'm' }
    },
    dataDir: (name) => join(dir, name),
    media: { download: async () => Buffer.from('x'), inspect: () => ({ mime: 'image/png' }) },
    logger: { info() {}, warn() {}, debug() {} },
  }
  apply(ctx)
  const tools = (target, sessionId = 's', session) =>
    factories.flatMap(
      (fn) =>
        fn({
          sessionId,
          session: session ?? {
            authority: owner && (target.type !== 'private' || target.id === '1') ? 4 : 1,
          },
          level: 'full',
          target: { platform: 'qq', botId: 'qq-a', ...target },
        }) || [],
    )
  const tool = (target, name) => tools(target).find((item) => item.name === name)
  const enter = (account = bot) =>
    middleware[0](
      {
        platform: account.platform,
        bot: account,
        type: 'group',
        channelId: '9',
        authority: 4,
      },
      async () => {},
    )
  return { ctx, listeners, tools, tool, calls, sent, bot, bots, routes, enter }
}

registerAccountsTests({ host, strip })
