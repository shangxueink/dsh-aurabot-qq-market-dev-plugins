import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { rmSync } from 'node:fs'
import { resolveBili, downloadTo } from './providers/bilibili.js'
import { songUrlNetease } from './providers/netease.js'
import { extractAudio } from './audio/ffmpeg.js'
import { type PlayCache, cacheKey, type PlaySource } from './cache/store.js'
import { h, type Ctx, type Target } from 'aurabot'
import { readFile } from 'node:fs/promises'

export function sendTo(ctx: Ctx, target: Target, content: unknown) {
  const bot = ctx.bots.get(target.botId, target.platform)
  if (!bot) throw Error('点歌使用的机器人已离线')
  return target.type === 'private'
    ? bot.sendPrivateMessage(target.id, content)
    : bot.sendMessage(target.id, content)
}

type Delivery = 'voice' | 'file'
export const deliveryLabel = { voice: '语音条', file: 'MP3 文件' } as const

export function transport(ctx: Ctx): import('./utils/fetch-race.js').Transport {
  return {
    apifox: (input, init) => ctx.http!.apifox(input, init),
    fetch: (url, init) => ctx.http!.fetch(url, init),
  }
}

export async function playSong(
  ctx: Ctx,
  cache: PlayCache,
  target: Target,
  platform: 'bilibili' | 'netease',
  key: string,
  title: string,
  effective: () => { source: PlaySource; targetSec: number },
  delivery: Delivery = 'voice',
): Promise<{ ok: true; title: string } | { ok: false; message: string }> {
  const label = deliveryLabel[delivery]
  const account = ctx.bots.get(target.botId, target.platform)
  const selfId = account?.selfId
  if (!account?.supports(delivery))
    return { ok: false, message: '该机器人不支持发送' + label }
  const { targetSec } = effective()
  const ck = cacheKey({ platform, key, targetSec, startSec: 0 })
  try {
    const hit = cache.get(ck)
    const track = hit
      ? { bytes: await readFile(hit), title: title || key }
      : await prepareSong(ctx, cache, ck, platform, key, title, targetSec)
    if (ctx.scope?.isActive === false || ctx.bots.get(target.botId, target.platform)?.selfId !== selfId)
      return { ok: false, message: '机器人账号已变化，取消发送' }
    const sent = await sendAudio(ctx, target, track.bytes, track.title, delivery)
    if (!sent) return { ok: false, message: label + '没发出去（可能网关没连上）' }
    return { ok: true, title: track.title }
  } catch (error) {
    if (error instanceof DeliveryUnconfirmed) return { ok: false, message: error.message }
    return { ok: false, message: '点歌失败：' + ((error && (error as Error).message) || error) }
  }
}

async function prepareSong(
  ctx: Ctx,
  cache: PlayCache,
  ck: string,
  platform: 'bilibili' | 'netease',
  key: string,
  title: string,
  targetSec: number,
) {
  const work = join(cache.dir, 'work-' + randomUUID())
  const out = join(work, 'rendered.mp3')
  try {
    let downloadUrl: string
    let resolvedTitle = String(title || '').trim()
    if (platform === 'bilibili') {
      const info = await resolveBili(transport(ctx), key)
      downloadUrl = info.url
      resolvedTitle = resolvedTitle || info.title
    } else {
      const info = await songUrlNetease(transport(ctx), key)
      if (!info.url)
        throw Error('没拿到网易云的下载地址（完整音源的 Meting 后端暂时都不可用，稍后再试）')
      downloadUrl = info.url
    }
    const ext = platform === 'netease' ? '.mp3' : '.mp4'
    const srcFile = join(work, key.replace(/[^0-9A-Za-z]/g, '') + ext)
    await downloadTo(transport(ctx), downloadUrl, srcFile)
    await extractAudio(ctx.ffmpeg, srcFile, out, { startSec: 0, targetSec })
    const bytes = await readFile(out)
    if (!bytes.length) throw Error('转码后的音频为空')
    try {
      cache.publish(ck, out)
    } catch (error) {
      ctx.logger.warn('[点歌] 本地缓存保存失败，本次仍将发送已转码的音频', String(error))
    }
    return { bytes, title: resolvedTitle || key }
  } finally {
    try {
      rmSync(work, { recursive: true, force: true })
    } catch {}
  }
}

class DeliveryUnconfirmed extends Error {}

async function sendAudio(
  ctx: Ctx,
  target: Target,
  bytes: Buffer,
  title: string,
  delivery: Delivery,
) {
  const src = 'data:audio/mpeg;base64,' + bytes.toString('base64')
  const filename =
    title
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
      .trim()
      .replace(/\.mp3$/i, '')
      .slice(0, 100) || '点歌'
  const audio = delivery === 'file' ? h.file(src, filename + '.mp3') : h.voice(src, { name: title })
  const start = Date.now()
  try {
    const receipt = await sendTo(ctx, target, audio)
    return ctx.text.sent(receipt)
  } catch (error) {
    const unconfirmed =
      error instanceof Error &&
      'code' in error &&
      error.code === 'AURABOT_DELIVERY' &&
      'outcome' in error &&
      error.outcome === 'unknown'
    const timeout = error instanceof Error && /超时|timeout|timed?\s*out/i.test(error.message)
    const status = unconfirmed ? '送达未确认' : '发送失败'
    ctx.logger.warn(
      `[点歌] ${target.platform}/${target.type} ${delivery} ${status}，音频 ${bytes.length} 字节，发送耗时 ${Date.now() - start} ms`,
      timeout ? '回执超时' : error instanceof Error ? error.name : '未知错误',
    )
    if (!unconfirmed) throw error
    throw new DeliveryUnconfirmed(
      `《${title}》的${deliveryLabel[delivery]}${timeout ? '等待回执超时' : '未收到有效回执'}，暂时无法确认是否送达。请先检查聊天记录，未收到再点一次。`,
    )
  }
}
