import { registerSearchTests } from './index-search.cases.mjs'
import { registerToolsTests } from './index-tools.cases.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../lib/index.js'
import { fetchJson, downloadTo } from '../lib/providers/bilibili.js'
import { cacheKey } from '../lib/cache/store.js'

const APIFOX_PROXY = 'mock:apifox'

function targetOf(url, init) {
  const headers = (init && init.headers) || {}
  const fromHeader = typeof headers.get === 'function' ? headers.get('api-u') : headers['api-u']
  return String(fromHeader || url)
}

function cookieOf(init) {
  const headers = (init && init.headers) || {}
  const value = typeof headers.get === 'function' ? headers.get('cookie') : headers.cookie
  return value || undefined
}

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

registerSearchTests({ APIFOX_PROXY, jsonResponse, targetOf, cookieOf }, {
  get apifox() { return apifox }
})

const OWNER = 1919892171
const OTHER = 30000003
const GROUP = 44444444

function makeEnv(settingsPatch = {}, capabilities = ['voice']) {
  const dir = mkdtempSync(join(tmpdir(), 'sx-playmusic-'))
  const sentVoices = []
  const toolBuilders = []
  const rules = []
  const routes = new Map()
  const sentTexts = []
  const commands = new Map()
  const targetOf = (chat) => ({
    platform: 'sandbox',
    botId: 'music-bot',
    id: String(chat.kind === 'private' ? chat.userId : chat.groupId || GROUP),
    type: chat.kind,
  })
  const ctx = {
    http: { apifox, fetch: (...args) => globalThis.fetch(...args) },
    config: settingsPatch,
    logger: { info() {}, warn() {} },
    tempDir: () => join(dir, 'temp'),
    dataDir: (...parts) => join(dir, ...parts),
    services: { get: () => ({ level: ({ id }) => (String(id) === String(OWNER) ? 4 : 1) }) },
    tool: (fn) => toolBuilders.push(fn),
    defineTool: (x) => x,
    prompt: { section: (id, fn) => { assert.equal(id, 'playmusic'); rules.push(fn) } },
    command: (name) => ({
      description: () => ({ action: (fn) => commands.set(name.split(' ')[0], fn) }),
    }),
    server: { get: (path, fn) => routes.set(path, fn) },
    bots: {
      get: (botId, platform) => ({
        selfId: 'music-account', status: 'online',
        supports: (cap) => capabilities.includes(cap),
        async sendPrivateMessage(id, voice) {
          sentVoices.push({ target: { type: 'private', botId, platform, id }, voice })
          return 'receipt'
        },
        async sendMessage(id, voice) {
          sentVoices.push({ target: { type: 'group', botId, platform, id }, voice })
          return 'receipt'
        },
      }),
    },
    sendTo: async (target, voice) => {
      sentVoices.push({ target, voice })
      return 'receipt'
    },
    text: { sent: Boolean },
  }
  const exported = apply(ctx)
  function toolsFor(chat, level = 'social') {
    return toolBuilders.flatMap((build) => build({ target: targetOf(chat), level }) || [])
  }
  const toolNamed = (chat, level, name) => toolsFor(chat, level).find((t) => t.name === name)
  async function feedMessage(msg) {
    const [, name, args] = /^\/(\w+)\s*(.*)$/.exec(msg.text) || []
    const authority = String(msg.userId) === String(OWNER) ? 4 : 1
    if (!commands.has(name) || (ctx.config.ownerOnly && authority < 4)) return false
    const send = async (text) => sentTexts.push({ text })
    await commands.get(name)({
      rawArgs: args,
      session: { ...msg, authority, target: targetOf(msg), send },
    })
    return true
  }
  return {
    ctx,
    dir,
    exported,
    sentVoices,
    sentTexts,
    toolsFor,
    toolNamed,
    rules,
    routes,
    feedMessage,
  }
}

const groupChat = (patch = {}) => ({
  kind: 'group',
  chatId: `group:${GROUP}`,
  userId: OTHER,
  groupId: GROUP,
  nickname: '小明',
  ...patch,
})
const ownerChat = (patch = {}) => ({
  kind: 'private',
  chatId: `private:${OWNER}`,
  userId: OWNER,
  groupId: '',
  nickname: '主人',
  ...patch,
})

test('默认能搜能放：两个工具都在（search + sendsong）', () => {
  const env = makeEnv()
  assert.ok(env.toolNamed(groupChat(), 'social', 'shangxue_playmusic_search'))
  assert.ok(env.toolNamed(groupChat(), 'social', 'shangxue_playmusic_sendsong'))

  assert.deepEqual(
    env
      .toolsFor(groupChat())
      .map((t) => t.name)
      .sort(),
    ['shangxue_playmusic_search', 'shangxue_playmusic_sendsong'],
  )
})

test('ownerOnly 打开后，非主人看不到工具，主人能', () => {
  const env = makeEnv({ ownerOnly: true })
  assert.equal(env.toolNamed(groupChat(), 'social', 'shangxue_playmusic_search'), undefined)
  assert.ok(env.toolNamed(ownerChat(), 'full', 'shangxue_playmusic_search'))
})

test('search 工具：both 来源返回两张 Markdown 表格（哔哩 + 网易云）', async () => {
  const realFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    const target = targetOf(url, init)
    if (target.includes('b_search')) {
      return jsonResponse({
        code: 0,
        data: [
          {
            bvid: 'BV1zzzzzzzzz',
            video: { title: '多幸运 原唱' },
            stat: { duration: '04:12', video: 100 },
            owner: { name: 'UP' },
          },
        ],
      })
    }

    return jsonResponse({
      code: 200,
      result: {
        songs: [
          {
            id: 123,
            name: '多幸运',
            alias: [],
            artists: [{ name: '韩雪' }],
            album: { name: '多幸运' },
            duration: 252000,
            fee: 0,
          },
        ],
      },
    })
  }
  try {
    const env = makeEnv({ source: 'both' })
    const tool = env.toolNamed(groupChat(), 'social', 'shangxue_playmusic_search')
    const r = await tool.execute({ song: '多幸运' })
    assert.equal(r.ok, true)

    assert.match(r.bilibili, /\| # \| 视频名称 \| UP主 \| 时长 \| BV号 \|/)
    assert.match(r.bilibili, /BV1zzzzzzzzz/)
    assert.match(r.bilibili, /4:12/)

    assert.match(r.netease, /\| # \| 歌曲名称 \| 作者 \| 时长 \| id \|/)
    assert.match(r.netease, /韩雪/)
    assert.match(r.netease, /123/)

    assert.match(r.message, /【哔哩哔哩】/)
    assert.match(r.message, /【网易云】/)
  } finally {
    globalThis.fetch = realFetch
  }
})

test('search 工具：仅哔哩时不搜网易云', async () => {
  const realFetch = globalThis.fetch
  let neteaseHit = false
  globalThis.fetch = async (url, init) => {
    if (targetOf(url, init).includes('music.163.com')) neteaseHit = true
    return jsonResponse({
      code: 0,
      data: [
        {
          bvid: 'BV1zzzzzzzzz',
          video: { title: '多幸运 原唱' },
          stat: { duration: '04:12', video: 100 },
          owner: { name: 'UP' },
        },
      ],
    })
  }
  try {
    const env = makeEnv({ source: 'bilibili' })
    const tool = env.toolNamed(groupChat(), 'social', 'shangxue_playmusic_search')
    const r = await tool.execute({ song: '多幸运' })
    assert.equal(r.ok, true)
    assert.ok(!neteaseHit, '仅哔哩不应请求网易云')
    assert.ok(r.bilibili.includes('BV1zzzzzzzzz'))
    assert.equal(r.netease, '', '仅哔哩时网易云表格为空')
  } finally {
    globalThis.fetch = realFetch
  }
})

test('点歌只公开当前会话支持的投递方式', () => {
  for (const modes of [[], ['voice'], ['file'], ['voice', 'file']]) {
    const env = makeEnv({}, modes)
    const send = env.toolNamed(groupChat(), 'social', 'shangxue_playmusic_sendsong')
    assert.deepEqual(send?.properties.delivery.enum, modes.length ? modes : undefined)
  }
})

test('缓存读取期间切换账号，不再发歌或向新登录转发通知', async () => {
  const env = makeEnv()
  const key = cacheKey({ platform: 'bilibili', key: 'BV1zzzzzzzzz', targetSec: 600, startSec: 0 })
  const { writeFileSync } = await import('node:fs')
  writeFileSync(env.exported._cache.pathFor(key), Buffer.from('fakemp3'))
  const tool = env.toolNamed(groupChat(), 'social', 'shangxue_playmusic_sendsong')
  const args = { platform: 'bilibili', id: 'BV1zzzzzzzzz' }
  const job = tool.execute(args)
  const get = env.ctx.bots.get
  env.ctx.bots.get = (...args) => ({ ...get(...args), selfId: 'another-account' })
  assert.equal((await job).queued, true)
  assert.equal((await tool.execute(args)).ok, false)
  await new Promise(resolve => setTimeout(resolve, 80))
  assert.deepEqual(env.sentVoices, [])
})

test('sendsong 工具：缓存命中直接发语音条，不再下载', async () => {
  const env = makeEnv()

  const key = cacheKey({ platform: 'bilibili', key: 'BV1zzzzzzzzz', targetSec: 600, startSec: 0 })
  const cachePath = env.exported._cache.pathFor(key)
  const { writeFileSync, mkdirSync } = await import('node:fs')
  writeFileSync(cachePath, Buffer.from('fakemp3'))

  const tool = env.toolNamed(groupChat(), 'social', 'shangxue_playmusic_sendsong')
  const r = await tool.execute({ platform: 'bilibili', id: 'BV1zzzzzzzzz', title: '多幸运' })
  assert.equal(r.ok, true)
  assert.equal(r.queued, true)
  await new Promise((resolve, reject) => {
    const deadline = Date.now() + 3000
    function delivered() {
      if (env.sentVoices.length >= 2) return resolve()
      if (Date.now() > deadline) return reject(Error('后台未投递语音'))
      setTimeout(delivered, 10)
    }
    delivered()
  })
  assert.equal(env.sentVoices.length, 2)
  assert.match(JSON.stringify(env.sentVoices[0].voice), /audio/)
  assert.match(JSON.stringify(env.sentVoices[1].voice), /多幸运.*点好了/)
  assert.equal(env.sentVoices[0].target.id, String(GROUP))
})

async function sendCached({
  protocol = 'onebot',
  delivery = 'voice',
  chat = groupChat(),
  error,
} = {}) {
  const env = makeEnv({}, [delivery])
  const key = cacheKey({ platform: 'netease', key: '12345', targetSec: 600, startSec: 0 })
  const { writeFileSync } = await import('node:fs')
  writeFileSync(env.exported._cache.pathFor(key), Buffer.from('audio'))
  const calls = [],
    warnings = []
  env.ctx.logger.warn = (...args) => warnings.push(args.join(' '))
  const send = async (id, content, options) => {
    calls.push({ id, content, options })
    if (error && content.type !== 'text') throw error
    return 'receipt'
  }
  const bot = env.ctx.bots.get()
  env.ctx.bots.get = () => ({ ...bot, protocol, sendMessage: send, sendPrivateMessage: send })
  const tool = env.toolNamed(chat, 'social', 'shangxue_playmusic_sendsong')
  const result = await tool.execute({ platform: 'netease', id: '12345', delivery, title: '春庭雪' })
  assert.equal(result.queued, true)
  assert.match(result.message, /尚未确认送达/)
  const { setTimeout: sleep } = await import('node:timers/promises')
  for (let i = 0; i < 100 && calls.length < 2; i++) await sleep(10)
  assert.equal(calls.length, 2)
  assert.equal(calls[1].content.type, 'text')
  assert.equal(calls[1].options, undefined)
  return { audio: calls[0], notice: calls[1].content.attrs.content, warnings }
}

registerToolsTests({ sendCached, GROUP, ownerChat, OWNER, makeEnv, targetOf, jsonResponse, groupChat, APIFOX_PROXY, OTHER }, {
  get apifox() { return apifox }
})

test('仅提供 fetch 时搜索和媒体下载都走实例 HTTP 服务', async t => {
  const calls = []
  const dir = mkdtempSync(join(tmpdir(), 'profile-music-'))
  const { rmSync } = await import('node:fs')
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  t.mock.method(globalThis, 'fetch', () => assert.fail('不得绕过框架 HTTP'))
  const http = {
    async fetch(url) {
      calls.push(String(url))
      return String(url).endsWith('/music')
        ? new Response(Buffer.from('ID3xxxxxxxxxxxxxxxxxxxxxxxx'))
        : Response.json({ code: 0, data: { result: [] } })
    },
  }
  await fetchJson(http, 'https://example.test/search')
  await downloadTo(http, 'https://example.test/music', join(dir, 'music.mp3'))
  assert.deepEqual(calls, ['https://example.test/search', 'https://example.test/music'])
})

test('固定分区跟随点歌的目标权限，不在后台宣告工具', () => {
  const fn = makeEnv({ ownerOnly: true }).rules[0]
  assert.equal(fn({}), '')
  assert.equal(fn({ target: { type: 'group', id: '99' } }), '')
  assert.equal(fn({ target: { type: 'private', id: '99' } }), '')
  assert.match(fn({ target: { type: 'private', id: OWNER } }), /shangxue_playmusic_search/)
})

function apifox(target, init) {
  return globalThis.fetch(APIFOX_PROXY, { ...init, headers: { 'api-u': target } })
}
