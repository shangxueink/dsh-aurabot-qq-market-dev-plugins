import { AsyncLocalStorage } from 'node:async_hooks'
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
  const bot = {
    platform: 'qq',
    id: 'b1',
    getChannel: async (id) => ({ id, type: 'text' }),
    status: 'online',
    selfId: '88',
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
    tool: (f) => {
      on.tool = (turn) => f(turn)?.find((t) => t.name === 'steam_subscription') ?? null
      on.friends = (turn) => f(turn)?.find((t) => t.name === 'steam_group_friends')
      on.status = (turn) => f(turn)?.find((t) => t.name === 'steam_player_status')
    },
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
      session: { bot, platformTurn: true, authority: level },
      sourceMessage: (id) => (id === 'm' ? { text, authority: level, userId: 'u' } : undefined),
    }
  }
  function run(
    action = 'subscribe',
    input = '123456',
    groupId,
    level = 4,
    text = '订阅 Steam ' + input + ' 到群 ' + (groupId || '100'),
    strategy,
  ) {
    const where = turn(level, text)
    if (level < 4) assert.equal(on.tool(where), null)
    where.session.authority = Math.max(4, level)
    const tool = on.tool(where)
    where.session.authority = level
    return tool.execute({ messageId: 'm', action, player: input, groupId, strategy })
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
test('无订阅不发请求，拒绝低权限、伪造消息、跨群未指名和黑名单', async (t) => {
  const { run, on, turn, rows, calls } = await fixture(t)
  assert.equal(on.ms, 60000)
  await on.tick()
  assert.equal(on.tool(turn(4, '', 'private')).name, 'steam_subscription')
  assert.equal(
    (await on.tool(turn()).execute({ action: 'subscribe', player: '123456', messageId: 'forged' }))
      .ok,
    false,
  )
  for (const args of [
    ['subscribe', '123456', undefined, 3],
    ['subscribe', '123456', '200', 4, '订阅123456'],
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
  await run('subscribe', '123456', '200', 5, '好友码 123456 订阅到群 200，全部推送', 'all')
  calls.length = 0
  player.gameextrainfo = 'A'
  await Promise.all([on.tick(), on.tick()])
  assert.equal(calls.length, 1)
  assert.deepEqual(
    sent.map((s) => s.target.id),
    ['100', '200'],
  )
  assert.ok(
    sent.every((s) => s.target.type === 'group' && s.parts[0].attrs.content === '小鱼 开始玩 A 了'),
  )
  on.dispose()
  apply(ctx)
  await on.tick()
  assert.equal(sent.length, 2)
  assert.equal((await run('unsubscribe')).ok, true)
  t.mock.timers.tick(120000)
  player.gameextrainfo = 'B'
  await on.tick()
  assert.equal(sent[2].parts[0].attrs.content, '小鱼 不玩 A 了，玩了 2分钟，开始玩 B 了')
  delete player.gameextrainfo
  await on.tick()
  await on.tick()
  assert.equal(sent[3].parts[0].attrs.content, '小鱼 不玩 B 了')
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
  await run('subscribe', '123456', '200', 5, '好友码 123456 订阅到群 200，全部推送', 'all')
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
  const { run, ctx, on, player, sent, rows, logs } = await fixture(t)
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
  assert.match(logs.join(''), /无法启动浏览器/)
})

test('卡片依赖异常限频提示且不泄露密钥，恢复后可再次附图', async (t) => {
  const { run, ctx, on, player, sent, logs } = await fixture(t)
  await run()
  ctx.puppeteer = {
    launch: async () => { throw Error('(0 , debug_1.default) is not a function not-a-live-key') },
  }
  for (const game of ['A', 'B']) {
    player.gameextrainfo = game
    await on.tick()
  }
  assert.equal(logs.filter((s) => s.includes('debug')).length, 1)
  assert.doesNotMatch(logs.join(''), /not-a-live-key/)
  assert.ok(sent.every((item) => item.parts.length === 1))
  ctx.puppeteer = {
    launch: async () => ({
      newPage: async () => ({ setContent: async () => {}, screenshot: async () => Buffer.from('png') }),
      close: async () => { throw Error('disconnected') },
    }),
  }
  player.gameextrainfo = 'C'
  await on.tick()
  assert.equal(sent.at(-1).parts[1].type, 'image')
  ctx.config.broadcastWithImage = false
  const count = logs.length
  delete ctx.puppeteer
  player.gameextrainfo = 'D'
  await on.tick()
  assert.equal(sent.at(-1).parts.length, 1)
  assert.equal(logs.length, count)
  ctx.config.broadcastWithImage = true
  player.gameextrainfo = 'E'
  await on.tick()
  assert.match(logs.at(-1), /浏览器服务未启用/)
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
  await run('subscribe', '123456', '200', 5, '好友码 123456 订阅到群 200，全部推送', 'all')
  const pages = []
  const shots = []
  let closed = 0
  ctx.puppeteer = {
    launch: async () => ({
      newPage: async () => ({
        setContent: (html) => pages.push(html),
        screenshot: (options) => {
          shots.push(options)
          return Buffer.from('fixture')
        },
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
  assert.match(pages[0], /正在玩<span class="game">A &amp; B<\/span>/)
  assert.match(pages[0], /data:image\/png;base64,iVBOR/)
  assert.match(pages[0], /data:image\/jpeg;base64,/)
  assert.match(pages[0], /border: 2px solid #90b93b/)
  assert.deepEqual(shots[0].clip, { x: 0, y: 0, width: 300, height: 68 })
  assert.equal(shots[0].omitBackground, true)
  assert.equal(sent.length, 2)
  assert.ok(sent.every((s) => s.parts[1].attrs.url.startsWith('data:image/png;base64,')))

  player.gameextrainfo = 'Apex Legends'
  await on.tick()
  assert.match(pages[1], /现在玩<span class="game">Apex Legends<\/span>/)
  delete player.gameextrainfo
  await on.tick()
  assert.match(pages[2], /停止玩<span class="game">Apex Legends<\/span>/)
  assert.match(pages[2], /border: 2px solid #57cbde/)
  assert.equal(closed, 3)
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

test('多群绑定同一玩家，逐目标提交变更并独立刷新基线', async (t) => {
  const { ctx, run, on, player, rows } = await fixture(t)
  await run()
  await run('subscribe', '123456', '200', 5, '好友码 123456 订阅到群 200，全部推送', 'all')
  const sent = []
  ctx.subscriptions.publish = async (notice) => {
    sent.push(notice)
    return { ok: true, receipts: [] }
  }
  player.gameextrainfo = 'A'
  await on.tick()
  await on.tick()
  assert.deepEqual(
    sent.map((n) => n.source.id),
    ['100', '200'],
  )
  assert.ok((await rows()).every((r) => r.game === 'A'))
  player.gameextrainfo = 'B'
  await on.tick()
  assert.equal(sent.length, 4)
  assert.ok((await rows()).every((r) => r.game === 'B'))
})

test('两条主页可只查询或批量订阅，指定群通过本机器人核验，缺少玩家时整批不写入', async (t) => {
  const { on, ctx, bot, turn, player, rows, sent } = await fixture(t)
  const second = { ...player, personaname: '另一位', steamid: identity('654321').steamId }
  const players = [player]
  ctx.http.fetch = async () => Response.json({ response: { players } })
  const links = [player, second].map((p) => 'https://steamcommunity.com/profiles/' + p.steamid)
  const session = turn(4, '推送到 200 这个群 ' + links.join(' '))
  const tool = on.tool(session)
  const calls = []
  bot.getChannel = async (id, type) => {
    calls.push([id, type])
    return { id, type: 'text' }
  }
  const execute = (action, args = {}) =>
    tool.execute({ messageId: 'm', action, players: links, ...args })
  assert.equal((await execute('subscribe')).ok, false)
  assert.deepEqual(await rows(), [])
  players.push(second)
  assert.match(
    (await on.status(session).execute({ messageId: 'm', players: links, action: 'subscribe' }))
      .message,
    /另一位/,
  )
  assert.deepEqual(await rows(), [])
  assert.equal((await execute('subscribe', { groupId: '200' })).ok, true)
  assert.deepEqual(calls, [['200', 'group']])
  assert.deepEqual(
    (await rows()).map((r) => r.groupId),
    ['200', '200'],
  )
  player.gameextrainfo = 'A'
  second.gameextrainfo = 'B'
  await on.tick()
  assert.deepEqual(
    sent.map((s) => s.target.id),
    ['200', '200'],
  )
  assert.ok((await execute('unsubscribe', { groupId: '200' })).ok)
  assert.deepEqual(await rows(), [])
})
test('私聊只投给实际发言者，拒绝跨平台、跨账号、群号冒充、换号和目标查询失败', async (t) => {
  const { on, bot, turn, rows, player, sent } = await fixture(t)
  const where = turn(4, '订阅好友码 123456 到我的私聊')
  const args = { messageId: 'm', action: 'subscribe', player: '123456', destination: 'private' }
  for (const bad of [
    { platform: 'tg' },
    { botId: 'other' },
    { selfId: 'other' },
    { userId: 'other' },
    { groupId: '100' },
  ])
    assert.equal((await on.tool(where).execute({ ...args, ...bad })).ok, false)
  delete where.session.bot
  assert.equal((await on.tool(where).execute(args)).ok, false)
  where.session.bot = { id: bot.id, platform: 'tg', selfId: bot.selfId }
  assert.equal((await on.tool(where).execute(args)).ok, false)
  where.session.bot = bot
  assert.equal((await on.tool(where).execute(args)).ok, true)
  const other = on.tool(turn(4, '订阅好友码 123456 到群 200'))
  for (const reply of [{ type: 'direct', id: '200' }, { id: 'other' }, null]) {
    bot.getChannel = async () => reply
    assert.equal((await other.execute({ ...args, destination: 'group', groupId: '200' })).ok, false)
  }
  assert.equal((await rows()).length, 1)
  const same = turn(4, '订阅好友码 123456')
  same.target.id = 'u'
  assert.ok((await on.tool(same).execute({ ...args, destination: 'current' })).ok)
  player.gameextrainfo = '测试'
  await on.tick()
  assert.deepEqual(sent.map((s) => [s.target.type, s.target.id]).sort(), [
    ['group', 'u'],
    ['private', 'u'],
  ])
  assert.ok((await on.tool(where).execute({ ...args, action: 'unsubscribe' })).ok)
  assert.deepEqual(
    (await rows()).map((r) => r.kind),
    ['group'],
  )
})

test('按播报来源删除玩家，只退对应群且旧记录不能删除重订', async (t) => {
  const { ctx, run, rows } = await fixture(t)
  assert.ok((await run()).ok)
  assert.ok(
    (await run('subscribe', '123456', '200', 4, '好友码 123456 订阅到群 200，全部推送', 'all')).ok,
  )
  const source = ctx.subscriptions.source
  const [f] = await source.features()
  const target = f.origins.find((t) => t.id === '100')
  const args = { feature: f.id, target, binding: target.binding, valid: () => true }
  assert.equal((await source.cancel({ ...args, valid: () => false })).ok, false)
  assert.ok((await source.cancel(args)).ok)
  assert.deepEqual(
    (await rows()).map((r) => r.groupId),
    ['200'],
  )
  assert.ok(
    (await run('subscribe', '123456', undefined, 4, '好友码 123456 订阅本群，全部推送', 'all')).ok,
  )
  assert.equal((await source.cancel(args)).ok, false)
})

test('为同一玩家追加群时先询问，拒绝同轮自选和重放，确认后可随机或替换', async (t) => {
  const { run, rows, on, turn, ctx, bot, player } = await fixture(t)
  await run()
  const ask = await run('subscribe', '123456', '200', 5)
  assert.equal(ask.needsStrategy, true)
  assert.equal((await rows()).length, 1)
  assert.equal((await run('subscribe', '123456', '200', 5, undefined, 'all')).ok, false)
  const second = turn(5, '随机一群')
  second.session.userId = 'u'
  const answer = {
    bot,
    target: second.target,
    userId: 'u',
    authority: 5,
    messageId: 'reply',
    content: '随机一群',
  }
  let wakes = 0
  ctx.requestTurn = () => {
    wakes++
  }
  on.message({ ...answer, userId: 'other' })
  assert.equal(wakes, 0)
  on.message(answer)
  on.message(answer)
  assert.equal(wakes, 1)
  assert.ok(on.tool(second).properties.confirmation.description.includes(ask.confirmation))
  second.sourceMessage = (id) =>
    id === 'reply' ? { userId: 'u', authority: 5, text: '随机一群' } : undefined
  const confirm = () =>
    on.tool(second).execute({
      messageId: 'reply',
      action: 'subscribe',
      strategy: 'one',
      confirmation: ask.confirmation,
    })
  await confirm()
  assert.deepEqual(
    (await rows()).map((r) => r.mode),
    ['one', 'one'],
  )
  assert.equal((await confirm()).ok, false)
  // 共用数据但代理不同，两个分批的同一事件必须给订阅中心完全相同的抽选集合。
  const draws = []
  ctx.profileScope = target => ({ id: target.id, partition: '', storageKey: ctx.instanceId })
  ctx.subscriptions.publish = async ({distribution}) => {
    draws.push(distribution)
    return {ok: true, receipts: []}
  }
  player.gameextrainfo = '新游戏'
  player.gameid = '1'
  await on.tick()
  assert.equal(draws.length, 2)
  assert.equal(draws[0].candidates.length, 2)
  assert.deepEqual(draws[0], draws[1])
  await run('subscribe', '123456', '200', 5, '订阅 Steam 123456 只改到群 200', 'replace')
  assert.deepEqual(
    (await rows()).map((r) => r.groupId),
    ['200'],
  )
})

test('本人绑定后按接收群的名片渲染文字与图片，改名、整小时和跨小时格式与原插件一致', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const { run, ctx, player, sent, on, rows, turn } = await fixture(t)
  const db = ctx.database
  db.extend('user', {
    platform: 'string', botId: 'string', kind: 'string', id: 'string',
    nickname: 'string', name: 'string', channelNicknames: 'json',
  }, { primary: ['platform', 'botId', 'kind', 'id'] })
  const name = (id, nickname) => ({ type: 'group', channelId: id, nickname })
  const user = {
    id: 'u', platform: 'qq', botId: 'b1', kind: 'user', nickname: '主人', name: '平台名',
    channelNicknames: [name('100', '梦梦'), name('200', '小梦')],
  }
  await db.upsert('user', [user, { ...user, botId: 'b2', channelNicknames: [name('100', '其他账号')] }])
  assert.ok((await run('subscribe', '123456', undefined, 5, '订阅我的 Steam 好友码 123456')).ok)
  assert.ok((await run('subscribe', '123456', '200', 5, '好友码 123456 订阅到群 200，全部推送', 'all')).ok)
  assert.ok((await rows()).every((row) => row.memberId === 'u'))
  const pages = []
  ctx.puppeteer = {
    launch: async () => ({
      newPage: async () => ({
        setContent: (html) => pages.push(html),
        screenshot: () => Buffer.from('card'),
      }),
      close() {},
    }),
  }
  player.gameextrainfo = 'Slay the Spire 2'
  await on.tick()
  assert.equal(sent[0].parts[0].attrs.content, '梦梦 开始玩 Slay the Spire 2 了')
  assert.equal(sent[1].parts[0].attrs.content, '小梦 开始玩 Slay the Spire 2 了')
  assert.match(pages[0], />梦梦</)
  assert.match(pages[1], />小梦</)
  t.mock.timers.tick(64 * 60000)
  delete player.gameextrainfo
  await on.tick()
  assert.equal(sent[2].parts[0].attrs.content, '梦梦 不玩 Slay the Spire 2 了，玩了 1小时4分钟')
  await db.set('user', { id: 'u', botId: 'b1' }, { channelNicknames: [name('100', '新名片')] })
  player.gameextrainfo = 'A'
  await on.tick()
  t.mock.timers.tick(60 * 60000)
  player.gameextrainfo = 'B'
  await on.tick()
  assert.equal(sent[6].parts[0].attrs.content, '新名片 不玩 A 了，玩了 1小时，开始玩 B 了')
  assert.equal(sent[7].parts[0].attrs.content, '小鱼 不玩 A 了，玩了 1小时，开始玩 B 了')
  const list = on.friends(turn(4, '查看本群 Steam 好友列表'))
  assert.equal((await list.execute({ messageId: 'm' })).ok, true)
  assert.match(pages.at(-1), />新名片</)
  assert.doesNotMatch(pages.at(-1), />小梦</)
  ctx.accessOf = () => 'blacklisted'
  assert.equal((await list.execute({ messageId: 'm' })).ok, false)
  assert.equal(sent.length, 9)
})

function dialogue(f) {
  const { bot, on, turn } = f
  return (messageId, text, userId = 'u', id = '100', authority = 4) => {
    const where = turn(authority, text)
    where.target.id = id
    where.sourceMessage = mid => mid === messageId ? { text, authority, userId, replyId: 'bot-reply' } : undefined
    on.message({ bot, target: where.target, userId, messageId, content: text, authority,
      elements: [{ type: 'quote', attrs: { content: '999999' } }, { type: 'at', attrs: { id: bot.selfId } },
        { type: 'text', attrs: { content: text } }] })
    return (args = {}) => on.tool(where).execute({ messageId, action: 'subscribe', memberId: 'self', ...args })
  }
}

test('那我呢，我也要订阅：自定义主页和标明的好友码指向本人时，直接用数字', async t => {
  const f = await fixture(t)
  const text = '那我呢？我也要订阅 ' + vanity + ' 好友码是这个 123456'
  const send = dialogue(f)
  const result = await send('m1', text)({ player: vanity })
  assert.ok(result.ok, result.message)
  assert.equal(f.calls.length, 1)
  assert.equal(f.calls[0].u.searchParams.get('steamids'), steamId)
  assert.equal((await f.rows())[0].memberId, 'u')
  const both = await send('m2', text)({ players: [vanity, '123456'], memberId: undefined })
  assert.ok(both.ok, both.message)
  assert.equal((await f.rows()).length, 1)
})

test('分条补充数字、好友码、引用确认归属，期间有人插话仍只绑定本人', async t => {
  const f = await fixture(t)
  const send = dialogue(f)
  const wakes = []
  f.ctx.requestTurn = s => wakes.push(s.messageId)
  send('a', '帮我订阅 Steam 好友码 123456')
  send('recap', '还有这三个Steam订阅')
  send('b', '123456')
  send('c', '好友码')
  assert.equal((await send('d', '是我的好友码', 'other')({ player: '123456' })).ok, false)
  assert.equal((await send('e', '是我的好友码', 'u', '200')()).ok, false)
  const confirm = send('f', '是我的好友码')
  assert.ok(wakes.includes('f'))
  assert.equal((await confirm({ player: '999999' })).ok, false)
  const result = await confirm()
  assert.ok(result.ok, result.message)
  const [row] = await f.rows()
  assert.equal(row.memberId, 'u')
  assert.equal(row.steamId, steamId)
  assert.equal((await send('g', '是我的好友码')()).ok, false)
})

test('上一条已经说订阅自己的 Steam，下一条只给号码也可绑定', async t => {
  const f = await fixture(t)
  const send = dialogue(f)
  send('a', '那我呢？我也要订阅 ' + vanity)
  send('b', '123456')
  const result = await send('c', '好友码')({ player: '123456' })
  assert.ok(result.ok, result.message)
  assert.equal((await f.rows())[0].memberId, 'u')
})

test('分条确认后需要再确认多群策略时，仍使用原请求核对好友码', async t => {
  const f = await fixture(t)
  assert.ok((await f.run('subscribe', '123456', '200', 5)).ok)
  const send = dialogue(f)
  send('a', '帮我订阅 Steam 好友码 123456')
  const ask = await send('b', '是我的好友码')()
  assert.equal(ask.needsStrategy, true)
  const result = await send('c', '全部推送')({ confirmation: ask.confirmation, strategy: 'all' })
  assert.ok(result.ok, result.message)
  const rows = await f.rows()
  assert.equal(rows.length, 2)
  assert.equal(rows.find(r => r.groupId === '100').memberId, 'u')
})

test('已按 Steam 昵称订阅后可以口语化补绑，不重复添加或串用其他群的撤回事件', async t => {
  const f = await fixture(t)
  const send = dialogue(f)
  const added = await send('a', '帮我订阅 Steam 好友码 123456')({ memberId: undefined, player: '123456' })
  assert.ok(added.ok, added.message)
  const [before] = await f.rows()
  assert.ok(!before.memberId)
  f.on['message-deleted']({ type: 'group', platform: 'qq', botId: 'b1', selfId: '88', channelId: '200', messageId: 'a' })
  const result = await send('b', '是我的好友码')()
  assert.ok(result.ok, result.message)
  const rows = await f.rows()
  assert.equal(rows.length, 1)
  assert.equal(rows[0].id, before.id)
  assert.equal(rows[0].memberId, 'u')
})

test('拒绝从过期、撤回、否定、冲突或无权限的消息延续绑定', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const f = await fixture(t)
  const send = dialogue(f)
  const start = id => send(id, '帮我订阅 Steam 好友码 123456')
  start('a')
  t.mock.timers.tick(121000)
  assert.equal((await send('b', '是我的好友码')()).ok, false)
  start('c')
  f.on['message-deleted']({ type: 'group', platform: 'qq', botId: 'b1', selfId: '88', channelId: '100', messageId: 'c' })
  assert.equal((await send('d', '是我的好友码')()).ok, false)
  start('e')
  send('f', '987654')
  assert.equal((await send('g', '是我的好友码')()).ok, false)
  send('h', '帮我订阅 Steam 好友码 123456', 'u', '100', 3)
  assert.equal((await send('i', '是我的好友码')()).ok, false)
  assert.equal((await send('j', '不是我的好友码，帮我订阅 Steam 123456')({ player: '123456' })).ok, false)
  send('k', '帮我订阅 Steam 好友码 123456 和 987654')
  assert.equal((await send('l', '是我的好友码')()).ok, false)
  assert.equal(f.calls.length, 0)
  assert.deepEqual(await f.rows(), [])
})

test('代订不会冒用发起人名片，旧订阅可凭真实 @ 补绑，不重置游玩时长', async (t) => {
  const { run, on, turn, rows, player, sent, ctx } = await fixture(t)
  ctx.database.extend('user', {
    id: 'string', platform: 'string', botId: 'string', kind: 'string', channelNicknames: 'json',
  }, { primary: 'id' })
  await ctx.database.create('user', {
    id: 'friend', platform: 'qq', botId: 'b1', kind: 'user',
    channelNicknames: [{ type: 'group', channelId: '100', nickname: '好朋友' }],
  })
  await run('subscribe', '123456', undefined, 4, '帮我订阅 Steam 好友码 123456')
  player.gameextrainfo = 'A'
  await on.tick()
  const [before] = await rows()
  assert.ok(!before.memberId)
  assert.equal(sent[0].parts[0].attrs.content, '小鱼 开始玩 A 了')
  const args = { action: 'subscribe', messageId: 'm', player: '123456', memberId: 'friend' }
  const where = turn(4, '订阅这位群友的 Steam 好友码 123456')
  assert.equal((await on.tool(where).execute(args)).ok, false)
  const source = where.sourceMessage
  where.sourceMessage = (id) => ({ ...source(id), mentionIds: ['friend'] })
  assert.ok((await on.tool(where).execute(args)).ok)
  const [after] = await rows()
  assert.equal(after.id, before.id)
  assert.equal(after.started, before.started)
  assert.equal(after.memberId, 'friend')
  delete player.gameextrainfo
  await on.tick()
  assert.equal(sent[1].parts[0].attrs.content, '好朋友 不玩 A 了')
})

test('群名片缺失时仅核对目标群的成员，错误账号和私聊回退 Steam 昵称', async (t) => {
  const { run, ctx, bot, player, sent, on, turn } = await fixture(t)
  ctx.database.extend('user', {
    id: 'string', platform: 'string', botId: 'string', kind: 'string', channelNicknames: 'json',
  }, { primary: 'id' })
  const calls = []
  bot.getGuildMember = async (group, member) => {
    calls.push([group, member])
    return { user: { id: calls.length === 1 ? 'u' : 'other' }, nick: '群名片' }
  }
  assert.ok((await run('subscribe', '123456', undefined, 5, '订阅我的 Steam 123456')).ok)
  const where = turn(5, '订阅我的 Steam 123456 到我的私聊')
  assert.ok((await on.tool(where).execute({
    messageId: 'm', action: 'subscribe', player: '123456', destination: 'private',
  })).ok)
  await on.tick()
  assert.equal(calls.length, 0)
  player.gameextrainfo = 'A'
  await on.tick()
  assert.deepEqual(calls, [['100', 'u']])
  assert.equal(sent[0].parts[0].attrs.content, '群名片 开始玩 A 了')
  assert.equal(sent[1].parts[0].attrs.content, '小鱼 开始玩 A 了')
  delete player.gameextrainfo
  await on.tick()
  assert.equal(sent[2].parts[0].attrs.content, '小鱼 不玩 A 了')
  assert.equal(sent[3].parts[0].attrs.content, '小鱼 不玩 A 了')
})

test('多人用好友码、主页及 SteamID64 并发代订和自订只建立一次，只播报一次', async (t) => {
  const { on, turn, rows, player, sent, ctx } = await fixture(t)
  ctx.database.extend('user', {
    id: 'string', platform: 'string', botId: 'string', kind: 'string', channelNicknames: 'json',
  }, { primary: 'id' })
  await Promise.all(['A', 'B', 'C'].map((userId, i) => {
    const input = ['123456', vanity, steamId][i]
    const text = '订阅' + (i === 2 ? '我的' : '') + ' Steam ' + input
    const where = turn(5, text)
    where.sourceMessage = () => ({ userId, authority: 5, text })
    return on.tool(where).execute({ messageId: 'm', action: 'subscribe', player: input })
      .then((result) => assert.ok(result.ok, JSON.stringify(result)))
  }))
  assert.equal((await rows()).length, 1)
  assert.equal((await rows())[0].memberId, 'C')
  player.gameextrainfo = 'Slay the Spire 2'
  await on.tick()
  assert.equal(sent.length, 1)
})

test('旧的重复记录只播一次，安全合并保留最新状态、名片绑定和其他群', async (t) => {
  const { ctx, run, rows, sent, player, on } = await fixture(t)
  await run()
  const [row] = await rows()
  const source = ctx.subscriptions.source
  await ctx.database.upsert(table, [
    { ...row, id: 'second', memberId: 'C', revision: 1 },
    { ...row, id: 'third', revision: 2 },
    { ...row, id: 'elsewhere', groupId: '999' },
  ])
  const feature = 'steam:' + steamId
  const target = { type: 'group', id: '100', selfId: '88', platform: 'qq', botId: 'b1' }
  const request = { feature, target, valid: () => true, bindings: ['second', 'third', row.id] }
  player.gameextrainfo = 'A'
  await on.tick()
  await on.tick()
  assert.equal(sent.length, 1)
  assert.equal((await source.deduplicate({ ...request, valid: () => false })).ok, false)
  assert.equal((await source.deduplicate({ ...request, bindings: [row.id, 'third'] })).ok, false)
  await ctx.database.set(table, { id: 'third' }, { memberId: 'D' })
  assert.equal((await source.deduplicate(request)).ok, false)
  assert.equal((await rows()).length, 4)
  await ctx.database.set(table, { id: 'third' }, { memberId: '' })
  assert.deepEqual(await source.deduplicate(request), { ok: true, removed: 2 })
  assert.equal((await source.deduplicate(request)).ok, false)
  const remaining = await rows()
  assert.equal(remaining.length, 2)
  const keep = remaining.find((r) => r.groupId === '100')
  assert.equal(keep.game, 'A')
  assert.equal(keep.memberId, 'C')
  assert.equal(keep.id, row.id)
  await on.tick()
  assert.equal(sent.length, 1)
})

test('好友列表只查本群真实请求，截图时转义内容，查询不改变播报基线', async (t) => {
  const { ctx, run, player, on, turn, sent, rows, calls } = await fixture(t)
  assert.equal(on.friends(turn(3)), undefined)
  assert.equal(on.friends(turn(4, '', 'private')), undefined)
  const tool = on.friends(turn(4, '看看本群 Steam 好友列表'))
  const args = { messageId: 'm' }
  assert.equal((await tool.execute({ ...args, groupId: '200' })).ok, false)
  assert.equal((await tool.execute({ messageId: 'x' })).ok, false)
  assert.match((await tool.execute(args)).message, /尚未订阅/)
  assert.equal(calls.length, 0)
  assert.equal((await run()).ok, true)
  const other = turn(4, '看看 Steam 好友列表')
  other.target.id = '200'
  assert.match((await on.friends(other).execute(args)).message, /尚未订阅/)
  const previous = await rows()
  player.gameextrainfo = 'A & B'
  player.personaname = '鱼<猫>'
  let html, closed = 0
  ctx.puppeteer = {
    launch: async () => ({
      newPage: async () => ({
        setContent: (page) => { html = page },
        screenshot: () => Buffer.from('image'),
      }),
      close: async () => { closed++ },
    }),
  }
  assert.equal((await tool.execute(args)).ok, true)
  assert.equal(closed, 1)
  assert.match(html, /A &amp; B/)
  assert.match(html, /鱼&lt;猫&gt;/)
  assert.equal(sent[0].parts[0].type, 'image')
  assert.equal(sent[0].target.id, '100')
  assert.deepEqual(await rows(), previous)
  delete ctx.puppeteer
  player.communityvisibilitystate = 1
  assert.equal((await tool.execute(args)).ok, true)
  assert.match(sent[1].parts[0].attrs.content, /资料未公开/)
  assert.doesNotMatch(sent[1].parts[0].attrs.content, /A & B/)
})

test('好友按游戏、在线、离线和未知分组，超过 24 位时分页', async () => {
  const { friend, friendPages } = await import('../lib/card.js')
  const p = { visible: true }
  const friends = [friend('a'), friend('b', p), friend('c', { ...p, online: true, state: 3 }),
    ...Array.from({ length: 22 }, (_, i) => friend(String(i), { ...p, game: 'Test' }))]
  const pages = friendPages(friends)
  assert.deepEqual(pages.map((page) => page.length), [24, 1])
  assert.deepEqual(pages.flat().slice(-4).map((f) => f.detail), ['正在玩 Test', '离开', '离线', '暂时无法查询'])
})

test('同一适配器按运行方案分开轮询并保留已切走的订阅', async t => {
  const {run,ctx,calls,sent,rows,on,player}=await fixture(t)
  const route={'100':'a','200':'b'}
  const active=new AsyncLocalStorage()
  const key=id=>JSON.stringify([ctx.instanceId,id])
  ctx.profileScope=t=>{const id=route[t.id];return {id,partition:id,storageKey:key(id)}}
  ctx.storageScopes=()=>[ctx.instanceId,...['a','b','c'].map(key)]
  ctx.withProfile=(t,fn)=>active.run(route[t.id],fn)
  Object.defineProperty(ctx,'config',{get:()=>({SteamApiKey: active.getStore() || '',broadcastWithImage:false})})
  assert.equal((await run()).ok,true)
  assert.equal((await run('subscribe','123456','200')).ok,true)
  assert.equal((await rows()).length,2)
  calls.length=0
  player.gameextrainfo='游戏'
  player.gameid='1'
  await on.tick()
  assert.deepEqual(calls.map(c=>c.init.headers['x-webapi-key']).sort(),['a','b'])
  assert.deepEqual(sent.map(s=>s.target.id).sort(),['100','200'])
  route['100']='c'
  assert.doesNotMatch((await run('list')).message,/7656/)
  calls.length=0
  await on.tick()
  assert.deepEqual(calls.map(c=>c.init.headers['x-webapi-key']),['b'])
  route['100']='a'
  assert.match((await run('list')).message,/小鱼.*7656/)
})
