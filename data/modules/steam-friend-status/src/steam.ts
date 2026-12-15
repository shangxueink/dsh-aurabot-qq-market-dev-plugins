import type { Ctx } from 'aurabot'

const offset = 76561197960265728n
const maxAccount = 4294967295n
const profile =
  /^(?:https?:\/\/)?(?:www\.)?steamcommunity\.com\/(profiles|id)\/([a-z0-9_-]{1,64})\/?(?:[?#][^\s]*)?$/i
export class Problem extends Error {}
export function identity(input: string) {
  const source = input.trim()
  const match = profile.exec(source)
  if (match?.[1].toLowerCase() === 'id') return { vanity: match[2].toLowerCase() }
  const raw = match?.[2] ?? source
  if (/^\d{1,17}$/.test(raw)) {
    const number = BigInt(raw)
    if (number > offset && number <= offset + maxAccount) return { steamId: String(number) }
    if (!match && number > 0n && number <= maxAccount) return { steamId: String(offset + number) }
  }
  throw new Problem('请提供数字好友码、SteamID64 或 steamcommunity.com 的个人主页链接。')
}
const links =
  /(?<![\w./@-])(?:https?:\/\/)?(?:www\.)?steamcommunity\.com\/(profiles|id)\/([\w-]+)(?![\w-])/gi
export function mentionsGroup(text: string, groupId: string, input: string) {
  return (
    /^[\w-]{1,128}$/.test(groupId) &&
    text
      .replace(links, ' ')
      .replace(input, ' ')
      .split(/[^\w-]+/)
      .includes(groupId)
  )
}
export function verifyInput(input: string, text: string) {
  const parsed = identity(input)
  const url = input.match(profile)
  if (!url) {
    const body = text
      .replace(links, ' ')
      .replace(/(?:群号|群聊|群组|群|group(?:\s*id)?)\s*[:：#为是]?\s*\d+/gi, ' ')
    if (!body.split(/[^\w-]+/).includes(input))
      throw new Problem('请使用原消息中明确给出的 Steam 好友码或 SteamID64，不能使用群号。')
  } else {
    if (
      !Array.from(text.matchAll(links)).some(
        (m) =>
          m[1].toLowerCase() === url[1].toLowerCase() &&
          m[2].toLowerCase() === url[2].toLowerCase(),
      )
    )
      throw new Problem('请原样使用用户消息里的 Steam 个人主页。')
  }
  return parsed
}

export type Player = {
  steamId: string
  name: string
  game: string
  gameId: string
  avatar: string
  visible: boolean
  online: boolean
  state: number
  lastSeen: number
}
type RawPlayer = {
  steamid: string
  personaname: string
  communityvisibilitystate: number
  personastate: number
  lastlogoff?: number
  gameextrainfo?: string
  gameid?: string
  avatarmedium?: string
}
function clean(s: unknown) {
  return typeof s === 'string'
    ? s
        .replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, ' ')
        .trim()
        .slice(0, 150)
    : ''
}
export function steam(ctx: Ctx) {
  async function get<T>(action: string, params: Record<string, string>): Promise<T> {
    const key = String(ctx.config.SteamApiKey ?? '').trim()
    if (!key)
      throw new Problem('请先在 Steam 好友状态订阅的配置页填写 Steam Web API Key，不要发到群里。')
    const url =
      'https://api.steampowered.com/ISteamUser/' + action + '/?' + new URLSearchParams(params)
    const res = await ctx.http!.fetch(url, {
      headers: { 'x-webapi-key': key },
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    })
    if (res.status === 401 || res.status === 403)
      throw new Problem('Steam 拒绝访问，请检查插件中的 API Key。')
    if (res.status === 429) throw new Problem('Steam 请求过于频繁，请稍后再试。')
    if (!res.ok) throw new Problem('Steam 暂时不可用，请稍后再试。')
    const body = (await res.json()) as { response?: T }
    if (!body?.response) throw new Problem('Steam 返回内容异常，请稍后再试。')
    return body.response
  }
  return {
    async resolve(vanity: string) {
      const data = await get<{ success: number; steamid?: string }>('ResolveVanityURL/v1', {
        vanityurl: vanity,
        url_type: '1',
      })
      if (data.success !== 1 || !data.steamid || !/^\d{17}$/.test(data.steamid))
        throw new Problem('找不到这个 Steam 个人主页，请核对链接或改用好友码。')
      return identity(data.steamid).steamId!
    },
    async players(ids: string[]) {
      const data = await get<{ players: RawPlayer[] }>('GetPlayerSummaries/v2', {
        steamids: ids.join(','),
      })
      if (!Array.isArray(data.players)) throw new Problem('Steam 未返回玩家列表。')
      const players = new Map<string, Player>()
      for (const p of data.players) {
        if (
          !ids.includes(p?.steamid) ||
          !clean(p.personaname) ||
          !Number.isInteger(p.communityvisibilitystate)
        )
          continue
        const gameId = clean(p.gameid)
        const game = clean(p.gameextrainfo) || (gameId ? '应用 ' + gameId : '')
        players.set(p.steamid, {
          steamId: p.steamid,
          name: clean(p.personaname),
          game,
          gameId,
          avatar: clean(p.avatarmedium),
          visible: p.communityvisibilitystate === 3,
          online: p.personastate > 0,
          state: p.personastate,
          lastSeen: Number(p.lastlogoff) || 0,
        })
      }
      return players
    },
  }
}
