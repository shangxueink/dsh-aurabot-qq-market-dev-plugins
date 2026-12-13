import test from 'node:test'
import assert from 'node:assert/strict'
import { database } from './database.mjs'
import { schemaDefaults, schemaToSettings, validateSchema } from 'aurabot'
import { apply, config } from '../lib/index.js'
import { identity, verifyInput } from '../lib/steam.js'
test('Steam API Key 启动必填，未配置或只有空白时不能运行', () => {
  const key = schemaToSettings(config).find((field) => field.key === 'SteamApiKey')
  assert.equal(key.required, true)
  assert.equal(key.type, 'password')
  const defaults = schemaDefaults(config)
  for (const value of [undefined, '', '  '])
    assert.equal(validateSchema(config, { ...defaults, SteamApiKey: value }).ok, false)
  assert.equal(validateSchema(config, { ...defaults, SteamApiKey: 'test-key' }).ok, true)
})

const steamId = '76561197960389184'
const table = 'steam_game_subscription'
const vanity = 'https://steamcommunity.com/id/Little_Fish-88/'
async function fixture(t) {
  const db = await database(t)
  const calls = [],
    sent = [],
    logs = [],
    on = {}
  const player = {
    steamid: steamId,
    personaname: '小鱼',
    communityvisibilitystate: 3,
    personastate: 1,
  }
  const bot = { id: 'b1', status: 'online', selfId: '88' }
  const ctx = {
    subscriptions: {
      register(s) {
        this.source = s
      },
      configured() {
        return undefined
      },
      async publish({ feature, source, content }) {
        const entry = (await this.source.features(feature)).find((f) => f.id === feature)
        assert.ok(entry?.origins.some((t) => t.id === source.id && t.selfId === source.selfId))
        return (await ctx.broadcastTo([source], content))[0]
      },
    },
    instanceId: 'test',
    database: db,
    root: { config: { enabled: true } },
    config: { SteamApiKey: 'not-a-live-key' },
    logger: { warn: (s) => logs.push(s) },
    on: (n, f) => (on[n] = f),
    setInterval: (f, ms) => {
      on.tick = f
      on.ms = ms
    },
    tool: (f) => (on.tool = f),
    accessOf: ({ channelId }) => (channelId === '999' ? 'blacklisted' : 'whitelisted'),
    bots: { get: () => bot },
    h: Object.assign((type, attrs) => ({ type, attrs }), {
      image: (src) => ({ type: 'image', src }),
    }),
    http: {
      fetch: async (url, init) => {
        const u = new URL(url)
        calls.push({ u, init })
        if (u.pathname.includes('ResolveVanityURL'))
          return Response.json({ response: { success: 1, steamid: steamId } })
        return Response.json({ response: { players: [player] } })
      },
    },
    broadcastTo: async ([target], parts) => {
      sent.push({ target, parts })
      return [{ ok: true }]
    },
  }
  apply(ctx)
  function turn(level = 4, text = '帮我订阅 Steam 好友码 123456', type = 'group') {
    return {
      target: { id: '100', botId: 'b1', type, platform: 'qq' },
      selfId: '88',
      session: { platformTurn: true, authority: level },
      sourceMessage: (id) => (id === 'm' ? { text, authority: level, userId: 'u' } : undefined),
    }
  }
  function run(
    action = 'subscribe',
    input = '123456',
    groupId,
    level = 4,
    text = '订阅 Steam ' + input + ' 到群 ' + (groupId || '100'),
  ) {
    const where = turn(level, text)
    if (level < 4) assert.equal(on.tool(where), null)
    where.session.authority = Math.max(4, level)
    const tool = on.tool(where)
    where.session.authority = level
    return tool.execute({ messageId: 'm', action, player: input, groupId })
  }
  return { run, ctx, bot, calls, sent, logs, on, player, turn, rows: () => db.get(table, {}) }
}
test('精确换算好友码与 SteamID64，支持两种主页，拒绝越界、伪造链接和截断好友码', () => {
  assert.equal(identity('123456').steamId, steamId)
  assert.equal(identity(steamId).steamId, steamId)
  assert.equal(
    identity('https://steamcommunity.com/profiles/' + steamId + '/?l=schinese').steamId,
    steamId,
  )
  assert.equal(identity(vanity).vanity, 'little_fish-88')
  assert.equal(identity('4294967295').steamId, '76561202255233023')
  for (const value of [
    '0',
    '4294967296',
    '76561197960265728',
    'https://evil.tld/id/aaa',
    'https://steamcommunity.com.example/id/aaa',
    'https://steamcommunity.com/profiles/123',
  ])
    assert.throws(() => identity(value))
  assert.throws(() => verifyInput('123', '好友码是 123456'))
  assert.throws(() => verifyInput(vanity, 'https://steamcommunity.com/id/other'))
})
test('无订阅不发请求，拒绝私聊、低权限、伪造消息、跨群越权和黑名单', async (t) => {
  const { run, on, turn, rows, calls } = await fixture(t)
  assert.equal(on.ms, 60000)
  await on.tick()
  assert.equal(on.tool(turn(5, '', 'private')), null)
  assert.equal(
    (await on.tool(turn()).execute({ action: 'subscribe', player: '123456', messageId: 'forged' }))
      .ok,
    false,
  )
  for (const args of [
    ['subscribe', '123456', undefined, 3],
    ['subscribe', '123456', '200', 4],
    ['subscribe', '123456', '200', 5, '订阅123456'],
    ['subscribe', '123456', '999', 5],
    ['list', '', undefined, 3],
    ['subscribe', '123456', undefined, 4, '订阅123'],
  ]) {
    assert.equal((await run(...args)).ok, false)
  }
  assert.deepEqual(await rows(), [])
  assert.deepEqual(calls, [])
})
test('自定义主页和好友码归并到一个账号，建立基线，查询无需群发，Key 仅随框架 HTTP 请求头传递', async (t) => {
  const { run, player, sent, on, calls, rows } = await fixture(t)
  player.gameextrainfo = '测试游戏'
  assert.equal((await run('subscribe', vanity)).ok, true)
  assert.equal(calls[0].u.searchParams.get('vanityurl'), 'little_fish-88')
  await Promise.all([run(), run('subscribe', 'steamcommunity.com/profiles/' + steamId)])
  assert.equal((await rows()).length, 1)
  assert.equal((await rows())[0].steamId, steamId)
  assert.match((await run('status')).message, /正在玩 测试游戏/)
  assert.match((await run('list')).message, /小鱼.*7656/)
  await on.tick()
  assert.equal(sent.length, 0)
  for (const { u, init } of calls) {
    assert.equal(u.origin, 'https://api.steampowered.com')
    assert.equal(init.headers['x-webapi-key'], 'not-a-live-key')
    assert.equal(init.redirect, 'error')
    assert.ok(!u.href.includes('not-a-live-key'))
  }
})
test('两群共用一次查询，开始、切换、结束各一次；重载不重播、取消仅移除指定群', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const { ctx, run, on, calls, player, sent, rows } = await fixture(t)
  await run()
  await run('subscribe', '123456', '200', 5)
  calls.length = 0
  player.gameextrainfo = 'A'
  await Promise.all([on.tick(), on.tick()])
  assert.equal(calls.length, 1)
  assert.deepEqual(
    sent.map((s) => s.target.id),
    ['100', '200'],
  )
  assert.ok(
    sent.every((s) => s.target.type === 'group' && s.parts[0].attrs.content.includes('开始玩 A')),
  )
  on.dispose()
  apply(ctx)
  await on.tick()
  assert.equal(sent.length, 2)
  assert.equal((await run('unsubscribe')).ok, true)
  t.mock.timers.tick(120000)
  player.gameextrainfo = 'B'
  await on.tick()
  assert.match(sent[2].parts[0].attrs.content, /切换到 B.*结束了 A.*2 分钟/)
  delete player.gameextrainfo
  await on.tick()
  await on.tick()
  assert.match(sent[3].parts[0].attrs.content, /结束了 B/)
  assert.deepEqual(
    sent.map((s) => s.target.id),
    ['100', '200', '200', '200'],
  )
  ctx.config.SteamApiKey = ''
  await run('unsubscribe', steamId, '200', 5)
  assert.deepEqual(await rows(), [])
})
test('离线、改号、全局限制、隐私变化、漏返、网络故障不会触发虚假结束，发送失败逐群重试', async (t) => {
  const { run, on, ctx, player, sent, bot, logs, rows } = await fixture(t)
  player.gameextrainfo = 'A'
  await run()
  await run('subscribe', '123456', '200', 5)
  const api = ctx.http.fetch,
    allowed = ctx.accessOf
  delete player.gameextrainfo
  bot.selfId = '99'
  await on.tick()
  bot.selfId = '88'
  bot.status = 'offline'
  await on.tick()
  bot.status = 'online'
  ctx.accessOf = () => 'blacklisted'
  await on.tick()
  ctx.accessOf = allowed
  ctx.root.config.debug = true
  await on.tick()
  ctx.root.config.debug = false
  player.communityvisibilitystate = 1
  await on.tick()
  player.communityvisibilitystate = 3
  ctx.http.fetch = async () => Response.json({ response: { players: [] } })
  await on.tick()
  ctx.http.fetch = async () => {
    throw Error('not-a-live-key')
  }
  await on.tick()
  assert.ok(!logs.join('').includes('not-a-live-key'))
  assert.equal(sent.length, 0)
  assert.ok((await rows()).every((r) => r.game === 'A'))
  ctx.http.fetch = api
  const send = ctx.broadcastTo
  ctx.broadcastTo = (targets, parts) =>
    targets[0].id === '200' ? [{ ok: false }] : send(targets, parts)
  await on.tick()
  ctx.broadcastTo = send
  await on.tick()
  assert.deepEqual(
    sent.map((s) => s.target.id),
    ['100', '200'],
  )
})
test('请求中退订、权限变化、插件停用均阻止过时操作', async (t) => {
  const { run, on, ctx, turn, sent, player, rows } = await fixture(t)
  const api = ctx.http.fetch
  const where = turn()
  ctx.http.fetch = (...args) => {
    where.session.authority = 3
    return api(...args)
  }
  assert.equal(
    (await on.tool(where).execute({ action: 'subscribe', messageId: 'm', player: '123456' })).ok,
    false,
  )
  assert.deepEqual(await rows(), [])
  ctx.http.fetch = api
  await run()
  player.gameextrainfo = 'A'
  ctx.http.fetch = async (...args) => {
    await run('unsubscribe')
    return api(...args)
  }
  await on.tick()
  assert.equal(sent.length, 0)
  ctx.http.fetch = api
  await run()
  player.gameextrainfo = 'B'
  ctx.http.fetch = (...args) => {
    on.dispose()
    return api(...args)
  }
  await on.tick()
  assert.equal(sent.length, 0)
})
test('批量查询每批最多 100 位，同一账号跨群去重', async (t) => {
  const { run, on, ctx, calls, rows } = await fixture(t)
  await run()
  const [base] = await rows()
  await ctx.database.upsert(
    table,
    Array.from({ length: 100 }, (_, i) => ({
      ...base,
      id: String(i),
      steamId: String(BigInt(steamId) + BigInt(i) + 1n),
    })),
  )
  calls.length = 0
  await on.tick()
  assert.deepEqual(
    calls.map((c) => c.u.searchParams.get('steamids').split(',').length),
    [100, 1],
  )
})
test('缺少密钥或玩家不存在时不创建订阅，卡片渲染失败仍播报文字', async (t) => {
  const { run, ctx, on, player, sent, rows } = await fixture(t)
  assert.equal((await run('subscribe', '999')).ok, false)
  ctx.config.SteamApiKey = ''
  assert.match((await run()).message, /API Key/)
  assert.deepEqual(await rows(), [])
  ctx.config.SteamApiKey = 'test'
  await run()
  player.gameextrainfo = 'A'
  ctx.puppeteer = {
    launch: async () => {
      throw Error('浏览器未安装')
    },
  }
  await on.tick()
  assert.equal(sent[0].parts.length, 1)
})

test('群号、个人主页内的数字不能被模型拿来充当另一个参数', async (t) => {
  const { run, calls, rows } = await fixture(t)
  assert.equal((await run('subscribe', '200', '200', 5, '好友码 123456，推送到群 200')).ok, false)
  assert.equal((await run('subscribe', '200', undefined, 4, '订阅 Steam 到群号：200')).ok, false)
  assert.equal(
    (
      await run(
        'subscribe',
        'https://steamcommunity.com/id/200',
        '200',
        5,
        '订阅 steamcommunity.com/id/200',
      )
    ).ok,
    false,
  )
  assert.equal(
    (await run('subscribe', '200', undefined, 4, '订阅 steamcommunity.com/id/200')).ok,
    false,
  )
  assert.deepEqual(await rows(), [])
  assert.equal(calls.length, 0)
})
test('同一玩家在两个群仅渲染一次，昵称和游戏名称作为纯文本，卡片失败可降级', async (t) => {
  const { run, on, ctx, player, sent } = await fixture(t)
  await run()
  await run('subscribe', '123456', '200', 5)
  const pages = []
  let closed = 0
  ctx.puppeteer = {
    launch: async () => ({
      newPage: async () => ({
        setContent: (html) => pages.push(html),
        screenshot: () => Buffer.from('fixture'),
      }),
      close: async () => {
        closed++
      },
    }),
  }
  player.personaname = '<script>boom</script>'
  player.gameextrainfo = 'A & B'
  await on.tick()
  assert.equal(closed, 1)
  assert.equal(pages.length, 1)
  assert.match(pages[0], /&lt;script&gt;/)
  assert.match(pages[0], /A &amp; B/)
  assert.equal(sent.length, 2)
  assert.ok(sent.every((s) => s.parts[1].attrs.url.startsWith('data:image/png;base64,')))
})

test('SteamID64 区分同名玩家，每个玩家的开始、切换和结束游戏共用独立来源', async (t) => {
  const { ctx, run, on, player, sent } = await fixture(t)
  const second = { ...player, steamid: identity('654321').steamId }
  ctx.http.fetch = async () => Response.json({ response: { players: [player, second] } })
  const list = () => ctx.subscriptions.source.features()
  assert.deepEqual(await list(), [])
  assert.equal((await run()).ok, true)
  assert.equal((await run('subscribe', '654321', '200', 5)).ok, true)
  const features = await list()
  assert.deepEqual(
    features.map((f) => [f.id, f.origins.map((t) => t.id)]),
    [
      ['steam:' + steamId, ['100']],
      ['steam:' + second.steamid, ['200']],
    ],
  )
  const keys = []
  const publish = ctx.subscriptions.publish.bind(ctx.subscriptions)
  ctx.subscriptions.publish = (n) => {
    keys.push(n.feature)
    return publish(n)
  }
  for (const game of ['A', 'B', '']) {
    player.gameextrainfo = game
    await on.tick()
  }
  second.gameextrainfo = 'C'
  await on.tick()
  assert.deepEqual(keys, [...Array(3).fill('steam:' + steamId), 'steam:' + second.steamid])
  assert.deepEqual(
    sent.map((s) => s.target.id),
    ['100', '100', '100', '200'],
  )
  await run('unsubscribe')
  assert.deepEqual(
    (await list()).map((f) => f.id),
    ['steam:' + second.steamid],
  )
})

test('多群绑定同一玩家，自定义策略只提交一次变更，统一刷新各群基线', async (t) => {
  const { ctx, run, on, player, rows } = await fixture(t)
  await run()
  await run('subscribe', '123456', '200', 5)
  const sent = []
  ctx.subscriptions.configured = (id) => (id === 'steam:' + steamId ? true : undefined)
  ctx.subscriptions.publish = async (notice) => {
    sent.push(notice)
    return { ok: true, receipts: [] }
  }
  player.gameextrainfo = 'A'
  await on.tick()
  await on.tick()
  assert.equal(sent.length, 1)
  assert.ok((await rows()).every((r) => r.game === 'A'))
  player.gameextrainfo = 'B'
  await on.tick()
  assert.equal(sent.length, 2)
  assert.ok((await rows()).every((r) => r.game === 'B'))
})
