import { h, type Ctx } from 'aurabot'
import type { createShop } from './shop.js'

type Shop = Awaited<ReturnType<ReturnType<typeof createShop>>>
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

export async function render(ctx: Ctx, shop: Shop) {
  if (!ctx.puppeteer) return
  const rows = shop.items
    .map(
      ({ name, price, limit }, i) =>
        '<li><i>' +
        String(i + 1).padStart(2, '0') +
        '</i><strong>' +
        escape(name) +
        '</strong><b>' +
        (price ? escape(price) + '<small> 洛克贝</small>' : '—') +
        '</b><span>' +
        (limit ? '限购 ' + escape(limit) : '—') +
        '</span></li>',
    )
    .join('')
  const browser = await ctx.puppeteer.launch<Browser>({
    headless: true,
    timeout: 12000,
    protocolTimeout: 15000,
  })
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 660, height: 200, deviceScaleFactor: 1.5 })
    await page.setContent(
      `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline'">
<style>
*{box-sizing:border-box}
body{margin:0;padding:20px;color:#193e3b;background:#f5efdc;font:20px/1.45 "Microsoft YaHei","Noto Sans CJK SC",sans-serif}
main{border-radius:22px;overflow:hidden;background:#fffdf5;border:1px solid #e0d9c3}
header{padding:26px 30px;color:#fff9db;background:radial-gradient(circle at 87% 132%,#418273 0 23%,transparent 23.4%),radial-gradient(circle at 97% 93%,#31665c 0 29%,transparent 29.4%),#174d47;position:relative}
header:after{content:"✦";position:absolute;right:54px;top:22px;font-size:80px;color:#f6d282}
h1{font-size:35px;letter-spacing:3px;margin:3px 0 7px}
header small{color:#f1cc85;letter-spacing:3px;font-weight:bold}
time{font-size:18px;color:#d9ede4}
ul{list-style:none;padding:0 22px;margin:6px 0}
li{display:grid;grid-template-columns:36px 1fr 167px 98px;gap:9px;align-items:center;padding:17px 2px;border-bottom:1px dashed #dedcca;overflow-wrap:anywhere}
li:last-child{border:none}
i{font:bold 17px monospace;color:#8d9d88}
b{text-align:right;color:#a15b18;font-variant-numeric:tabular-nums}
b small{font-weight:400;font-size:15px}
span{font-size:16px;background:#edf2e7;padding:6px;border-radius:9px;text-align:center}
footer{font-size:15px;color:#6b796b;text-align:center;margin:14px 0 0}
</style><main><header><small>洛克王国 · 本轮在售</small><h1>远行商人</h1>
<time>${escape(shop.period)} 北京时间</time></header><ul>${rows}</ul></main>
<footer>共 ${shop.items.length} 种商品　·　商品与价格以游戏内为准</footer></html>`,
      { timeout: 8000 },
    )
    const png = await page.screenshot({ type: 'png', fullPage: true })
    return h.image('data:image/png;base64,' + Buffer.from(png).toString('base64'))
  } finally {
    await browser.close()
  }
}
