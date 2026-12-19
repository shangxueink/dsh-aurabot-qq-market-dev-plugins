import type { Transport } from '../utils/fetch-race.js'
import { EmptyResponseError, fetchRace, raceFirst } from '../utils/fetch-race.js'

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36'

const FULL_METING_APIS = [
  'https://music.duanjinglin.com/api',
  'https://api.qijieya.cn/meting/',
  'https://meting.naihee.com/api',
]

export interface NeteaseCandidate {
  id: number
  name: string
  alias: string
  artists: string
  durationSec: number
  vip: boolean
}

export async function searchNetease(
  http: Transport,
  keyword: string,
  { limit = 5, proxy }: { limit?: number; proxy?: string } = {},
): Promise<NeteaseCandidate[]> {
  const url =
    'https://music.163.com/api/search/get/web' +
    `?csrf_token=&hlpretag=&hlposttag=&s=${encodeURIComponent(String(keyword))}` +
    `&type=1&offset=0&total=true&limit=${limit}`

  let text: string
  try {
    const res = await fetchRace(
      http,
      url,
      {
        headers: {
          'user-agent': UA,
          referer: 'https://music.163.com/',
          accept: 'application/json',
        },
      },
      {
        proxy,
        timeoutMs: 8000,
        validate: async (response) => {
          try {
            const json: any = await response.json()
            const songs = json && json.result && json.result.songs
            return Array.isArray(songs) && songs.length > 0
          } catch {
            return false
          }
        },
      },
    )
    text = await res.text()
  } catch (error) {
    if (error instanceof EmptyResponseError) return []
    throw error
  }

  let json: any
  try {
    json = JSON.parse(text)
  } catch {
    throw new Error('网易云搜索返回了非 JSON 内容')
  }
  if (json && json.code && Number(json.code) !== 200) {
    throw new Error(`网易云搜索返回 ${json.code}${json.msg ? '：' + json.msg : ''}`)
  }

  const songs = (json && json.result && json.result.songs) || []
  return songs.map((song: any) => ({
    id: Number(song.id),
    name: String(song.name || ''),
    alias: (song.alias || song.alia || []).join(' '),
    artists: (song.artists || song.ar || [])
      .map((artist: any) => artist.name)
      .filter(Boolean)
      .join(' / '),
    durationSec: Math.round(Number(song.duration || song.dt || 0) / 1000),
    vip: song.fee === 1 || song.fee === 4,
  }))
}

function parseUrlText(text: string): string {
  const trimmed = String(text || '').trim()
  if (!trimmed) return ''
  try {
    const direct = new URL(trimmed)
    if (direct.protocol === 'http:' || direct.protocol === 'https:') return trimmed
  } catch {}
  try {
    const json = JSON.parse(trimmed)
    const raw = typeof json === 'string' ? json : json && json.url
    if (typeof raw === 'string' && raw.trim()) {
      const parsed = new URL(raw.trim())
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return raw.trim()
    }
  } catch {}
  return ''
}

async function askMeting(http: Transport, api: string, id: number | string): Promise<string> {
  const base = String(api || '')
    .trim()
    .replace(/\/+$/, '')
  const target = `${base}?server=netease&type=url&id=${encodeURIComponent(String(id))}`
  const res = await fetchRace(
    http,
    target,
    { headers: { 'user-agent': UA } },
    { channels: ['direct'], timeoutMs: 6000, readBody: false },
  )
  const contentType = String(res.headers.get('content-type') || '').toLowerCase()
  if (contentType.startsWith('audio/') || contentType.includes('application/octet-stream')) {
    await res.body?.cancel()
    return target
  }
  const parsed = parseUrlText(await res.text())
  if (!parsed) throw new Error('没有拿到直链')
  return parsed
}

function extOf(url: string): string {
  const match = String(url).match(/\.(mp3|m4a|aac|flac|wav|ogg)(?:$|\?)/i)
  return match ? match[1].toLowerCase() : 'mp3'
}

export async function songUrlNetease(http: Transport, id: number | string): Promise<{ url: string; type: string }> {
  try {
    const url = await raceFirst(
      FULL_METING_APIS.map((api) => () => askMeting(http, api, id)),
      (value) => Boolean(value),
    )
    return { url, type: extOf(url) }
  } catch {
    return { url: '', type: 'mp3' }
  }
}
