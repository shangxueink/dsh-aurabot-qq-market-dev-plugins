import test from 'node:test'
import assert from 'node:assert/strict'

export function registerSubscriptionsTests({ fixture, vanity, dialogue, steamId, table }) {
  test('那我呢，我也要订阅：自定义主页和标明的好友码指向本人时，直接用数字', async t => {
    const f = await fixture(t)
    const text = '那我呢？我也要订阅 ' + vanity + ' 好友码是这个 123456'
    const send = dialogue(f)
    const result = await send('m1', text)({ player: vanity })
    assert.ok(result.ok, result.message)
    assert.equal(f.calls.length, 1)
    assert.equal(f.calls[0].u.searchParams.get('steamids'), steamId)
    assert.equal((await f.rows())[0].memberId, 'u')
    const both = await send('m2', text)({ players: [vanity, '123456'], memberId: undefined })
    assert.ok(both.ok, both.message)
    assert.equal((await f.rows()).length, 1)
  })

  test('分条补充数字、好友码、引用确认归属，期间有人插话仍只绑定本人', async t => {
    const f = await fixture(t)
    const send = dialogue(f)
    const wakes = []
    f.ctx.requestTurn = s => wakes.push(s.messageId)
    send('a', '帮我订阅 Steam 好友码 123456')
    send('recap', '还有这三个Steam订阅')
    send('b', '123456')
    send('c', '好友码')
    assert.equal((await send('d', '是我的好友码', 'other')({ player: '123456' })).ok, false)
    assert.equal((await send('e', '是我的好友码', 'u', '200')()).ok, false)
    const confirm = send('f', '是我的好友码')
    assert.ok(wakes.includes('f'))
    assert.equal((await confirm({ player: '999999' })).ok, false)
    const result = await confirm()
    assert.ok(result.ok, result.message)
    const [row] = await f.rows()
    assert.equal(row.memberId, 'u')
    assert.equal(row.steamId, steamId)
    assert.equal((await send('g', '是我的好友码')()).ok, false)
  })

  test('上一条已经说订阅自己的 Steam，下一条只给号码也可绑定', async t => {
    const f = await fixture(t)
    const send = dialogue(f)
    send('a', '那我呢？我也要订阅 ' + vanity)
    send('b', '123456')
    const result = await send('c', '好友码')({ player: '123456' })
    assert.ok(result.ok, result.message)
    assert.equal((await f.rows())[0].memberId, 'u')
  })

  test('分条确认后需要再确认多群策略时，仍使用原请求核对好友码', async t => {
    const f = await fixture(t)
    assert.ok((await f.run('subscribe', '123456', '200', 5)).ok)
    const send = dialogue(f)
    send('a', '帮我订阅 Steam 好友码 123456')
    const ask = await send('b', '是我的好友码')()
    assert.equal(ask.needsStrategy, true)
    const result = await send('c', '全部推送')({ confirmation: ask.confirmation, strategy: 'all' })
    assert.ok(result.ok, result.message)
    const rows = await f.rows()
    assert.equal(rows.length, 2)
    assert.equal(rows.find(r => r.groupId === '100').memberId, 'u')
  })

  test('已按 Steam 昵称订阅后可以口语化补绑，不重复添加或串用其他群的撤回事件', async t => {
    const f = await fixture(t)
    const send = dialogue(f)
    const added = await send('a', '帮我订阅 Steam 好友码 123456')({ memberId: undefined, player: '123456' })
    assert.ok(added.ok, added.message)
    const [before] = await f.rows()
    assert.ok(!before.memberId)
    f.on['message-deleted']({ type: 'group', platform: 'qq', botId: 'b1', selfId: '88', channelId: '200', messageId: 'a' })
    const result = await send('b', '是我的好友码')()
    assert.ok(result.ok, result.message)
    const rows = await f.rows()
    assert.equal(rows.length, 1)
    assert.equal(rows[0].id, before.id)
    assert.equal(rows[0].memberId, 'u')
  })

  test('拒绝从过期、撤回、否定、冲突或无权限的消息延续绑定', async t => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
    const f = await fixture(t)
    const send = dialogue(f)
    const start = id => send(id, '帮我订阅 Steam 好友码 123456')
    start('a')
    t.mock.timers.tick(121000)
    assert.equal((await send('b', '是我的好友码')()).ok, false)
    start('c')
    f.on['message-deleted']({ type: 'group', platform: 'qq', botId: 'b1', selfId: '88', channelId: '100', messageId: 'c' })
    assert.equal((await send('d', '是我的好友码')()).ok, false)
    start('e')
    send('f', '987654')
    assert.equal((await send('g', '是我的好友码')()).ok, false)
    send('h', '帮我订阅 Steam 好友码 123456', 'u', '100', 3)
    assert.equal((await send('i', '是我的好友码')()).ok, false)
    assert.equal((await send('j', '不是我的好友码，帮我订阅 Steam 123456')({ player: '123456' })).ok, false)
    send('k', '帮我订阅 Steam 好友码 123456 和 987654')
    assert.equal((await send('l', '是我的好友码')()).ok, false)
    assert.equal(f.calls.length, 0)
    assert.deepEqual(await f.rows(), [])
  })

  test('代订不会冒用发起人名片，旧订阅可凭真实 @ 补绑，不重置游玩时长', async (t) => {
    const { run, on, turn, rows, player, sent, ctx } = await fixture(t)
    ctx.database.extend('user', {
      id: 'string', platform: 'string', botId: 'string', kind: 'string', channelNicknames: 'json',
    }, { primary: 'id' })
    await ctx.database.create('user', {
      id: 'friend', platform: 'qq', botId: 'b1', kind: 'user',
      channelNicknames: [{ type: 'group', channelId: '100', nickname: '好朋友' }],
    })
    await run('subscribe', '123456', undefined, 4, '帮我订阅 Steam 好友码 123456')
    player.gameextrainfo = 'A'
    await on.tick()
    const [before] = await rows()
    assert.ok(!before.memberId)
    assert.equal(sent[0].parts[0].attrs.content, '小鱼 开始玩 A 了')
    const args = { action: 'subscribe', messageId: 'm', player: '123456', memberId: 'friend' }
    const where = turn(4, '订阅这位群友的 Steam 好友码 123456')
    assert.equal((await on.tool(where).execute(args)).ok, false)
    const source = where.sourceMessage
    where.sourceMessage = (id) => ({ ...source(id), mentionIds: ['friend'] })
    assert.ok((await on.tool(where).execute(args)).ok)
    const [after] = await rows()
    assert.equal(after.id, before.id)
    assert.equal(after.started, before.started)
    assert.equal(after.memberId, 'friend')
    delete player.gameextrainfo
    await on.tick()
    assert.equal(sent[1].parts[0].attrs.content, '好朋友 不玩 A 了')
  })

  test('群名片缺失时仅核对目标群的成员，错误账号和私聊回退 Steam 昵称', async (t) => {
    const { run, ctx, bot, player, sent, on, turn } = await fixture(t)
    ctx.database.extend('user', {
      id: 'string', platform: 'string', botId: 'string', kind: 'string', channelNicknames: 'json',
    }, { primary: 'id' })
    const calls = []
    bot.getGuildMember = async (group, member) => {
      calls.push([group, member])
      return { user: { id: calls.length === 1 ? 'u' : 'other' }, nick: '群名片' }
    }
    assert.ok((await run('subscribe', '123456', undefined, 5, '订阅我的 Steam 123456')).ok)
    const where = turn(5, '订阅我的 Steam 123456 到我的私聊')
    assert.ok((await on.tool(where).execute({
      messageId: 'm', action: 'subscribe', player: '123456', destination: 'private',
    })).ok)
    await on.tick()
    assert.equal(calls.length, 0)
    player.gameextrainfo = 'A'
    await on.tick()
    assert.deepEqual(calls, [['100', 'u']])
    assert.equal(sent[0].parts[0].attrs.content, '群名片 开始玩 A 了')
    assert.equal(sent[1].parts[0].attrs.content, '小鱼 开始玩 A 了')
    delete player.gameextrainfo
    await on.tick()
    assert.equal(sent[2].parts[0].attrs.content, '小鱼 不玩 A 了')
    assert.equal(sent[3].parts[0].attrs.content, '小鱼 不玩 A 了')
  })

  test('多人用好友码、主页及 SteamID64 并发代订和自订只建立一次，只播报一次', async (t) => {
    const { on, turn, rows, player, sent, ctx } = await fixture(t)
    ctx.database.extend('user', {
      id: 'string', platform: 'string', botId: 'string', kind: 'string', channelNicknames: 'json',
    }, { primary: 'id' })
    await Promise.all(['A', 'B', 'C'].map((userId, i) => {
      const input = ['123456', vanity, steamId][i]
      const text = '订阅' + (i === 2 ? '我的' : '') + ' Steam ' + input
      const where = turn(5, text)
      where.sourceMessage = () => ({ userId, authority: 5, text })
      return on.tool(where).execute({ messageId: 'm', action: 'subscribe', player: input })
        .then((result) => assert.ok(result.ok, JSON.stringify(result)))
    }))
    assert.equal((await rows()).length, 1)
    assert.equal((await rows())[0].memberId, 'C')
    player.gameextrainfo = 'Slay the Spire 2'
    await on.tick()
    assert.equal(sent.length, 1)
  })

  test('旧的重复记录只播一次，安全合并保留最新状态、名片绑定和其他群', async (t) => {
    const { ctx, run, rows, sent, player, on } = await fixture(t)
    await run()
    const [row] = await rows()
    const source = ctx.subscriptions.source
    await ctx.database.upsert(table, [
      { ...row, id: 'second', memberId: 'C', revision: 1 },
      { ...row, id: 'third', revision: 2 },
      { ...row, id: 'elsewhere', groupId: '999' },
    ])
    const feature = 'steam:' + steamId
    const target = { type: 'group', id: '100', selfId: '88', platform: 'qq', botId: 'b1' }
    const request = { feature, target, valid: () => true, bindings: ['second', 'third', row.id] }
    player.gameextrainfo = 'A'
    await on.tick()
    await on.tick()
    assert.equal(sent.length, 1)
    assert.equal((await source.deduplicate({ ...request, valid: () => false })).ok, false)
    assert.equal((await source.deduplicate({ ...request, bindings: [row.id, 'third'] })).ok, false)
    await ctx.database.set(table, { id: 'third' }, { memberId: 'D' })
    assert.equal((await source.deduplicate(request)).ok, false)
    assert.equal((await rows()).length, 4)
    await ctx.database.set(table, { id: 'third' }, { memberId: '' })
    assert.deepEqual(await source.deduplicate(request), { ok: true, removed: 2 })
    assert.equal((await source.deduplicate(request)).ok, false)
    const remaining = await rows()
    assert.equal(remaining.length, 2)
    const keep = remaining.find((r) => r.groupId === '100')
    assert.equal(keep.game, 'A')
    assert.equal(keep.memberId, 'C')
    assert.equal(keep.id, row.id)
    await on.tick()
    assert.equal(sent.length, 1)
  })

  test('好友列表只查本群真实请求，截图时转义内容，查询不改变播报基线', async (t) => {
    const { ctx, run, player, on, turn, sent, rows, calls } = await fixture(t)
    assert.equal(on.friends(turn(3)), undefined)
    assert.equal(on.friends(turn(4, '', 'private')), undefined)
    const tool = on.friends(turn(4, '看看本群 Steam 好友列表'))
    const args = { messageId: 'm' }
    assert.equal((await tool.execute({ ...args, groupId: '200' })).ok, false)
    assert.equal((await tool.execute({ messageId: 'x' })).ok, false)
    assert.match((await tool.execute(args)).message, /尚未订阅/)
    assert.equal(calls.length, 0)
    assert.equal((await run()).ok, true)
    const other = turn(4, '看看 Steam 好友列表')
    other.target.id = '200'
    assert.match((await on.friends(other).execute(args)).message, /尚未订阅/)
    const previous = await rows()
    player.gameextrainfo = 'A & B'
    player.personaname = '鱼<猫>'
    let html, closed = 0
    ctx.puppeteer = {
      launch: async () => ({
        newPage: async () => ({
          setContent: (page) => { html = page },
          screenshot: () => Buffer.from('image'),
        }),
        close: async () => { closed++ },
      }),
    }
    assert.equal((await tool.execute(args)).ok, true)
    assert.equal(closed, 1)
    assert.match(html, /A &amp; B/)
    assert.match(html, /鱼&lt;猫&gt;/)
    assert.equal(sent[0].parts[0].type, 'image')
    assert.equal(sent[0].target.id, '100')
    assert.deepEqual(await rows(), previous)
    delete ctx.puppeteer
    player.communityvisibilitystate = 1
    assert.equal((await tool.execute(args)).ok, true)
    assert.match(sent[1].parts[0].attrs.content, /资料未公开/)
    assert.doesNotMatch(sent[1].parts[0].attrs.content, /A & B/)
  })

  test('好友按游戏、在线、离线和未知分组，超过 24 位时分页', async () => {
    const { friend, friendPages } = await import('../lib/card.js')
    const p = { visible: true }
    const friends = [friend('a'), friend('b', p), friend('c', { ...p, online: true, state: 3 }),
      ...Array.from({ length: 22 }, (_, i) => friend(String(i), { ...p, game: 'Test' }))]
    const pages = friendPages(friends)
    assert.deepEqual(pages.map((page) => page.length), [24, 1])
    assert.deepEqual(pages.flat().slice(-4).map((f) => f.detail), ['正在玩 Test', '离开', '离线', '暂时无法查询'])
  })

  test('共用数据库和适配器的两份实例各自轮询、投递和恢复订阅', async t => {
    const a = await fixture(t)
    const b = await fixture(t, a.ctx.database, 'second')
    for (const [instance, id, key] of [[a, '100', 'first'], [b, '200', 'second']]) {
      instance.ctx.config = { SteamApiKey: key, broadcastWithImage: false }
      assert.equal((await instance.run('subscribe', '123456', id)).ok, true)
      instance.calls.length = 0
      instance.player.gameextrainfo = '游戏'
      instance.player.gameid = '1'
    }
    assert.equal((await a.rows()).length, 2)
    await Promise.all([a.on.tick(), b.on.tick()])
    assert.deepEqual(a.calls.map(c => c.init.headers['x-webapi-key']), ['first'])
    assert.deepEqual(b.calls.map(c => c.init.headers['x-webapi-key']), ['second'])
    assert.deepEqual(a.sent.map(s => s.target.id), ['100'])
    assert.deepEqual(b.sent.map(s => s.target.id), ['200'])
    const copy = await fixture(t, a.ctx.database, 'copy')
    assert.doesNotMatch((await copy.run('list')).message, /7656/)
    const restarted = await fixture(t, a.ctx.database)
    assert.match((await restarted.run('list')).message, /小鱼.*7656/)
  })
}
