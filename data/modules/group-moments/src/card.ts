import { h, type Ctx } from 'aurabot'

export type Line = { id: string; uid: string; name: string; text: string; at: number }
type Browser = {
  newPage(): Promise<{
    setViewport(options: object): Promise<void>
    setContent(html: string): Promise<void>
    $(selector: string): Promise<{ screenshot(options: object): Promise<Uint8Array> } | null>
  }>
  close(): Promise<void>
}
const escape = (value: string) =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
const clock = (time: number) => new Date(time).toTimeString().slice(0, 5)
const colors = ['#537ae7', '#de7858', '#9f6bc5', '#269e91', '#c35b83', '#467992']

export function layout(lines: Line[], room: string) {
  const speakers = [...new Set(lines.map((l) => l.uid))]
  const messages = lines
    .map((l, i) => {
      const idx = speakers.indexOf(l.uid)
      const same = i > 0 && l.uid === lines[i - 1].uid && l.at - lines[i - 1].at < 60000
      const avatar = escape(Array.from(l.name)[0] || '?')
      return `<article class="${same ? 'continued' : ''}">
      <div class="avatar" style="background:${colors[idx]}">${avatar}</div>
      <div class="message"><div class="by">${escape(l.name)}<time>${clock(l.at)}</time></div>
      <div class="bubble">${escape(l.text)}</div></div></article>`
    })
    .join('')
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<style>
*{box-sizing:border-box}body{margin:0;font:15px/1.52 "Microsoft YaHei",system-ui,sans-serif;color:#18202e}
main{width:390px;background:linear-gradient(#f4f7fb,#e9eef6)}
header{background:#ffffffdb;border-bottom:1px solid #dce2ed}
.status,nav,footer{display:flex;align-items:center;justify-content:space-between}
.status{padding:10px 22px 2px;font:600 14px Arial}
svg{fill:currentColor}nav{padding:10px 16px 14px;gap:14px}nav b{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:17px}
section{padding:2px 17px 23px}article{display:flex;gap:10px;margin-top:17px}
.avatar{flex:none;width:39px;height:39px;border-radius:50%;text-align:center;font:bold 19px/39px "Microsoft YaHei",sans-serif;color:white;box-shadow:inset 0 -9px 18px #00165b16}
.message{min-width:0;max-width:280px}.by{font-size:13px;color:#55647b;padding:0 3px 5px;overflow-wrap:anywhere}time{margin-left:8px;font:12px Arial;color:#78879e}
.bubble{padding:10px 14px;white-space:pre-wrap;overflow-wrap:anywhere;background:white;box-shadow:0 2px 6px #1d35540c;border-radius:5px 16px 16px 16px;font-size:17px}
.continued{margin-top:5px}.continued .avatar{visibility:hidden}.continued .by{display:none}
footer{margin:0 18px;border-top:1px solid #d5ddeb;padding:12px 0;color:#60718b;font-size:12px}
small{display:block;margin:auto;width:114px;height:4px;background:#263446;border-radius:5px}aside{padding-bottom:8px}
</style><main><header><div class="status">${clock(lines.at(-1)!.at)}
<svg width="63" height="14" viewBox="0 0 63 14"><path d="M0 13v-4h3v4zm5 0V6h3v7zm5 0V3h3v10zm5 0V1h3v12zM21 5q8-8 16 0l-8 8z"/><rect x="41" y="2" width="19" height="10" rx="2" fill="none" stroke="currentColor"/><path d="M43 4h13v6H43zm18 1h2v4h-2z"/></svg></div>
<nav><svg width="20" height="22"><path d="M15 2 5 11l10 9" stroke="currentColor" stroke-width="2" fill="none"/></svg>
<b>${escape(room || '群聊')}</b><strong>•••</strong></nav></header>
<section>${messages}</section><footer><span>群聊摘录 · ${lines.length} 条原话</span><span>${new Date(lines[0].at).toLocaleDateString('zh-CN')}</span></footer><aside><small></small></aside></main></html>`
}
export async function capture(ctx: Ctx, lines: Line[], room: string) {
  if (!ctx.puppeteer) throw Error('浏览器服务未启用')
  const browser = await ctx.puppeteer.launch<Browser>({
    headless: true,
    timeout: 12000,
    protocolTimeout: 15000,
  })
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 390, height: 840, deviceScaleFactor: 2 })
    await page.setContent(layout(lines, room))
    const el = await page.$('main')
    if (!el) throw Error('截图区域不存在')
    const png = await el.screenshot({ type: 'png' })
    return h.image('data:image/png;base64,' + Buffer.from(png).toString('base64'))
  } finally {
    await browser.close().catch(() => ctx.logger.warn('群聊截图浏览器关闭失败'))
  }
}
