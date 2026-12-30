import assert from 'node:assert/strict'
import { execFile, execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { createSessions } from '../lib/sessions.js'
import { readPlayerFrames } from '../lib/player.js'
import { readingStatus } from '../lib/sampling.js'
import { frames } from '../lib/frames.js'
import { feed } from '../lib/sources.js'

// Offline integration. The 100 s clip changes luminance every 10 seconds, so a
// player returning the opening frame with ten different labels also fails.
const ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg'
const codecs = spawnSync(ffmpeg, ['-hide_banner', '-encoders'], { encoding: 'utf8', windowsHide: true })
const mediaSkip = !codecs.stdout?.includes('libx264') && '需要支持 H.264 的 FFmpeg'
const seconds = [5, 15, 25, 35, 45, 55, 65, 75, 85, 95]

// Set AURABOT_TEST_HOST to a v2 checkout and run with its TS loader to exercise
// the actual optional service. Standalone builds also verify the legacy path.
async function hostEngine() {
  const host = process.env.AURABOT_TEST_HOST
  if (!host) return
  const load = name => import(pathToFileURL(join(host, 'packages/modules/gif-to-grid', name + '.ts')))
  const { Semaphore } = await load('engine')
  const { videoService } = await load('video')
  return videoService(new Semaphore(2), () => ({ ffmpegPath: ffmpeg, cellMaxSide: 500 }))
}
function movie(t, size = '256x144') {
  const dir = mkdtempSync(join(tmpdir(), 'surf-clip-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'clip.mp4')
  execFileSync(ffmpeg, ['-nostdin', '-loglevel', 'error', '-f', 'lavfi', '-i',
    'nullsrc=size=' + size + ':rate=2:duration=100,geq=lum=24+floor(N/20)*22:cb=128:cr=128',
    '-threads', '2', '-an', '-c:v', 'libx264', '-g', '2', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', file],
    { windowsHide: true })
  return { bytes: readFileSync(file), dir }
}

function checkLevels(levels) {
  assert.equal(levels.length, 10)
  for (let i = 0; i < 10; i++) assert.ok(Math.abs(levels[i] - (8 + 22 * i) * 255 / 219) < 9,
    '取样点 ' + seconds[i] + 's 实际灰度序列 ' + levels.join(','))
}

test('缺省设置下真实 FFmpeg 从 B 站分 P 视频中提取并拼合十个不同片段', { skip: mediaSkip }, async t => {
  const { bytes, dir } = movie(t)
  const ctx = {
    scope: { isActive: true }, config: { shotLibrary: 0 },
    dataDir: name => join(dir, name), logger: { debug: assert.fail },
    media: { download: async () => bytes },
    ffmpeg: {
      path: () => ffmpeg,
      run: (args, opts) => promisify(execFile)(ffmpeg, args, {
        timeout: opts.timeoutMs, encoding: 'buffer', windowsHide: true, maxBuffer: 4 * 1024 * 1024,
      }),
    },
    ask: async ({ images, text }) => {
      assert.equal(images.length, 1)
      assert.match(text, /#10 95 秒/)
      const pixels = execFileSync(ffmpeg, ['-loglevel', 'error', '-i', 'pipe:0', '-vf', 'scale=400:300',
        '-pix_fmt', 'gray', '-f', 'rawvideo', 'pipe:1'], {
        input: Buffer.from(images[0].data, 'base64'), windowsHide: true,
      })
      checkLevels(seconds.map((_, i) => pixels[400 * (100 * Math.floor(i / 4) + 50) + 100 * (i % 4) + 50]))
      return '已核对像素'
    },
  }
  const service = frames(ctx, { get: async () => ({ dash: { video: [{ bandwidth: 1, baseUrl: 'https://cdn.bilivideo.com/fixture.mp4' }] } }) }, 'bot')
  const shots = await service.capture({ cid: 23, duration: 100, bvid: 'BV1234567890', part: 2, at: 1 }, true)
  assert.deepEqual(shots.map(s => s.second), seconds)
  assert.equal(await service.describe(shots), '已核对像素')
  assert.deepEqual(service.list(), [])
  const engine = await hostEngine()
  if (!engine) return
  ctx.get = id => id === 'video-understanding' ? engine : null
  ctx.config.visionFrames = 3
  let calls = 0
  ctx.ask = async ({ images, text }) => {
    calls++
    assert.equal(images.length, 2)
    assert.match(text, /图2 #4 /)
    assert.match(text, /限时字幕/)
    assert.doesNotMatch(text, /片头/)
    return '取样窗口'
  }
  const reading = await service.capture({
    cid: 23, duration: 100, bvid: 'BV1234567890', part: 2, at: 1,
    cues: [{ from: 0, to: 8, text: '片头' }, { from: 38, to: 42, text: '限时字幕' }],
  }, false, { mode: 'standard', from: 20, to: 80, frames: 6 })
  assert.deepEqual(reading.map(s => s.second), [25, 35, 45, 55, 65, 75])
  assert.equal(await service.describe(reading), '取样窗口')
  assert.equal(await service.describe(reading), '取样窗口')
  assert.equal(calls, 1)
})

const chrome = [
  process.env.PUPPETEER_EXECUTABLE_PATH,
  process.env.PROGRAMFILES && join(process.env.PROGRAMFILES, 'Google/Chrome/Application/chrome.exe'),
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
].find(file => file && existsSync(file))
let puppeteer
try {
  const sdk = createRequire(import.meta.resolve('aurabot'))
  puppeteer = (await import(pathToFileURL(sdk.resolve('puppeteer-core')))).default
} catch {}
const browserSkip = mediaSkip || (!chrome || !puppeteer) && '需要宿主 Chrome 和 Puppeteer'

test('真实 Chrome 播放器、跨域回退、图文与不可定位的视频', { skip: browserSkip, timeout: 90000 }, async t => {
  const landscape = movie(t).bytes
  const portrait = movie(t, '144x256').bytes
  const browser = await puppeteer.launch({
    executablePath: chrome, headless: true, args: ['--mute-audio', '--disable-background-networking'],
  })
  t.after(() => browser.close())
  const page = await browser.newPage()
  await page.setRequestInterception(true)
  let fixture = '', screenCalls = 0, source = landscape
  page.on('request', async request => {
    if (request.isNavigationRequest()) return request.respond({
      contentType: 'text/html;charset=utf-8', body: '<!doctype html><body>详情' + fixture + '</body>',
    })
    if (request.url() !== 'https://media.example.invalid/clip.mp4') return request.abort()
    const start = Number(/bytes=(\d+)/.exec(request.headers().range || '')?.[1]) || 0
    return request.respond({ status: 206, contentType: 'video/mp4', body: source.subarray(start),
      headers: { 'accept-ranges': 'bytes', 'content-range': 'bytes ' + start + '-' + (source.length - 1) + '/' + source.length } })
  })
  const launch = async () => ({ once() {}, pages: async () => [page], close: async () => {} })
  const display = process.env.DISPLAY
  if (process.platform === 'linux' && !display) {
    process.env.DISPLAY = ':test'
    t.after(() => { delete process.env.DISPLAY })
  }
  const sessions = createSessions({ on() {}, puppeteer: { launch, touch() {} } }, 'test')
  const engine = await hostEngine()
  const cases = [
    ['红果短剧', 'https://hongguoduanju.com/player/123/456', '<p class="intro">简介</p>', true, false],
    ['抖音', 'https://www.douyin.com/video/123', '<p data-e2e="video-desc">简介</p>', true, true],
    ['小红书', 'https://www.xiaohongshu.com/explore/abcdef0123456789', '<p id="detail-desc">简介</p>', false, false],
    ['小黑盒', 'https://www.xiaoheihe.cn/app/bbs/link/abc', '<p class="hb-article">简介</p>', false, true],
  ]
  for (const [site, url, body, vertical, cross] of cases) {
    await t.test(site + (cross ? ' · 跨域播放器' : ' · 直接画布'), async () => {
      screenCalls = 0
      source = vertical ? portrait : landscape
      const src = cross ? 'https://media.example.invalid/clip.mp4' : 'data:video/mp4;base64,' + source.toString('base64')
      fixture = body + '<video hidden></video><video muted preload="metadata" src="' + src + '"></video>'
      const requests = []
      const ctx = {
        scope: { isActive: true }, config: { perRun: 1 },
        on: () => () => {}, logger: { debug: assert.fail },
        platformAccounts: {
          withPage: (name, run, signal) => sessions.withPage(name, scoped => run({
            ...scoped, videoFrame(second) { screenCalls++; return scoped.videoFrame(second) },
          }), signal),
        },
        ask: async options => { requests.push(options); return '亮度逐渐升高' },
      }
      const [row] = await feed(ctx, site, '', new Set(), undefined, url)
      assert.equal(row.desc, '简介')
      assert.equal(row.duration, 100)
      assert.equal(row.sampling, 'timeline')
      assert.deepEqual(row.frames.map(f => f.second), seconds)
      assert.equal(row.visual, '亮度逐渐升高')
      assert.equal(screenCalls, cross ? 10 : 0)
      assert.equal(requests.length, 1)
      assert.equal(requests[0].images.length, 1)
      assert.match(requests[0].text, /#1 5 秒.*#10 95 秒/)
      assert.doesNotMatch(JSON.stringify(row), /base64|image\/jpeg/)
      const levels = await page.evaluate(async ({ data, vertical }) => {
        const img = await createImageBitmap(new Blob([Uint8Array.from(atob(data), c => c.charCodeAt(0))]))
        const ctx = new OffscreenCanvas(img.width, img.height).getContext('2d')
        ctx.drawImage(img, 0, 0)
        const cols = vertical ? 5 : 2
        const w = img.width / cols, h = img.height / (10 / cols)
        return Array.from({ length: 10 }, (_, i) =>
          ctx.getImageData(w * (i % cols + 0.5), h * (Math.floor(i / cols) + 0.5), 1, 1).data[0])
      }, { data: requests[0].images[0].data, vertical })
      checkLevels(levels)
      assert.equal(await page.evaluate(() => Array.from(document.querySelectorAll('video')).every(v =>
        v.paused && !v.hasAttribute('data-aurabot-frame'))), true)
      if (engine) {
        ctx.get = id => id === 'video-understanding' ? engine : null
        ctx.config.visionFrames = 3
        const [smart] = await feed(ctx, site, '', new Set(), undefined, url,
          { mode: 'standard', from: 20, to: 80, frames: 6, ocr: true })
        assert.equal(smart.frames.length, 6)
        assert.deepEqual(smart.frames.map(f => Math.floor(f.second / 10)), [2, 3, 4, 5, 6, 7])
        assert.equal(requests.length, 2)
        assert.equal(requests[1].images.length, 2)
        assert.match(requests[1].text, /图2 #4 /)
        assert.match(requests[1].text, /抄录/)
        assert.doesNotMatch(JSON.stringify(smart), /base64|image\/jpeg|manifest|rgb/)
      }
    })
  }
  await t.test('纯图文和隐藏的预加载播放器不会被当成视频', async () => {
    await page.setContent('<p>图文</p><video hidden></video>')
    assert.equal((await readPlayerFrames(page, 10)).sampling, 'text')
  })
  await t.test('长图文中滚动至正文播放器，不取侧栏和屏幕外的下一个视频', async () => {
    const src = 'data:video/mp4;base64,' + landscape.toString('base64')
    await page.setContent('<aside><video src="' + src + '"></video></aside>' +
      '<main class="hb-article"><div style="height:1800px">正文</div><video src="' + src + '"></video></main>')
    const read = await readPlayerFrames(page, 2)
    assert.deepEqual(read.frames, [{ second: 25 }, { second: 75 }])
    assert.equal(await page.evaluate(() => document.querySelector('aside video').currentTime), 0)
    assert.ok(await page.evaluate(() => window.scrollY > 0))
    await page.setContent('<div style="height:1800px"></div><video src="' + src + '"></video>')
    await page.evaluate(() => window.scrollTo(0, 0))
    assert.equal((await readPlayerFrames(page, 2)).sampling, 'text')
    assert.equal(await page.evaluate(() => window.scrollY), 0)
  })
  await t.test('播放进度先更新时等待对应画面，只有旧帧的时间点不计入结果', async () => {
    const delayed = await browser.newPage()
    try {
      await delayed.setContent('<video src="data:video/mp4;base64,' + landscape.toString('base64') + '"></video>')
      await delayed.evaluate(() => {
        const player = document.querySelector('video')
        const callbacks = new Map()
        let id = 0, displayed = 0
        player.requestVideoFrameCallback = fn => { callbacks.set(++id, fn); return id }
        player.cancelVideoFrameCallback = key => callbacks.delete(key)
        const present = time => {
          displayed = time
          const batch = [...callbacks.values()]
          callbacks.clear()
          for (const callback of batch) callback(performance.now(), { mediaTime: time })
        }
        player.addEventListener('seeked', () => {
          const target = player.currentTime
          present(displayed)
          if (target !== 50) setTimeout(() => present(target), 30)
        })
        const draw = CanvasRenderingContext2D.prototype.drawImage
        window.painted = []
        window.pendingFrames = () => callbacks.size
        CanvasRenderingContext2D.prototype.drawImage = function (source, ...args) {
          if (source === player) window.painted.push([source.currentTime, displayed])
          return draw.call(this, source, ...args)
        }
      })
      const read = await readPlayerFrames(delayed, 3)
      assert.deepEqual(read.frames.map(f => f.second), [16.667, 83.333])
      const painted = await delayed.evaluate(() => window.painted)
      assert.equal(painted.length, 2)
      for (const [position, displayed] of painted) assert.equal(displayed, position)
      assert.equal(await delayed.evaluate(() => window.pendingFrames()), 0)
    } finally {
      await delayed.close()
    }
  })
  await t.test('有两次跳转失败，保留其余八帧及实际时间点', async () => {
    await page.setContent('<video src="data:video/mp4;base64,' + landscape.toString('base64') + '"></video>')
    await page.evaluate(() => {
      const v = document.querySelector('video')
      const time = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime')
      Object.defineProperty(v, 'currentTime', {
        get() { return time.get.call(this) },
        set(t) {
          if (t > 40 && t < 60) throw Error('当前分段不可用')
          time.set.call(this, t)
        },
      })
    })
    const read = await readPlayerFrames(page, 10)
    assert.equal(read.sampling, 'timeline')
    assert.deepEqual(read.frames.map(f => f.second), seconds.filter(n => n < 40 || n > 60))
    assert.match(readingStatus(read), /8\/10 帧/)
  })
  await t.test('跨域视频被弹层遮挡时不截取界面，也不提交识别', async () => {
    source = landscape
    fixture = '<p class="hb-article">文字</p><video muted src="https://media.example.invalid/clip.mp4"></video>' +
      '<div style="position:fixed;inset:0;background:white">其他内容</div>'
    const [row] = await feed({
      scope: { isActive: true }, config: { vision: true, visionFrames: 2 },
      on: () => () => {}, platformAccounts: sessions, logger: { debug: assert.fail }, ask: assert.fail,
    }, '小黑盒', '', new Set(), undefined, 'https://www.xiaoheihe.cn/app/bbs/link/abc')
    assert.equal(row.sampling, 'unavailable')
    assert.equal(row.desc, '文字')
    assert.deepEqual(row.frames, [])
    assert.equal(await page.evaluate(() => !!document.querySelector('video[data-aurabot-frame]')), false)
  })
  await t.test('没有有效时长时诚实标注当前帧，不伪造十个时间点', async () => {
    await page.setContent('<video src="data:video/mp4;base64,' + landscape.toString('base64') + '"></video>')
    await page.evaluate(async () => {
      const v = document.querySelector('video')
      await new Promise(resolve => { v.onseeked = resolve; v.currentTime = 3 })
      Object.defineProperty(v, 'duration', { value: Infinity })
    })
    const read = await readPlayerFrames(page, 10)
    assert.equal(read.sampling, 'current')
    assert.deepEqual(read.frames, [{ second: 3 }])
  })
})
