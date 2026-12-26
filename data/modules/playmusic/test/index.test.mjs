import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { apply } from '../lib/index.js'
import { toSeconds, scoreCandidate, fetchJson, searchBili, downloadTo } from '../lib/providers/bilibili.js'
import { searchNetease, songUrlNetease } from '../lib/providers/netease.js'
import { cacheKey, PlayCache } from '../lib/cache/store.js'
import {
  EmptyResponseError,
  fetchRace,
  resolveProxy,
} from '../lib/utils/fetch-race.js'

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

test('toSeconds：兼容 "04:12" 与纯秒数', () => {
  assert.equal(toSeconds('04:12'), 252)
  assert.equal(toSeconds('1:00:00'), 3600)
  assert.equal(toSeconds(252), 252)
  assert.equal(toSeconds('252'), 252)
  assert.equal(toSeconds(''), 0)
  assert.equal(toSeconds('abc'), 0)
})

test('scoreCandidate：标题含歌名、时长达标的得分更高', () => {
  const good = scoreCandidate(
    { title: '多幸运 韩雪 原唱 完整版', duration: 252, play: 1_000_000 },
    '多幸运',
  )
  const bad = scoreCandidate({ title: '完全无关的视频', duration: 20, play: 10 }, '多幸运')
  assert.ok(good > bad, '匹配的分应高于不匹配的')
})

test('fetchJson：能从 HTML 错误页里抠出 JSON', async () => {
  const realFetch = globalThis.fetch
  globalThis.fetch = async () =>
    new Response('<br />错误 <br />{"code":0,"data":[1,2]}', { status: 200 })
  try {
    const j = await fetchJson({ fetch, apifox }, 'http://x', { retries: 1 })
    assert.equal(j.code, 0)
    assert.deepEqual(j.data, [1, 2])
  } finally {
    globalThis.fetch = realFetch
  }
})

test('resolveProxy：留空走 apifox，direct 只直连，其它地址按前缀代理', () => {
  assert.equal(resolveProxy('').kind, 'apifox')
  assert.deepEqual(resolveProxy('').channels, ['direct', 'proxy'])
  assert.deepEqual(resolveProxy('direct').channels, ['direct'])
  assert.deepEqual(resolveProxy('off').channels, ['direct'])
  assert.equal(resolveProxy('https://px.example.com/').kind, 'prefix')
  assert.deepEqual(resolveProxy('https://px.example.com/').channels, ['direct', 'proxy'])
})

test('fetchRace：直连失败时用 apifox 代理的结果', async () => {
  const realFetch = globalThis.fetch
  globalThis.fetch = async (url) => {
    if (String(url) === APIFOX_PROXY) return jsonResponse({ ok: true })
    return new Response('boom', { status: 502 })
  }
  try {
    const res = await fetchRace({ fetch, apifox }, 'https://api.example.com/x', {}, { timeoutMs: 2000 })
    assert.deepEqual(await res.json(), { ok: true })
  } finally {
    globalThis.fetch = realFetch
  }
})

test('fetchRace：空响应不算成功，全部为空时抛 EmptyResponseError', async () => {
  const realFetch = globalThis.fetch
  globalThis.fetch = async () =>
    new Response('   ', { status: 200, headers: { 'content-type': 'text/plain' } })
  try {
    await assert.rejects(
      () => fetchRace({ fetch, apifox }, 'https://api.example.com/x', {}, { timeoutMs: 2000 }),
      (error) => error instanceof EmptyResponseError,
    )
  } finally {
    globalThis.fetch = realFetch
  }
})

test('fetchRace：validate 不过关的结果被丢弃，换另一条通道', async () => {
  const realFetch = globalThis.fetch
  globalThis.fetch = async (url) => {
    const isProxy = String(url) === APIFOX_PROXY
    return jsonResponse(isProxy ? { songs: [1] } : { songs: [] })
  }
  try {
    const res = await fetchRace(
      { fetch, apifox },
      'https://api.example.com/x',
      {},
      {
        timeoutMs: 2000,
        validate: async (response) => {
          const json = await response.json()
          return Array.isArray(json.songs) && json.songs.length > 0
        },
      },
    )
    assert.deepEqual(await res.json(), { songs: [1] })
  } finally {
    globalThis.fetch = realFetch
  }
})

test('searchBili：搜索词仅去空格，过滤翻唱并优先匹配标题', async () => {
  const realFetch = globalThis.fetch
  const payload = {
    code: 0,
    data: [
      {
        bvid: 'BV1aaaaaaaaa',
        video: { title: '多幸运 韩雪 官方MV' },
        stat: { duration: '04:12', video: 1000000 },
        owner: { name: 'UP1' },
      },
      {
        bvid: 'BV2bbbbbbbbb',
        video: { title: '多幸运 翻唱 cover' },
        stat: { duration: '04:05', video: 999999 },
        owner: { name: 'UP2' },
      },
      {
        bvid: 'BV3ccccccccc',
        video: { title: '别的歌' },
        stat: { duration: '03:00', video: 10 },
        owner: { name: 'UP3' },
      },
    ],
  }
  const queries = []
  globalThis.fetch = async (url) => {
    queries.push(new URL(url).searchParams.get('msg'))
    return new Response(JSON.stringify(payload), { status: 200 })
  }
  try {
    const rows = await searchBili({ fetch, apifox }, '多幸运 韩雪', { limit: 5, proxy: 'direct' })
    assert.deepEqual(queries, ['多幸运韩雪'])
    assert.equal(rows[0].bvid, 'BV1aaaaaaaaa', '应选官方原唱')
    assert.ok(!rows.some((r) => r.bvid === 'BV2bbbbbbbbb'), '翻唱被排除')
    assert.ok(
      rows.every((r) => r.duration > 0),
      'duration 已转秒',
    )
  } finally {
    globalThis.fetch = realFetch
  }
})

test('searchNetease：走公开搜索接口，不发 Cookie', async () => {
  const realFetch = globalThis.fetch
  const seen = []
  globalThis.fetch = async (url, init) => {
    seen.push({ url: String(url), target: targetOf(url, init), cookie: cookieOf(init) })
    return jsonResponse({
      code: 200,
      result: {
        songs: [
          {
            id: 5,
            name: '晴天',
            alias: ['Sunny'],
            artists: [{ name: '周杰伦' }],
            album: { name: '叶惠美' },
            duration: 269000,
          },
        ],
      },
    })
  }
  try {
    const rows = await searchNetease({ fetch, apifox }, '晴天 原唱')
    assert.equal(rows.length, 1)
    assert.equal(rows[0].id, 5)
    assert.equal(rows[0].artists, '周杰伦')
    assert.equal(rows[0].durationSec, 269)
    assert.equal(rows[0].alias, 'Sunny')
    const direct = seen.find((s) => s.url.includes('music.163.com'))
    assert.ok(direct, '应有直连请求')
    assert.equal(new URL(direct.url).searchParams.get('s'), '晴天 原唱')
    assert.ok(direct.url.includes('/api/search/get/web'))
    assert.ok(!direct.url.includes('weapi'))
    assert.ok(
      seen.every((s) => s.cookie === undefined),
      '任何通道都不应带 Cookie',
    )
    assert.ok(
      seen.some((s) => s.url === APIFOX_PROXY),
      '默认应同时走 apifox 代理',
    )
  } finally {
    globalThis.fetch = realFetch
  }
})

test('songUrlNetease：从 Meting 返回的 JSON 里取直链', async () => {
  const realFetch = globalThis.fetch
  globalThis.fetch = async (url) => {
    const u = String(url)
    if (u.includes('server=netease')) {
      return new Response(JSON.stringify({ url: 'https://cdn.example.com/a.mp3' }), {
        headers: { 'content-type': 'application/json' },
      })
    }
    throw new Error('unexpected ' + u)
  }
  try {
    const r = await songUrlNetease({ fetch, apifox }, 5)
    assert.equal(r.url, 'https://cdn.example.com/a.mp3')
    assert.equal(r.type, 'mp3')
  } finally {
    globalThis.fetch = realFetch
  }
})

test('cacheKey：平台/参数不同则不同，相同则一致', () => {
  const a = cacheKey({ platform: 'bilibili', key: 'BV1', targetSec: 600, startSec: 0 })
  const b = cacheKey({ platform: 'bilibili', key: 'BV1', targetSec: 600, startSec: 0 })
  const c = cacheKey({ platform: 'netease', key: 'BV1', targetSec: 600, startSec: 0 })
  assert.equal(a, b)
  assert.notEqual(a, c)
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

test('群聊语音和私聊文件都使用本地音频数据，沿用适配器的超时设置', async () => {
  const group = await sendCached()
  assert.equal(group.audio.options, undefined)
  assert.equal(group.audio.content.attrs.url, 'data:audio/mpeg;base64,YXVkaW8=')
  assert.equal(group.audio.id, String(GROUP))
  assert.match(group.notice, /点好了/)
  const direct = await sendCached({ delivery: 'file', chat: ownerChat() })
  assert.equal(direct.audio.options, undefined)
  assert.equal(direct.audio.content.attrs.url, 'data:audio/mpeg;base64,YXVkaW8=')
  assert.equal(direct.audio.id, String(OWNER))
  const other = await sendCached({ protocol: 'sandbox' })
  assert.equal(other.audio.options, undefined)
})

test('OneBot 发送回执超时只提示未确认，不误报失败、不重复发歌，明确拒绝仍报错', async () => {
  const error = Object.assign(Error('send_group_msg 失败：超时'), {
    code: 'AURABOT_DELIVERY',
    outcome: 'unknown',
  })
  const { notice, warnings } = await sendCached({ error })
  assert.match(notice, /春庭雪.*等待回执超时.*无法确认是否送达/)
  assert.doesNotMatch(notice, /点歌失败|点好了/)
  assert.match(warnings.join(' '), /送达未确认.*5 字节.*耗时/)
  const rejected = await sendCached({
    error: Object.assign(Error('上传被拒绝'), { code: 'AURABOT_DELIVERY', outcome: 'rejected' }),
  })
  assert.match(rejected.notice, /点歌失败：上传被拒绝/)
})

test('首次点歌在发语音前完成本地缓存，超时后改发 MP3 不再请求音源或转码', async (t) => {
  const { readFileSync, writeFileSync, readdirSync, rmSync } = await import('node:fs')
  const env = makeEnv({}, ['voice', 'file'])
  const cache = env.exported._cache
  const key = cacheKey({ platform: 'netease', key: '12345', targetSec: 600, startSec: 0 })
  const src = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(64, 1)])
  const mp3 = Buffer.from('rendered-audio')
  const original = globalThis.fetch
  let requests = 0,
    renders = 0
  t.after(() => {
    globalThis.fetch = original
    rmSync(env.dir, { recursive: true, force: true })
  })
  globalThis.fetch = async (url, init) => {
    requests++
    if (targetOf(url, init).includes('server=netease'))
      return jsonResponse({ url: 'https://cdn.example.com/song.mp3' })
    return new Response(src)
  }
  env.ctx.ffmpeg = {
    path: () => 'ffmpeg',
    run: async (args) => {
      renders++
      assert.deepEqual(readFileSync(args[args.indexOf('-i') + 1]), src)
      writeFileSync(args.at(-1), mp3)
    },
  }
  const bot = env.ctx.bots.get()
  const media = [],
    notices = []
  env.ctx.bots.get = () => ({
    ...bot,
    async sendMessage(_, content) {
      if (content.type === 'text') notices.push(content.attrs.content)
      else {
        media.push({
          url: content.attrs.url,
          cache: readFileSync(cache.pathFor(key)),
          files: readdirSync(cache.dir),
        })
        if (media.length === 1)
          throw Object.assign(Error('超时'), { code: 'AURABOT_DELIVERY', outcome: 'unknown' })
      }
      return 'receipt'
    },
  })
  const tool = env.toolNamed(groupChat(), 'social', 'shangxue_playmusic_sendsong')
  const run = async (delivery, n) => {
    const result = await tool.execute({ platform: 'netease', id: '12345', delivery })
    assert.ok(result.queued)
    for (let i = 0; i < 200 && notices.length < n; i++)
      await new Promise((resolve) => setTimeout(resolve, 10))
    assert.equal(notices.length, n)
  }
  await run('voice', 1)
  assert.match(notices[0], /无法确认是否送达/)
  const before = requests
  assert.ok(before > 0)
  await run('file', 2)
  assert.match(notices[1], /点好了/)
  assert.equal(requests, before)
  assert.equal(renders, 1)
  assert.equal(media.length, 2)
  for (const sent of media) {
    assert.equal(sent.url, 'data:audio/mpeg;base64,' + mp3.toString('base64'))
    assert.deepEqual(sent.cache, mp3)
    assert.deepEqual(sent.files, [key + '.mp3'])
  }
})

test('sendsong 工具：platform 非法直接报错', async () => {
  const env = makeEnv()
  const tool = env.toolNamed(groupChat(), 'social', 'shangxue_playmusic_sendsong')
  const r = await tool.execute({ platform: 'qqmusic', id: 'x' })
  assert.equal(r.ok, false)
})

test('下载请求使用 file 能力发送可保存的 MP3，复用语音缓存', async () => {
  const env = makeEnv({}, ['file'])
  const key = cacheKey({ platform: 'netease', key: '12345', targetSec: 600, startSec: 0 })
  const { writeFileSync } = await import('node:fs')
  writeFileSync(env.exported._cache.pathFor(key), Buffer.from('audio'))
  const tool = env.toolNamed(groupChat(), 'social', 'shangxue_playmusic_sendsong')
  const args = { platform: 'netease', id: '12345', title: '晴天/现场' }
  assert.equal((await tool.execute({ ...args, delivery: 'link' })).ok, false)
  const result = await tool.execute({ ...args, delivery: 'file' })
  assert.equal(result.delivery, 'file')
  const { setTimeout: sleep } = await import('node:timers/promises')
  for (let i = 0; i < 100 && env.sentVoices.length < 2; i++) await sleep(10)
  assert.deepEqual(env.sentVoices[0]?.voice, {
    type: 'file',
    attrs: { url: 'data:audio/mpeg;base64,YXVkaW8=', name: '晴天_现场.mp3' },
  })
  assert.equal(env.sentVoices[0].target.id, String(GROUP))
})

test('sendsong 工具：整条 B 站链接也能抠出 BV 号', async () => {
  const env = makeEnv()
  const key = cacheKey({ platform: 'bilibili', key: 'BV1zzzzzzzzz', targetSec: 600, startSec: 0 })
  const { writeFileSync, mkdirSync } = await import('node:fs')
  writeFileSync(env.exported._cache.pathFor(key), Buffer.from('fakemp3'))
  const tool = env.toolNamed(groupChat(), 'social', 'shangxue_playmusic_sendsong')
  const r = await tool.execute({
    platform: 'bilibili',
    id: 'https://www.bilibili.com/video/BV1zzzzzzzzz?p=1',
  })
  assert.equal(r.ok, true)
  assert.equal(r.queued, true)
  await new Promise((resolve, reject) => {
    const deadline = Date.now() + 3000
    function delivered() {
      if (env.sentVoices.length) return resolve()
      if (Date.now() > deadline) return reject(Error('后台未投递语音'))
      setTimeout(delivered, 10)
    }
    delivered()
  })
})

test('固定分区：默认提示词含两个工具名并替换 {{source}} 等变量', () => {
  const env = makeEnv({ source: 'both' })
  const text = env.rules[0]({ target: { platform: 'qq', botId: 'bot', type: 'group', id: '1' } })
  assert.match(text, /shangxue_playmusic_search/)
  assert.match(text, /shangxue_playmusic_sendsong/)
  assert.match(text, /哔哩哔哩 \+ 网易云/, '{{source}} 已替换为当前来源')
  assert.ok(!/\{\{/.test(text), '不应残留未替换的 {{变量}}')
})

test('固定分区：用户自定义提示词里的 {{变量}} 也会被替换', () => {
  const env = makeEnv({
    source: 'netease',
    prompt: '来源={{source}} 搜={{searchTool}} 放={{sendTool}} 每平台={{perLimit}}条',
  })
  const text = env.rules[0]({ target: { platform: 'qq', botId: 'bot', type: 'group', id: '1' } })
  assert.equal(
    text,
    '来源=仅网易云 搜=shangxue_playmusic_search 放=shangxue_playmusic_sendsong 每平台=5条',
  )
})

test('/status 路由：返回 ffmpeg 探测、来源与分钟换算', async () => {
  const env = makeEnv({ source: 'netease', targetMinutes: 8 })
  const r = await env.routes.get('/status')()
  assert.equal(r.ok, true)
  assert.equal(r.source, 'netease')
  assert.equal(r.targetSec, 480, '8 分钟应换算成 480 秒')
  assert.equal(r.targetMinutes, 8)
  assert.equal(r.proxyMode, 'apifox', '代理留空时默认走 apifox')
  assert.deepEqual(r.proxyChannels, ['direct', 'proxy'])
  assert.ok('ffmpegOk' in r)
})

test('targetMinutes：分钟滑块 4~30 夹取，默认 10（=600 秒）', async () => {
  const env = makeEnv()
  const r = await env.routes.get('/status')()
  assert.equal(r.targetSec, 600, '默认 10 分钟 = 600 秒')
  const low = makeEnv({ targetMinutes: 1 })
  assert.equal((await low.routes.get('/status')()).targetSec, 240, '低于 4 分钟夹到 4 = 240 秒')
  const high = makeEnv({ targetMinutes: 99 })
  assert.equal(
    (await high.routes.get('/status')()).targetSec,
    1800,
    '高于 30 分钟夹到 30 = 1800 秒',
  )
})

test('proxy：留空时走直连 + 内置 apifox 并行', async () => {
  const realFetch = globalThis.fetch
  const hits = []
  globalThis.fetch = async (url, init) => {
    hits.push({ url: String(url), target: targetOf(url, init) })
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
    const env = makeEnv({ source: 'bilibili', proxy: '' })
    const tool = env.toolNamed(groupChat(), 'social', 'shangxue_playmusic_search')
    const r = await tool.execute({ song: '多幸运' })
    assert.equal(r.ok, true)
    assert.ok(
      hits.some((h) => h.url === APIFOX_PROXY && h.target.startsWith('https://api.xingzhige.com/')),
      '应有 apifox 代理请求',
    )
    assert.ok(
      hits.some((h) => h.url.startsWith('https://api.xingzhige.com/')),
      '应有直连请求',
    )
  } finally {
    globalThis.fetch = realFetch
  }
})

test('指令：默认 /music 命中缓存时发提示+语音条并接管消息', async () => {
  const env = makeEnv({ source: 'bilibili', commandEnabled: true })

  const key = cacheKey({ platform: 'bilibili', key: 'BV1zzzzzzzzz', targetSec: 600, startSec: 0 })
  const { writeFileSync, mkdirSync } = await import('node:fs')
  writeFileSync(env.exported._cache.pathFor(key), Buffer.from('fakemp3'))

  const realFetch = globalThis.fetch
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({
        code: 0,
        data: [
          {
            bvid: 'BV1zzzzzzzzz',
            video: { title: '多幸运 原唱' },
            stat: { duration: '04:12', video: 100 },
            owner: { name: 'UP' },
          },
        ],
      }),
    )
  try {
    const claimed = await env.feedMessage({
      kind: 'group',
      chatId: `group:${GROUP}`,
      userId: OTHER,
      groupId: GROUP,
      text: '/music 多幸运',
    })
    assert.equal(claimed, true, '应接管消息')
    assert.equal(env.sentVoices.length, 1, '发了一条语音条')
    assert.ok(
      env.sentTexts.some((t) => /正在找《多幸运》/.test(t.text)),
      '应有「去找…稍等」提示',
    )
  } finally {
    globalThis.fetch = realFetch
  }
})

test('指令：/指令名 后面空歌名时只回用法，不搜不下', async () => {
  const env = makeEnv({ commandEnabled: true })
  const claimed = await env.feedMessage({
    kind: 'group',
    chatId: `group:${GROUP}`,
    userId: OTHER,
    text: '/music',
  })
  assert.equal(claimed, true)
  assert.ok(env.sentTexts.some((t) => /点歌用法/.test(t.text)))
  assert.equal(env.sentVoices.length, 0)
})

test('指令：不是 /music 的消息不接管', async () => {
  const env = makeEnv({ commandEnabled: true })
  const claimed = await env.feedMessage({
    kind: 'group',
    chatId: `group:${GROUP}`,
    userId: OTHER,
    text: '点歌 多幸运',
  })
  assert.equal(claimed, false, '不带斜杠的不由指令接管（交给 AI 工具）')
})

test('指令：关掉「注册单独的点歌指令」后不接管', async () => {
  const env = makeEnv({})
  const claimed = await env.feedMessage({
    kind: 'group',
    chatId: `group:${GROUP}`,
    userId: OTHER,
    text: '/music 多幸运',
  })
  assert.equal(claimed, false)
})

test('指令：自定义指令名生效（/dian 歌名）', async () => {
  const env = makeEnv({ commandName: 'dian', commandEnabled: true })
  const claimed = await env.feedMessage({
    kind: 'group',
    chatId: `group:${GROUP}`,
    userId: OTHER,
    text: '/dian',
  })
  assert.equal(claimed, true, '自定义名 /dian 应命中')
  assert.ok(env.sentTexts.some((t) => /点歌用法/.test(t.text)))
})

test('指令：ownerOnly 打开时非主人用 /music 不接管', async () => {
  const env = makeEnv({ ownerOnly: true, commandEnabled: true })
  const claimed = await env.feedMessage({
    kind: 'group',
    chatId: `group:${GROUP}`,
    userId: OTHER,
    text: '/music 多幸运',
  })
  assert.equal(claimed, false)
})

test('/status 路由：返回指令开关与指令名', async () => {
  const env = makeEnv({ commandEnabled: true, commandName: 'music' })
  const r = await env.routes.get('/status')()
  assert.equal(r.commandEnabled, true)
  assert.equal(r.commandName, 'music')
})

test('默认提示词：只点原唱、含工具名与判断维度', () => {
  const env = makeEnv({ commandEnabled: true })
  const text = env.rules[0]({ target: { platform: 'qq', botId: 'bot', type: 'group', id: '1' } })
  assert.match(text, /只点原唱/, '应说明只点原唱')
  assert.match(text, /不做翻唱\/变声/, '应说明不做翻唱/变声')
  assert.match(text, /shangxue_playmusic_search/)
  assert.match(text, /shangxue_playmusic_sendsong/)
  assert.match(text, /时长、发布者、标题/, '应含原唱判断维度')
})

test('双通道下载丢弃 HTML，只落盘有效媒体', async (t) => {
  const { downloadTo } = await import('../lib/providers/bilibili.js')
  const { readFileSync, readdirSync, rmSync } = await import('node:fs')
  const dir = mkdtempSync(join(tmpdir(), 'playmusic-race-'))
  const original = globalThis.fetch
  t.after(() => {
    globalThis.fetch = original
    rmSync(dir, { recursive: true, force: true })
  })
  const bytes = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(64, 1)])
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push(url)
    if (String(url) === APIFOX_PROXY) {
      await new Promise((resolve) => setTimeout(resolve, 10))
      return new Response(bytes)
    }
    return new Response('<html>not an audio file</html>')
  }
  const file = join(dir, 'song.mp3')
  await downloadTo({ fetch, apifox }, 'https://example.org/audio', file)
  assert.deepEqual(readFileSync(file), bytes)
  assert.deepEqual(readdirSync(dir), ['song.mp3'])
  assert.equal(calls.length, 2)
})

test('点歌缓存按数量、大小和最近使用时间淘汰，未完成文件不会命中', async () => {
  const { existsSync, utimesSync, rmSync, writeFileSync } = await import('node:fs')
  const root = mkdtempSync(join(tmpdir(), 'playmusic-limit-'))
  try {
    const cache = new PlayCache(root, 6, 2)
    const keys = ['1', '2', '3'].map((n) => n.repeat(32))
    for (const [i, key] of keys.entries()) {
      const work = join(root, 'rendering')
      writeFileSync(work, 'mp3')
      assert.equal(cache.get(key), null)
      cache.publish(key, work)
      const time = new Date(Date.now() - (3 - i) * 1000)
      utimesSync(cache.pathFor(key), time, time)
    }
    assert.equal(cache.get(keys[0]), null)
    assert.ok(cache.get(keys[1]))
    utimesSync(cache.pathFor(keys[1]), new Date(0), new Date(0))
    assert.equal(cache.get(keys[1]), null)
    assert.equal(existsSync(cache.pathFor(keys[1])), false)
    writeFileSync(join(root, 'large'), '1234567')
    assert.equal(cache.publish(keys[0], join(root, 'large')), null)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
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
