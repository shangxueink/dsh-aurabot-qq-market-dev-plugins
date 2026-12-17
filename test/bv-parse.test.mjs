import assert from 'node:assert/strict'
import test from 'node:test'
import { schemaDefaults, schemaToSettings } from 'aurabot'
import { apply, config } from '../data/scripts/bv-parse.js'

const id = 'BV1n4Ctz6ETi'
const link = 'https://www.bilibili.com/video/' + id
const cdn = 'https://test.bilivideo.com/clip.mp4'
const bytes = Buffer.from('\x00\x00\x00\x18ftypisom0000isommp42')

function fixture(options = {}, media = () => new Response(bytes), play) {
  const sent = [],
    requests = [],
    warnings = []
  const settings = { ...schemaDefaults(config), ...options }
  const session = {
    platform: 'qq',
    selfId: '1',
    channelId: '2',
    userId: '3',
    type: 'group',
    content: link,
    bot: { supports: () => true },
    async send(value) {
      sent.push(value)
    },
  }
  const env = { session, settings, sent, requests, warnings }
  const ctx = {
    root: { config: { files: { maxMB: 1 } } },
    scope: { isActive: true, run: (work, signal) => work(signal) },
    logger: { warn: (message) => warnings.push(message) },
    middleware(fn) {
      env.receive = () => fn(session, () => 'next')
    },
    command() {
      return {
        description() {
          return this
        },
        action(fn) {
          env.command = (value) => fn({ session }, value)
        },
      }
    },
    http: {
      async fetch(input, init) {
        const url = new URL(input)
        requests.push(url)
        if (url.hostname === 'b23.tv')
          return new Response(null, { status: 302, headers: { location: link + '?p=2' } })
        if (!sent.length) throw Error('视频请求早于链接回复')
        if (url.pathname === '/x/web-interface/view')
          return Response.json({ code: 0, data: { pages: [{ cid: 101 }, { cid: 202 }] } })
        if (url.pathname === '/x/player/playurl')
          return Response.json({ code: 0, data: play?.(url) ?? { durl: [{ url: cdn }] } })
        assert.equal(init.redirect, 'error')
        assert.equal(url.href, cdn)
        return media()
      },
    },
  }
  apply(ctx, settings)
  return env
}

test('分享附带问题、引用或 @ 时留给模型处理，解析插件不抢答也不下载', async () => {
  const f = fixture({ sendVideo: true })
  for (const content of ['帮我看看 ' + link, 'https://b23.tv/abc 讲了什么？', id + ' 里的人是谁？']) {
    f.session.content = content
    assert.equal(await f.receive(), 'next')
  }
  f.session.content = link
  f.session.elements = [{ type: 'at', attrs: { id: '1' } }]
  assert.equal(await f.receive(), 'next')
  f.session.elements = []
  f.session.replyTo = '42'
  assert.equal(await f.receive(), 'next')
  assert.equal(f.sent.length, 0)
  assert.equal(f.requests.length, 0)
})

test('默认只回复原链接，不查询视频接口；当前会话不支持视频时也不下载', async () => {
  const f = fixture()
  assert.equal(f.settings.sendVideo, false)
  assert.equal(schemaToSettings(config).find((x) => x.key === 'sendVideo').label, '是否发送视频')
  await f.receive()
  assert.deepEqual(f.sent, [
    'bilibili.com/blackboard/webplayer/mbplayer.html?bvid=' + id + '&p=1&autoplay=true',
  ])
  f.session.bot.supports = () => false
  f.settings.sendVideo = true
  f.session.channelId = '4'
  await f.receive()
  assert.equal(f.sent.length, 2)
  assert.equal(f.requests.length, 0)
})

test('自动解析保留标题，先发链接再发视频，分 P 独立去重', async () => {
  const f = fixture({ sendVideo: true, includeTitle: true })
  f.session.content = '【测试】' + link + '?p=2&x=1'
  await f.receive()
  assert.match(f.sent[0], /^【测试】 .*&p=2&/)
  assert.equal(f.requests[1].searchParams.get('cid'), '202')
  assert.equal(f.sent[1][0].type, 'video')
  assert.equal(f.sent[1][0].attrs.url, 'data:video/mp4;base64,' + bytes.toString('base64'))
  assert.equal(await f.receive(), 'next')
  f.session.content = id
  await f.receive()
  assert.equal(f.sent.length, 4)
  assert.equal(f.requests[4].searchParams.get('cid'), '101')
})

test('指令解析短链按分 P 发送，后续中间件不会重复发送', async () => {
  const f = fixture({ mode: '指令加中间件', sendVideo: true, template: '{{BV}} P{{P}}' })
  f.session.content = '/bv https://b23.tv/abc'
  await f.command('https://b23.tv/abc')
  await f.receive()
  assert.equal(f.sent[0], id + ' P2')
  assert.equal(f.sent[1][0].type, 'video')
  assert.equal(f.sent.length, 2)
  assert.equal(f.requests[2].searchParams.get('cid'), '202')
  assert.equal(f.requests.length, 4)
})

test('插件默认 50 MB，下载超过全局 1 MB 的视频仍可发送，允许单独提高上限', async () => {
  const f = fixture({ sendVideo: true }, () => new Response(Buffer.concat([bytes, Buffer.alloc(1048576)])))
  assert.equal(f.settings.maxVideoMB, 50)
  await f.receive()
  assert.equal(f.sent[1][0].type, 'video')
  const larger = fixture({ sendVideo: true, maxVideoMB: 80 }, undefined,
    () => ({ durl: [{ url: cdn, size: 60 * 1048576 }] }))
  await larger.receive()
  assert.ok(larger.requests.some((url) => url.href === cdn))
  assert.equal(larger.sent.length, 1)
})

test('超限先尝试小一档的完整 MP4，若仍过大则不下载', async () => {
  const f = fixture({ sendVideo: true, maxVideoMB: 1 }, undefined, (url) => ({
    durl: [{ url: cdn, size: url.searchParams.get('qn') === '32' ? 2000000 : bytes.length }],
  }))
  await f.receive()
  assert.equal(f.sent.length, 2)
  assert.deepEqual(
    f.requests.slice(1, 3).map((url) => url.searchParams.get('qn')),
    ['32', '16'],
  )
  const big = fixture({ sendVideo: true, maxVideoMB: 1 }, undefined, () => ({
    durl: [{ url: cdn, size: 2000000 }],
  }))
  await big.receive()
  assert.equal(big.sent.length, 1)
  assert.ok(big.requests.every((url) => url.hostname === 'api.bilibili.com'))
})

test('不请求站外直链，不发送多段中的第一段或试看内容', async () => {
  for (const play of [
    { durl: [{ url: 'https://example.org/a' }] },
    { durl: [{ url: cdn }, { url: cdn }] },
    { is_preview: 1, durl: [{ url: cdn }] },
  ]) {
    const f = fixture({ sendVideo: true, maxVideoMB: 1 }, undefined, () => play)
    await f.receive()
    assert.equal(f.sent.length, 1)
    assert.ok(f.requests.every((url) => url.hostname === 'api.bilibili.com'))
  }
})

test('错误响应、截断文件、流式超限和下载失败均保留链接，不重发或暴露签名', async () => {
  for (const media of [
    () => new Response('error', { status: 403 }),
    () => new Response('<html>error</html>'),
    () => new Response(bytes, { headers: { 'content-length': '200' } }),
    () => new Response(Buffer.concat([bytes, Buffer.alloc(1024 * 1024)])),
    () => {
      throw Error('secret-url')
    },
  ]) {
    const f = fixture({ sendVideo: true, maxVideoMB: 1 }, media)
    await f.receive()
    assert.equal(await f.receive(), 'next')
    assert.equal(f.sent.length, 1)
    assert.equal(f.warnings.length, 1)
    assert.doesNotMatch(f.warnings[0], /secret-url/)
  }
})
