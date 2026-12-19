import test from 'node:test'
import assert from 'node:assert/strict'
import { apply } from '../lib/index.js'
import { layout } from '../lib/card.js'
const target = { type: 'group', platform: 'sandbox', botId: 'b', id: 'g' }
function fixture() {
  let prompt,
    tools,
    html,
    closed = 0
  const handlers = {}
  const out = []
  const bot = {
    selfId: 'me',
    status: 'online',
    sendMessage: async (id, items) => {
      out.push({ id, items })
      return ['receipt']
    },
  }
  apply({
    prompt: { section(_, fn) { prompt = fn } },
    tool: (fn) => {
      tools = fn
    },
    on: (event, fn) => {
      handlers[event] = fn
    },
    setInterval() {},
    scope: { isActive: true },
    bots: { get: () => bot },
    text: { sent: (r) => r.length === 1 },
    logger: { warn() {} },
    puppeteer: {
      launch: async () => ({
        newPage: async () => ({
          setViewport: async () => {},
          setContent: async (h) => {
            html = h
          },
          $: async () => ({ screenshot: async () => Buffer.from('png') }),
        }),
        close: async () => {
          closed++
        },
      }),
    },
  })
  const send = (id, content, room = target, at = Date.now()) =>
    handlers.message({
      bot,
      target: room,
      userId: 'u',
      userName: '群友',
      timestamp: at,
      messageId: id,
      elements: [{ type: 'text', attrs: { content } }],
    })
  return {
    send,
    handlers,
    out,
    prompt,
    tools,
    run: (...messageIds) => tools({ target }).execute({ messageIds }),
    html: () => html,
    closed: () => closed,
  }
}
test('提示只在群里提供，按原文顺序保留首尾之间的话，重复请求只发送一次', async () => {
  const f = fixture()
  assert.match(f.prompt({ target }), /黑历史/)
  assert.equal(f.prompt({ target: { ...target, type: 'private' } }), '')
  assert.deepEqual(f.tools({ target: { ...target, type: 'private' } }), [])
  f.send('a', '原话')
  f.send('b', '还有一句')
  f.send('c', '反转')
  const results = await Promise.all([f.run('a', 'c'), f.run('a')])
  assert.equal(results.filter((r) => r.ok).length, 1)
  assert.match(f.html(), /原话.*还有一句.*反转/s)
  assert.equal(f.out[0].id, 'g')
  assert.equal(f.closed(), 1)
  assert.equal((await f.run('a')).ok, false)
})
test('不允许跨群、私聊、伪造、撤回、过期和渲染中被编辑的发言', async () => {
  const f = fixture()
  f.send('a', '其他群', { ...target, id: 'other' })
  f.send('b', '私聊', { ...target, type: 'private' })
  f.send('c', '撤回')
  const ev = { ...target, channelId: 'g', selfId: 'me', messageId: 'c' }
  f.handlers['message-deleted'](ev)
  f.send('d', '旧消息', target, Date.now() - 610000)
  for (const id of ['a', 'b', 'c', 'd', 'invented']) assert.equal((await f.run(id)).ok, false)
  f.send('e', '不要发送')
  const p = f.run('e')
  f.handlers['message-updated']({ ...ev, messageId: 'e' })
  assert.equal((await p).ok, false)
  assert.equal(f.out.length, 0)
  assert.equal(f.closed(), 1)
})
test('昵称、群名和原话只能作为文字呈现', () => {
  const html = layout(
    [{ uid: 'u', at: 1, name: '<svg onload=bad>', text: '<img src=x>' }],
    '<script>',
  )
  assert.doesNotMatch(html, /<script>|<img src=x>|<svg onload/)
  assert.match(html, /&lt;img src=x&gt;/)
})
