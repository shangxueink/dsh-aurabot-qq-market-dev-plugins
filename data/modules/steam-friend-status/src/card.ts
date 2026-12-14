import { readFileSync } from 'node:fs'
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

const width = 300
const height = 68
let background: string
let fallback: string

export async function render(ctx: Ctx, player: Player, previousGame: string) {
  if (ctx.config.broadcastWithImage === false) return
  const puppeteer = ctx.puppeteer
  if (!puppeteer) throw Error('浏览器服务未启用')
  background ??=
    'data:image/png;base64,' +
    readFileSync(new URL('../assets/gaming.png', import.meta.url), 'base64')
  let src = await avatar(ctx, player.avatar).catch(() => '')
  if (!src) {
    fallback ??=
      'data:image/jpeg;base64,' +
      readFileSync(new URL('../assets/unknown_avatar.jpg', import.meta.url), 'base64')
    src = fallback
  }
  const status = !player.game ? '停止玩' : previousGame ? '现在玩' : '正在玩'
  const game = player.game || previousGame
  const browser = await puppeteer.launch<Browser>({
    headless: true,
    timeout: 12000,
    protocolTimeout: 15000,
  })
  try {
    const page = await browser.newPage()
    await page.setContent(`<!doctype html>
<html lang="zh-CN">
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
<style>
  * { box-sizing: border-box }
  body { margin: 0 }
  .card {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px;
    width: ${width}px;
    height: ${height}px;
    border-radius: 4px;
    background: #10151b url("${background}") right center / 100.8% auto no-repeat;
    color: #c1c6cf;
    font: 14px/20px "Noto Sans SC", "Microsoft YaHei", "PingFang SC", sans-serif;
  }
  img {
    width: 52px;
    height: 52px;
    flex: none;
    border: 2px solid ${player.game ? '#90b93b' : '#57cbde'};
    object-fit: cover;
    object-position: center top;
    background: #202328;
  }
  main { min-width: 0 }
  .name, .game { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-weight: 500 }
  .name { color: #57cbde; margin-bottom: 2px }
  .status { display: flex; gap: 4px; white-space: nowrap }
  .game { color: #90b93b }
</style>
<body>
<section class="card">
  <img src="${src}" alt="">
  <main>
    <div class="name">${escape(player.name || player.steamId)}</div>
    <div class="status">${status}<span class="game">${escape(game)}</span></div>
  </main>
</section>
</body>
</html>`)
    const png = await page.screenshot({
      type: 'png',
      omitBackground: true,
      clip: { x: 0, y: 0, width, height },
    })
    return h.image('data:image/png;base64,' + Buffer.from(png).toString('base64'))
  } finally {
    await browser.close().catch(() => ctx.logger.warn('Steam 卡片渲染后关闭浏览器失败。'))
  }
}
