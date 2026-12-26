import { database } from './database.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeFileSync, readFileSync, existsSync } from 'node:fs'
import { apply, config } from '../lib/index.js'
import { schemaToSettings } from 'aurabot'

test('动态来源账号使用平台账号管理的动态单选项', () => {
  const field = schemaToSettings(config).find((f) => f.key === 'accountUid')
  assert.equal(field.type, 'select')
  assert.equal(field.dynamic.source, 'bilibili.accounts')
  assert.ok(!field.dynamic.allowCustom)
  assert.equal(field.default, '')
})

async function fixture(t, shared, instanceUuid = 'test') {
  const dir = mkdtempSync(join(tmpdir(), 'aura-dynamic-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const on = {},
    calls = [],
    deliveries = [],
    following = new Set()
  const counters = { active: 0 }
  const account = {
    dynamics: {
      watch() {
        counters.active++
        return () => counters.active--
      },
    },
    async internal(action, { uid }) {
      calls.push(action)
      if (action === 'isFollowing') return following.has(uid)
      if (action === 'followUser') following.add(uid)
      if (action === 'unfollowUser') following.delete(uid)
      return true
    },
  }
  const svc = { instanceId: 'provider-' + instanceUuid, accounts: () => ['42'], account: () => account }
  const bot = {
    id: 'qq1',
    getChannel: async (id) => ({ id, type: 'text' }),
    selfId: '101',
    platform: 'qq',
    status: 'online',
    async sendMessage(group, parts) {
      const id = 'm' + (deliveries.length + 1)
      deliveries.push({ group, parts, id })
      return [id, id + 'extra']
    },
  }
  let builder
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
        const ids = await bot.sendMessage(source.id, content)
        return { ok: !!ids.length, receipts: [{ target: source, ids }] }
      },
    },
    instanceId: 'shared-name',
    instanceUuid,
    database: shared ?? await database(t),
    dataDir: () => dir,
    require: (k) => {
      assert.equal(k, 'bilibili')
      return svc
    },
    root: { config: { enabled: true } },
    config: {},
    logger: { warn() {} },
    on: (event, cb) => (on[event] = cb),
    setInterval: (fn) => (on.retry = fn),
    tool: (fn) => (builder = fn),
    bots: { get: (id, platform) => (id === bot.id && platform === bot.platform ? bot : undefined) },
    accessOf: ({ channelId }) => (channelId === '300' ? 'blacklisted' : 'whitelisted'),
    h: Object.assign((type, attrs) => ({ type, attrs }), { image: (url) => ({ url }) }),
    text: { sent: (ids) => ids.length > 0 },
  }
  await apply(ctx)
  const target = (id) => ({ platform: 'qq', botId: bot.id, type: 'group', id })
  const run = (op, authority, group, args = {}, text = '订阅 UID 123456 推送到群 100', replyId) => {
    const where = {
      target: target(group),
      selfId: bot.selfId,
      session: { bot, platformTurn: true, messageId: 'in1', authority },
      sourceMessage: (id) =>
        id === 'in1' ? { userId: '1000', text, authority, replyId } : undefined,
    }
    if (authority < 4) assert.equal(builder(where), null)

    where.session.authority = Math.max(4, authority)
    const tools = builder(where)
    where.session.authority = authority
    return tools.find((b) => b.name === 'bili_dynamic_' + op).execute({ messageId: 'in1', ...args })
  }
  const push = (patch = {}) =>
    on['bilibili/feed-update']({
      sourceInstance: svc.instanceId, accountUid: '42',
      dynamicId: '987654321098765432',
      authorUid: '123456',
      authorName: '测试作者',
      publishedAt: Date.now() + 1000,
      type: 'DYNAMIC_TYPE_DRAW',
      text: '新动态',
      images: ['https://i1.hdslb.com/cover.jpg'],
      ...patch,
    })
  const quote = (id, group) =>
    on['chat/quote-source']({ target: target(group), selfId: bot.selfId, messageId: id })
  return { run, quote, push, calls, bot, svc, ctx, counters, deliveries, following, on }
}
const uid = '123456'
test('权限 3、跨群未指名、伪造来源、未指定目标、黑名单均拒绝，未操作站内关注', async (t) => {
  const { run, calls } = await fixture(t)
  assert.match((await run('subscribe', 3, '100', { uid })).message, /权限等级不够/)
  assert.equal((await run('subscribe', 4, '200', { uid, groupId: '100' }, '订阅 123456')).ok, false)
  assert.equal((await run('subscribe', 5, '200', { uid, groupId: '100' }, '订阅 123456')).ok, false)
  assert.equal((await run('subscribe', 5, '200', { uid, messageId: 'unknown' })).ok, false)
  assert.equal((await run('subscribe', 5, '300', { uid })).ok, false)
  assert.equal((await run('subscribe', 5, '200', { uid: '9876' })).ok, false)
  assert.deepEqual(calls, [])
})
test('权限 4 可管本群和明确指定的群。同一博主一次关注，两群各收到一次图文，引用任一分段只取消本群', async (t) => {
  const { run, push, quote, calls, counters, deliveries, following } = await fixture(t)
  assert.equal((await run('subscribe', 4, '200', { uid, groupId: '100' })).ok, true)
  await Promise.all([
    run('subscribe', 4, '200', { uid, strategy: 'all' }, '订阅 UID 123456 到本群，全部推送'),
    run('subscribe', 4, '200', { uid, strategy: 'all' }, '订阅 UID 123456 到本群，全部推送'),
  ])
  assert.match((await run('list', 4, '100')).message, /123456/)
  assert.equal(counters.active, 1)
  assert.equal(calls.filter((a) => a === 'followUser').length, 1)
  for (const patch of [
    { type: 'DYNAMIC_TYPE_AV' },
    { type: 'DYNAMIC_TYPE_LIVE_RCMD' },
    { accountUid: '43' },
    { authorUid: '789' },
    { publishedAt: 1 },
  ])
    await push(patch)
  assert.equal(deliveries.length, 0)
  await Promise.all([push(), push()])
  assert.deepEqual(
    deliveries.map((d) => d.group),
    ['100', '200'],
  )
  assert.match(
    deliveries[0].parts[0].attrs.content,
    /测试作者.*\n新动态\nhttps:\/\/t.bilibili.com\/987654321098765432/,
  )
  assert.match(deliveries[0].parts[1].attrs.url, /cover.jpg/)
  assert.match(quote('m1extra', '100').text, /UID 123456/)
  assert.equal(quote('m1', '200'), undefined)
  assert.equal((await run('unsubscribe', 3, '100', {}, '取关', 'm1')).ok, false)
  assert.equal((await run('unsubscribe', 4, '200', {}, '取关', 'm1')).ok, false)
  assert.equal((await run('unsubscribe', 4, '100', {}, '取关', 'm1extra')).ok, true)
  assert.equal(following.has(uid), true)
  await push({ dynamicId: '2', type: 'DYNAMIC_TYPE_WORD', images: [] })
  assert.deepEqual(
    deliveries.map((d) => d.group),
    ['100', '200', '200'],
  )
  await run('unsubscribe', 5, '200', {}, '以后别推了', 'm3')
  assert.equal(following.has(uid), false)
  assert.equal(counters.active, 0)
})
test('重载恢复订阅、去重及引用，保留原有关注', async (t) => {
  const { run, push, ctx, following, deliveries, on, calls } = await fixture(t)
  following.add(uid)
  await run('subscribe', 4, '100', { uid })
  await push()
  on.dispose()
  await apply(ctx)
  await push()
  assert.equal(deliveries.length, 1)
  assert.equal((await run('unsubscribe', 4, '100', {}, '取关', 'm1')).ok, true)
  assert.deepEqual(calls, ['isFollowing'])
})
test('多登录账号不猜测，切换目标机器人或调试模式下不投递，恢复后补发一次', async (t) => {
  const { svc, bot, ctx, run, push, deliveries, on } = await fixture(t)
  svc.accounts = () => ['42', '43']
  assert.equal((await run('subscribe', 4, '100', { uid })).ok, false)
  ctx.config.accountUid = '42'
  await run('subscribe', 4, '100', { uid })
  bot.selfId = '102'
  await push()
  bot.selfId = '101'
  ctx.root.config.debug = true
  await on.retry()
  assert.equal(deliveries.length, 0)
  ctx.root.config.debug = false
  await on.retry()
  await on.retry()
  assert.equal(deliveries.length, 1)
})
test('发送失败后重试，退订立即移除排队项', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const { bot, run, push, on, deliveries } = await fixture(t)
  const send = bot.sendMessage
  await run('subscribe', 4, '200', { uid, strategy: 'all' }, '订阅 UID 123456 到本群，全部推送')
  bot.sendMessage = async () => {
    throw Error('offline')
  }
  await push()
  bot.sendMessage = send
  await on.retry()
  assert.equal(deliveries.length, 0)
  t.mock.timers.tick(60000)
  await on.retry()
  assert.equal(deliveries.length, 1)
  bot.status = 'offline'
  await push({ dynamicId: '3' })
  bot.status = 'online'
  await run('unsubscribe', 4, '200', { uid })
  await on.retry()
  assert.equal(deliveries.length, 1)
})

test('数据库逐群存储，旧版订阅仅迁移一次，退订重载后不会复活', async (t) => {
  const { ctx, on, run } = await fixture(t)
  const path = join(ctx.dataDir(), 'subscriptions.json')
  assert.equal(existsSync(path), false)
  on.dispose()
  const old = JSON.stringify({
    routes: [
      {
        account: '42',
        uid,
        target: { platform: 'qq', type: 'group', id: '100', botId: 'qq1' },
        selfId: '101',
        since: 1,
      },
    ],
    managed: [],
    sent: [],
    pending: [],
  })
  writeFileSync(path, old)
  await apply(ctx)
  const list = () => ctx.database.get('bili_dynamic_subscription', {})
  assert.equal((await list())[0].groupId, '100')
  assert.equal((await run('unsubscribe', 4, '100', { uid })).ok, true)
  on.dispose()
  await apply(ctx)
  assert.deepEqual(await list(), [])
  assert.equal(readFileSync(path, 'utf8'), old)
  assert.match((await run('list', 4, '100')).message, /没有/)
})

test('按 UID 分开来源，同一作者的文字、图片和专栏只使用这一条来源', async (t) => {
  const { ctx, run, push, deliveries } = await fixture(t)
  const list = () => ctx.subscriptions.source.features()
  assert.deepEqual(list(), [])
  await run('subscribe', 4, '100', { uid })
  await run('subscribe', 4, '200', { uid: '56789' }, '订阅 UID 56789')
  assert.deepEqual(
    list().map((f) => [f.id, f.origins.map((t) => t.id)]),
    [
      ['up:123456', ['100']],
      ['up:56789', ['200']],
    ],
  )
  const keys = []
  const publish = ctx.subscriptions.publish.bind(ctx.subscriptions)
  ctx.subscriptions.publish = (n) => {
    keys.push(n.feature)
    return publish(n)
  }
  for (const kind of ['DRAW', 'WORD', 'ARTICLE'])
    await push({ dynamicId: kind, type: 'DYNAMIC_TYPE_' + kind })
  await push({ dynamicId: 'other', authorUid: '56789', authorName: '第二位' })
  assert.deepEqual(keys, ['up:123456', 'up:123456', 'up:123456', 'up:56789'])
  assert.deepEqual(
    deliveries.map((d) => d.group),
    ['100', '100', '100', '200'],
  )
  assert.deepEqual(
    list().map((f) => f.name),
    ['测试作者', '第二位'],
  )
  await run('unsubscribe', 4, '100', { uid })
  assert.deepEqual(
    list().map((f) => f.id),
    ['up:56789'],
  )
})

test('同一个 UP 主分会话投递后，每个实际接收群保留各自引用回执', async (t) => {
  const { ctx, run, push, quote } = await fixture(t)
  await run('subscribe', 4, '100', { uid })
  await run('subscribe', 4, '200', { uid, strategy: 'all' }, '订阅 UID 123456 到本群，全部推送')
  const [entry] = ctx.subscriptions.source.features()
  assert.equal(entry.origins.length, 2)
  ctx.subscriptions.publish = async ({ source }) => ({
    ok: true,
    receipts: [{ target: source, ids: ['r' + source.id] }],
  })
  await push()
  assert.match(quote('r200', '200').text, /UID 123456/)
  assert.equal(quote('r200', '100'), undefined)
  assert.equal((await run('unsubscribe', 4, '200', {}, '取消', 'r200')).ok, true)
  assert.deepEqual(
    ctx.subscriptions.source.features()[0].origins.map((t) => t.id),
    ['100'],
  )
})

test('UP 主空间链接订阅到本人的私聊，群和私聊同号也能独立取消', async (t) => {
  const { run, push, ctx, deliveries } = await fixture(t)
  const args = { uid, destination: 'private' }
  const text = '帮我订阅 https://space.bilibili.com/123456 推送到我的私聊'
  assert.equal((await run('subscribe', 4, '1000', { ...args, userId: '12' }, text)).ok, false)
  assert.equal((await run('subscribe', 4, '1000', args, '订阅 UID 123456')).ok, false)
  assert.ok((await run('subscribe', 4, '1000', args, text)).ok)
  assert.ok((await run('subscribe', 4, '1000', { uid })).ok)
  const origins = () => ctx.subscriptions.source.features()[0].origins
  assert.deepEqual(
    origins().map((t) => [t.type, t.id]),
    [
      ['private', '1000'],
      ['group', '1000'],
    ],
  )
  await push()
  assert.equal(deliveries.length, 2)
  assert.ok((await run('unsubscribe', 4, '1000', args, '取消我的私聊订阅 UID 123456')).ok)
  assert.deepEqual(
    origins().map((t) => t.type),
    ['group'],
  )
})

test('统一退订只在最后一个会话移除后撤销插件关注', async (t) => {
  const { ctx, run, following } = await fixture(t)
  for (const group of ['100', '200'])
    assert.ok(
      (
        await run(
          'subscribe',
          4,
          group,
          { uid, strategy: 'all' },
          '订阅 UID 123456 到本群，全部推送',
        )
      ).ok,
    )
  const source = ctx.subscriptions.source
  const [entry] = await source.features()
  const cancel = (target) =>
    source.cancel({ feature: entry.id, target, binding: target.binding, valid: () => true })
  const [one, two] = entry.origins
  assert.ok((await cancel(one)).ok)
  assert.ok(following.has(uid))
  assert.ok((await cancel(two)).ok)
  assert.equal(following.has(uid), false)
  assert.ok((await run('subscribe', 4, one.id, { uid })).ok)
  assert.equal((await cancel(one)).ok, false)
})

test('追加同一 UP 主先询问，不触发额外关注，替换后只保留指定群', async (t) => {
  const { run, ctx, calls, push, deliveries } = await fixture(t)
  await run('subscribe', 5, '100', { uid })
  const before = calls.slice()
  const ask = await run('subscribe', 5, '200', { uid }, '本群也订阅 UID 123456')
  assert.equal(ask.needsStrategy, true)
  assert.deepEqual(calls, before)
  const origins = () => ctx.subscriptions.source.features('up:' + uid)[0].origins
  assert.deepEqual(
    origins().map((r) => r.id),
    ['100'],
  )
  assert.equal(
    (
      await run(
        'subscribe',
        5,
        '100',
        { uid, groupId: '200', strategy: 'one' },
        '订阅 UID 123456 到群 200，随机一个群播报',
      )
    ).ok,
    true,
  )
  assert.deepEqual(
    origins().map((r) => r.mode),
    ['one', 'one'],
  )
  await run('subscribe', 5, '100', { uid, strategy: 'replace' }, 'UID 123456 只在本群播报')
  assert.deepEqual(
    origins().map((r) => r.id),
    ['100'],
  )
  await push()
  assert.deepEqual(
    deliveries.map((r) => r.group),
    ['100'],
  )
  assert.equal(calls.includes('unfollowUser'), false)
})

test('同一 UID 的动态按服务来源过滤，两份订阅实例隔离存储、投递与引用', async t => {
  const a = await fixture(t)
  const b = await fixture(t, a.ctx.database, 'other')
  assert.equal((await a.run('subscribe', 4, '100', { uid })).ok, true)
  assert.doesNotMatch((await b.run('list', 4, '100')).message, /123456/)
  assert.equal((await b.run('subscribe', 4, '100', { uid })).ok, true)
  await a.push({ sourceInstance: b.svc.instanceId })
  await b.push({ sourceInstance: a.svc.instanceId })
  assert.equal(a.deliveries.length + b.deliveries.length, 0)
  await a.push()
  assert.equal(a.deliveries.length, 1)
  assert.ok(a.quote('m1', '100'))
  assert.ok(!b.quote('m1', '100'))
  await b.push()
  assert.equal(b.deliveries.length, 1)
  assert.ok(b.quote('m1', '100'))
})
