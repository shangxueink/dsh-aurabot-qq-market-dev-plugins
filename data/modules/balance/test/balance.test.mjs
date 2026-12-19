import assert from 'node:assert/strict'
import test from 'node:test'
import { schemaDefaults, schemaToSettings, validateSchema } from 'aurabot'
import { apply, config } from '../lib/index.js'

test('启用时至少配置一个可查询的来源，允许单独使用中转站', () => {
  const valid = (patch) => validateSchema(config, { ...schemaDefaults(config), ...patch }).ok
  assert.equal(valid({}), false)
  assert.equal(valid({ relayKey: 'k' }), false)
  assert.equal(valid({ deepseekKey: ' ', relayUrl: 'https://example.org' }), false)
  assert.equal(valid({ deepseekKey: 'k' }), true)
  assert.equal(valid({ relayUrl: 'https://example.org', relayKey: 'k' }), true)
})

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
  assert.deepEqual(h.tool(h.chat()), [])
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
  const disabled = host({ provideTool: false })
  assert.deepEqual(disabled.tool(disabled.chat()), [])
  disabled.settings.provideTool = true
  assert.equal(disabled.tool(disabled.chat()).name, 'balance_now')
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

test('默认不含账户或站点信息，密钥字段不导出默认值，未配置时不发请求', async () => {
  const h = host()
  assert.deepEqual(h.settings, {
    registerCommand: false,
    provideTool: true,
    deepseekKey: '',
    relayUrl: '',
    relayKey: '',
    relayUser: '',
    quotaPerDollar: 500000,
  })
  const secrets = schemaToSettings(config).filter((f) => f.type === 'password')
  assert.deepEqual(
    secrets.map((f) => f.key),
    ['deepseekKey', 'relayKey'],
  )
  assert.ok(secrets.every((f) => f.default === undefined))
  const tool = h.tool(h.chat())
  assert.deepEqual(tool.properties.source.enum, ['official', 'relay', 'all'])
  assert.match((await tool.execute()).message, /设置/)
  assert.equal(h.calls.length, 0)
})

test('New API 基址按分扣减已用量再换算自定义单位，公开站点信息不带凭据', async () => {
  const h = host(
    {
      deepseekKey: 'test',
      relayUrl: 'https://example.org/proxy/v1/',
      relayKey: 'relay',
      relayUser: '42',
    },
    (url) => {
      if (url.endsWith('/subscription')) return { hard_limit_usd: 31.225 }
      if (url.endsWith('/usage')) return { total_usage: 200.5 }
      return {
        data: {
          quota_display_type: 'CUSTOM',
          custom_currency_exchange_rate: 10,
          custom_currency_symbol: '🍪',
        },
      }
    },
  )
  const tool = h.tool(h.chat())
  assert.equal((await tool.execute({ source: 'invalid' })).ok, false)
  assert.equal(h.calls.length, 0)
  assert.equal((await tool.execute({ source: 'relay' })).message, '中转站 · 计费剩余额度 🍪292.20')
  assert.deepEqual(
    h.calls.map(([url]) => url),
    [
      'https://example.org/proxy/v1/dashboard/billing/subscription',
      'https://example.org/proxy/v1/dashboard/billing/usage',
      'https://example.org/proxy/api/status',
    ],
  )
  for (const [url, init] of h.calls) {
    assert.equal(init.redirect, 'error')
    assert.deepEqual(
      init.headers,
      url.endsWith('/status')
        ? {}
        : {
            Authorization: 'Bearer relay',
            'New-Api-User': '42',
          },
    )
  }
})

test('计费用量为零有效，用量缺失或接口出错只显示上限，无限令牌不显示占位金额', async () => {
  const run = async (usage, limit = 10) => {
    const h = host(
      { registerCommand: true, relayKey: 'test', relayUrl: 'https://example.org/v1' },
      (url) => {
        if (url.endsWith('/subscription')) return { hard_limit_usd: limit }
        if (url.endsWith('/status')) return { data: { quota_display_type: 'CNY' } }
        if (!usage) throw Error('unavailable')
        return usage
      },
    )
    await h.run(h.chat())
    return h.out[0]
  }
  assert.match(await run({ total_usage: 0 }), /剩余额度 10.00 CNY/)
  for (const usage of [null, {}, { total_usage: null }, { total_usage: 0, error: 'error' }])
    assert.match(await run(usage), /额度上限 10.00 CNY.*非余额/)
  const unlimited = await run({ total_usage: 123 }, 100000000)
  assert.match(unlimited, /不限额/)
  assert.doesNotMatch(unlimited, /100000000|剩余额度/)
})

test('令牌用量区分不限额和有限额度，原始 quota 使用配置的比例', async () => {
  const query = async (data) => {
    const h = host(
      {
        relayUrl: 'https://example.org/api/usage/token/',
        relayKey: 'test',
        quotaPerDollar: 10000,
      },
      () => ({ data }),
    )
    return (await h.tool(h.chat()).execute()).message
  }
  assert.equal(
    await query({ unlimited_quota: true, total_available: -20000 }),
    '中转站 · 令牌不限额，账户余额未知',
  )
  assert.equal(
    await query({ unlimited_quota: false, total_available: 20000 }),
    '中转站 · 令牌剩余额度 2.00 USD',
  )
})
