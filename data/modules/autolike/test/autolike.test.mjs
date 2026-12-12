import test from 'node:test'
import assert from 'node:assert/strict'
import { apply } from '../lib/index.js'

function setup({ type = 'group', senders = ['123456'], internal } = {}) {
  const calls = []
  const bot = { id: 'bot-a', selfId: '987654', status: 'online', nativeActions: ['send_like'],
    async internal(...args) {
      calls.push(args)
      return internal?.(...args)
    },
  }
  const bots = new Map([[bot.id, bot]])
  const turn = { target: { platform: 'qq', botId: bot.id, type, id: type === 'private' ? '123456' : '777777' },
    sessionId: 's', session: { messageId: 'm1' }, selfId: bot.selfId }
  let build
  apply({ tool(fn) { build = fn }, scope: { isActive: true },
    bots: { get(id, platform) { return platform === 'qq' ? bots.get(id) : undefined } },
    chat: { turnSenders: () => senders },
  })
  return { calls, bot, bots, turn, tool: () => build(turn) }
}

test('私聊默认给对方点十次，使用当前账号的 send_like', async () => {
  const h = setup({ type: 'private', senders: [] })
  assert.equal((await h.tool().execute({})).confirmed, 10)
  assert.deepEqual(h.calls, [['send_like', { user_id: 123456, times: 10 }, { timeoutMs: 10000, retries: 0 }]])
})

test('多人求赞按请求者分别执行，群号、非发言人和猜测的收件人均不投递', async () => {
  const h = setup({ senders: ['123456', '234567'] })
  const tool = h.tool()
  for (const args of [{}, { userId: h.turn.target.id }, { userId: '345678' }])
    assert.equal((await tool.execute(args)).ok, false)
  for (const uid of ['234567', '123456']) assert.equal((await tool.execute({ userId: uid })).ok, true)
  assert.deepEqual(h.calls.map(([, params]) => params.user_id), [234567, 123456])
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
  assert.deepEqual(h.calls.map(([, p]) => p.times), [20, 20, 10, 1])
})

test('部分成功只报已确认数，超时批次不重发', async () => {
  let n = 0
  const h = setup({ internal: () => { if (++n === 2) throw Error('网关超时') } })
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
  for (const userId of ['987654', '1e6'])
    assert.equal((await tool.execute({ userId })).ok, false)
  assert.equal(h.calls.length, 0)
})
