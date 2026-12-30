import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, readdirSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { schemaDefaults } from 'aurabot'
import { config } from '../lib/index.js'
import { describeFrames, frameCount, readingStatus, samplePositions } from '../lib/sampling.js'
import { feed, linkedCard, normalizeCards } from '../lib/sources.js'
import { Journal } from '../lib/journal.js'
import { frames } from '../lib/frames.js'
import { browse } from '../lib/browse.js'
import { describeCached, engineOf, optionsFor } from '../lib/reader.js'

const times = [5, 15, 25, 35, 45, 55, 65, 75, 85, 95]
const stamps = times.map(second => ({ second }))
const jpeg = Buffer.from([255, 216, 255, 217])
function folder(t) {
  const dir = mkdtempSync(join(tmpdir(), 'surf-timeline-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('新配置和旧配置缺省时读取画面，保留显式关闭与已存帧数，分享历史仍默认关闭', () => {
  assert.equal(schemaDefaults(config).vision, true)
  assert.equal(schemaDefaults(config).shareHistory, false)
  assert.equal(config({}).vision, true)
  assert.equal(config({ visionFrames: 2 }).vision, true)
  const saved = config({ vision: false, visionFrames: 3 })
  assert.equal(saved.vision, false)
  assert.equal(saved.visionFrames, 3)
  assert.equal(config({ vision: true }).vision, true)
})

test('关闭后 B 站不请求视频、不截帧，也不发起视觉识别', async t => {
  const dir = folder(t)
  const ctx = {
    scope: { isActive: true }, config: { vision: false, visionFrames: 10 }, dataDir: p => join(dir, p),
    ffmpeg: { path: assert.fail, run: assert.fail }, media: { download: assert.fail }, ask: assert.fail,
  }
  const source = frames(ctx, { get: assert.fail }, 'fixture')
  const images = await source.capture({ duration: 100, bvid: 'BV1234567890' }, true)
  assert.deepEqual(images, [])
  assert.equal(await source.describe(images), '')
  assert.deepEqual(source.list(), [])
})

test('五个平台共用中点取样，保留已有帧数，兼容旧表单的 0', () => {
  assert.equal(schemaDefaults(config).visionFrames, 10)
  assert.deepEqual(samplePositions(), times.map(n => n / 100))
  assert.deepEqual(samplePositions(1), [0.5])
  assert.deepEqual(samplePositions(2), [0.25, 0.75])
  for (let n = 1; n <= 10; n++) assert.equal(config({ visionFrames: n }).visionFrames, n)
  assert.equal(config({ visionFrames: 0 }).visionFrames, 2)
  assert.equal(frameCount(2500), 10)
  assert.equal(frameCount(2.5), 2)
  assert.equal(frameCount(NaN), 10)
  assert.throws(() => config({ visionFrames: 11 }))
})

test('详情链接按所选站点校验，红果保留集号，小红书只在导航时使用校验参数', async () => {
  const series = 'https://hongguoduanju.com/player/123/456'
  assert.equal(linkedCard('红果短剧', series + '?series_id=123').url, series)
  const note = 'https://www.xiaohongshu.com/search_result/abcdabcdabcdabcd'
  const input = note + '?xsec_token=hidden&xsec_source=search&ref=other#fragment'
  const logs = []
  const page = {
    goto: async url => logs.push(url), waitForSelector: async () => {},
    evaluate: async () => ({ title: '笔记', desc: '正文', comments: ['评论'] }),
  }
  const ctx = {
    scope: { isActive: true }, config: { vision: false },
    on: () => () => {}, platformAccounts: { withPage: (site, run) => run(page) },
  }
  const [row] = await feed(ctx, '小红书', '', new Set(), undefined, input)
  assert.deepEqual(logs, [note + '?xsec_token=hidden&xsec_source=search'])
  assert.equal(row.url, note)
  assert.equal(row.title, '笔记')
  assert.equal(row.sampling, 'disabled')
  assert.doesNotMatch(JSON.stringify(row), /xsec|hidden|fragment/)
  for (const href of [series, 'file:///explore/123', 'https://www.xiaohongshu.com.evil.invalid/explore/123',
    note.replace('https://', 'https://someone@'), 'https://www.xiaohongshu.com/profile/123'])
    await assert.rejects(feed(ctx, '小红书', '', new Set(), undefined, href), /详情链接/)
  assert.equal(logs.length, 1)
  page.goto = async url => { throw Error('network error: ' + url) }
  await assert.rejects(feed(ctx, '小红书', '', new Set(), undefined, input),
    error => /详情页/.test(error.message) && !/hidden|xsec/.test(error.message))
  assert.equal(normalizeCards('抖音', [{ title: '视频', href: 'https://www.douyin.com/?modal_id=135' }])[0].url,
    'https://www.douyin.com/video/135')
})

test('没有画面、只有当前帧、预览或识别失败都不宣称看过整段', async () => {
  const seen = []
  const ask = async options => { seen.push(options); return ' 时间线有变化 ' }
  const ctx = { scope: { isActive: true }, ask }
  assert.equal(await describeFrames(ctx, [], stamps), '')
  assert.equal(seen.length, 0)
  assert.equal(await describeFrames(ctx, ['one'], stamps, 100), '时间线有变化')
  assert.equal(seen[0].images.length, 1)
  assert.match(seen[0].text, /一张分镜图.*\n.*#1 5 秒.*#10 95 秒/)
  assert.match(seen[0].system, /没有音频/)
  assert.match(readingStatus({ sampling: 'text' }), /仅有页面文字/)
  assert.match(readingStatus({ sampling: 'unavailable' }), /未取得视频帧/)
  assert.match(readingStatus({ sampling: 'no-ffmpeg' }), /FFmpeg/)
  assert.match(readingStatus({ sampling: 'current', frames: stamps.slice(0, 1) }), /仅当前画面.*未取得画面解读/)
  assert.match(readingStatus({ frames: [{ second: 5, preview: true }], requestedFrames: 10, visual: '片段' }), /预览 1\/10 帧/)
  for (const answer of ['/', '[SILENT]', ' [沉默] ']) {
    assert.equal(await describeFrames({ ...ctx, ask: async () => answer }, ['one'], stamps), '')
  }
  ctx.scope.isActive = false
  assert.equal(await describeFrames(ctx, ['one'], stamps), '')
  assert.equal(seen.length, 1)
})

test('B 站原片覆盖整段，保留数为零或小于取样数时仍识别全部，记录没有原始图片', async t => {
  for (const keep of [0, 2, 10]) {
    const dir = folder(t), requested = [], prompts = []
    const ctx = {
      config: { vision: true, shotLibrary: keep, visionFrames: 10 },
      scope: { isActive: true }, logger: { debug() {} }, dataDir: p => join(dir, p),
      media: { download: async () => Buffer.from('video') },
      ffmpeg: {
        path: () => 'ffmpeg',
        run: async args => {
          if (args.includes('-ss')) {
            const point = Number(args[args.indexOf('-ss') + 1])
            requested.push(point)
            return { stdout: Buffer.concat([jpeg, Buffer.from([point])]) }
          }
          assert.match(args.join(' '), /tile=.*nb_frames=10/)
          return { stdout: jpeg }
        },
      },
      ask: async options => { prompts.push(options); return '分镜已读取' },
    }
    const shots = frames(ctx, { get: async () => ({ durl: [{ url: 'https://cdn.bilivideo.com/test.mp4' }] }) }, 'fixture')
    const video = { bvid: 'BV1234567890', duration: 100, title: '样片', at: 1, part: 2, cid: 23 }
    const images = await shots.capture(video, true)
    assert.equal(await shots.describe(images), '分镜已读取')
    assert.deepEqual(requested, times)
    assert.equal(prompts[0].images.length, 1)
    assert.match(prompts[0].text, /#10 95 秒/)
    assert.equal(shots.list().length, keep)
    assert.equal(readdirSync(join(dir, 'frames-fixture')).length, keep * 2)
    const before = shots.list()
    const privateImages = await shots.capture({ ...video, title: '私聊链接' }, false)
    assert.equal(await shots.describe(privateImages), '分镜已读取')
    assert.deepEqual(shots.list(), before, '私聊指定链接的帧不得覆盖公开图库，即使画面相同')
    const journal = new Journal(join(dir, 'journal.json'))
    const target = { type: 'private', id: 'a', botId: 'b', platform: 'test' }
    journal.recordDelivery(target, 'bot', 'receipt', images[0], Boolean)
    assert.equal(journal.recent(target, 'bot')[0].frames.length, 10)
    assert.match(journal.quoteSource(target, 'bot', 'receipt').text, /95 秒/)
    assert.doesNotMatch(readFileSync(join(dir, 'journal.json'), 'utf8'), /base64|\.jpg|image\/jpeg/)
  }
})

test('B 站单个分段损坏不影响后段取帧，预览读取中断也保留已取得的画面', async t => {
  const dir = folder(t)
  const ctx = {
    scope: { isActive: true }, config: { vision: true, visionFrames: 3, shotLibrary: 0 },
    logger: { debug() {} }, dataDir: p => join(dir, p),
    media: { download: async url => {
      if (url.endsWith('/lost.jpg')) throw Error('preview unavailable')
      return jpeg
    } },
    ffmpeg: {
      path: () => 'ffmpeg',
      run: async args => {
        if (args.includes('-ss') && args.includes('15')) throw Error('corrupted')
        return { stdout: jpeg }
      },
    },
  }
  const video = { bvid: 'BV1234567890', duration: 30, title: '样片', at: 1, part: 1, cid: 23 }
  const service = frames(ctx, { get: async () => ({ durl: [{ url: 'https://cdn.bilivideo.com/video.mp4' }] }) }, 'bot')
  assert.deepEqual((await service.capture(video, false)).map(s => s.second), [5, 25])
  const previews = frames(ctx, { get: async path => path.endsWith('/playurl') ? { is_preview: 1 } : {
    img_x_len: 1, img_y_len: 1, img_x_size: 8, img_y_size: 8, index: [0, 0, 10, 20],
    image: ['https://i.hdslb.com/preview.jpg', 'https://i.hdslb.com/lost.jpg'],
  } }, 'bot')
  assert.deepEqual((await previews.capture(video, false)).map(s => [s.second, s.preview]), [[0, true]])
})

test('B 站明确指定分 P 时不走热门列表与播放量筛选，保留分镜和字幕', async t => {
  const journal = new Journal(join(folder(t), 'journal.json'))
  const ctx = {
    bots: [{}], config: { vision: true, minViews: 5000 }, ffmpeg: { path: () => 'ffmpeg' },
    text: { isSilence: () => true, clean: s => s },
  }
  let calls = 0
  const videos = {
    list: assert.fail,
    watch: async input => {
      calls++
      assert.equal(input, 'BV1234567890?p=3')
      return { bvid: 'BV1234567890', cid: 23, views: 1, duration: 100, title: '样片', part: 3,
        at: 1, author: '作者', desc: '简介', subtitle: '字幕', comments: [], cover: '' }
    },
  }
  const duty = browse(ctx, videos, journal, { capture: async (_, share) => {
    assert.equal(share, false)
    return stamps
  }, describe: async () => '解读' },
    { offer: assert.fail }, () => true)
  await assert.rejects(duty.run(true, true, 'B站', 'https://invalid.org/BV1234567890'), /B 站官方/)
  const result = await duty.run(true, true, 'B站', 'BV1234567890?p=3')
  assert.equal(calls, 1)
  assert.equal(result.items[0].part, 3)
  assert.equal(result.items[0].frames.length, 10)
  assert.equal(result.items[0].visual, '解读')
  assert.equal(result.items[0].subtitle, '字幕')
  assert.equal(journal.data.history[0].duration, 100)
  assert.equal(journal.data.history[0].public, false)
})

test('共享引擎为可选服务，自动和手动阅读分别控制预算，越界参数在浏览前拒绝', () => {
  const ctx = { config: { visionFrames: 4 } }
  assert.equal(engineOf(ctx), undefined)
  const service = { version: 1 }
  assert.equal(engineOf({ get: key => key === 'video-understanding' ? service : undefined }), service)
  assert.equal(engineOf({ get: () => ({ version: 2 }) }), undefined)
  assert.equal(optionsFor(ctx, false, {}).mode, 'quick')
  assert.equal(optionsFor(ctx, true, {}).mode, 'standard')
  assert.deepEqual(optionsFor(ctx, true, { mode: 'deep', from: 10, to: 30, frames: 6, ocr: true }),
    { mode: 'deep', from: 10, to: 30, frames: 6, perSheet: 4, ocr: true })
  for (const bad of [{ from: -1 }, { frames: 0 }, { to: 0 }, { from: 4, to: 4 },
    { from: Infinity }, { to: NaN }, { frames: '3' }, { frames: 41 }, { mode: 'other' }])
    assert.throws(() => optionsFor(ctx, true, bad))
})

test('相同分镜复用解读，切换账号、时间清单或识字任务不串用，识别失败可以重试', async () => {
  let calls = 0
  const ctx = { scope: { isActive: true }, ask: async () => ++calls === 1 ? '/' : '画面 ' + calls }
  const read = (scope, text = '第一段', ocr = false) =>
    describeCached(ctx, scope, [jpeg.toString('base64')], stamps, 100, false, text, ocr)
  assert.equal(await read('a'), '')
  assert.deepEqual(await Promise.all([read('a'), read('a')]), ['画面 2', '画面 2'])
  assert.equal(await read('a'), '画面 2')
  assert.equal(await read('b'), '画面 3')
  assert.equal(await read('a', '第二段'), '画面 4')
  assert.equal(await read('a', '第一段', true), '画面 5')
  ctx.scope.isActive = false
  assert.equal(await read('a'), '')
  assert.equal(calls, 5)
})
