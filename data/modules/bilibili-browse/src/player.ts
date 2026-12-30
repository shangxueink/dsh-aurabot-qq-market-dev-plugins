/// <reference lib="dom" />
import type { ReadOptions } from './reader.js'
import type { PlatformPage, VideoCue, VideoLayout, VideoUnderstanding } from 'aurabot'
import { samplePositions, type VideoEvidence } from './sampling.js'

type Tile = { image: HTMLCanvasElement; second: number }
type Sample = { data: string; second: number; rgb: number[]; aspect: number }
type Reading = {
  duration?: number
  current?: boolean
  missing?: boolean
  seconds: number[]
  image?: string
  samples?: Sample[]
  cues?: VideoCue[]
  screen?: { index: number; second: number }
}

// These functions are sent to the player page. Keep them independent of module bindings.
function features(tiles: Tile[]) {
  const thumb = document.createElement('canvas')
  thumb.width = 16
  thumb.height = 12
  const context = thumb.getContext('2d', { willReadFrequently: true })!
  const samples: Sample[] = []
  const budget = Math.floor(12_000_000 / tiles.length)
  for (const { image, second } of tiles) {
    context.drawImage(image, 0, 0, 16, 12)
    const rgba = context.getImageData(0, 0, 16, 12).data
    const rgb: number[] = []
    for (let i = 0; i < rgba.length; i += 4) rgb.push(rgba[i], rgba[i + 1], rgba[i + 2])
    for (const q of [0.88, 0.72, 0.5]) {
      const data = image.toDataURL('image/jpeg', q).split(',')[1]
      if (!data || data.length > budget) continue
      samples.push({ data, second, rgb, aspect: image.width / image.height })
      break
    }
  }
  return samples
}

function contactSheet(tiles: Tile[], layout?: VideoLayout, offset = 0) {
  const { width, height } = tiles[0].image
  const n = tiles.length
  const columns = n === 10 && height > width ? 5 :
    Math.min(n, Math.max(1, Math.round(Math.sqrt(n * height / width))))
  const rows = Math.ceil(n / columns)
  const label = layout ? 24 : 30
  const scale = Math.min(1, 2048 / (width * columns), (2048 / rows - label) / height)
  const cellW = Math.max(1, Math.floor(width * scale))
  const cellH = Math.max(1, Math.floor(height * scale))
  const canvas = document.createElement('canvas')
  canvas.width = layout?.width ?? cellW * columns
  canvas.height = layout?.height ?? (cellH + label) * rows
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#11151b'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.fillStyle = 'white'
  ctx.font = 'bold 19px monospace'
  ctx.textBaseline = 'middle'
  tiles.forEach(({ image, second }, index) => {
    const { x, y, width: w, height: h } = layout?.tiles[index] ?? {
      x: (index % columns) * cellW, y: Math.floor(index / columns) * (cellH + label), width: cellW, height: cellH,
    }
    const fit = Math.min(w / image.width, h / image.height)
    const iw = Math.round(image.width * fit), ih = Math.round(image.height * fit)
    ctx.drawImage(image, x + Math.floor((w - iw) / 2), y + Math.floor((h - ih) / 2), iw, ih)
    const ticks = Math.round(second * 100)
    const time = String(Math.floor(ticks / 6000)).padStart(2, '0') + ':' +
      ((ticks % 6000) / 100).toFixed(2).padStart(5, '0')
    ctx.fillText('#' + (offset + index + 1) + '  ' + time, x + 7, y + h + label / 2, w - 14)
  })
  for (const quality of [0.86, 0.72, 0.55]) {
    const encoded = canvas.toDataURL('image/jpeg', quality).split(',')[1]
    if (encoded && encoded.length <= 2_700_000) return encoded
  }
}

async function readPlayer(
  points: number[], budget: number, screen: boolean, sheet: typeof contactSheet,
  from: number, untilSecond: number | null, analyze?: typeof features,
): Promise<Reading> {
  const end = performance.now() + budget
  const left = () => Math.max(0, end - performance.now())
  const empty: Reading = { seconds: [] }
  const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
  function choose() {
    let best: HTMLVideoElement | undefined, article: HTMLVideoElement | undefined, score = 0
    for (const player of Array.from(document.querySelectorAll('video'))) {
      if (player.closest('aside,[aria-hidden="true"],[class*="recommend"],[class*="comment-item"]') ||
          player.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) === false) continue
      const r = player.getBoundingClientRect()
      const style = getComputedStyle(player)
      if (r.width < 100 || r.height < 72 || style.visibility !== 'visible' || Number(style.opacity) === 0) continue
      const width = Math.min(innerWidth, r.right) - Math.max(0, r.left)
      const height = Math.min(innerHeight, r.bottom) - Math.max(0, r.top)
      if (width <= 0) continue
      if (height <= 0) {
        // A post may put its own player below several paragraphs of text.
        // Do not scroll to the next item of a preloaded feed.
        if (!article && player.closest('.hb-article,.note-content,article:only-of-type'))
          article = player
        continue
      }
      const area = width * height * (player.paused ? 1 : 1.25)
      if (area > score) { best = player; score = area }
    }
    return best || article
  }

  // Detail text can arrive before a lazy player. Never use a hidden preloaded episode.
  let video = screen ? document.querySelector<HTMLVideoElement>('video[data-aurabot-frame]') : choose()
  for (let i = 0; !video && !screen && i < 8 && left() > 0; i++) {
    await wait(150)
    video = choose()
  }
  if (!video) return { ...empty, missing: true }
  const player = video
  if (player.mediaKeys) return empty
  if (!screen) {
    const rect = player.getBoundingClientRect()
    if (rect.top < 0 || rect.bottom > innerHeight) {
      player.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
      await wait(60)
      const visible = player.getBoundingClientRect()
      if (visible.bottom <= 0 || visible.top >= innerHeight) return empty
    }
  }
  const ready = () => !player.seeking && player.readyState >= 2 && !!player.videoWidth && !!player.videoHeight
  const duration = () => Number.isFinite(player.duration) && player.duration > 0 ? player.duration : 0
  const muted = player.muted
  player.muted = true
  function until(test: () => boolean, limit: number, seek?: number) {
    return new Promise<boolean>(resolve => {
      const events = ['loadedmetadata', 'loadeddata', 'durationchange', 'canplay', 'seeked', 'timeupdate', 'error']
      let settled = seek === undefined
      let presented = seek === undefined
      let staleFrame = false
      let frameId: number | undefined
      let paintTimeout: number | undefined
      const timer = setTimeout(() => finish(false), Math.min(limit, left()))
      function finish(value: boolean) {
        clearTimeout(timer)
        window.clearTimeout(paintTimeout)
        if (frameId !== undefined) player.cancelVideoFrameCallback(frameId)
        for (const event of events) player.removeEventListener(event, check)
        resolve(value)
      }
      // A seek can complete before the compositor replaces the previous frame.
      function onFrame(_now: number, frame: VideoFrameCallbackMetadata) {
        if (seek !== undefined && Math.abs(frame.mediaTime - seek) > Math.min(0.5, duration() / 20)) {
          staleFrame = true
          frameId = player.requestVideoFrameCallback(onFrame)
          return
        }
        frameId = undefined
        presented = true
        check()
      }
      function check(event?: Event) {
        if (event?.type === 'seeked') settled = true
        if (player.error || !player.isConnected || player.mediaKeys) finish(false)
        else if (settled && test()) {
          if (presented) finish(true)
          else if (paintTimeout === undefined) {
            // Minimized windows and some paused players suppress frame callbacks.
            paintTimeout = window.setTimeout(() => finish(!staleFrame && test()), frameId === undefined ? 80 : 250)
          }
        } else if (event?.type === 'seeked' && ready()) finish(false)
      }
      for (const event of events) player.addEventListener(event, check)
      try {
        if (seek !== undefined) {
          if (player.requestVideoFrameCallback)
            frameId = player.requestVideoFrameCallback(onFrame)
          player.currentTime = seek
        }
        check()
      } catch { finish(false) }
    })
  }
  const tiles: Tile[] = []
  const result: Reading = { seconds: [] }
  try {
    if (!duration() && !ready()) {
      // Only start a lazy player to obtain its metadata. Normal sampling stays paused.
      void player.play().catch(() => {})
      await until(() => !!duration() || ready(), 3500)
    }
    player.pause()
    const length = duration()
    if (length) result.duration = Math.round(length * 1000) / 1000
    const to = Math.min(length, untilSecond ?? length)
    if ((length && from >= to) || (!length && (from || untilSecond != null))) return empty
    const source = player.currentSrc
    const same = () => player.isConnected && !player.mediaKeys &&
      (!source || player.currentSrc === source) && (!length || Math.abs(duration() - length) < 0.5)
    function take(index: number) {
      if (!same() || !ready()) return false
      const second = Math.round(player.currentTime * 1000) / 1000
      if (!Number.isFinite(second) || second < 0 || result.seconds.includes(second)) return false
      if (!screen) {
        const image = document.createElement('canvas')
        const scale = Math.min(1, 720 / Math.max(player.videoWidth, player.videoHeight))
        image.width = Math.max(1, Math.round(player.videoWidth * scale))
        image.height = Math.max(1, Math.round(player.videoHeight * scale))
        const context = image.getContext('2d')
        if (!context) return false
        try {
          context.drawImage(player, 0, 0, image.width, image.height)
          // A cross-origin video can draw but cannot be exported. Check before more seeks.
          context.getImageData(0, 0, 1, 1)
          tiles.push({ image, second })
          result.seconds.push(second)
          return true
        } catch (error) {
          if (!(error instanceof DOMException) || error.name !== 'SecurityError') return false
        }
      }
      player.dataset.aurabotFrame = String(second)
      result.screen = { index, second }
      return true
    }

    if (length) {
      for (let i = 0; i < points.length && left() > 0 && same(); i++) {
        const target = from + (to - from) * points[i]
        player.pause()
        const matches = () => ready() && Math.abs(player.currentTime - target) < Math.min(0.25, length / 50)
        if (!await until(matches, 2300, target)) continue
        player.pause()
        if (matches() && take(i) && result.screen) break
      }
    }
    if (!screen && !from && untilSecond == null && !tiles.length && !result.screen && same() && left() > 0) {
      if (!ready() || !player.currentTime) {
        void player.play().catch(() => {})
        await until(() => ready() && player.currentTime > 0, 1250)
        player.pause()
      }
      result.current = true
      if (ready() && player.currentTime > 0) take(0)
    }
    if (tiles.length) {
      tiles.sort((a, b) => a.second - b.second)
      result.seconds = tiles.map(tile => tile.second)
      if (analyze && !result.current) result.samples = analyze(tiles)
      else result.image = sheet(tiles)
    }
    if (analyze && !screen && same()) {
      // Only use tracks that the player has already loaded.
      const tracks = Array.from(player.textTracks || []).filter(track =>
        (track.kind === 'captions' || track.kind === 'subtitles') && track.cues?.length)
      const track = tracks.find(t => t.mode === 'showing') || tracks.find(t => /^zh/i.test(t.language)) || tracks[0]
      if (track?.cues) {
        result.cues = []
        for (let i = 0; i < track.cues.length && i < 6000; i++) {
          const cue = track.cues[i] as VTTCue
          if (cue.startTime < to && cue.endTime > from && typeof cue.text === 'string')
            result.cues.push({ from: cue.startTime, to: cue.endTime, text: cue.text.slice(0, 240) })
        }
      }
    }
    return result
  } catch {
    return empty
  } finally {
    player.pause()
    player.muted = muted
  }
}

async function screenSheet(shots: { data: string; second: number }[], sheet: typeof contactSheet | typeof features,
  layout?: VideoLayout, offset = 0) {
  const tiles: Tile[] = []
  try {
    for (const { data, second } of shots) {
      const decoded = atob(data)
      const bytes = new Uint8Array(decoded.length)
      for (let i = 0; i < bytes.length; i++) bytes[i] = decoded.charCodeAt(i)
      const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }))
      try {
        const scale = Math.min(1, 720 / Math.max(bitmap.width, bitmap.height))
        const image = document.createElement('canvas')
        image.width = Math.max(1, Math.round(bitmap.width * scale))
        image.height = Math.max(1, Math.round(bitmap.height * scale))
        image.getContext('2d')!.drawImage(bitmap, 0, 0, image.width, image.height)
        tiles.push({ image, second })
      } finally {
        bitmap.close()
      }
    }
    return sheet(tiles, layout, offset)
  } catch {
    return undefined
  }
}

export async function readPlayerFrames(
  page: PlatformPage, count: number, engine?: VideoUnderstanding, request: ReadOptions = {},
): Promise<VideoEvidence & { image?: string; images?: string[]; manifest?: string }> {
  const mode = request.mode || 'quick'
  const n = Math.min(48, Math.max(count * 2, request.frames || 0, mode === 'deep' ? 40 : mode === 'standard' ? 28 : 0))
  const positions = engine ? Array.from({ length: n }, (_, i) => (i + 0.5) / n) :
    samplePositions(Math.min(count, request.frames ?? count))
  // Try the beginning, middle and end first. Slow streams can exhaust the budget
  // before the remaining seeks. Both capture paths reorder the final sheet by time.
  const points = [...new Set([positions[0], positions[Math.floor(positions.length / 2)],
    positions[positions.length - 1], ...positions])]
  const deadline = Date.now() + (mode === 'deep' ? 32_000 : 18_000)
  const capture = (positions: number[], screen: boolean) =>
    page.evaluate<Reading>('(' + readPlayer + ')(' +
      [JSON.stringify(positions), Math.max(0, deadline - Date.now()), screen, contactSheet,
        JSON.stringify(request.from ?? 0), JSON.stringify(request.to ?? null), engine ? features : 'undefined'].join(',') + ')')
  const location = page.url()
  const first = await capture(points, false)
  if (page.url() !== location) return { sampling: 'unavailable' }
  if (first.missing) return { sampling: 'text' }
  let { seconds, image, samples } = first
  if (first.screen) {
    // Only the checked, visible player can be captured. No page screenshots or media URLs.
    const shots: { data: string; second: number }[] = []
    let size = 0
    try {
      const screenshot: ((second: number) => Promise<string | undefined>) | undefined = page.videoFrame?.bind(page)
      for (let i = first.screen.index; screenshot && i < points.length && Date.now() < deadline; i++) {
        const sample = i === first.screen.index ? first : await capture([points[i]], true)
        if (page.url() !== location || first.duration !== sample.duration) break
        if (!sample.screen || shots.some(s => s.second === sample.screen!.second)) continue
        const data = await screenshot(sample.screen.second)
        if (data && data.length <= 2_700_000 && size + data.length <= 12_000_000) {
          shots.push({ second: sample.screen.second, data })
          size += data.length
        }
        if (first.current) break
      }
    } finally {
      if (page.url() === location)
        await page.evaluate('document.querySelector("video[data-aurabot-frame]")?.removeAttribute("data-aurabot-frame")')
    }
    if (shots.length && page.url() === location) {
      shots.sort((a, b) => a.second - b.second)
      const analyze = !!engine && !first.current
      const output = await page.evaluate<Sample[] | string | undefined>(
        '(' + screenSheet + ')(' + JSON.stringify(shots) + ',' + (analyze ? features : contactSheet) + ')',
      )
      if (analyze && Array.isArray(output)) samples = output
      else if (typeof output === 'string') image = output
      seconds = shots.map(s => s.second)
    }
  }
  if (engine && samples?.length && first.duration && !first.current && page.url() === location) {
    const plan = engine.plan(first.duration, { ...request, perSheet: count, mode })
    const valid = samples.slice(0, n).filter((s, i) =>
      s?.second >= plan.from && s.second < plan.to && (!i || s.second > samples![i - 1].second) &&
      typeof s.data === 'string' && s.data.startsWith('/9j/') && s.data.length <= 2_700_000 &&
      Array.isArray(s.rgb) && s.rgb.length === 16 * 12 * 3 && s.aspect > 0 && Number.isFinite(s.aspect))
    const selected = engine.select(valid.map(s => ({ second: s.second, rgb: Uint8Array.from(s.rgb) })), plan, first.cues)
    const images: string[] = []
    const delivered: typeof selected = []
    for (let i = 0; i < selected.length; i += plan.perSheet) {
      if (page.url() !== location) return { sampling: 'unavailable' }
      const group = selected.slice(i, i + plan.perSheet)
      const layout = engine.layout(group, valid[group[0].index].aspect, 540)
      const shots = group.map(({ index, second }) => ({ data: valid[index].data, second }))
      const sheet = await page.evaluate<string | undefined>('(' + screenSheet + ')(' +
        [JSON.stringify(shots), contactSheet, JSON.stringify(layout), i].join(',') + ')')
      if (typeof sheet !== 'string' || !sheet.startsWith('/9j/') || sheet.length > 2_700_000) break
      images.push(sheet)
      delivered.push(...group)
    }
    if (images.length && page.url() === location) return {
      duration: first.duration, sampling: 'timeline', requestedFrames: selected.length,
      frames: delivered.map(({ second }) => ({ second })), images,
      manifest: engine.manifest(delivered, plan.perSheet),
    }
  }
  if (!image?.startsWith('/9j/') || image.length > 2_700_000 || !Array.isArray(seconds) ||
      !seconds.length || seconds.length > points.length ||
      seconds.some((n, i) => !Number.isFinite(n) || n < 0 || (i > 0 && n <= seconds[i - 1])))
    return { duration: first.duration, requestedFrames: points.length, sampling: 'unavailable', frames: [] }
  return {
    duration: first.duration,
    requestedFrames: points.length,
    sampling: first.current ? 'current' : 'timeline',
    frames: seconds.map(second => ({ second })),
    image,
  }
}
