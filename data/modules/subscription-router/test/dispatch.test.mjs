import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { apply, destinations } from '../lib/index.js'
test('仅白名单，跨账号群私聊，重复投递和随机重试', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'dispatch-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const deliveries = []
  let fail = false
  function bot(platform, id) {
    const send = async (uid) => {
      deliveries.push(platform + uid)
      if (fail) throw Error()
      return 'ok'
    }
    return {
      id,
      platform,
      selfId: id,
      status: 'online',
      sendMessage: send,
      sendPrivateMessage: send,
    }
  }
  const bots = [bot('qq', 'q'), bot('telegram', 't')]
  let dispatcher
  let blocked = false
  const ctx = {
    root: {
      config: {
        enabled: true,
        inboundAccess: {
          groups: [
            { platform: 'qq', id: '1' },
            { platform: 'qq', id: '2' },
          ],
          privateUsers: [{ platform: 'telegram', id: '3' }],
        },
      },
    },
    config: { rules: [] },
    bots: { list: () => bots, get: (id) => bots.find((b) => b.id === id) },
    accessOf: (r) => (blocked && r.userId === '3' ? 'blacklisted' : 'whitelisted'),
    schema: { set() {} },
    dataDir: (f) => join(root, f),
    provide: (_, d) => (dispatcher = d),
    signal: new AbortController().signal,
    text: { sent: Boolean },
    logger: { warn() {} },
    on() {},
  }
  apply(ctx)
  const [origin, a, b] = destinations(ctx).keys()
  const rule = { plugin: 'steam', origin, mode: 'all', targets: [a, b, 'other'] }
  ctx.config.rules.push(rule)
  const send = (key) =>
    dispatcher.publish('steam', {
      key,
      source: { platform: 'qq', botId: 'q', id: '1', type: 'group' },
      content: 'test',
    })
  assert.equal((await send('one')).ok, true)
  apply(ctx)
  await send('one')
  assert.deepEqual(deliveries, ['qq2', 'telegram3'])
  blocked = true
  await send('two')
  assert.deepEqual(deliveries, ['qq2', 'telegram3', 'qq2'])
  rule.mode = 'one'
  blocked = false
  fail = true
  await send('three')
  fail = false
  const clock = Date.now
  t.mock.method(Date, 'now', () => clock() + 6000)
  await send('three')
  assert.equal(deliveries.length, 5)
  assert.equal(deliveries[3], deliveries[4])
  ctx.root.config.enabled = false
  assert.equal((await send('four')).ok, false)
  assert.equal(deliveries.length, 5)
})
