import test from 'node:test'
import assert from 'node:assert/strict'
import { apply } from '../lib/index.js'

function setup({ type = 'group', senders = ['123456'], internal } = {}) {
  const calls = []
  const bot = {
    id: 'bot-a',
    selfId: '987654',
    status: 'online',
    nativeActions: ['send_like'],
    async internal(...args) {
      calls.push(args)
      return internal?.(...args)
    },
  }
  const bots = new Map([[bot.id, bot]])
  const turn = {
    target: { platform: 'qq', botId: bot.id, type, id: type === 'private' ? '123456' : '777777' },
    sessionId: 's',
    session: { messageId: 'm1' },
    selfId: bot.selfId,
  }
  let build
  apply({
    setInterval() {},
    tool(fn) {
      build = fn
    },
    scope: { isActive: true },
    bots: {
      get(id, platform) {
        return platform === 'qq' ? bots.get(id) : undefined
      },
    },
    chat: { turnSenders: () => senders },
  })
  return { calls, bot, bots, turn, tool: () => build(turn) }
}

test('私聊默认给对方点十次，使用当前账号的 send_like', async () => {
  const h = setup({ type: 'private', senders: [] })
  assert.equal((await h.tool().execute({})).confirmed, 10)
  assert.deepEqual(h.calls, [
    ['send_like', { user_id: 123456, times: 10 }, { timeoutMs: 10000, retries: 0 }],
  ])
})

test('多人求赞按请求者分别执行，群号、非发言人和猜测的收件人均不投递', async () => {
  const h = setup({ senders: ['123456', '234567'] })
  const tool = h.tool()
  for (const args of [{}, { userId: h.turn.target.id }, { userId: '345678' }])
    assert.equal((await tool.execute(args)).ok, false)
  for (const uid of ['234567', '123456'])
    assert.equal((await tool.execute({ userId: uid })).ok, true)
  assert.deepEqual(
    h.calls.map(([, params]) => params.user_id),
    [234567, 123456],
  )
})

test('仅在当前支持点赞的在线账号提供工具，断线、换号均不误发', async () => {
  const h = setup()
  const old = h.tool()
  h.bot.nativeActions = []
  assert.deepEqual(h.tool(), [])
  h.bot.replyElements = { 'onebot:poke': {} }
  assert.deepEqual(h.tool(), [])
  h.bot.nativeActions = undefined
  assert.equal(h.tool().name, 'qq_profile_like')
  h.bot.status = 'offline'
  assert.deepEqual(h.tool(), [])
  assert.equal((await old.execute({})).ok, false)
  h.bot.status = 'online'
  h.bot.selfId = '999999'
  assert.deepEqual(h.tool(), [])
  assert.equal((await old.execute({})).ok, false)
  h.bot.selfId = h.turn.selfId
  h.bots.set(h.bot.id, { ...h.bot })
  assert.equal((await old.execute({})).ok, false)
  h.turn.target.platform = 'telegram'
  assert.deepEqual(h.tool(), [])
  assert.equal(h.calls.length, 0)
})

test('一条请求重复调用只点一次，下一条请求仍可执行', async () => {
  const h = setup()
  const tool = h.tool()
  const result = await Promise.all([tool.execute({ times: 50 }), tool.execute({ times: 50 })])
  assert.deepEqual(result[0], result[1])
  assert.equal(result[0].confirmed, 50)
  await h.tool().execute({ times: 50 })
  h.turn.session.messageId = 'm2'
  await tool.execute({ times: 1 })
  assert.deepEqual(
    h.calls.map(([, p]) => p.times),
    [20, 20, 10, 1],
  )
})

test('部分成功只报已确认数，超时批次不重发', async () => {
  let n = 0
  const h = setup({
    internal: () => {
      if (++n === 2) throw Error('网关超时')
    },
  })
  const result = await h.tool().execute({ times: 50 })
  assert.equal(result.ok, false)
  assert.equal(result.confirmed, 20)
  assert.match(result.message, /网关超时/)
  await h.tool().execute({ times: 50 })
  assert.equal(h.calls.length, 2)
})

test('拒绝无效次数、无效 QQ 号和机器人自身', async () => {
  const h = setup({ senders: ['123456', '987654', '1e6'] })
  const tool = h.tool()
  for (const times of [0, -1, 51, 1.5, '10'])
    assert.equal((await tool.execute({ userId: '123456', times })).ok, false)
  for (const userId of ['987654', '1e6']) assert.equal((await tool.execute({ userId })).ok, false)
  assert.equal(h.calls.length, 0)
})

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { config } from '../lib/index.js'
import { schemaDefaults } from 'aurabot'

test('默认开启，今日回赞按账号持久去重、忽略旧赞；无时间记录看增量', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'auto-likes-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const now = new Date(2026, 11, 12, 11).getTime()
  t.mock.method(Date, 'now', () => now)
  const rows = [
    { uin: 55555, latestTime: now / 1000 },
    { uin: 55555, latestTime: now },
    { uin: 23456, latestTime: now - 86400000 },
    { uin: 77777, count: 4 },
    { uin: 99999, latestTime: now },
  ]
  const likes = []
  let scan, service
  const bot = {
    platform: 'qq',
    protocol: 'onebot',
    status: 'online',
    selfId: '99999',
    id: 'onebot',
    async internal(a, p) {
      if (a === 'get_profile_like') return { favoriteInfo: { userInfos: rows } }
      likes.push([this.id, a, p])
    },
  }
  const bots = [
    bot,
    { ...bot, id: 'b', selfId: '33333', nativeActions: ['send_like'] },
    { ...bot, id: 'telegram', platform: 'telegram' },
  ]
  const ctx = {
    config: schemaDefaults(config),
    provide(name, s) {
      service = s
    },
    dataDir: (file) => join(dir, 'nested', file),
    root: { config: { enabled: true } },
    scope: { isActive: true },
    tool() {},
    logger: {
      warn() {
        assert.fail('unexpected warning')
      },
    },
    setInterval(f, ms) {
      scan = f
      assert.equal(ms, 300000)
    },
    bots: { get: (id) => bots.find((b) => b.id === id), list: () => bots },
  }
  assert.equal(ctx.config.autoReturn, true)
  apply(ctx)
  const session = { bot, userId: '55555', selfId: bot.selfId, authority: 5 }
  rows.push({ uin: 88888, latestTime: now })
  assert.match(await service.scanSelf(session), /已为你回赞/)
  assert.match(await service.scanSelf(session), /不重复/)
  rows.pop()
  await Promise.all([scan(), scan()])
  assert.deepEqual(likes, [['onebot', 'send_like', { user_id: 55555, times: 1 }]])
  apply(ctx)
  rows[3].count++
  await scan()
  assert.deepEqual(likes.at(-1), ['onebot', 'send_like', { user_id: 77777, times: 1 }])
  assert.equal(likes.length, 2)
  ctx.config.autoReturn = false
  rows[0].uin = 88888
  await scan()
  assert.equal(likes.length, 2)
  scan = undefined
  apply(ctx)
  assert.equal(scan, undefined)
})

test('仅有 send_like 的网关收到资料卡点赞后立即回赞，跨账号、重复、离线、关闭时不回', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'like-event-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const calls = []
  const bot = {
    platform: 'qq',
    protocol: 'onebot',
    id: 'first',
    selfId: '12345',
    status: 'online',
    nativeActions: ['send_like'],
    internal: async (...args) => calls.push(args),
  }
  let handler
  const ctx = {
    root: { config: { enabled: true } },
    scope: { isActive: true },
    config: { autoReturn: true },
    bots: { get: () => bot },
    dataDir: (f) => join(dir, f),
    tool() {},
    setInterval() {},
    on: (event, fn) => {
      assert.equal(event, 'like')
      handler = fn
    },
  }
  apply(ctx)
  const n = {
    botId: bot.id,
    selfId: bot.selfId,
    platform: 'qq',
    userId: '98765',
    timestamp: Date.now(),
  }
  await Promise.all([handler(n), handler(n), handler({ ...n, userId: '44444' })])
  apply(ctx)
  await handler(n)
  await handler({ ...n, selfId: '99999', userId: '88888' })
  await handler({ ...n, data: { targetId: '77777' }, userId: '88888' })
  ctx.config.autoReturn = false
  await handler({ ...n, userId: '88888' })
  ctx.config.autoReturn = true
  bot.status = 'offline'
  await handler({ ...n, userId: '88888' })
  assert.deepEqual(
    calls.map(([a, p]) => [a, p]),
    [
      ['send_like', { user_id: 98765, times: 1 }],
      ['send_like', { user_id: 44444, times: 1 }],
    ],
  )
})
