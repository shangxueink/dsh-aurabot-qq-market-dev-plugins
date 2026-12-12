import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { schemaDefaults } from '@aurabot/plugin-api'
import { cleanParams, refusal } from '../lib/api.js'
import { config } from '../lib/config.js'
import { apply } from '../lib/index.js'
import { pick } from '../lib/requests.js'

globalThis.h = { select: () => [], image: (url) => ({ type: 'image', attrs: { url } }) }
const strip = (text) => text.replace(/<tool_call>[\s\S]*?<\/tool_call>/g, '')

function host({ owner = true, settings = {}, calls = [], sent = [] } = {}) {
  const listeners = {}
  const factories = []
  const middleware = []
  const bot = {
    id: 'qq-a',
    platform: 'qq',
    selfId: '10001',
    status: 'online',
    protocol: 'onebot',
    sendPrivateMessage: async (id, content) => {
      sent.push([{ platform: 'qq', botId: 'qq-a', type: 'private', id }, content])
      return { id: 'm' }
    },
    internal: async (action, params) => {
      calls.push([action, params])
      return action === 'get_group_member_info'
        ? { role: 'admin' }
        : action === 'get_doubt_friends_add_request'
          ? []
          : {}
    },
  }
  const dir = mkdtempSync(join(tmpdir(), 'qq-toolkit-'))
  const bots = [bot]
  const routes = {}
  const ctx = {
    config: { ...schemaDefaults(config), ...settings },
    root: {
      config: {
        enabled: true,
        owners: [{ platform: 'qq', userId: '1' }],
        allow: { private: ['1', '2'], groups: ['9'] },
      },
    },
    bots: {
      get: (id, platform) => bots.find((b) => b.id === id && b.platform === platform),
      list: () => bots,
    },
    turnFromOwner: () => owner,
    text: { clean: strip, sent: (receipt) => Boolean(receipt) },
    tool: (fn) => factories.push(fn),
    prompt() {},
    rule() {},
    middleware(fn) {
      middleware.push(fn)
    },
    on: (name, fn) => {
      listeners[name] = fn
    },
    server: {
      get: (path, fn) => {
        routes[path] = fn
      },
    },
    sendTo: async (target, content) => {
      sent.push([target, content])
      return { id: 'm' }
    },
    dataDir: (name) => join(dir, name),
    media: { download: async () => Buffer.from('x'), inspect: () => ({ mime: 'image/png' }) },
    logger: { info() {}, warn() {}, debug() {} },
  }
  apply(ctx)
  const tools = (target, sessionId = 's', session) =>
    factories.flatMap(
      (fn) =>
        fn({
          sessionId,
          session: session ?? {
            authority: owner && (target.type !== 'private' || target.id === '1') ? 4 : 1,
          },
          level: 'full',
          target: { platform: 'qq', botId: 'qq-a', ...target },
        }) || [],
    )
  const tool = (target, name) => tools(target).find((item) => item.name === name)
  const enter = (account = bot) =>
    middleware[0](
      {
        platform: account.platform,
        bot: account,
        type: 'group',
        channelId: '9',
        authority: 4,
      },
      async () => {},
    )
  return { ctx, listeners, tools, tool, calls, sent, bot, bots, routes, enter }
}

test('同 ID 的 qq / onebot 实例独立处理事件、原生调用和群管列表', async () => {
  const { bot, bots, ctx, tools, tool, listeners, routes, enter } = host()
  const seen = []
  const extra = {
    ...bot,
    platform: 'onebot',
    selfId: '20002',
    internal: async (action) => {
      seen.push(action)
      return action === 'get_group_member_info' ? { role: 'admin' } : []
    },
  }
  const managed = { ...bot, id: 'arbitrarily-renamed-managed-account' }
  bots.push(
    extra,
    managed,
    { ...bot, id: 'adapter-qq-official@official', protocol: 'qq-official' },
    { ...bot, platform: 'other', id: 'adapter-onebot' },
  )
  for (const target of [
    { platform: 'other', botId: 'adapter-onebot' },
    { botId: 'adapter-qq-official@official' },
  ])
    assert.deepEqual(tools({ type: 'private', id: '1', ...target }), [])
  await enter(managed)
  assert.ok(tool({ type: 'group', id: '9', botId: managed.id }, 'qq_group_admin'))
  const privateTarget = { type: 'private', id: '1', platform: 'onebot', botId: bot.id }
  const native = tool(privateTarget, 'qq_api_call')
  assert.equal((await native.execute({ action: 'delete_msg', param: '{"message_id":3}' })).ok, true)
  assert.deepEqual(seen, ['delete_msg'])
  listeners['friend-request']({
    platform: 'onebot',
    bot: { ...extra },
    data: {},
    userId: '23456',
    messageId: 'unique',
  })
  assert.match((await tool(privateTarget, 'qq_list_friend_requests').execute({})).message, /unique/)
  assert.doesNotMatch(
    (await tool({ ...privateTarget, platform: 'qq' }, 'qq_list_friend_requests').execute({}))
      .message,
    /unique/,
  )
  assert.deepEqual(
    (await routes['/roles']()).list.map((r) => [r.platform, r.botId]),
    [
      ['qq', bot.id],
      ['onebot', bot.id],
      ['qq', managed.id],
    ],
  )
  bots.splice(bots.indexOf(extra), 1)
  assert.equal(
    (await native.execute({ action: 'delete_msg', param: '{"message_id":4}' })).ok,
    false,
  )
  assert.equal(ctx.bots.get(bot.id, 'qq'), bot)
})

test('网关只公布部分原生动作时，查询、执行、群管和账号工具按同一列表收敛', async () => {
  const { bot, tools, tool, enter } = host()
  bot.nativeActions = ['get_group_member_info', 'set_group_ban', 'get_essence_msg_list']
  await enter()
  const group = { type: 'group', id: '9' }
  const admin = tool(group, 'qq_group_admin')
  assert.deepEqual(admin.properties.action.enum, ['ban', 'unban'])
  assert.equal((await admin.execute({ action: 'kick', user_id: '2' })).ok, false)
  const api = tool(group, 'qq_api_call')
  assert.equal((await api.execute({ action: 'delete_msg', param: '{"message_id":1}' })).ok, false)
  const find = tool(group, 'qq_api_find')
  assert.equal((await find.execute({ keyword: 'delete_msg' })).matched, false)
  const names = tools({ type: 'private', id: '1' }).map((t) => t.name)
  for (const name of [
    'qq_send_card',
    'qq_set_avatar',
    'qq_handle_friend_request',
    'qq_handle_group_request',
  ])
    assert.ok(!names.includes(name))
  bot.nativeActions = []
  assert.equal(tool(group, 'qq_api_call'), undefined)
})

test('qq_api_call 的外显文本先清洗，整段违规时拒绝', () => {
  const block = '<tool_call>x</tool_call>'
  const messages = JSON.stringify([
    { type: 'node', data: { content: [{ type: 'text', data: { text: `前${block}后` } }] } },
  ])
  const cleaned = cleanParams('send_group_forward_msg', { group_id: 9, messages }, strip)
  assert.equal(cleaned.ok, true)
  assert.match(cleaned.params.messages, /前后/)
  assert.equal(cleanParams('send_tuwen_ark', { title: block }, strip).ok, false)
  assert.equal(cleanParams('delete_msg', { message_id: 1 }, strip).changed, false)
})

test('非主人只能调 open 接口且只查当前群；主人也不能发到白名单外', () => {
  const cfg = { enabled: true, allow: { private: ['1'], groups: ['9'] } }
  assert.equal(refusal('get_cookies', {}, cfg, true), '这个接口不开放')
  assert.equal(refusal('delete_msg', { message_id: 1 }, cfg, false, '9'), '这个只有主人开口才能用')
  assert.equal(refusal('_get_group_notice', { group_id: 8 }, cfg, false, '9'), '只能查当前这个群')
  assert.equal(refusal('_get_group_notice', { group_id: 9 }, cfg, false, '9'), '')
  assert.equal(refusal('send_like', { user_id: 5 }, cfg, true), '只能发给白名单里的好友')
})

test('接口工具只挂在在线的 QQ 实例上，并真正调用网关', async () => {
  const { tools, tool, calls } = host()
  assert.deepEqual(tools({ botId: 'other', type: 'group', id: '9' }), [])
  const result = await tool({ type: 'group', id: '9' }, 'qq_api_call').execute({
    action: 'delete_msg',
    param: '{"message_id":3}',
  })
  assert.equal(result.ok, true)
  assert.deepEqual(calls.at(-1), ['delete_msg', { message_id: 3 }])
})

test('群管读取发言人权限，支持五秒自禁言并遵守平台角色', async () => {
  const stranger = host({ owner: false })
  assert.equal(stranger.tool({ type: 'group', id: '9' }, 'qq_group_admin'), undefined)
  const { tool, calls, enter } = host()
  await enter()
  assert.equal(tool({ type: 'private', id: '1' }, 'qq_group_admin'), undefined)
  const admin = tool({ type: 'group', id: '9' }, 'qq_group_admin')
  assert.ok(!admin.properties.action.enum.includes('title'))
  assert.equal((await admin.execute({ action: 'ban', user_id: '1', seconds: 5 })).ok, true)
  assert.deepEqual(calls.at(-1), ['set_group_ban', { group_id: 9, user_id: 1, duration: 5 }])
  assert.equal((await admin.execute({ action: 'title', user_id: '2', text: 'x' })).ok, false)
  assert.equal((await admin.execute({ action: 'ban', user_id: '2', minutes: 5 })).ok, true)
  assert.deepEqual(calls.at(-1), ['set_group_ban', { group_id: 9, user_id: 2, duration: 300 }])
  assert.equal(
    (await admin.execute({ action: 'ban', group_id: '8', user_id: '2' })).message,
    '这个群不在白名单里',
  )
})

test('同一群号按实际 bot 检查名单，包括面板角色和协议动作', async () => {
  const { ctx, bot, bots, tool, routes, calls } = host()
  const other = { ...bot, id: 'other', getGuildList: async () => [{ id: '9' }, { id: '8' }] }
  bots.push(other)
  ctx.root.config.inboundAccess = {
    groups: [
      { platform: 'qq', botId: bot.id, id: '9' },
      { platform: 'qq', botId: other.id, id: '*' },
    ],
  }
  ctx.accessOf = ({ bot: who, authority, type, channelId }) => {
    assert.equal(authority, 1)
    return type === 'group' && channelId === (who.id === bot.id ? '9' : '8')
      ? 'whitelisted'
      : 'blacklisted'
  }
  const group = { type: 'group', id: '9', botId: other.id }
  assert.equal(tool(group, 'qq_group_admin'), undefined)
  assert.equal(
    (
      await tool(group, 'qq_api_call').execute({
        action: 'set_group_name',
        param: '{"group_id":9,"group_name":"名称"}',
      })
    ).ok,
    false,
  )
  assert.deepEqual(calls, [])
  assert.deepEqual(
    (await routes['/roles']()).list.map((r) => [r.botId, r.groupId]),
    [
      [bot.id, '9'],
      [other.id, '8'],
    ],
  )
})

test('普通成员和无法确认群角色的账号看不到群管工具和原生管理动作', async () => {
  for (const role of ['member', '']) {
    const { bot, enter, tool } = host()
    bot.internal = async () => ({ role })
    await enter()
    const group = { type: 'group', id: '9' }
    assert.equal(tool(group, 'qq_group_admin'), undefined)
    const find = tool(group, 'qq_api_find')
    assert.equal((await find.execute({ keyword: 'set_group_whole_ban' })).matched, false)
    assert.equal((await find.execute({ keyword: 'get_group_honor_info' })).ok, true)
  }
})

test('好友申请来自标准 friend-request 事件，主人私聊里处理', async () => {
  const { listeners, tool, calls, sent, bot } = host()
  listeners['friend-request']({
    platform: 'qq',
    bot,
    userId: '23456',
    messageId: 'f1',
    data: { message: { content: '你好' } },
  })
  listeners['friend-request']({ platform: 'qq', bot, userId: '23456', messageId: 'f1', data: {} })
  assert.equal(sent.length, 1)
  assert.deepEqual(sent[0][0], { platform: 'qq', botId: 'qq-a', type: 'private', id: '1' })
  const owner = { type: 'private', id: '1' }
  assert.match((await tool(owner, 'qq_list_friend_requests').execute({})).message, /QQ 23456.*f1/)
  assert.equal((await tool(owner, 'qq_handle_friend_request').execute({ approve: true })).ok, true)
  assert.deepEqual(calls.at(-1), ['set_friend_add_request', { flag: 'f1', approve: true }])
  assert.match((await tool(owner, 'qq_list_friend_requests').execute({})).message, /没有/)
  assert.equal(tool({ type: 'private', id: '2' }, 'qq_list_friend_requests'), undefined)
})

test('加群申请与邀请分别走 guild-member-request 和 guild-request', async () => {
  const { listeners, tool, calls, bot } = host()
  listeners['guild-member-request']({
    platform: 'qq',
    bot,
    userId: '23456',
    guildId: '9',
    messageId: 'g1',
    data: {},
  })
  listeners['guild-request']({
    platform: 'qq',
    bot,
    userId: '34567',
    guildId: '7',
    messageId: 'g2',
    data: {},
  })
  const owner = { type: 'private', id: '1' }
  const listed = (await tool(owner, 'qq_list_group_requests').execute({})).message
  assert.match(listed, /申请加入群 9/)
  assert.match(listed, /邀请我加入群 7/)
  assert.equal((await tool(owner, 'qq_handle_group_request').execute({ approve: true })).ok, false)
  assert.equal(
    (
      await tool(owner, 'qq_handle_group_request').execute({
        flag: 'g2',
        approve: false,
        reason: '不认识',
      })
    ).ok,
    true,
  )
  assert.deepEqual(calls.at(-1), [
    'set_group_add_request',
    { flag: 'g2', sub_type: 'invite', approve: false, reason: '不认识' },
  ])
})

test('资料权限按插件设置分级', async () => {
  const delegated = host()
  const privateChat = { type: 'private', id: '1' }
  const stale = delegated.tool(privateChat, 'qq_set_nickname')
  delegated.ctx.turnFromOwner = () => false
  assert.equal(delegated.tool(privateChat, 'qq_get_profile'), undefined)
  assert.equal(delegated.tool(privateChat, 'qq_set_nickname'), undefined)
  assert.equal((await stale.execute({ name: '小光' })).ok, false)
  assert.equal(delegated.calls.length, 0)
  const off = host({ settings: { nickname: 'off' } })
  assert.equal(off.tool({ type: 'private', id: '1' }, 'qq_set_nickname'), undefined)
  const all = host({ owner: false, settings: { signature: 'all' } })
  assert.deepEqual(all.tools({ type: 'group', id: '9' }), [])
  assert.ok(
    host({ settings: { signature: 'all' } }).tool({ type: 'group', id: '9' }, 'qq_set_signature'),
  )
  assert.equal(all.tool({ type: 'group', id: '9' }, 'qq_set_nickname'), undefined)
  const { tool, calls } = host()
  assert.equal(
    (await tool({ type: 'private', id: '1' }, 'qq_set_nickname').execute({ name: '小光' })).ok,
    true,
  )
  assert.deepEqual(calls.at(-1), ['set_qq_profile', { nickname: '小光' }])
  assert.equal(
    (await tool({ type: 'private', id: '1' }, 'qq_set_avatar').execute({ image: 'C:/a.png' })).ok,
    false,
  )
})

test('申请按序号、flag、QQ 号挑选', () => {
  const list = [
    { flag: 'a', userId: '0' },
    { flag: 'b', userId: '23456' },
  ]
  assert.equal(pick(list, { index: 2 }).flag, 'b')
  assert.equal(pick(list, { qq: '23456' }).flag, 'b')
  assert.equal(pick(list, { flag: 'a' }).userId, '0')
  assert.equal(pick(list, {}), undefined)
})

test('权限低于 4 不挂载任何工具，降权后原有工具同样失效', async () => {
  const h = host({
    owner: false,
    settings: { requests: 'all', nickname: 'all', signature: 'all', avatar: 'all' },
  })
  for (const type of ['group', 'private']) assert.deepEqual(h.tools({ type, id: '9' }), [])
  const ctx = host()
  assert.deepEqual(
    ctx.tools({ type: 'private', id: '1' }, 's', { authority: 5, platform: 'telegram' }),
    [],
  )
  const session = { authority: 4, platform: 'qq' }
  const tools = ctx.tools({ type: 'private', id: '1' }, 's', session)
  assert.ok(tools.some((t) => t.name === 'qq_request_friend'))
  session.authority = 2
  for (const item of tools.filter((t) =>
    ['qq_request_friend', 'qq_request_group', 'qq_api_call', 'qq_send_card'].includes(t.name),
  ))
    assert.equal(
      (await item.execute({ userId: '12345', group: '12345', action: 'send_like' })).ok,
      false,
    )
  assert.deepEqual(ctx.calls, [])
})

test('全量批准按 flag 逐条执行，单项失败保留，非明确确认不操作', async () => {
  const { bot, tool, listeners, calls } = host()
  bot.nativeActions = ['set_friend_add_request']
  bot.internal = async (a, p) => {
    calls.push([a, p])
    if (p.flag === 'f2') throw Error('offline')
  }
  for (const flag of ['f1', 'f2'])
    listeners['friend-request']({ platform: 'qq', bot, userId: '23456', messageId: flag, data: {} })
  const target = { type: 'private', id: '1' }
  const all = tool(target, 'qq_approve_all_friends')
  assert.equal((await all.execute({})).ok, false)
  assert.equal(calls.length, 0)
  assert.match((await all.execute({ confirm: true })).message, /已通过 1 条，未确认 1 条/)
  assert.deepEqual(
    calls.map(([a, p]) => [a, p.flag]),
    [
      ['set_friend_add_request', 'f1'],
      ['set_friend_add_request', 'f2'],
    ],
  )
  const pending = await tool(target, 'qq_list_friend_requests').execute({})
  assert.match(pending.message, /f2/)
  assert.doesNotMatch(pending.message, /f1/)
})

test('申请加好友、按群号及 QQ 群链接申请，仅调用网关公布的扩展', async () => {
  const { bot, tool, calls } = host()
  const target = { type: 'private', id: '1' }
  bot.nativeActions = ['send_friend_add_request', 'add_group']
  const friend = tool(target, 'qq_request_friend')
  assert.equal((await friend.execute({ userId: '12345', comment: '测试' })).ok, true)
  assert.equal((await friend.execute({ userId: '10001' })).ok, false)
  const join = tool(target, 'qq_request_group')
  assert.equal(
    (await join.execute({ group: 'https://qm.qq.com/cgi-bin/qm/qr?group_code=456789' })).ok,
    true,
  )
  for (const group of [
    'https://qm.qq.com.evil.example/?gc=12345',
    'https://qm.qq.com/q/short',
    '123x45',
  ])
    assert.equal((await join.execute({ group })).ok, false)
  bot.nativeActions = ['join_group_by_url']
  assert.equal(
    (await tool(target, 'qq_request_group').execute({ group: 'https://qm.qq.com/q/short' })).ok,
    true,
  )
  assert.deepEqual(calls, [
    ['send_friend_add_request', { user_id: 12345, comment: '测试' }],
    ['add_group', { group_id: 456789 }],
    ['join_group_by_url', { url: 'https://qm.qq.com/q/short' }],
  ])
  bot.nativeActions = ['set_group_add_request']
  assert.equal(tool(target, 'qq_request_group'), undefined)
  assert.equal(tool(target, 'qq_request_friend'), undefined)
})

test('群主权限下所有群管动作按当前账号和群执行，禁用群不下发', async () => {
  const h = host()
  h.bot.internal = async (a, p) => {
    if (a === 'get_group_member_info') return { role: 'owner' }
    h.calls.push([a, p])
  }
  await h.enter()
  const admin = h.tool({ type: 'group', id: '9' }, 'qq_group_admin')
  for (const action of ['ban', 'unban', 'whole_ban', 'whole_unban', 'kick', 'title', 'notice']) {
    const res = await admin.execute({ action, user_id: '10003', seconds: 15, text: '示例' })
    assert.equal(res.ok, true)
  }
  assert.equal(
    (await admin.execute({ action: 'kick', user_id: '10003', group_id: '10' })).ok,
    false,
  )
  assert.deepEqual(
    h.calls.map((c) => c[0]),
    [
      'set_group_ban',
      'set_group_ban',
      'set_group_whole_ban',
      'set_group_whole_ban',
      'set_group_kick',
      'set_group_special_title',
      '_send_group_notice',
    ],
  )
  assert.deepEqual(
    h.calls.map((c) => c[1].group_id),
    Array(7).fill(9),
  )
  assert.equal(h.calls[1][1].duration, 0)
  assert.equal(h.calls[2][1].enable, true)
  assert.equal(h.calls[3][1].enable, false)
  assert.equal(h.calls[5][1].special_title, '示例')
  assert.equal(h.calls[6][1].content, '示例')
})
