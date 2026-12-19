import { AsyncLocalStorage } from 'node:async_hooks'
import { database } from './database.mjs'
import { apply } from '../lib/index.js'
import { render } from '../lib/card.js'
import { parsePage, parseShop } from '../lib/shop.js'
import assert from 'node:assert/strict'
import test from 'node:test'
const time = (s) => Date.parse('2026-12-12T' + s + ':00+08:00')
const table = 'roco_merchant_subscription'
const result = {
  data: {
    merchantActivities: [
      {
        get_props: [
          { nm: '国王球', pr: 3000, limited: 3 },
          { name: '过期', end_time: time('08:00') / 1000 },
        ],
      },
    ],
  },
}
const html =
  '<script>var index=1;var serverNow=' +
  time('08:05') / 1000 +
  ';</script>' +
  [1, 2]
    .map(
      (n) =>
        '<li class="all_show show_' +
        n +
        '"><em>限购3</em><em class="shop_name">商品' +
        n +
        '</em><em class="shop_price">价格：16w</em></li>',
    )
    .join('')
async function fixture(t) {
  t.mock.timers.enable({ apis: ['Date'], now: time('08:03') })
  const on = {},
    sent = [],
    calls = []
  const bot = {
    id: 'main',
    getChannel: async (id) => ({ id, type: 'text' }),
    platform: 'qq',
    selfId: '88',
    status: 'online',
    async sendMessage(id, parts) {
      sent.push([id, parts[0].attrs.content])
      return ['ok']
    },
  }
  const ctx = {
    subscriptions: {
      register(s) {
        this.source = s
      },
      configured() {
        return undefined
      },
      async publish({ feature, source, content }) {
        assert.ok(this.source.features.some((f) => f.id === feature))
        return (await ctx.broadcastTo([source], content))[0]
      },
    },
    database: await database(t),
    instanceId: 'a',
    broadcastTo: async ([target], parts) => {
      assert.equal(target.type, 'group')
      return [{ ok: (await bot.sendMessage(target.id, parts)).length > 0 }]
    },
    root: { config: { enabled: true } },
    config: {},
    on: (event, fn) => (on[event] = fn),
    tool: (fn) => (on.tools = fn),
    setInterval: (fn) => (on.tick = fn),
    bots: { get: () => bot },
    h: (_, attrs) => ({ attrs }),
    text: { sent: (x) => !!x?.length },
    accessOf: ({ channelId }) => (channelId === '300' ? 'blacklisted' : 'whitelisted'),
    http: {
      fetch: async (url) => {
        calls.push(url)
        return Response.json(url.endsWith('/guest') ? { token: 'guest' } : { result })
      },
    },
    logger: { warn() {} },
  }
  apply(ctx)
  const turn = (authority, text = '群 100，200 订阅洛克王国', type = 'group') => ({
    target: { botId: 'main', platform: 'qq', type, id: '100' },
    selfId: '88',
    session: { bot, authority, platformTurn: true },
    sourceMessage: (id) => (id === '1' ? { text, authority, userId: 'admin' } : undefined),
  })
  const run = (op, level = 4, groupIds, text, mid = '1', strategy) => {
    const where = turn(level, text)
    if (level < 4)
      assert.deepEqual(
        on.tools(where).map((t) => t.name),
        ['roco_merchant_current'],
      )
    if (op !== 'current') where.session.authority = Math.max(4, level)
    const tool = on.tools(where).find((t) => t.name === 'roco_merchant_' + op)
    where.session.authority = level
    return tool.execute({ messageId: mid, groupIds, strategy })
  }
  const goto = async (timeStr) => {
    t.mock.timers.setTime(time(timeStr))
    await on.tick()
  }
  return { run, on, ctx, calls, sent, bot, turn, goto }
}
test('默认空库无定时请求，拒绝权限不足、越权、伪造来源、未指名和混入黑名单的群', async (t) => {
  const { on, goto, calls, turn, ctx, run } = await fixture(t)
  await goto('08:05')
  assert.equal(calls.length, 0)
  assert.equal(on.tools(turn(4, '', 'private')).length, 4)
  for (const args of [
    [3],
    [4, '200', '开启本群播报'],
    [5, '200', '订阅1200'],
    [5, '100,300', '订阅100和300'],
    [5, '100', '订阅', '0'],
  ]) {
    assert.equal((await run('subscribe', ...args)).ok, false)
  }
  assert.deepEqual(await ctx.database.get(table, {}), [])
  assert.match((await run('current', 1)).message, /国王球 · 3000 洛克贝 · 限购 3/)
  assert.deepEqual(await ctx.database.get(table, {}), [])
})
test('权限 4 明确指定群号。多群共用一次取数，重载、重复订阅和并发检查均不重复发，同日四轮按北京时间推送', async (t) => {
  const { run, on, sent, calls, ctx, goto } = await fixture(t)
  assert.ok((await run('subscribe')).ok)
  assert.ok(
    (await run('subscribe', 4, '100，200,200', '群 100，200 订阅洛克王国，全部推送', '1', 'all'))
      .ok,
  )
  assert.match((await run('list', 5, '200')).message, /已订阅/)
  assert.equal((await ctx.database.get(table, {})).length, 2)
  await goto('08:04')
  assert.equal(calls.length, 0)
  await Promise.all([goto('08:05'), on.tick()])
  assert.equal(calls.length, 2)
  assert.deepEqual(
    sent.map((s) => s[0]),
    ['100', '200'],
  )
  assert.doesNotMatch(sent[0][1], /过期/)
  on.dispose()
  apply(ctx)
  await run('subscribe')
  await goto('08:06')
  assert.equal(sent.length, 2)
  assert.equal((await run('unsubscribe', 3, '200')).ok, false)
  await run('unsubscribe')
  for (const when of ['12:05', '16:05', '20:05']) await goto(when)
  assert.deepEqual(
    sent.slice(2).map((s) => s[0]),
    ['200', '200', '200'],
  )
  assert.match(sent.at(-1)[1], /20:00–24:00/)
  assert.ok((await run('unsubscribe', 5, '200')).ok)
  assert.equal((await ctx.database.get(table, {})).length, 0)
})
test('首选源失效回落，拒绝过期轮次、未就绪与其他时段商品', async (t) => {
  const { ctx, run, goto, sent } = await fixture(t)
  assert.deepEqual(parseShop({ _source: 'pending', ...result }, time('08:05')), [])
  assert.deepEqual(parsePage(html, time('12:05')), [])
  ctx.http.fetch = async (url) =>
    url.includes('onebiji') ? new Response(html) : new Response(null, { status: 500 })
  await run('subscribe')
  await goto('08:05')
  assert.match(sent[0][1], /商品1 · 16万 洛克贝 · 限购 3/)
  assert.doesNotMatch(sent[0][1], /商品2/)
  await goto('12:05')
  assert.equal(sent.length, 1)
})
test('请求中退订立即生效，离线、调试、全局限制、机器人换号及错过窗口均不发', async (t) => {
  const { ctx, run, goto, bot, sent } = await fixture(t)
  await run('subscribe')
  await run('subscribe', 5, '200', '群 100，200 订阅洛克王国，全部推送', '1', 'all')
  const request = ctx.http.fetch
  ctx.http.fetch = async (url) => {
    await run('unsubscribe')
    bot.status = 'offline'
    return request(url)
  }
  await goto('08:05')
  ctx.http.fetch = request
  bot.status = 'online'
  ctx.root.config.debug = true
  await goto('08:06')
  ctx.root.config.debug = false
  bot.selfId = 'new'
  await goto('08:07')
  bot.selfId = '88'
  const access = ctx.accessOf
  ctx.accessOf = () => 'blacklisted'
  await goto('08:08')
  ctx.accessOf = access
  await goto('08:16')
  assert.equal(sent.length, 0)
  await goto('12:05')
  assert.deepEqual(
    sent.map((s) => s[0]),
    ['200'],
  )
})
test('自定义播报分钟仅补发未成功的群，时间列表清空后不再播报', async (t) => {
  const { on, ctx, run, goto, bot, sent } = await fixture(t)
  on.dispose()
  ctx.config.scheduleTimes = ['08:25']
  apply(ctx)
  await run('subscribe', 5, '100,200', '群 100，200 订阅洛克王国，全部推送', '1', 'all')
  const send = bot.sendMessage
  bot.sendMessage = (id, p) => (id === '200' ? [] : send(id, p))
  await goto('08:05')
  assert.equal(sent.length, 0)
  await goto('08:25')
  bot.sendMessage = send
  await goto('08:26')
  assert.deepEqual(
    sent.map((s) => s[0]),
    ['100', '200'],
  )
  on.dispose()
  ctx.config.scheduleTimes = []
  apply(ctx)
  await goto('12:05')
  assert.equal(sent.length, 2)
})

test('聊天开通后按来源会话播报，取消后停止拉取', async (t) => {
  const { ctx, run, goto, calls } = await fixture(t)
  const events = []
  ctx.subscriptions.publish = async (n) => {
    events.push(n)
    return { ok: true, receipts: [] }
  }
  await run('subscribe')
  await goto('08:05')
  await goto('08:06')
  assert.equal(events.length, 1)
  assert.equal(events[0].feature, 'shop')
  assert.equal(events[0].source.id, '100')
  const before = calls.length
  await run('unsubscribe')
  await goto('12:05')
  assert.equal(calls.length, before)
})

test('引用商店推送退订只影响当前会话，重订后旧消息无效', async (t) => {
  const { ctx, run } = await fixture(t)
  assert.ok(
    (await run('subscribe', 4, '100,200', '群 100，200 订阅洛克王国，全部推送', '1', 'all')).ok,
  )
  const source = ctx.subscriptions.source
  const target = (await source.origins()).find((r) => r.id === '100')
  const args = { feature: 'shop', target, binding: target.binding, valid: () => true }
  assert.ok((await source.cancel(args)).ok)
  assert.deepEqual(
    (await source.origins()).map((r) => r.id),
    ['200'],
  )
  assert.ok((await run('subscribe', 4, undefined, '订阅本群，全部推送', '1', 'all')).ok)
  assert.equal((await source.cancel(args)).ok, false)
})

test('同轮多个群共用商品图，先关闭浏览器再投递，截图失败也回收并降级', async (t) => {
  const { run, ctx, sent, goto } = await fixture(t)
  await run('subscribe', 4, '100,200', '群 100，200 订阅洛克王国，全部推送', '1', 'all')
  let launched = 0
  let closed = 0
  ctx.puppeteer = {
    async launch() {
      launched++
      return {
        newPage: async () => ({
          setViewport() {},
          setContent() {},
          screenshot() {
            if (launched === 2) throw Error('timeout')
            return Buffer.from('test')
          },
        }),
        close() {
          closed++
        },
      }
    },
  }
  ctx.subscriptions.publish = async (n) => {
    assert.equal(closed, launched)
    sent.push(n)
    return { ok: true, receipts: [] }
  }
  await goto('08:05')
  assert.equal(launched, 1)
  assert.equal(closed, 1)
  assert.equal(sent.length, 2)
  assert.equal(sent[0].content.length, 1)
  assert.equal(sent[0].content[0].attrs.url, 'data:image/png;base64,dGVzdA==')
  assert.equal(sent[0].content[0], sent[1].content[0])
  await goto('12:05')
  assert.equal(closed, 2)
  assert.equal(sent[2].content[0].type, 'text')
})

test('商店一次指定多群必须确认，未选策略前不落库', async (t) => {
  const { run, ctx } = await fixture(t)
  const ask = await run('subscribe', 4, '100,200')
  assert.equal(ask.needsStrategy, true)
  assert.deepEqual(await ctx.subscriptions.source.origins(), [])
  await run('subscribe', 4, '100,200', '群 100，200 订阅洛克王国，每次随机一个', '1', 'one')
  assert.deepEqual(await ctx.subscriptions.source.origins(), [])
})

const png = () =>
  new Response(
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64',
    ),
    { headers: { 'content-type': 'image/png' } },
  )
async function cardHtml(items, fetch, source = 'onebiji') {
  let html
  const page = {
    setViewport() {},
    setContent(s) {
      html = s
    },
    screenshot() {
      return Buffer.from('test')
    },
  }
  const browser = { newPage: async () => page, close() {} }
  const ctx = { http: { fetch }, logger: { warn() {} }, puppeteer: { launch: async () => browser } }
  await render(ctx, { source, items, fetchedAt: time('16:05') })
  return html
}

test('商品图标取自商品而非货币，全天和当轮商品分别倒计时，重复图标只请求一次', async () => {
  const page = `<script>var index=3;var serverNow=${time('16:05') / 1000}</script>
  <li class="show_1 show_2 show_3 show_4" onclick="showShopinfo('//img.71acg.net/a.png','网兜球','特制咕噜球','说明')">
    <em>限购100</em><em class="shop_name">网兜球</em><em class="shop_price">价格：3000</em><img src="//res.3839pic.com/coin.png"></li>
  <li class="show_3" data-time="${time('20:00') / 1000}"><div class="gitem"><img src="https://img.71acg.net/a.png"></div>
  <em class="shop_name">魔力果</em><em class="shop_price">价格：0.6w</em></li>`
  const calls = []
  const markup = await cardHtml(parsePage(page, time('16:05')), async (url, opts) => {
    calls.push(url)
    assert.equal(opts.redirect, 'error')
    return png()
  })
  assert.deepEqual(calls, ['https://img.71acg.net/a.png'])
  assert.equal(markup.match(/<img src="data:image\/png;base64,/g)?.length, 2)
  assert.match(markup, /第3轮 .*倒计时：03:55:00/)
  assert.match(markup, /抓取时间：2026-12-12 16:05:00/)
  assert.match(
    markup,
    /类型：特制咕噜球 .*限购：100 .*时段：08:00-24:00.*价格：3,000 .*剩余：07:55:00/,
  )
  assert.match(markup, /时段：16:00-20:00.*价格：6,000 .*剩余：03:55:00/)
})

test('洛克万事屋继承活动时段，名称取图失败后从图鉴补图，单个缺图不会让整张图降级', async () => {
  const items = parseShop(
    {
      merchantActivities: [
        {
          start_time: time('16:00') / 1000,
          end_time: time('20:00') / 1000,
          get_props: [
            { nm: '淘沙球', type: '特制咕噜球', icon_url: 'https://example.org/bad.png' },
            { nm: '失效', icon: 'https://arkmeng.cn/invalid.png' },
            { nm: '普通', image: '/good.png' },
          ],
        },
      ],
    },
    time('16:05'),
  )
  assert.equal(items[0].start, time('16:00'))
  assert.equal(items[0].end, time('20:00'))
  const calls = []
  const markup = await cardHtml(
    items,
    async (url) => {
      calls.push(decodeURI(url))
      if (url.endsWith('/good.png') || url.endsWith('/icon.png')) return png()
      if (url.endsWith('/invalid.png'))
        return new Response('not png', { headers: { 'content-type': 'image/png' } })
      if (decodeURI(url) === 'https://wiki.biligame.com/rocom/淘沙球')
        return new Response(
          '<div class="rocom_item_page_img"><p><img src="https://patchwiki.biligame.com/images/rocom/icon.png"></p></div>',
          { headers: { 'content-type': 'text/html; charset=utf-8' } },
        )
      throw Error('offline')
    },
    'arkmeng',
  )
  assert.ok(!calls.some((url) => url.includes('example.org')))
  assert.ok(calls.includes('https://arkmeng.cn/storage/files/图片/远行商人/淘沙球.png'))
  assert.ok(calls.includes('https://patchwiki.biligame.com/images/rocom/icon.png'))
  assert.match(markup, /数据源：洛克万事屋/)
  assert.match(markup, /<div class="tile">失<\/div>/)
  assert.equal(markup.match(/<img src="data:image\/png;base64,/g)?.length, 2)
})

test('两个群使用不同方案的时间与 HTTP 路径，定时任务不会串用上一个群的配置', async (t) => {
  const { ctx, run, goto, sent } = await fixture(t)
  const active = new AsyncLocalStorage()
  ctx.withProfile = (target, fn) => active.run(target.id, fn)
  ctx.profileScope = (target) => ({ id: target.id, partition: '', storageKey: ctx.instanceId })
  Object.defineProperty(ctx, 'config', {
    get: () => ({ scheduleTimes: [active.getStore() === '100' ? '08:05' : '08:06'] }),
  })
  const request = ctx.http.fetch
  const routes = []
  ctx.http.fetch = async (url) => {
    routes.push(active.getStore())
    return request(url)
  }
  const result = await run('subscribe', 4, '100，200', '群 100，200 订阅洛克王国，全部推送', '1', 'all')
  assert.ok(result.ok)
  await goto('08:05')
  assert.deepEqual(routes, ['100', '100'])
  assert.deepEqual(sent.map(([id]) => id), ['100'])
  await goto('08:06')
  assert.deepEqual(routes, ['100', '100', '200', '200'])
  assert.deepEqual(sent.map(([id]) => id), ['100', '200'])
})
