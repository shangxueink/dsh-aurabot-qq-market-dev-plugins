import assert from 'node:assert/strict'
import test from 'node:test'
import { schemaDefaults } from '@aurabot/plugin-api'
import { apply, config } from '../lib/index.js'

function host(
  options = {},
  respond = () => ({
    balance_infos: [
      { total_balance: '1.70', currency: 'USD' },
      { total_balance: 2, currency: 'CNY' },
    ],
  }),
) {
  const h = { calls: [], settings: { ...schemaDefaults(config), ...options }, out: [] }
  const cmd = {
    alias() {
      return this
    },
    authority(level) {
      assert.equal(level, 4)
      return this
    },
    description() {
      return this
    },
    action(fn) {
      h.run = fn
    },
  }
  apply({
    config: h.settings,
    command(name) {
      assert.equal(name, '余额')
      return cmd
    },
    tool(fn) {
      h.tool = fn
    },
    http: {
      async fetch(url, init) {
        h.calls.push([url, init])
        return { ok: true, json: () => respond(url) }
      },
    },
  })
  h.chat = (authority = 4, type = 'private') => ({
    target: { type },
    session: { authority, type, send: (t) => h.out.push(t) },
  })
  return h
}
test('默认只提供工具，限制私聊权限，执行时重新检查，按币种显示', async () => {
  const h = host({ deepseekKey: 'fake' })
  assert.equal(h.run, undefined)
  assert.deepEqual(h.tool(h.chat(1)), [])
  assert.deepEqual(h.tool(h.chat(5, 'group')), [])
  const turn = h.chat()
  const tool = h.tool(turn)
  assert.match((await tool.execute()).message, /1.70 USD，2.00 CNY/)
  turn.session.authority = 3
  assert.equal((await tool.execute()).ok, false)
  assert.equal(h.calls.length, 1)
  assert.equal(h.calls[0][0], 'https://api.deepseek.com/user/balance')
})
test('仅指令模式直接请求，密钥按站点隔离，单个来源失败时仍显示另一站', async () => {
  const h = host(
    {
      registerCommand: true,
      provideTool: false,
      deepseekKey: 'official',
      relayKey: 'relay',
      relayUrl: 'https://example.org/api/user/self',
      relayUser: '123',
    },
    (url) => {
      if (url.includes('deepseek')) throw Error('secret')
      return { data: { quota: 250000 } }
    },
  )
  assert.equal(h.tool, undefined)
  await h.run(h.chat(5, 'group'))
  await h.run(h.chat(2))
  assert.equal(h.calls.length, 0)
  await h.run(h.chat())
  assert.deepEqual(
    h.calls.map((c) => c[1].headers.Authorization),
    ['Bearer official', 'Bearer relay'],
  )
  assert.equal(h.calls[1][1].headers['New-Api-User'], '123')
  assert.match(h.out[0], /0.50 USD/)
  assert.doesNotMatch(h.out[0], /secret|relay|official/)
})
test('禁止重定向和不安全地址，不把上限当作余额，两种入口互不影响', async () => {
  const h = host(
    { registerCommand: true, relayUrl: 'http://example.org', relayKey: 'abc' },
    () => ({ hard_limit_usd: 20 }),
  )
  await h.run(h.chat())
  assert.equal(h.calls.length, 0)
  h.settings.relayUrl = 'https://example.org'
  assert.match((await h.tool(h.chat()).execute()).message, /额度上限 20.00 USD/)
  assert.equal(h.calls[0][1].redirect, 'error')
  assert.equal(host({ provideTool: false }).tool, undefined)
})

test('验收时官方和中转账户分别只访问一个接口', async () => {
  const h = host({ deepseekKey: 'test', relayKey: 'proxy', relayUrl: 'https://example.org/test' })
  const tool = h.tool(h.chat(5))
  await tool.execute({ source: 'relay' })
  await tool.execute({ source: 'official' })
  assert.deepEqual(
    h.calls.map((row) => row[0]),
    ['https://example.org/test', 'https://api.deepseek.com/user/balance'],
  )
})
