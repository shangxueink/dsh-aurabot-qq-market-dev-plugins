import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { downloadTo } from '../lib/providers/bilibili.js'
import { cacheKey, PlayCache } from '../lib/cache/store.js'

export function registerToolsTests({ sendCached, GROUP, ownerChat, OWNER, makeEnv, targetOf, jsonResponse, groupChat, APIFOX_PROXY, OTHER }, fixture) {
  test('群聊语音和私聊文件都使用本地音频数据，沿用适配器的超时设置', async () => {
    const group = await sendCached()
    assert.equal(group.audio.options, undefined)
    assert.equal(group.audio.content.attrs.url, 'data:audio/mpeg;base64,YXVkaW8=')
    assert.equal(group.audio.id, String(GROUP))
    assert.match(group.notice, /点好了/)
    const direct = await sendCached({ delivery: 'file', chat: ownerChat() })
    assert.equal(direct.audio.options, undefined)
    assert.equal(direct.audio.content.attrs.url, 'data:audio/mpeg;base64,YXVkaW8=')
    assert.equal(direct.audio.id, String(OWNER))
    const other = await sendCached({ protocol: 'sandbox' })
    assert.equal(other.audio.options, undefined)
  })

  test('OneBot 发送回执超时只提示未确认，不误报失败、不重复发歌，明确拒绝仍报错', async () => {
    const error = Object.assign(Error('send_group_msg 失败：超时'), {
      code: 'AURABOT_DELIVERY',
      outcome: 'unknown',
    })
    const { notice, warnings } = await sendCached({ error })
    assert.match(notice, /春庭雪.*等待回执超时.*无法确认是否送达/)
    assert.doesNotMatch(notice, /点歌失败|点好了/)
    assert.match(warnings.join(' '), /送达未确认.*5 字节.*耗时/)
    const rejected = await sendCached({
      error: Object.assign(Error('上传被拒绝'), { code: 'AURABOT_DELIVERY', outcome: 'rejected' }),
    })
    assert.match(rejected.notice, /点歌失败：上传被拒绝/)
  })

  test('首次点歌在发语音前完成本地缓存，超时后改发 MP3 不再请求音源或转码', async (t) => {
    const { readFileSync, writeFileSync, readdirSync, rmSync } = await import('node:fs')
    const env = makeEnv({}, ['voice', 'file'])
    const cache = env.exported._cache
    const key = cacheKey({ platform: 'netease', key: '12345', targetSec: 600, startSec: 0 })
    const src = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(64, 1)])
    const mp3 = Buffer.from('rendered-audio')
    const original = globalThis.fetch
    let requests = 0,
      renders = 0
    t.after(() => {
      globalThis.fetch = original
      rmSync(env.dir, { recursive: true, force: true })
    })
    globalThis.fetch = async (url, init) => {
      requests++
      if (targetOf(url, init).includes('server=netease'))
        return jsonResponse({ url: 'https://cdn.example.com/song.mp3' })
      return new Response(src)
    }
    env.ctx.ffmpeg = {
      path: () => 'ffmpeg',
      run: async (args) => {
        renders++
        assert.deepEqual(readFileSync(args[args.indexOf('-i') + 1]), src)
        writeFileSync(args.at(-1), mp3)
      },
    }
    const bot = env.ctx.bots.get()
    const media = [],
      notices = []
    env.ctx.bots.get = () => ({
      ...bot,
      async sendMessage(_, content) {
        if (content.type === 'text') notices.push(content.attrs.content)
        else {
          media.push({
            url: content.attrs.url,
            cache: readFileSync(cache.pathFor(key)),
            files: readdirSync(cache.dir),
          })
          if (media.length === 1)
            throw Object.assign(Error('超时'), { code: 'AURABOT_DELIVERY', outcome: 'unknown' })
        }
        return 'receipt'
      },
    })
    const tool = env.toolNamed(groupChat(), 'social', 'shangxue_playmusic_sendsong')
    const run = async (delivery, n) => {
      const result = await tool.execute({ platform: 'netease', id: '12345', delivery })
      assert.ok(result.queued)
      for (let i = 0; i < 200 && notices.length < n; i++)
        await new Promise((resolve) => setTimeout(resolve, 10))
      assert.equal(notices.length, n)
    }
    await run('voice', 1)
    assert.match(notices[0], /无法确认是否送达/)
    const before = requests
    assert.ok(before > 0)
    await run('file', 2)
    assert.match(notices[1], /点好了/)
    assert.equal(requests, before)
    assert.equal(renders, 1)
    assert.equal(media.length, 2)
    for (const sent of media) {
      assert.equal(sent.url, 'data:audio/mpeg;base64,' + mp3.toString('base64'))
      assert.deepEqual(sent.cache, mp3)
      assert.deepEqual(sent.files, [key + '.mp3'])
    }
  })

  test('sendsong 工具：platform 非法直接报错', async () => {
    const env = makeEnv()
    const tool = env.toolNamed(groupChat(), 'social', 'shangxue_playmusic_sendsong')
    const r = await tool.execute({ platform: 'qqmusic', id: 'x' })
    assert.equal(r.ok, false)
  })

  test('下载请求使用 file 能力发送可保存的 MP3，复用语音缓存', async () => {
    const env = makeEnv({}, ['file'])
    const key = cacheKey({ platform: 'netease', key: '12345', targetSec: 600, startSec: 0 })
    const { writeFileSync } = await import('node:fs')
    writeFileSync(env.exported._cache.pathFor(key), Buffer.from('audio'))
    const tool = env.toolNamed(groupChat(), 'social', 'shangxue_playmusic_sendsong')
    const args = { platform: 'netease', id: '12345', title: '晴天/现场' }
    assert.equal((await tool.execute({ ...args, delivery: 'link' })).ok, false)
    const result = await tool.execute({ ...args, delivery: 'file' })
    assert.equal(result.delivery, 'file')
    const { setTimeout: sleep } = await import('node:timers/promises')
    for (let i = 0; i < 100 && env.sentVoices.length < 2; i++) await sleep(10)
    assert.deepEqual(env.sentVoices[0]?.voice, {
      type: 'file',
      attrs: { url: 'data:audio/mpeg;base64,YXVkaW8=', name: '晴天_现场.mp3' },
    })
    assert.equal(env.sentVoices[0].target.id, String(GROUP))
  })

  test('sendsong 工具：整条 B 站链接也能抠出 BV 号', async () => {
    const env = makeEnv()
    const key = cacheKey({ platform: 'bilibili', key: 'BV1zzzzzzzzz', targetSec: 600, startSec: 0 })
    const { writeFileSync, mkdirSync } = await import('node:fs')
    writeFileSync(env.exported._cache.pathFor(key), Buffer.from('fakemp3'))
    const tool = env.toolNamed(groupChat(), 'social', 'shangxue_playmusic_sendsong')
    const r = await tool.execute({
      platform: 'bilibili',
      id: 'https://www.bilibili.com/video/BV1zzzzzzzzz?p=1',
    })
    assert.equal(r.ok, true)
    assert.equal(r.queued, true)
    await new Promise((resolve, reject) => {
      const deadline = Date.now() + 3000
      function delivered() {
        if (env.sentVoices.length) return resolve()
        if (Date.now() > deadline) return reject(Error('后台未投递语音'))
        setTimeout(delivered, 10)
      }
      delivered()
    })
  })

  test('固定分区：默认提示词含两个工具名并替换 {{source}} 等变量', () => {
    const env = makeEnv({ source: 'both' })
    const text = env.rules[0]({ target: { platform: 'qq', botId: 'bot', type: 'group', id: '1' } })
    assert.match(text, /shangxue_playmusic_search/)
    assert.match(text, /shangxue_playmusic_sendsong/)
    assert.match(text, /哔哩哔哩 \+ 网易云/, '{{source}} 已替换为当前来源')
    assert.ok(!/\{\{/.test(text), '不应残留未替换的 {{变量}}')
  })

  test('固定分区：用户自定义提示词里的 {{变量}} 也会被替换', () => {
    const env = makeEnv({
      source: 'netease',
      prompt: '来源={{source}} 搜={{searchTool}} 放={{sendTool}} 每平台={{perLimit}}条',
    })
    const text = env.rules[0]({ target: { platform: 'qq', botId: 'bot', type: 'group', id: '1' } })
    assert.equal(
      text,
      '来源=仅网易云 搜=shangxue_playmusic_search 放=shangxue_playmusic_sendsong 每平台=5条',
    )
  })

  test('/status 路由：返回 ffmpeg 探测、来源与分钟换算', async () => {
    const env = makeEnv({ source: 'netease', targetMinutes: 8 })
    const r = await env.routes.get('/status')()
    assert.equal(r.ok, true)
    assert.equal(r.source, 'netease')
    assert.equal(r.targetSec, 480, '8 分钟应换算成 480 秒')
    assert.equal(r.targetMinutes, 8)
    assert.equal(r.proxyMode, 'apifox', '代理留空时默认走 apifox')
    assert.deepEqual(r.proxyChannels, ['direct', 'proxy'])
    assert.ok('ffmpegOk' in r)
  })

  test('targetMinutes：分钟滑块 4~30 夹取，默认 10（=600 秒）', async () => {
    const env = makeEnv()
    const r = await env.routes.get('/status')()
    assert.equal(r.targetSec, 600, '默认 10 分钟 = 600 秒')
    const low = makeEnv({ targetMinutes: 1 })
    assert.equal((await low.routes.get('/status')()).targetSec, 240, '低于 4 分钟夹到 4 = 240 秒')
    const high = makeEnv({ targetMinutes: 99 })
    assert.equal(
      (await high.routes.get('/status')()).targetSec,
      1800,
      '高于 30 分钟夹到 30 = 1800 秒',
    )
  })

  test('proxy：留空时走直连 + 内置 apifox 并行', async () => {
    const realFetch = globalThis.fetch
    const hits = []
    globalThis.fetch = async (url, init) => {
      hits.push({ url: String(url), target: targetOf(url, init) })
      return jsonResponse({
        code: 0,
        data: [
          {
            bvid: 'BV1zzzzzzzzz',
            video: { title: '多幸运 原唱' },
            stat: { duration: '04:12', video: 100 },
            owner: { name: 'UP' },
          },
        ],
      })
    }
    try {
      const env = makeEnv({ source: 'bilibili', proxy: '' })
      const tool = env.toolNamed(groupChat(), 'social', 'shangxue_playmusic_search')
      const r = await tool.execute({ song: '多幸运' })
      assert.equal(r.ok, true)
      assert.ok(
        hits.some((h) => h.url === APIFOX_PROXY && h.target.startsWith('https://api.xingzhige.com/')),
        '应有 apifox 代理请求',
      )
      assert.ok(
        hits.some((h) => h.url.startsWith('https://api.xingzhige.com/')),
        '应有直连请求',
      )
    } finally {
      globalThis.fetch = realFetch
    }
  })

  test('指令：默认 /music 命中缓存时发提示+语音条并接管消息', async () => {
    const env = makeEnv({ source: 'bilibili', commandEnabled: true })

    const key = cacheKey({ platform: 'bilibili', key: 'BV1zzzzzzzzz', targetSec: 600, startSec: 0 })
    const { writeFileSync, mkdirSync } = await import('node:fs')
    writeFileSync(env.exported._cache.pathFor(key), Buffer.from('fakemp3'))

    const realFetch = globalThis.fetch
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          code: 0,
          data: [
            {
              bvid: 'BV1zzzzzzzzz',
              video: { title: '多幸运 原唱' },
              stat: { duration: '04:12', video: 100 },
              owner: { name: 'UP' },
            },
          ],
        }),
      )
    try {
      const claimed = await env.feedMessage({
        kind: 'group',
        chatId: `group:${GROUP}`,
        userId: OTHER,
        groupId: GROUP,
        text: '/music 多幸运',
      })
      assert.equal(claimed, true, '应接管消息')
      assert.equal(env.sentVoices.length, 1, '发了一条语音条')
      assert.ok(
        env.sentTexts.some((t) => /正在找《多幸运》/.test(t.text)),
        '应有「去找…稍等」提示',
      )
    } finally {
      globalThis.fetch = realFetch
    }
  })

  test('指令：/指令名 后面空歌名时只回用法，不搜不下', async () => {
    const env = makeEnv({ commandEnabled: true })
    const claimed = await env.feedMessage({
      kind: 'group',
      chatId: `group:${GROUP}`,
      userId: OTHER,
      text: '/music',
    })
    assert.equal(claimed, true)
    assert.ok(env.sentTexts.some((t) => /点歌用法/.test(t.text)))
    assert.equal(env.sentVoices.length, 0)
  })

  test('指令：不是 /music 的消息不接管', async () => {
    const env = makeEnv({ commandEnabled: true })
    const claimed = await env.feedMessage({
      kind: 'group',
      chatId: `group:${GROUP}`,
      userId: OTHER,
      text: '点歌 多幸运',
    })
    assert.equal(claimed, false, '不带斜杠的不由指令接管（交给 AI 工具）')
  })

  test('指令：关掉「注册单独的点歌指令」后不接管', async () => {
    const env = makeEnv({})
    const claimed = await env.feedMessage({
      kind: 'group',
      chatId: `group:${GROUP}`,
      userId: OTHER,
      text: '/music 多幸运',
    })
    assert.equal(claimed, false)
  })

  test('指令：自定义指令名生效（/dian 歌名）', async () => {
    const env = makeEnv({ commandName: 'dian', commandEnabled: true })
    const claimed = await env.feedMessage({
      kind: 'group',
      chatId: `group:${GROUP}`,
      userId: OTHER,
      text: '/dian',
    })
    assert.equal(claimed, true, '自定义名 /dian 应命中')
    assert.ok(env.sentTexts.some((t) => /点歌用法/.test(t.text)))
  })

  test('指令：ownerOnly 打开时非主人用 /music 不接管', async () => {
    const env = makeEnv({ ownerOnly: true, commandEnabled: true })
    const claimed = await env.feedMessage({
      kind: 'group',
      chatId: `group:${GROUP}`,
      userId: OTHER,
      text: '/music 多幸运',
    })
    assert.equal(claimed, false)
  })

  test('/status 路由：返回指令开关与指令名', async () => {
    const env = makeEnv({ commandEnabled: true, commandName: 'music' })
    const r = await env.routes.get('/status')()
    assert.equal(r.commandEnabled, true)
    assert.equal(r.commandName, 'music')
  })

  test('默认提示词：只点原唱、含工具名与判断维度', () => {
    const env = makeEnv({ commandEnabled: true })
    const text = env.rules[0]({ target: { platform: 'qq', botId: 'bot', type: 'group', id: '1' } })
    assert.match(text, /只点原唱/, '应说明只点原唱')
    assert.match(text, /不做翻唱\/变声/, '应说明不做翻唱/变声')
    assert.match(text, /shangxue_playmusic_search/)
    assert.match(text, /shangxue_playmusic_sendsong/)
    assert.match(text, /时长、发布者、标题/, '应含原唱判断维度')
  })

  test('双通道下载丢弃 HTML，只落盘有效媒体', async (t) => {
    const { downloadTo } = await import('../lib/providers/bilibili.js')
    const { readFileSync, readdirSync, rmSync } = await import('node:fs')
    const dir = mkdtempSync(join(tmpdir(), 'playmusic-race-'))
    const original = globalThis.fetch
    t.after(() => {
      globalThis.fetch = original
      rmSync(dir, { recursive: true, force: true })
    })
    const bytes = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(64, 1)])
    const calls = []
    globalThis.fetch = async (url, init) => {
      calls.push(url)
      if (String(url) === APIFOX_PROXY) {
        await new Promise((resolve) => setTimeout(resolve, 10))
        return new Response(bytes)
      }
      return new Response('<html>not an audio file</html>')
    }
    const file = join(dir, 'song.mp3')
    await downloadTo({ fetch, apifox: fixture.apifox }, 'https://example.org/audio', file)
    assert.deepEqual(readFileSync(file), bytes)
    assert.deepEqual(readdirSync(dir), ['song.mp3'])
    assert.equal(calls.length, 2)
  })

  test('点歌缓存按数量、大小和最近使用时间淘汰，未完成文件不会命中', async () => {
    const { existsSync, utimesSync, rmSync, writeFileSync } = await import('node:fs')
    const root = mkdtempSync(join(tmpdir(), 'playmusic-limit-'))
    try {
      const cache = new PlayCache(root, 6, 2)
      const keys = ['1', '2', '3'].map((n) => n.repeat(32))
      for (const [i, key] of keys.entries()) {
        const work = join(root, 'rendering')
        writeFileSync(work, 'mp3')
        assert.equal(cache.get(key), null)
        cache.publish(key, work)
        const time = new Date(Date.now() - (3 - i) * 1000)
        utimesSync(cache.pathFor(key), time, time)
      }
      assert.equal(cache.get(keys[0]), null)
      assert.ok(cache.get(keys[1]))
      utimesSync(cache.pathFor(keys[1]), new Date(0), new Date(0))
      assert.equal(cache.get(keys[1]), null)
      assert.equal(existsSync(cache.pathFor(keys[1])), false)
      writeFileSync(join(root, 'large'), '1234567')
      assert.equal(cache.publish(keys[0], join(root, 'large')), null)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
}
