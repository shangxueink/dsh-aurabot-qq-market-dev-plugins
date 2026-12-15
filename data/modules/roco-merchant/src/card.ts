import { toUSVString } from 'node:util'
import { h, type Ctx } from 'aurabot'
import { clock, type createShop } from './shop.js'

type Shop = Awaited<ReturnType<ReturnType<typeof createShop>>>
type Item = Shop['items'][number]
type Browser = {
  newPage(): Promise<{
    setViewport(size: object): Promise<void>
    setContent(html: string, options: object): Promise<void>
    screenshot(options: object): Promise<Uint8Array>
  }>
  close(): Promise<void>
}

const escape = (s: string) =>
  s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
const pad = (n: number) => String(n).padStart(2, '0')
function duration(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(pad)
    .join(':')
}
function priceLabel(price: string) {
  const match = /^(\d+(?:\.\d+)?)(万?)$/.exec(price)
  if (!match) return price
  return (Number(match[1]) * (match[2] ? 10000 : 1)).toLocaleString('zh-CN')
}

const hosts = new Set([
  'arkmeng.cn',
  'patchwiki.biligame.com',
  'img.71acg.net',
  'res.3839pic.com',
  'www.onebiji.com',
])
function iconUrl(icon: string, source: Shop['source']) {
  if (!icon) return
  const base = source === 'onebiji' ? 'https://www.onebiji.com' : 'https://arkmeng.cn'
  if (!URL.canParse(icon, base)) return
  const url = new URL(icon, base)
  if (
    !hosts.has(url.hostname) ||
    url.port ||
    url.username ||
    url.password ||
    !['https:', 'http:'].includes(url.protocol)
  )
    return
  url.protocol = 'https:'
  return url.href
}

async function asset(ctx: Ctx, url: string, deadline: AbortSignal, html = false) {
  const signal = AbortSignal.any([deadline, AbortSignal.timeout(3500)])
  const res = await ctx.http!.fetch(url, { signal, redirect: 'error' })
  const mime = res.headers.get('content-type')?.split(';')[0].trim().toLowerCase() || ''
  const max = 512 * 1024
  const valid = html ? mime === 'text/html' : /^image\/(png|webp|jpeg|gif)$/.test(mime)
  if (!res.ok || !res.body || !valid || Number(res.headers.get('content-length')) > max) {
    await res.body?.cancel()
    return
  }
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > max) {
      await reader.cancel()
      return
    }
    chunks.push(value)
  }
  if (!size) return
  const buffer = Buffer.concat(chunks)
  if (html) return buffer.toString('utf8')
  if (mime === 'image/png' && buffer.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') return
  if (mime === 'image/jpeg' && buffer.subarray(0, 3).toString('hex') !== 'ffd8ff') return
  if (mime === 'image/webp' && buffer.toString('ascii', 8, 12) !== 'WEBP') return
  if (mime === 'image/gif' && buffer.toString('ascii', 0, 3) !== 'GIF') return
  return 'data:' + mime + ';base64,' + buffer.toString('base64')
}

async function loadIcons(ctx: Ctx, shop: Shop) {
  const deadline = AbortSignal.timeout(9000)
  const pending = new Map<string, ReturnType<typeof asset>>()
  const get = (url: string, html = false) => {
    if (!pending.has(url))
      pending.set(
        url,
        asset(ctx, url, deadline, html).catch(() => undefined),
      )
    return pending.get(url)!
  }
  async function resolve({ name, icon }: Item) {
    const explicit = iconUrl(icon, shop.source)
    const key = encodeURIComponent(toUSVString(name))
    const fallback = new URL('https://arkmeng.cn/storage/files/图片/远行商人/' + key + '.png')
    const src = (explicit && (await get(explicit))) || (await get(fallback.href))
    if (src) return src
    if (!deadline.aborted && key !== '.' && key !== '..') {
      const page = await get('https://wiki.biligame.com/rocom/' + key, true)
      const url = page?.match(
        /class="rocom_item_page_img"[^>]*>\s*(?:<p>\s*)?<img\b[^>]*\ssrc="(https:\/\/patchwiki\.biligame\.com\/images\/rocom\/[^"]+)"/i,
      )?.[1]
      if (url) return get(url)
    }
  }
  const icons: (string | undefined)[] = []
  let next = 0
  async function worker() {
    while (next < shop.items.length && !deadline.aborted) {
      const i = next++
      icons[i] = await resolve(shop.items[i])
      if (!icons[i]) ctx.logger.warn('远行商人图标不可用，使用首字代替：' + shop.items[i].name)
    }
  }
  await Promise.all(Array.from({ length: Math.min(shop.items.length, 6) }, worker))
  return icons
}

function row(
  item: Item,
  i: number,
  src: string | undefined,
  round: ReturnType<typeof clock>,
  now: number,
) {
  const { name, price, limit, kind, start, end } = item
  const hhmm = (time: number) =>
    time === round.midnight + 86400000
      ? '24:00'
      : duration((time + 8 * 3600000) % 86400000).slice(0, 5)
  const period = start && end ? hhmm(start) + '-' + hhmm(end) : round.label.replace('–', '-')
  const detail = [kind && '类型：' + kind, limit && '限购：' + limit, '时段：' + period]
    .filter(Boolean)
    .join('  ')
  const cost = [
    price && '价格：' + priceLabel(price),
    '剩余：' + duration((end || round.end) - now),
  ]
    .filter(Boolean)
    .join('  ')
  const label = escape([...name][0] || '?')
  return `<li><div class="tile">${src ? `<img src="${src}" alt="${label.replaceAll('"', '&quot;')}">` : label}</div>
  <div><strong>${i + 1}. ${escape(name)}</strong><p>${escape(detail)}</p><p>${escape(cost)}</p></div></li>`
}

export async function render(ctx: Ctx, shop: Shop) {
  if (!ctx.puppeteer) return
  const icons = await loadIcons(ctx, shop)
  const { fetchedAt: now } = shop
  const round = clock(now)
  const rows = shop.items.map((item, i) => row(item, i, icons[i], round, now)).join('')
  const source = shop.source === 'onebiji' ? 'onebiji 页面源' : '洛克万事屋'
  const browser = await ctx.puppeteer.launch<Browser>({
    headless: true,
    timeout: 12000,
    protocolTimeout: 15000,
  })
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1280, height: 200, deviceScaleFactor: 1 })
    await page.setContent(
      `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none';img-src data:;style-src 'unsafe-inline'">
<style>
*{box-sizing:border-box}
body{margin:0;background:#f6f1df;color:#2f392f;border-radius:34px;font:23px/1.25 "Microsoft YaHei","Noto Sans CJK SC",sans-serif}
header{display:grid;grid-template-columns:683px 1fr;padding:34px 57px 0;height:185px;border-radius:34px;background:#4a7a45;color:#eaf4df}
h1{font-size:40px;line-height:52px;color:white;margin:0 0 16px}
header p{margin:0 0 14px}
aside{padding-top:16px}
ul{list-style:none;margin:0;padding:34px 40px 0;display:grid;gap:22px}
li{display:grid;grid-template-columns:92px minmax(0,1fr);gap:28px;align-items:center;min-height:131.5px;padding:10px 32px;background:#fffdf6;border:1.5px solid #d7cfb5;border-radius:26px;overflow-wrap:anywhere}
.tile{display:grid;place-items:center;width:92px;height:92px;background:#f2ecd8;border-radius:20px;box-shadow:inset 0 0 0 1.5px #d8ceb1;color:#8a7d58;font-weight:700;font-size:40px}
img{width:100%;height:100%;object-fit:contain}
li>div:last-child{position:relative;top:5px}
strong{display:block;font-size:31px;line-height:42px;margin-bottom:10px}
li p{margin:0;color:#5f695f;line-height:28px;white-space:pre-wrap}
li p:last-child{color:#9d6b2f}
footer{padding:46px 57px 19px;color:#777;font-size:20px}
</style><body><header><div><h1>远行商人</h1>
<p>${round.date}</p><p>第${round.index}轮 | 状态：open | 倒计时：${duration(round.end - now)}</p></div>
<aside><p>数据源：${source}</p><p>抓取时间：${round.date} ${duration(now - round.midnight)}</p></aside></header>
<ul>${rows}</ul><footer>Generated by AuraBot · 远行商人</footer></body></html>`,
      { timeout: 8000, waitUntil: 'load' },
    )
    const png = await page.screenshot({ type: 'png', fullPage: true, omitBackground: true })
    return h.image('data:image/png;base64,' + Buffer.from(png).toString('base64'))
  } finally {
    await browser.close()
  }
}
