import type { Ctx } from 'aurabot'

const origin = 'https://arkmeng.cn'
const backup = 'https://www.onebiji.com/hykb_tools/comm/lkwgmerchant/preview.php?id=1&immgj=0'
export const defaults = ['08:05', '12:05', '16:05', '20:05']
export function clock(now: number) {
  const local = new Date(now + 8 * 3600000)
  const hour = local.getUTCHours()
  const start = hour - (hour % 4)
  const date = local.toISOString().slice(0, 10)
  const midnight = Date.parse(date + 'T00:00:00+08:00')
  return {
    date,
    midnight,
    end: midnight + (start + 4) * 3600000,
    minute: hour * 60 + local.getUTCMinutes(),
    index: (start - 4) / 4,
    key: date + '-' + start,
    label: String(start).padStart(2, '0') + ':00–' + (start + 4) + ':00',
  }
}
type Row = Record<string, unknown>
type Item = {
  name: string
  price: string
  limit: string
  kind: string
  icon: string
  start: number
  end: number
}
const clean = (s: unknown) =>
  String(s ?? '')
    .replace(/<[^>]*>/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60)
function item(p: Row, activity: Row = {}): Item {
  const name = p.name ?? p.goodsName ?? p.title ?? p.nm
  const price = p.price ?? p.pr ?? p.shop_price
  const limit = p.limit ?? p.limited ?? p.buy_limit
  return {
    name: clean(name),
    kind: clean(p.kind ?? p.type),
    icon: String(p.icon_url || p.icon || p.image || p.img || '')
      .trim()
      .replaceAll('&amp;', '&'),
    start: ms(p.startTime ?? p.start_time) || ms(activity.startTime ?? activity.start_time) || 0,
    end: ms(p.endTime ?? p.end_time) || ms(activity.endTime ?? activity.end_time) || 0,
    price: clean(price)
      .replace(/^价格\s*[:：]?\s*/, '')
      .replace(/[wW]$/, '万'),
    limit: clean(limit).replace(/^限购\s*/, ''),
  }
}
const ms = (v: unknown) => (Number(v) < 1e12 ? Number(v) * 1000 : Number(v))
const rows = (value: unknown): Row[] =>
  Array.isArray(value) ? value.filter((v) => v && typeof v === 'object') : []
function validAt(row: Row, now: number) {
  const start = ms(row.startTime ?? row.start_time),
    end = ms(row.endTime ?? row.end_time)
  return (!start || start <= now) && (!end || now < end)
}
export function parseShop(result: Row, now: number) {
  const data = (result.data ?? result) as Row
  if (result._source === 'pending' || data._source === 'pending') return []
  const activities = rows(data.merchantActivities)
  const products = (list: Row[], activity?: Row) =>
    list
      .filter((p) => validAt(p, now))
      .map((p) => item(p, activity))
      .filter((p) => p.name)
  return activities.some((a) => Array.isArray(a.get_props))
    ? activities.filter((a) => validAt(a, now)).flatMap((a) => products(rows(a.get_props), a))
    : products(rows(data.items ?? activities))
}
export function parsePage(html: string, now: number) {
  const round = clock(now)
  const server = ms(html.match(/\bserverNow\s*=\s*(\d+)/)?.[1])
  const index = Number(html.match(/\bvar\s+index\s*=\s*(\d+)/)?.[1])
  if (!server || clock(server).key !== round.key || index !== round.index) return []
  const found: Item[] = []
  for (const [, attrs, body] of html.matchAll(/<li\b([^>]*)>([\s\S]*?)<\/li>/gi)) {
    const classes = attrs.match(/\bclass=["']([^"']+)/)?.[1]?.split(/\s+/)
    const end = ms(attrs.match(/\bdata-time=["'](\d+)/)?.[1])
    if (!classes?.includes('show_' + index) || (end && end <= now)) continue
    const name = body.match(/class=["']shop_name["'][^>]*>([^<]+)/)?.[1]
    const price = body.match(/class=["']shop_price["'][^>]*>([^<]+)/)?.[1]
    const limit = body.match(/<em[^>]*>限购\s*([^<]+)/)?.[1]
    if (!name) continue
    const info = attrs.match(/\bshowShopinfo\(\s*'([^']*)'\s*,\s*'[^']*'\s*,\s*'([^']*)'/i)
    const image = body.match(
      /<div\b[^>]*class=["'][^"']*\bgitem\b[^"']*["'][^>]*>[\s\S]*?<img\b[^>]*\ssrc=["']([^"']+)["']/i,
    )
    const slots = classes.flatMap((cls) =>
      /^show_[1-4]$/.test(cls) ? [Number(cls.slice(-1))] : [],
    )
    const startTime = round.midnight + (Math.min(...slots) + 1) * 4 * 3600000
    const endTime = end || round.midnight + (Math.max(...slots) + 2) * 4 * 3600000
    found.push(
      item({
        name,
        price,
        limit,
        icon: info?.[1] || image?.[1],
        kind: info?.[2],
        startTime,
        endTime,
      }),
    )
  }
  return found
}
export function createShop(ctx: Ctx) {
  const request = async (url: string, init?: RequestInit) => {
    const response = await ctx.http!.fetch(url, { ...init, signal: AbortSignal.timeout(8500) })
    if (!response.ok) throw Error('HTTP ' + response.status)
    return response
  }
  async function arkmeng() {
    const headers = { Origin: origin, Referer: origin + '/merchant' }
    const guest = await request(origin + '/api/web-auth/guest', { method: 'POST', headers })
    const { token } = (await guest.json()) as { token?: string }
    if (!token) throw Error('未取得访客凭证')
    const res = await request(origin + '/api/server-function', {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({ name: 'merchant', data: {} }),
    })
    const { result } = (await res.json()) as { result: Row }
    return parseShop(result, Date.now())
  }
  async function onebiji() {
    return parsePage(await (await request(backup)).text(), Date.now())
  }
  async function load() {
    const round = clock(Date.now())
    if (round.index < 1) throw Error('当前不在商店营业时段')
    const sources =
      ctx.config.preferredSource === 'onebiji' ? [onebiji, arkmeng] : [arkmeng, onebiji]
    for (const source of sources) {
      try {
        const items = await source()
        const fetchedAt = Math.floor(Date.now() / 1000) * 1000
        if (!items.length || clock(fetchedAt).key !== round.key) continue
        const lines = items.map(({ name, price, limit }) =>
          [name, price && price + ' 洛克贝', limit && '限购 ' + limit].filter(Boolean).join(' · '),
        )
        return {
          key: round.key,
          fetchedAt,
          source: source === onebiji ? ('onebiji' as const) : ('arkmeng' as const),
          items: [...new Map(items.map((row, i) => [lines[i], row])).values()],
          text: [
            '洛克王国 · 远行商人',
            round.date + ' ' + round.label + '（北京时间）',
            ...new Set(lines),
          ].join('\n'),
        }
      } catch {
        ctx.logger.warn('远行商人数据源暂时不可用：' + source.name)
      }
    }
    throw Error('暂时没有可确认的本轮商品')
  }
  const pending = new Map<string, ReturnType<typeof load>>()
  return () => {
    const key = JSON.stringify([ctx.profileId, ctx.botScope?.().key])
    if (!pending.has(key)) pending.set(key, load().finally(() => pending.delete(key)))
    return pending.get(key)!
  }
}
