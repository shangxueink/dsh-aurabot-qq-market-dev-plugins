import { h } from 'aurabot'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { apply } from '../lib/index.js'
test('无模型记录、重启查询、引用去重、账号与群隔离及过期', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'mentions-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  let receive, builder
  const requests = [],
    sent = []
  const bot = { selfId: '1', status: 'online', sendMessage: (...args) => sent.push(args) }
  const ctx = {
    dataDir: (x) => join(root, x),
    on: (_, f) => (receive = f),
    requestTurn: (s) => requests.push(s),
    scope: { isActive: true },
    tool: (f) => (builder = f),
    bots: { get: () => bot },
    h: { quote: (id) => ({ id }), text: (t) => t },
    text: { sent: Boolean },
  }
  const target = { platform: 'sandbox', type: 'group', id: '100', botId: 'b' }
  const s = {
    bot,
    target,
    userId: '2',
    messageId: 'm1',
    content: '找你开会',
    elements: [{ type: 'at', attrs: { id: '3' } }],
  }
  apply(ctx)
  receive(s)
  receive(s)
  assert.equal(requests.length, 0)
  apply(ctx)
  receive({ ...s, elements: [], content: '谁 @ 我了？', messageId: 'm2', userId: '3' })
  assert.equal(requests.length, 1)
  const query = (over = {}, args = {}) =>
    builder({
      target: { ...target, ...over },
      actors: () => ['3'],
      session: { messageId: 'm2' },
    }).execute(args)
  const data = JSON.parse((await query()).message)
  assert.equal(data.length, 1)
  assert.equal(data[0].messageId, 'm1')
  assert.equal(data[0].from, '2')
  for (const other of [{ id: '101' }, { botId: 'c' }, { platform: 'other' }])
    assert.match((await query(other)).message, /没有/)
  await query({}, { quote: true })
  await query({}, { quote: true })
  assert.deepEqual(sent, [['100', [h.quote('m1'), h.text('这条消息提到了你。')]]])
  apply({ ...ctx, dataDir: name => join(root, 'copy', name) })
  assert.match((await query()).message, /没有/)
  apply(ctx)
  bot.selfId = '2'
  assert.match((await query()).message, /没有/)
  bot.selfId = '1'
  assert.deepEqual(JSON.parse((await query()).message), data)
  const future = Date.now() + 8 * 86400000
  t.mock.method(Date, 'now', () => future)
  assert.match((await query()).message, /没有/)
})
