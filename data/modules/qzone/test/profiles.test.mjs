import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { schemaDefaults } from 'aurabot'
import { apply } from '../lib/index.js'
import { profileSchema } from '../lib/config.js'
import { accountProfiles, isOneBotAccount } from '../lib/profiles.js'

const defaults = schemaDefaults(profileSchema)
test('旧设置只用于原绑定账号或唯一候选账号', () => {
  const old = { visibility: 'self', social: false }
  assert.deepEqual(accountProfiles(old, ['a', 'b'], defaults), [])
  const rows = accountProfiles(old, ['b'], defaults)
  assert.deepEqual(rows, accountProfiles({ ...old, botId: 'b' }, ['a', 'b'], defaults))
  assert.deepEqual(rows[0], { ...defaults, ...old, botId: 'b', enabled: true })
})

test('仅接纳 OneBot 主账号和实例，兼容旧 ID，未启用的新账号只供选择', () => {
  for (const id of [
    'adapter-onebot',
    'adapter-onebot@a',
    'adapter-qq-onebot-v11',
    'adapter-qq-onebot-v11@b',
    'adapter-onebot-notrainmeow',
    'adapter-onebot-notrainmeow@secondary',
    'any-renamed-instance',
  ])
    assert.ok(isOneBotAccount({ id, platform: 'qq', protocol: 'onebot' }))
  for (const id of ['adapter-qq-official', 'adapter-satori@qq', 'adapter-onebot-other'])
    assert.equal(isOneBotAccount({ id, platform: 'qq', nativeActions: ['send_qzone_msg'] }), false)
  assert.equal(isOneBotAccount({ id: 'adapter-onebot', platform: 'sandbox' }), false)
  assert.ok(isOneBotAccount({ id: 'gateway-a', platform: 'onebot' }))
  assert.ok(isOneBotAccount({ id: 'gateway-b', platform: 'qq', nativeActions: ['get_cookies'] }))
  assert.ok(isOneBotAccount({ id: 'legacy', platform: 'qq', replyElements: { 'onebot:poke': {} } }))
  assert.equal(isOneBotAccount({ platform: 'onebot', nativeActions: [] }), false)
  assert.equal(isOneBotAccount({ platform: 'qq', protocol: 'onebot', nativeActions: ['get_login_info'] }), false)
  assert.deepEqual(accountProfiles({ ...defaults, profiles: [] }, ['adapter-onebot'], defaults), [])
})

test('两个 QQ 实例的工具、面板和历史相互隔离，过期工具不能发布', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'qzone-profiles-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const calls = []
  const bots = ['adapter-onebot', 'adapter-qq-onebot-v11@second', 'adapter-qq-official'].map(
    (id, i) => ({
      id,
      platform: 'qq',
      protocol: i === 2 ? 'qq-official' : 'onebot',
      selfId: String(12000 + i),
      status: 'online',
      internal: async (action) => {
        if (action === 'get_cookies') return { cookies: 'uin=o' + (12000 + i) + '; p_skey=test' }
        calls.push([id, action, {}])
        return []
      },
    }),
  )
  const requests = []
  t.mock.method(globalThis, 'fetch', async (_url, { body, signal }) => {
    requests.push(signal)
    const id = bots.find((bot) => bot.selfId === body.get('hostuin')).id
    calls.push([id, 'publish', { ugc_right: Number(body.get('ugc_right')) }])
    return Response.json({ code: 0, tid: id })
  })
  const profiles = bots.map(({ id }, i) => ({
    ...defaults,
    botId: id,
    enabled: true,
    visibility: i ? 'friends' : 'self',
  }))
  const routes = new Map()
  let dispose
  let factory
  apply({
    config: { profiles },
    http: { fetch },
    root: { config: { enabled: true } },
    bots: { list: () => bots, get: (id, platform) => bots.find((bot) => bot.id === id && bot.platform === platform) },
    on(event, fn) {
      if (event === 'dispose') dispose = fn
    },
    middleware() {},
    setInterval() {},
    tool(fn) {
      factory = fn
    },
    server: {
      get: (p, fn) => routes.set(p, fn),
      post: (p, fn) => routes.set(p, fn),
      query: (req) => req,
    },
    turnFromOwner: () => true,
    text: { clean: (s) => s, isSilence: () => false },
    logger: { warn() {} },
    get() {},
    dataDir: (path) => join(root, path),
  })
  const tool = (id) =>
    factory({ target: { platform: 'qq', botId: id }, level: 'full', sessionId: id })
  assert.equal(tool('adapter-qq-official'), null)
  assert.equal(factory({ level: 'full', target: { platform: 'onebot', botId: bots[0].id } }), null)
  assert.deepEqual(
    routes
      .get('/accounts')()
      .accounts.map((bot) => bot.id),
    ['adapter-onebot', 'adapter-qq-onebot-v11@second'],
  )
  await assert.rejects(routes.get('/friends')({ botId: 'adapter-qq-official' }), /请选择/)
  const first = tool('adapter-onebot')
  await first.execute({ content: '第一条' })
  await tool('adapter-qq-onebot-v11@second').execute({ content: '第二条' })
  assert.deepEqual(
    calls.map(([id, action, params]) => [id, action, params.ugc_right]),
    [
      ['adapter-onebot', 'publish', 64],
      ['adapter-qq-onebot-v11@second', 'publish', 4],
    ],
  )
  assert.deepEqual(
    routes
      .get('/state')({ botId: 'adapter-onebot' })
      .history.map((row) => row.text),
    ['第一条'],
  )
  assert.deepEqual(
    routes
      .get('/state')({ botId: 'adapter-qq-onebot-v11@second' })
      .history.map((row) => row.text),
    ['第二条'],
  )
  await assert.rejects(routes.get('/friends')({}), /请选择/)
  bots[0].status = 'offline'
  assert.equal(tool('adapter-onebot'), null)
  await assert.rejects(first.execute({ content: '已断开连接' }), /已停用|已变化/)
  bots[0].status = 'online'
  profiles[0].enabled = false
  assert.equal(tool('adapter-onebot'), null)
  await assert.rejects(first.execute({ content: '过期请求' }), /已停用|已变化/)
  await routes.get('/friends')({ botId: 'adapter-qq-onebot-v11@second' })
  const original = bots[1].internal
  bots[1].internal = async () => {
    throw Error('网关未实现 get_cookies')
  }
  await assert.rejects(tool(bots[1].id).execute({ content: '未发布' }), /网关未实现/)
  assert.equal(routes.get('/state')({ botId: bots[1].id }).history.length, 1)
  bots[1].internal = original
  const savedTool = tool('adapter-qq-onebot-v11@second')
  const duplicate = { ...bots[1], platform: 'onebot', internal: async () => ['onebot friend'] }
  bots.push(duplicate)
  profiles.push({ ...profiles[1], platform: 'onebot' })

  assert.deepEqual((await routes.get('/friends')({ botId: duplicate.id, platform: 'onebot' })).friends, ['onebot friend'])
  assert.ok(factory({ level: 'full', target: { platform: 'onebot', botId: duplicate.id } }))
  await assert.rejects(routes.get('/friends')({ botId: duplicate.id }), /请选择/)
  assert.equal(requests.at(-1).aborted, false)
  dispose()
  assert.ok(requests.every(signal => signal.aborted))
  await assert.rejects(savedTool.execute({ content: '插件已停用' }), /已变化/)
  assert.deepEqual(
    calls.map(([id]) => id),
    ['adapter-onebot', 'adapter-qq-onebot-v11@second', 'adapter-qq-onebot-v11@second'],
  )
})

test('旧配置同时遇到空间账号和官方 QQ 时提示确认，保存前不注册发布工具', async () => {
  const config = { visibility: 'self', botId: '' }
  const bots = ['adapter-onebot@first', 'adapter-qq-official'].map((id, i) => ({
    id,
    selfId: id,
    status: 'online',
    platform: 'qq',
    protocol: i ? 'qq-official' : 'onebot',
  }))
  const routes = new Map()
  const timers = []
  const warnings = []
  let fromOwner = true
  let factory
  apply({
    config,
    turnFromOwner: () => fromOwner,
    root: { config: { enabled: true } },
    signal: new AbortController().signal,
    bots: { list: () => bots, get: (id) => bots.find((bot) => bot.id === id) },
    on() {},
    middleware() {},
    setInterval(fn, _ms) {
      timers.push(fn)
    },
    tool(fn) {
      factory = fn
    },
    server: { get: (path, fn) => routes.set(path, fn), post() {}, query: (req) => req },
    logger: { warn: (message) => warnings.push(message) },
    get() {},
    dataDir: (path) => path,
  })
  const tool = () =>
    factory({ target: { platform: 'qq', botId: 'adapter-onebot@first' }, level: 'full' })
  const choices = routes.get('/accounts')()
  assert.deepEqual(
    choices.accounts.map((bot) => bot.id),
    ['adapter-onebot@first'],
  )
  assert.match(choices.hint, /1 个可选账号/)
  assert.equal(routes.get('/state')({ botId: 'adapter-onebot@first' }).reason, choices.hint)
  assert.equal(tool(), null)
  await timers[0]()
  await timers[0]()
  assert.deepEqual(warnings, [choices.hint])
  config.profiles = [
    { ...defaults, visibility: 'self', botId: 'adapter-onebot@first', enabled: true },
  ]
  assert.equal(routes.get('/accounts')().hint, '')
  assert.equal(tool().name, 'qq_send_qzone')
  fromOwner = false
  assert.equal(tool(), null)
})

test('面板在只有一台 OneBot 时展示日记配置，开启后使用 Schema 的完整默认值', () => {
  const source = readFileSync(new URL('../dist/panel.js', import.meta.url), 'utf8')
  let toggle, patch
  const fields = new Map()
  const react = {
    useState: value => [value, () => {}],
    useEffect: () => {},
    createElement(type, props) {
      if (type === 'Switch') toggle = props
      if (type === 'SchemaField') fields.set(props.field.key, props)
    },
  }
  const Panel = new Function('React', 'ui', source)(react, new Proxy({}, { get: (_, key) => key }))
  Panel({
    accounts: [{ platform: 'qq', protocol: 'onebot', id: 'adapter-onebot', selfId: '20000001' }],
    settings: {}, draftSettings: {}, setSettings: row => { patch = row },
  })
  assert.equal(toggle.on, false)
  assert.equal(fields.get('timesPerDay').value, defaults.timesPerDay)
  assert.equal(fields.get('diary').field.label, '自动写日记')
  toggle.onChange(true)
  assert.deepEqual(patch.profiles, [{ ...defaults, platform: 'qq', botId: 'adapter-onebot', enabled: true }])
})
