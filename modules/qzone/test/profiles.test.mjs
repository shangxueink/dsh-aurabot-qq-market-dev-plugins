import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { apply } from '../lib/index.js'
import { profileSchema } from '../lib/config.js'
import { accountProfiles } from '../lib/profiles.js'

const defaults = profileSchema.defaults()
test('旧设置只用于原绑定账号或唯一候选账号', () => {
  const old = { visibility: 'self', social: false }
  assert.deepEqual(accountProfiles(old, ['a', 'b'], defaults), [])
  const rows = accountProfiles(old, ['b'], defaults)
  assert.deepEqual(rows, accountProfiles({ ...old, botId: 'b' }, ['a','b'], defaults))
  assert.deepEqual(rows[0], { ...defaults, ...old, botId:'b', enabled:true })
})

test('两个 QQ 实例的工具、面板和历史相互隔离，过期工具不能发布', async t => {
  const root = mkdtempSync(join(tmpdir(), 'qzone-profiles-'))
  t.after(() => rmSync(root, { recursive:true, force:true }))
  const calls = []
  const bots = ['a','b','official'].map(id => ({
    id, platform:'qq', selfId:id, status:'online', nativeActions: id === 'official' ? [] : ['send_qzone_msg'],
    internal: async (action, params) => { calls.push([id, action, params]); return {tid:id} },
  }))
  const profiles = bots.map(({id}, i) => ({ ...defaults, botId:id, enabled:true, visibility:i ? 'friends' : 'self' }))
  const routes = new Map()
  let dispose
  let factory
  apply({
    config:{profiles}, root:{config:{enabled:true}},
    bots:{list:() => bots, get:id => bots.find(bot => bot.id === id)},
    on(event, fn) { if (event === 'dispose') dispose = fn }, middleware() {}, setInterval() {}, tool(fn) { factory = fn },
    server:{get:(p, fn) => routes.set(p, fn), post:(p, fn) => routes.set(p, fn), query:req => req},
    turnFromOwner:() => true, text:{clean:s => s, isSilence:() => false},
    logger:{warn() {}}, get() {}, dataDir:path => join(root, path),
  })
  const tool = id => factory({target:{platform:'qq',botId:id},level:'full',sessionId:id})
  assert.equal(tool('official'), null)
  assert.deepEqual(routes.get('/accounts')().accounts.map(bot => bot.id), ['a','b'])
  await assert.rejects(routes.get('/friends')({botId:'official'}), /请选择/)
  const first = tool('a')
  await first.execute({content:'第一条'})
  await tool('b').execute({content:'第二条'})
  assert.deepEqual(calls.map(([id, action, params]) => [id, action, params.ugc_right]), [
    ['a','send_qzone_msg',64], ['b','send_qzone_msg',4],
  ])
  assert.deepEqual(routes.get('/state')({botId:'a'}).history.map(row => row.text), ['第一条'])
  assert.deepEqual(routes.get('/state')({botId:'b'}).history.map(row => row.text), ['第二条'])
  await assert.rejects(routes.get('/friends')({}), /请选择/)
  bots[0].nativeActions = []
  assert.equal(tool('a'), null)
  await assert.rejects(first.execute({content:'已失去能力'}), /已停用|已变化/)
  bots[0].nativeActions = ['send_qzone_msg']
  profiles[0].enabled = false
  assert.equal(tool('a'), null)
  await assert.rejects(first.execute({content:'过期请求'}), /已停用|已变化/)
  await routes.get('/friends')({botId:'b'})
  const savedTool = tool('b')
  dispose()
  await assert.rejects(savedTool.execute({content:'插件已停用'}), /已变化/)
  assert.deepEqual(calls.map(([id]) => id), ['a','b','b'])
})

test('旧配置同时遇到空间账号和官方 QQ 时提示确认，保存前不注册发布工具', async () => {
  const config = { visibility: 'self', botId: '' }
  const bots = ['one', 'official'].map(id => ({
    id, selfId: id, status: 'online', platform: 'qq',
    nativeActions: id === 'one' ? ['send_qzone_msg'] : [],
  }))
  const routes = new Map()
  const timers = []
  const warnings = []
  let factory
  apply({
    config, root: { config: { enabled: true } }, signal: new AbortController().signal,
    bots: { list: () => bots, get: id => bots.find(bot => bot.id === id) },
    on() {}, middleware() {}, setInterval(fn, _ms) { timers.push(fn) }, tool(fn) { factory = fn },
    server: { get: (path, fn) => routes.set(path, fn), post() {}, query: req => req },
    logger: { warn: message => warnings.push(message) }, get() {}, dataDir: path => path,
  })
  const tool = () => factory({ target: { platform: 'qq', botId: 'one' }, level: 'full' })
  const choices = routes.get('/accounts')()
  assert.deepEqual(choices.accounts.map(bot => bot.id), ['one'])
  assert.match(choices.hint, /1 个可选账号/)
  assert.equal(routes.get('/state')({ botId: 'one' }).reason, choices.hint)
  assert.equal(tool(), null)
  await timers[0]()
  await timers[0]()
  assert.deepEqual(warnings, [choices.hint])
  config.profiles = [{ ...defaults, visibility: 'self', botId: 'one', enabled: true }]
  assert.equal(routes.get('/accounts')().hint, '')
  assert.equal(tool().name, 'qq_send_qzone')
})
