import { registerBrowserTests } from './community-browser.cases.mjs'
import { dispatcher } from './dispatcher.mjs'
import { accountService } from './account-service.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Journal } from '../lib/journal.js'
import { sharing } from '../lib/share.js'
import { pickSite, subscriptions, readDetail } from '../lib/sources.js'
import { browse } from '../lib/browse.js'
import { apply } from '../lib/index.js'

const bvid = 'BV1234567890'
const detail = {
  bvid,
  aid: 123,
  cid: 5,
  title: '三月',
  owner: { name: '山' },
  pages: [
    { page: 1, cid: 5, part: '上', duration: 100 },
    { page: 2, cid: 8, part: '下', duration: 25 },
  ],
}
const journal = () => new Journal(join(mkdtempSync(join(tmpdir(), 'bili-spec-')), 'journal.json'))

registerBrowserTests({ journal, bvid })

test('每轮只开一个订阅，四个浏览器站点按来源保留链接，未订阅不消耗额度', async () => {
  for (const [site, href] of [
    ['小黑盒', 'https://www.xiaoheihe.cn/app/bbs/link/abcd'],
    ['抖音', 'https://www.douyin.com/video/123456'],
    ['小红书', 'https://www.xiaohongshu.com/explore/abcdabcdabcdabcdabcdabcd'],
    ['红果短剧', 'https://hongguoduanju.com/player/1234'],
  ]) {
    const state = journal()
    let launches = 0,
      closed = 0,
      offered = 0
    const pending = new Set()
    const ctx = {
      on(event, fn) {
        assert.equal(event, 'dispose')
        pending.add(fn)
        return () => { if (pending.delete(fn)) fn() }
      },
      scope: { isActive: true },
      config: { subscriptions: [], perRun: 3, maxRunsPerDay: 3, vision: false },
      ask: assert.fail,
      bots: [{}],
      text: { isSilence: (s) => s === '[SILENT]', clean: (s) => s },
      dataDir: (...p) => p.join('/'),
      puppeteer: {
        launch: async () => {
          launches++
          return {
            newPage: async () => ({
              goto: async (url) => assert.equal(new URL(url).origin, new URL(href).origin),
              waitForSelector: async () => {},
              evaluate: async (script) =>
                script.includes('document.querySelectorAll(comment)')
                  ? { desc: '正文', comments: ['评论'] }
                  : [
                      { title: '假地址', href: 'https://malformed.test/app/bbs/link/1234' },
                      {
                        title: '新游戏',
                        desc: '今日发布',
                        href:
                          site === '红果短剧'
                            ? 'https://hongguoduanju.com/detail?series_id=1234'
                            : href,
                      },
                      {
                        title: '另一张卡片',
                        href:
                          site === '红果短剧'
                            ? 'https://hongguoduanju.com/detail?series_id=1234'
                            : href,
                      },
                    ],
            }),
            close: async () => {
              closed++
            },
          }
        },
      },
    }
    ctx.platformAccounts = accountService(ctx)
    const account = {
      profile: 'abc',
      interests: () => [],
      think: async () => (site === '小黑盒' ? '[SILENT]' : '好看'),
    }
    const task = browse(
      ctx,
      null,
      state,
      null,
      {
        offer: async () => {
          offered++
        },
      },
      () => true,
      account,
    )
    assert.equal((await task.run(true)).count, 0)
    assert.equal(state.data.counts.browse, undefined)
    ctx.config.subscriptions = [site]
    const result = await task.run(true)
    assert.equal(pending.size, 0)
    assert.equal(result.count, 1)
    assert.equal(result.items[0].url, href)
    assert.equal(result.items[0].sampling, 'disabled')
    assert.deepEqual(result.items[0].comments, ['评论'])
    assert.equal(launches, 1)
    assert.equal(closed, 1)
    assert.equal(offered, site === '小黑盒' ? 0 : 1)
  }
})

test('旧版白名单群开关不再授权群发，分享默认只送主人，停用订阅后不恢复', async () => {
  const bot = { platform: 'qq', id: 'b', selfId: '10', sendPrivateMessage: () => ['p'] }
  const journalData = journal()
  const ctx = {
    config: { pushTo: ['白名单群'] },
    root: { config: { owners: [{ platform: 'qq', botId: 'b', userId: '91' }] } },
    services: { get: () => ({ level: () => 5 }) },
    accessOf: () => 'whitelisted',
    get() {},
    bots: { get: () => bot },
  }
  ctx.subscriptions = dispatcher(ctx)
  const share = sharing(
    ctx,
    journalData,
    () => true,
    bot,
    () => bot,
  )
  const item = { title: '游戏', thought: '好', part: 1, at: Date.now(), bvid: 'BV1' }
  assert.ok(await share.offer(item))
  assert.equal(journalData.data.deliveries[0].target.id, '91')
  journalData.data.destinations = { b: [] }
  assert.equal(await share.offer({ ...item, bvid: 'BV2' }), false)
})

test('默认只开启 B 站，每轮在去重的有效订阅中取一个', (t) => {
  assert.deepEqual(subscriptions, ['B站', '抖音', '小红书', '小黑盒', '红果短剧'])
  assert.equal(pickSite(), 'B站')
  assert.equal(pickSite(['无效']), undefined)
  const roll = t.mock.method(Math, 'random', () => 0)
  assert.equal(pickSite(['小黑盒', '小黑盒', '红果短剧']), '小黑盒')
  roll.mock.mockImplementation(() => 0.55)
  assert.equal(pickSite(['小黑盒', '小黑盒', '红果短剧']), '红果短剧')
  for (let i = 0; i < subscriptions.length; i++) {
    roll.mock.mockImplementation(() => (i + 0.5) / subscriptions.length)
    assert.equal(pickSite(subscriptions), subscriptions[i])
  }
})

test('抖音详情仅重试一次瞬时导航故障，保留评论文字兜底，不重试登录和限流', async () => {
  const item = { site: '抖音', url: 'https://www.douyin.com/video/123456' }
  let attempts = 0
  const page = {
    async goto(url) {
      assert.equal(url, item.url)
      if (++attempts === 1) throw Error('net::ERR_CONNECTION_RESET')
    },
    async waitForSelector() {},
    async evaluate(script) {
      assert.match(script, /aria-label/)
      assert.match(script, /评论/)
      return { comments: ['已展开'], played: true }
    },
  }
  await readDetail(page, item, 0)
  assert.equal(attempts, 2)
  assert.deepEqual(item.comments, ['已展开'])
  for (const message of ['请登录', 'HTTP 429', '人工验证', 'HTTP 503']) {
    attempts = 0
    page.goto = async () => { attempts++; throw Error(message) }
    await assert.rejects(readDetail(page, item, 0), { message })
    assert.equal(attempts, message === 'HTTP 503' ? 2 : 1)
  }
})

test('已有同名服务时网上冲浪明确报告注册冲突，不能静默跳过其他账号服务', async () => {
  const { registerAccounts } = await import('../lib/accounts.js')
  const conflict = new Error('bilibili 已有提供者')
  assert.throws(() => registerAccounts({
    get: () => ({}),
    createPlatformAccountBackend: () => ({ profileRoot: () => '', provider: {} }),
    provide: (name) => { assert.equal(name, 'bilibili'); throw conflict },
  }), error => error === conflict)
})

test('冲浪静默时仍记录浏览，不搜索标记也不推送', async () => {
  for (const marker of ['[SILENT]', '[沉默]', '/']) {
    const state = journal()
    const queries = []
    const answers = ['春天\n' + marker, '<message>' + marker + '</message>']
    const video = { bvid, title: '春日', author: '山', at: Date.now(), part: 1 }
    const task = browse(
      { bots: [{}], config: { perRun: 1 }, background: { think: async () => answers.shift() },
        text: { isSilence: (s) => s === '[沉默]', clean: (s) => s } },
      { list: async (word) => { queries.push(word); return [video] }, watch: async () => video },
      state, { describe: async () => '' }, { offer: assert.fail }, () => true,
    )
    assert.equal((await task.run(true)).count, 1)
    assert.deepEqual(queries, ['春天'])
    assert.equal(state.data.history[0].thought, '')
  }
})

test('B 站工具返回对象，默认文本包含视频资料、字幕、热评和搜索结果', async () => {
  let factory
  const target = { platform: 'sandbox', botId: 'bot', type: 'private', id: 'admin' }
  const dir = mkdtempSync(join(tmpdir(), 'bili-tools-'))
  const ctx = {
    config: {}, root: { config: { enabled: true } }, scope: { isActive: true },
    dataDir: (...names) => join(dir, ...names), logger: { warn: assert.fail },
    bots: { get: () => ({ selfId: 'self', status: 'online', supports: () => false }) },
    get() {}, inject() {}, prompt: { context() {} }, middleware() {}, provide() {},
    setInterval() {}, server: { get() {}, post() {} }, on() {}, tool: (fn) => { factory = fn },
    http: { async fetch(url) {
      const path = new URL(url).pathname
      const data = {
        '/x/web-interface/view': { ...detail, desc: '简介文字' },
        '/x/web-interface/nav': { wbi_img: { img_url: 'https://i.hdslb.com/a.png', sub_url: 'https://i.hdslb.com/b.png' } },
        '/x/player/wbi/v2': { subtitle: { subtitles: [{ lan: 'zh', subtitle_url: 'https://i.hdslb.com/sub.json' }] } },
        '/x/v2/reply/wbi/main': { replies: [{ content: { message: '一条热评' } }] },
        '/x/web-interface/wbi/search/type': { result: [detail] },
        '/x/web-interface/popular': { list: [] },
      }[path]
      if (path === '/sub.json') return Response.json({ body: [{ content: '一行字幕' }] })
      assert.ok(data, path)
      return Response.json({ code: 0, data })
    } },
  }
  ctx.subscriptions = dispatcher(ctx)
  apply(ctx)
  const tools = factory({ target })
  const watch = tools.find((t) => t.name === 'bili_watch')
  const search = tools.find((t) => t.name === 'bili_search')
  const found = await search.execute({ query: '三月' })
  assert.equal(Array.isArray(found), false)
  assert.equal(found.items[0].bvid, bvid)
  assert.match(found.message, /三月/)
  assert.match((await search.execute({})).message, /没有/)
  const result = await watch.execute({ link: bvid + '?p=2' })
  assert.equal(result.part, 2)
  for (const word of ['三月', '简介文字', '一行字幕', '一条热评', '?p=2']) assert.ok(result.message.includes(word), word)
})
