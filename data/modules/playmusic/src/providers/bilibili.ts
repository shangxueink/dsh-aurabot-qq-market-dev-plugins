import type { Transport } from '../utils/fetch-race.js'
import { EmptyResponseError, fetchRace } from '../utils/fetch-race.js'

const SEARCH_API =
  process.env.PLAYMUSIC_BILI_SEARCH_API || 'https://api.xingzhige.com/API/b_search/'
const PARSE_API = process.env.PLAYMUSIC_BILI_PARSE_API || 'https://api.xingzhige.com/API/b_parse/'
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'

const PREFER = (
  process.env.PLAYMUSIC_KEYWORDS || '录音棚,无损,Hi-Res,HiRes,母带,原唱,官方,完整版,MV'
)
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean)

export const DENY = [
  '翻唱',
  'cover',
  '鬼畜',
  '伴奏',
  '纯音乐',
  '教学',
  '吉他弹唱',
  '钢琴曲',
  'DJ版',
  'dj版',
  'remix',
  '慢摇',
  '串烧',
  '消音',
  '升降调',
]

const PENALTY = ['剪辑', '片段', '直播', 'reaction', '混剪', '合辑', '歌单']

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

function parseLoose(text: string): any {
  const start = text.indexOf('{')
  if (start < 0) throw new Error(`接口返回的不是 JSON：${text.slice(0, 80)}`)
  return JSON.parse(text.slice(start))
}

export async function fetchJson(
  http: Transport,
  url: string,
  {
    timeoutMs = 20_000,
    retries = 3,
    proxy,
    requireData = false,
  }: { timeoutMs?: number; retries?: number; proxy?: string; requireData?: boolean } = {},
): Promise<any> {
  let last: any
  for (let i = 0; i < retries; i += 1) {
    try {
      const res = await fetchRace(
        http,
        url,
        { headers: { 'user-agent': UA, referer: 'https://www.bilibili.com/' } },
        {
          proxy,
          timeoutMs,
          validate: requireData
            ? async (response) => {
                try {
                  const json = parseLoose(await response.text())
                  if (Number(json?.code) !== 0) return false
                  return Array.isArray(json?.data) ? json.data.length > 0 : Boolean(json?.data)
                } catch {
                  return false
                }
              }
            : undefined,
        },
      )
      return parseLoose(await res.text())
    } catch (error) {
      last = error
      if (error instanceof EmptyResponseError) break
      if (i < retries - 1) await sleep(1200 * (i + 1))
    }
  }
  throw last
}

const norm = (s: any) =>
  String(s || '')
    .toLowerCase()
    .replace(/[\s\-_·・,，.。!！?？'"“”‘’()（）【】\[\]《》<>|/\\+~`]/g, '')

export function toSeconds(value: any): number {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.round(value)
  const text = String(value || '').trim()
  if (!text) return 0
  if (/^\d+$/.test(text)) return Number(text)
  const parts = text.split(':').map(Number)
  if (parts.some((n) => !Number.isFinite(n))) return 0
  return parts.reduce((acc, n) => acc * 60 + n, 0)
}

export interface BiliCandidate {
  bvid: string
  title: string
  duration: number
  author: string
  play: number
  score: number
}

export function scoreCandidate(
  item: { title: string; duration: number; play: number },
  song: string,
): number {
  const title = String(item.title || '')
  const lower = title.toLowerCase()
  const dur = item.duration
  let score = 0
  if (song && norm(title).includes(norm(song.split(/\s+/)[0]))) score += 60
  for (const word of PREFER) if (lower.includes(word.toLowerCase())) score += 35
  for (const word of PENALTY) if (lower.includes(word)) score -= 30
  if (dur >= 120 && dur <= 420) score += 30
  else if (dur >= 60 && dur < 120) score += 10
  else if (dur > 420) score -= 20
  score += Math.min(30, Math.log10(Math.max(1, item.play)) * 12)
  score -= Math.abs(dur - 210) / 12
  return score
}

export interface SearchOptions {
  limit?: number

  proxy?: string
}

export async function searchBili(http: Transport, song: string, opts: SearchOptions = {}): Promise<BiliCandidate[]> {
  const base = String(song || '').trim()
  if (!base) return []
  const limit = Math.max(1, opts.limit || 5)
  const proxy = opts.proxy
  const url = `${SEARCH_API}?${new URLSearchParams({ msg: base.replace(/\s+/g, ''), n: '20' })}`
  const data = await fetchJson(http, url, { proxy, requireData: true, retries: 2 }).catch(() => null)
  if (!Array.isArray(data?.data)) return []
  const seen = new Set<string>()
  const items: Array<{
    bvid: string
    title: string
    duration: number
    author: string
    play: number
  }> = []
  for (const row of data.data) {
    const bvid = String(row?.bvid || '').trim()
    if (!bvid || seen.has(bvid)) continue
    const title = String(row?.video?.title || '').trim()
    const duration = toSeconds(row?.stat?.duration)
    if (!title || duration <= 0) continue
    seen.add(bvid)
    items.push({
      bvid,
      title,
      duration,
      author: row?.owner?.name || '',
      play: Number(row?.stat?.video || 0),
    })
  }
  const usable = items
    .filter((it) => !DENY.some((w) => it.title.toLowerCase().includes(w.toLowerCase())))
    .filter((it) => it.duration >= 30)
    .map((it) => ({ ...it, score: scoreCandidate(it, base) }))
    .sort((a, b) => b.score - a.score)
  const key = norm(base.split(/\s+/)[0] || '')
  const onTopic = key ? usable.filter((it) => norm(it.title).includes(key)) : usable
  const result = onTopic.length ? onTopic : usable
  return result.slice(0, limit)
}

export async function resolveBili(
  http: Transport,
  bvid: string,
  { proxy }: { proxy?: string } = {},
): Promise<{ url: string; title: string }> {
  const url = `${PARSE_API}?${new URLSearchParams({ url: `https://www.bilibili.com/video/${bvid}` })}`
  const data = await fetchJson(http, url, { proxy })
  if (Number(data?.code ?? -1) !== 0)
    throw new Error(`解析失败 code=${data?.code} ${data?.msg || ''}`)
  const video = data?.data?.video || {}
  const directUrl = String(video.url || '').trim()
  if (!/^https?:\/\//i.test(directUrl)) throw new Error('解析没拿到可播放地址')
  return { url: directUrl, title: String(video.title || '').trim() }
}

function mediaHeader(bytes: Uint8Array) {
  const head = Buffer.from(bytes.subarray(0, 16))
  const text = head.toString('latin1')
  return (
    text.startsWith('ID3') ||
    text.startsWith('fLaC') ||
    text.startsWith('OggS') ||
    text.startsWith('RIFF') ||
    text.slice(4, 8) === 'ftyp' ||
    text.startsWith('FLV') ||
    (head[0] === 0xff && (head[1] & 0xe0) === 0xe0) ||
    head.subarray(0, 4).toString('hex') === '1a45dfa3'
  )
}

export async function downloadTo(http: Transport, url: string, dest: string): Promise<string> {
  const { dirname } = await import('node:path')
  const { mkdir, rename, rm } = await import('node:fs/promises')
  const { createWriteStream } = await import('node:fs')
  const { pipeline } = await import('node:stream/promises')
  const { Transform } = await import('node:stream')
  const { randomUUID } = await import('node:crypto')
  await mkdir(dirname(dest), { recursive: true })
  const stop = new AbortController()
  const limit = 400 * 1024 * 1024
  async function download(channel: 'direct' | 'proxy') {
    const file = dest + '.' + randomUUID() + '.part'
    try {
      const response = await fetchRace(
        http,
        url,
        {
          headers: { 'user-agent': UA, referer: 'https://www.bilibili.com/' },
          signal: stop.signal,
        },
        { channels: [channel], timeoutMs: 300000, readBody: false },
      )
      if (!response.body) throw Error('下载没有返回内容')
      let length = 0
      let header = Buffer.alloc(0)
      const check = new Transform({
        transform(chunk: Buffer, _enc, done) {
          length += chunk.length
          if (length > limit) return done(Error('媒体文件超过 400 MiB'))
          if (header.length < 16) {
            header = Buffer.concat([header, chunk.subarray(0, 16 - header.length)])
            if (header.length === 16 && !mediaHeader(header))
              return done(Error('响应并非音频或视频'))
          }
          done(null, chunk)
        },
      })
      await pipeline(
        response.body as unknown as AsyncIterable<Uint8Array>,
        check,
        createWriteStream(file, { flags: 'wx' }),
        { signal: stop.signal },
      )
      if (length < 16) throw Error('媒体内容不完整')
      return file
    } catch (error) {
      await rm(file, { force: true })
      throw error
    }
  }
  const downloads = [download('direct')]
  if (typeof http.apifox === 'function') downloads.push(download('proxy'))
  try {
    const file = await Promise.any(downloads)
    stop.abort()
    await rename(file, dest)
    return dest
  } finally {
    stop.abort()
    for (const result of await Promise.allSettled(downloads)) {
      if (result.status === 'fulfilled') await rm(result.value, { force: true })
    }
  }
}
