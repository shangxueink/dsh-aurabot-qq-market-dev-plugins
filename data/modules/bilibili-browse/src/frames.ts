import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Ctx, VideoReading } from 'aurabot'
import { mediaUrl, type Client } from './client.js'
import type { Evidence } from './journal.js'
import type { Watched } from './video.js'
import { describeCached, engineOf, optionsFor, type ReadOptions } from './reader.js'
import { samplePositions, visionEnabled } from './sampling.js'
interface Shot extends Evidence {
  md5: string
  bvid: string
  title: string
  author?: string
  part?: number
  desc?: string
  comments?: string[]
  at: number
  second: number
  preview?: boolean
  path: string
  public: boolean
}
export function frames(ctx: Ctx, client: Client, accountKey: string) {
  // Retention is independent of reading. Keep the current batch available even if
  // the library is disabled or smaller than the number of frames being sampled.
  const prepared = new WeakMap<Shot, Pick<VideoReading, 'manifest' | 'sheets'>>()
  const captured = new WeakMap<Shot, Buffer>()
  const directory = ctx.dataDir('frames-' + accountKey)
  mkdirSync(directory, { recursive: true })
  const list = (): Shot[] =>
    readdirSync(directory)
      .filter((n) => /^[a-f0-9]{32}\.jpg\.json$/.test(n))
      .flatMap((n) => {
        const path = join(directory, n.slice(0, -5))
        if (!existsSync(path)) return []
        try {
          return [
            { ...JSON.parse(readFileSync(path + '.json', 'utf8')), md5: n.slice(0, 32), path },
          ]
        } catch {
          return []
        }
      })
      .sort((a, b) => b.at - a.at)
  async function capture(v: Watched, share: boolean, options: ReadOptions = {}) {
    const ffmpeg = ctx.ffmpeg
    if (!visionEnabled(ctx.config) || !ffmpeg?.path() || !Number.isFinite(v.duration) || v.duration <= 0) return []
    const engine = engineOf(ctx)
    const request = optionsFor(ctx, false, options)
    const from = request.from ?? 0, to = Math.min(request.to ?? v.duration, v.duration)
    if (to <= from) return []
    const budget = engine?.plan(v.duration, request).frames ?? Math.min(request.frames ?? 10, request.perSheet)
    const temp = mkdtempSync(join(tmpdir(), 'aurabot-bili-'))
    const keep = share ? Math.max(0, Math.floor(Number(ctx.config.shotLibrary) || 0)) : 0
    const seconds = samplePositions(Math.min(budget, request.perSheet))
      .map(fraction => Math.round((from + fraction * (to - from)) * 1000) / 1000)
    const selected: Shot[] = []
    const extract = async (input: string[], second: number, preview = false) => {
      const { stdout } = await ffmpeg.run(
        [
          '-nostdin',
          '-hide_banner',
          '-loglevel',
          'error',
          '-protocol_whitelist',
          'file,pipe',
          ...input,
          '-frames:v',
          '1',
          '-c:v',
          'mjpeg',
          '-f',
          'image2pipe',
          'pipe:1',
        ],
        { timeoutMs: 15000 },
      )
      collect(Buffer.from(stdout), second, preview)
    }
    function collect(stdout: Buffer, second: number, preview = false, requested = seconds.length) {
      if (!ctx.scope.isActive || !stdout.byteLength || stdout.byteLength > 2 * 1024 * 1024) return
      const md5 = createHash('md5').update(stdout).digest('hex')
      const path = join(directory, md5 + '.jpg')
      const shot = {
        md5,
        path,
        bvid: v.bvid,
        title: v.title,
        author: v.author,
        part: v.part,
        desc: v.desc,
        comments: v.comments,
        subtitle: v.subtitle?.slice(0, 600),
        at: v.at,
        second,
        duration: v.duration,
        requestedFrames: requested,
        sampling: 'timeline' as const,
        preview,
        public: share,
      }
      captured.set(shot, stdout)
      if (keep) {
        writeFileSync(path, stdout)
        writeFileSync(path + '.json', JSON.stringify(shot))
      }
      selected.push(shot)
    }

    async function captureVideo() {
      const result = await client.get<{
        is_preview?: number
        dash?: { video?: { bandwidth: number; baseUrl?: string; base_url?: string }[] }
        durl?: { url: string }[]
      }>('/x/player/wbi/playurl', { bvid: v.bvid, cid: v.cid, qn: 32, fnval: 16 }, true)
      const stream = result.dash?.video?.sort((a, b) => a.bandwidth - b.bandwidth)[0]
      if (Number(result.is_preview) || (!stream && result.durl?.length !== 1)) return
      const url = mediaUrl(stream?.baseUrl || stream?.base_url || result.durl?.[0]?.url)
      if (!url) return
      const bytes = await ctx.media.download(url, 48 * 1024 * 1024)
      if (!ctx.scope.isActive) return
      if (engine) {
        try {
          const reading = await engine.read(Buffer.from(bytes), { ...request, cues: v.cues, signal: ctx.signal })
          for (const frame of reading.frames) collect(frame.jpeg, frame.second, false, reading.frames.length)
          if (selected.length === reading.frames.length && selected.length)
            prepared.set(selected[0], { sheets: reading.sheets, manifest: reading.manifest })
          if (selected.length || !ctx.scope.isActive) return
        } catch {
          ctx.logger.debug('分镜服务未能读取原片，改用等距取样')
        }
      }
      const path = join(temp, 'video.mp4')
      writeFileSync(path, bytes)
      const deadline = Date.now() + 20_000
      let failures = 0
      for (const second of seconds) {
        if (!ctx.scope.isActive || Date.now() >= deadline) return
        try {
          await extract(
            ['-f', 'mov', '-ss', String(second), '-i', path, '-vf',
              'scale=640:640:force_original_aspect_ratio=decrease:force_divisible_by=2'],
            second,
          )
          failures = 0
        } catch (error) {
          // A corrupt segment need not discard the rest of the timeline.
          if (++failures >= 3) throw error
          ctx.logger.debug('跳过无法解码的视频片段', second)
        }
      }
    }

    async function capturePreviews() {
      const data = await client.get<{
        img_x_len: number
        img_y_len: number
        img_x_size: number
        img_y_size: number
        index: number[]
        image: string[]
      }>('/x/player/videoshot', { bvid: v.bvid, cid: v.cid, index: 1 })
      const { img_x_len: columns, img_y_len: rows, img_x_size: width, img_y_size: height } = data
      if (
        ![columns, rows, width, height].every(
          (value) => Number.isSafeInteger(value) && value > 0,
        ) ||
        columns * rows * width * height > 36_000_000 ||
        !Array.isArray(data.image) ||
        !Array.isArray(data.index)
      )
        return

      const times = data.index.slice(1)
      if (
        !times.length ||
        times.some((t, i) => !Number.isFinite(t) || t < 0 || (i > 0 && t < times[i - 1]))
      )
        return
      const sheets = new Map<number, string>()
      const cells = new Set(
        seconds.map((second) => {
          const next = times.findIndex((t) => t > second)
          return next < 0 ? times.length - 1 : next - 1
        }),
      )
      for (const cell of cells) {
        if (!ctx.scope.isActive) return
        if (cell < 0 || times[cell] < from || times[cell] >= to) continue
        const sheet = Math.floor(cell / (columns * rows))
        const url = mediaUrl(data.image[sheet])
        if (!url) continue
        let path = sheets.get(sheet)
        if (!path) {
          const bytes = await ctx.media.download(url, 8 * 1024 * 1024)
          if (bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) continue
          path = join(temp, 'preview-' + sheet + '.jpg')
          writeFileSync(path, bytes)
          sheets.set(sheet, path)
        }
        const x = (cell % columns) * width,
          y = (Math.floor(cell / columns) % rows) * height
        await extract(
          [
            '-max_pixels',
            '36000000',
            '-f',
            'mjpeg',
            '-i',
            path,
            '-vf',
            'crop=' + [width, height, x, y].join(':'),
          ],
          times[cell],
          true,
        )
      }
    }
    try {
      try {
        await captureVideo()
      } catch (error) {
        ctx.logger.debug('原视频抽帧失败', String(error))
      }
      if (!selected.length && ctx.scope.isActive) {
        await capturePreviews().catch(() => ctx.logger.debug('未能读取全部进度条预览帧'))
      }
    } finally {
      rmSync(temp, { recursive: true, force: true })
    }
    for (const shot of keep ? list().slice(keep) : []) {
      rmSync(shot.path, { force: true })
      rmSync(shot.path + '.json', { force: true })
    }
    return selected
  }
  async function grid(buffers: Buffer[]) {
    if (buffers.length < 2 || !ctx.ffmpeg?.path()) return
    const temp = mkdtempSync(join(tmpdir(), 'aurabot-bili-grid-'))
    try {
      buffers.forEach((buf, i) => writeFileSync(join(temp, i + '.jpg'), buf))
      const cols = Math.ceil(Math.sqrt(buffers.length))
      const rows = Math.ceil(buffers.length / cols)
      const { stdout } = await ctx.ffmpeg.run([
        '-nostdin', '-hide_banner', '-loglevel', 'error', '-protocol_whitelist', 'file,pipe',
        '-f', 'image2', '-c:v', 'mjpeg', '-start_number', '0', '-i', join(temp, '%d.jpg'),
        '-vf', 'scale=500:500:force_original_aspect_ratio=decrease:force_divisible_by=2,' +
          'tile=' + cols + 'x' + rows + ':nb_frames=' + buffers.length + ':padding=4:color=0x11151b',
        '-frames:v', '1', '-q:v', '4', '-c:v', 'mjpeg', '-f', 'image2pipe', 'pipe:1',
      ], { timeoutMs: 10000 })
      if (stdout[0] === 0xff && stdout[1] === 0xd8 && stdout.byteLength <= 2 * 1024 * 1024)
        return Buffer.from(stdout).toString('base64')
    } finally {
      rmSync(temp, { recursive: true, force: true })
    }
  }
  async function describe(shots: Shot[], options: ReadOptions = {}) {
    const available = shots.filter(s => captured.has(s) ||
      (existsSync(s.path) && statSync(s.path).size <= 2 * 1024 * 1024))
    if (!available.length) return ''
    const descriptors = available.map(({ second, preview }) => ({ second, preview }))
    const buffers = available.map(s => captured.get(s) || readFileSync(s.path))
    const engine = engineOf(ctx)
    let reading = prepared.get(available[0])
    if (!reading && engine) {
      const count = optionsFor(ctx, false, options).perSheet
      const points = descriptors.map((frame, i) => ({
        ...frame, from: frame.second, to: descriptors[i + 1]?.second ?? available[0].duration ?? frame.second,
        jpeg: buffers[i],
      }))
      const sheets = await engine.compose(points, count, ctx.signal).catch(() => undefined)
      if (sheets?.length) reading = { sheets, manifest: engine.manifest(points, count) }
    }
    const sheet = reading ? undefined : await grid(buffers).catch(() => undefined)
    const images = reading?.sheets.map(b => b.toString('base64')) ??
      (sheet ? [sheet] : buffers.map(b => b.toString('base64')))
    const summary = await describeCached(ctx, JSON.stringify([accountKey, available[0].bvid, available[0].part, available[0].public]), images, descriptors, available[0].duration,
      false, reading?.manifest, options.ocr)
    for (const shot of available) {
      Object.assign(shot, { visual: summary, frames: descriptors })
      if (shot.public && ctx.config.shotLibrary && existsSync(shot.path))
        writeFileSync(shot.path + '.json', JSON.stringify(shot))
    }
    return summary
  }
  return { list, capture, describe, accountKey }
}
