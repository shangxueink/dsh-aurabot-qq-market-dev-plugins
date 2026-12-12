import { h } from 'aurabot'
import type { Ctx } from 'aurabot'
import type { Player } from './steam.js'

type Browser = {
  newPage(): Promise<{
    setContent(html: string): Promise<void>
    screenshot(options: object): Promise<Uint8Array>
  }>
  close(): Promise<void>
}
const escape = (s: string) =>
  s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')

async function avatar(ctx: Ctx, url: string) {
  if (!/^https:\/\/avatars\.(?:[\w-]+\.)?steamstatic\.com\/[a-f0-9]+(?:_medium)?\.jpg$/i.test(url))
    return ''
  const r = await ctx.http!.fetch(url, { signal: AbortSignal.timeout(4000), redirect: 'error' })
  const size = Number(r.headers.get('content-length'))
  if (!r.ok || !size || size > 250000 || !r.headers.get('content-type')?.startsWith('image/jpeg'))
    return ''
  return 'data:image/jpeg;base64,' + Buffer.from(await r.arrayBuffer()).toString('base64')
}
export async function render(ctx: Ctx, player: Player, headline: string, detail: string) {
  if (ctx.config.broadcastWithImage === false || !ctx.puppeteer) return
  const src = await avatar(ctx, player.avatar).catch(() => '')
  const browser = await ctx.puppeteer.launch<Browser>({ headless: true })
  try {
    const page = await browser.newPage()
    const color = player.game ? '#a3db83' : '#7fc8fa'
    await page.setContent(`<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"><style>
    *{box-sizing:border-box}body{margin:0;width:640px;height:190px;padding:24px 30px;background:linear-gradient(120deg,#15202e,#254967);font:18px "Microsoft YaHei",sans-serif;color:#e9f4ff;border-left:6px solid ${color}}
    header{display:flex;align-items:center;gap:16px}img,b{width:48px;height:48px;border-radius:10px;line-height:48px;text-align:center;background:#3b5567;color:${color}}
    strong{flex:1;font-size:22px}span{color:${color};font-size:15px;letter-spacing:2px}p{margin:14px 0 6px;font-size:29px;font-weight:bold}footer{color:#bfd3e2}
    strong,p,footer{overflow:hidden;white-space:nowrap;text-overflow:ellipsis}</style>
    <header>${src ? '<img src="' + src + '">' : '<b>▶</b>'}<strong>${escape(player.name)}</strong><span>STEAM</span></header>
    <p>${escape(headline)}</p><footer>${escape(detail)}</footer>`)
    const png = await page.screenshot({
      type: 'png',
      clip: { x: 0, y: 0, width: 640, height: 190 },
    })
    return h.image('data:image/png;base64,' + Buffer.from(png).toString('base64'))
  } finally {
    await browser.close()
  }
}
