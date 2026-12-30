import { createHash } from 'node:crypto'
import type { Ctx, VideoRequest, VideoUnderstanding } from 'aurabot'
import { describeFrames, frameCount, type Frame } from './sampling.js'

export type ReadOptions = Pick<VideoRequest, 'mode' | 'from' | 'to' | 'frames'> & { ocr?: boolean }
export function engineOf(ctx: Ctx) {
  const service = ctx.get?.<VideoUnderstanding>('video-understanding')
  return service?.version === 1 ? service : undefined
}

// Defaults cost one sheet on automatic patrols. Explicit reads can request a time window.
export function optionsFor(ctx: Ctx, manual: boolean, input: ReadOptions) {
  const { mode = manual ? 'standard' : 'quick', from, to, frames, ocr } = input
  if (!['quick', 'standard', 'deep'].includes(mode) ||
      (from != null && (!Number.isFinite(from) || from < 0)) ||
      (to != null && (!Number.isFinite(to) || to <= (from ?? 0))) ||
      (frames != null && (!Number.isInteger(frames) || frames < 1 || frames > 40)))
    throw Error('请检查视频的阅读模式、起止秒和帧数。')
  return { mode, from, to, frames, ocr: ocr === true, perSheet: frameCount(ctx.config.visionFrames) }
}

type Memo = { expires: number; value: Promise<string> }
const summaries = new WeakMap<Ctx, Map<string, Memo>>()

// Cache only the model's answer and a digest. No raw images, subtitle bodies or URLs on disk.
export async function describeCached(
  ctx: Ctx, scope: string, images: string[], frames: Frame[], duration?: number,
  current = false, manifest?: string, ocr = false,
) {
  if (!ctx.scope.isActive || !images.length || !frames.length) return ''
  const hash = createHash('sha256').update(JSON.stringify([scope, frames, duration, current, manifest, ocr]))
  for (const image of images) hash.update('\n').update(image)
  const key = hash.digest('hex')
  let cache = summaries.get(ctx)
  if (!cache) summaries.set(ctx, cache = new Map())
  const now = Date.now()
  for (const [id, item] of cache) if (item.expires < now) cache.delete(id)
  const found = cache.get(key)
  if (found) return found.value
  if (cache.size >= 32) cache.delete(cache.keys().next().value!)
  const value = describeFrames(ctx, images, frames, duration, current, manifest, ocr)
  cache.set(key, { value, expires: now + 30 * 60_000 })
  try {
    const text = await value
    if (!text) cache.delete(key)
    return text
  } catch (error) {
    cache.delete(key)
    throw error
  }
}
