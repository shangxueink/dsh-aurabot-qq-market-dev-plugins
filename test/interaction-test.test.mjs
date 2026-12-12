import test from 'node:test'
import assert from 'node:assert/strict'
import { apply } from '../data/scripts/interaction-test.js'

function setup(store) {
  const commands = new Map()
  const calls = []
  const ctx = {
    root: { config: { stickers: { enabled: true } } },
    command(name) {
      const names = [name]
      return { description() { return this }, alias(n) { names.push(n); return this },
        action(f) { for (const n of names) commands.set(n, f) } }
    },
    get: () => ({ of: () => store }),
  }
  apply(ctx)
  const session = {
    type: 'group', userId: '12345', channelId: '67890', messageId: '31',
    bot: { platform: 'qq', replyElements: { 'onebot:poke': {} },
      createReaction: async (...args) => calls.push(['reaction', ...args]),
      internal: async (...args) => calls.push(args) },
    send: async (elements) => calls.push(['send', elements]),
  }
  return { run: (cmd) => commands.get(cmd)({ session }), session, calls }
}

test('四条指令使用发起者、原消息 ID 和原图，单发图片没有文字', async () => {
  const image = { type: 'image', attrs: { url: 'data:image/gif;base64,R0lGODlh' } }
  const s = setup({ library: () => ({ items: [{ md5: 'x' }] }), elementFor: () => image })
  assert.equal(await s.run('戳一戳我'), undefined)
  assert.equal(await s.run('回应我表情'), undefined)
  assert.equal(await s.run('纯表情回应'), undefined)
  for (const cmd of ['为我点赞', '给我点赞']) await s.run(cmd)
  const like = ['send_like', { user_id: 12345, times: 1 }, { retries: 0, timeoutMs: 10000 }]
  assert.deepEqual(s.calls, [['send', [{ type: 'onebot:poke', attrs: { id: '12345' } }]],
    ['reaction', '67890', '31', '66', 'group'], ['send', [image]],
    like, ['send', '已给你的 QQ 资料点了一个赞。'], like, ['send', '已给你的 QQ 资料点了一个赞。']])
})

test('空库发内置图，缺失消息 ID 与不支持的适配器返回诊断', async () => {
  const s = setup()
  await s.run('纯表情回应')
  assert.equal(s.calls[0][1].length, 1)
  assert.match(s.calls[0][1][0].attrs.url, /^data:image\/png;base64,iVBOR/)
  delete s.session.messageId
  await s.run('回应我表情')
  assert.match(s.calls.at(-1)[1], /消息 ID/)
  s.session.bot.platform = 'sandbox'
  await s.run('戳一戳我')
  assert.match(s.calls.at(-1)[1], /OneBot/)
  assert.equal(s.calls.length, 3)
})
