import { registerLookupTests } from './steam-lookup.cases.mjs'
import { registerSubscriptionsTests } from './steam-subscriptions.cases.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { database } from './database.mjs'
import { schemaDefaults, schemaToSettings, validateSchema } from 'aurabot'
import { apply, config } from '../lib/index.js'
import { identity } from '../lib/steam.js'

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
async function fixture(t, shared, instanceUuid = 'test') {
  const db = shared ?? await database(t)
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
    instanceId: 'shared-name',
    instanceUuid,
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
registerLookupTests({ steamId, vanity, fixture, table })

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
  const draws = []
  ctx.subscriptions.publish = async ({ distribution }) => {
    draws.push(distribution)
    return { ok: true, receipts: [] }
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

registerSubscriptionsTests({ fixture, vanity, dialogue, steamId, table })
