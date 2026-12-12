import test from 'node:test'
import assert from 'node:assert/strict'
import { apply } from '../lib/index.js'
function setup() {
  let factory
  const calls = []
  const bot = {
    platform: 'qq',
    selfId: '88',
    status: 'online',
    supports: (k) => k === 'reaction',
    createReaction: async (...args) => calls.push(args),
    getMessage: async (c, id) => ({ channelId: id === 'old' ? c : 'other', channelType: 'group' }),
  }
  const target = { platform: 'qq', botId: 'account', id: 'group1', type: 'group' }
  apply({ tool: (f) => (factory = f), bots: { get: () => bot }, scope: { isActive: true } })
  return {
    bot,
    calls,
    target,
    get: () => factory({ target, session: { messageId: '-4' }, sourceMessage: (id) => id === '1' }),
  }
}
test('仅贴表情，支持当前消息、同轮消息、旧消息、负 ID、编号和防重复', async () => {
  const s = setup()
  const tool = s.get()
  const run = (messageId, emoji) => tool.execute({ messageId, emoji })
  await Promise.all([run('-4', '👍'), run('-4', '128077')])
  await run('1', '66')
  await run('old', '❤️')
  assert.deepEqual(s.calls, [
    ['group1', '-4', '128077', 'group'],
    ['group1', '1', '66', 'group'],
    ['group1', 'old', '10084', 'group'],
  ])
  for (const args of [
    ['bad', '66'],
    ['1', 'abc'],
    ['1', '👨‍👦'],
  ])
    assert.equal((await run(...args)).ok, false)
  s.bot.selfId = '99'
  assert.equal((await run('1', '10')).ok, false)
  assert.equal(s.calls.length, 3)
})
test('非 QQ 与不支持回应的实例不挂载', () => {
  const s = setup()
  for (const platform of ['telegram', 'onebot', 'qq']) {
    s.bot.platform = s.target.platform = platform
    assert.equal(!!s.get().name, platform !== 'telegram')
  }
  s.bot.nativeActions = ['send_like']
  assert.deepEqual(s.get(), [])
  s.bot.nativeActions = undefined
  s.bot.supports = () => false
  assert.deepEqual(s.get(), [])
})

test('QQ 私聊不提供群消息回应工具', () => {
  const s = setup()
  s.target.type = 'private'
  assert.deepEqual(s.get(), [])
})
