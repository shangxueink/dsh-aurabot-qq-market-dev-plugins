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

async function portrait(ctx: Ctx, url: string) {
  const src = await avatar(ctx, url).catch(() => '')
  if (src) return src
  return (fallback ??=
    'data:image/jpeg;base64,' +
    readFileSync(new URL('../assets/unknown_avatar.jpg', import.meta.url), 'base64'))
}

async function screenshot(ctx: Ctx, html: string, width: number, height: number) {
  const puppeteer = ctx.puppeteer
  if (!puppeteer) throw Error('浏览器服务未启用')
  const browser = await puppeteer.launch<Browser>({
    headless: true,
    timeout: 12000,
    protocolTimeout: 15000,
  })
  try {
    const page = await browser.newPage()
    await page.setContent(html)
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

export async function render(ctx: Ctx, player: Player, previousGame: string) {
  if (ctx.config.broadcastWithImage === false) return
  background ??=
    'data:image/png;base64,' +
    readFileSync(new URL('../assets/gaming.png', import.meta.url), 'base64')
  const src = await portrait(ctx, player.avatar)
  const status = !player.game ? '停止玩' : previousGame ? '现在玩' : '正在玩'
  const game = player.game || previousGame
  return screenshot(
    ctx,
    `<!doctype html>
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
</html>`,
    width,
    height,
  )
}

export function friend(name: string, player?: Player) {
  const base = { name, avatar: player?.avatar || '' }
  if (!player?.visible)
    return {
      ...base,
      kind: 'unknown',
      group: '状态未知',
      detail: player ? '资料未公开' : '暂时无法查询',
    }
  if (player.game)
    return { ...base, kind: 'game', group: player.game, detail: '正在玩 ' + player.game }
  if (player.online) {
    const status = ['', '在线', '忙碌', '离开', '打盹', '想交易', '想玩游戏']
    return { ...base, kind: 'online', group: '在线好友', detail: status[player.state] || '在线' }
  }
  const mins = Math.floor((Date.now() / 1000 - player.lastSeen) / 60)
  const ago =
    mins < 1
      ? '刚刚'
      : mins < 60
        ? mins + ' 分钟前'
        : mins < 1440
          ? Math.floor(mins / 60) + ' 小时前'
          : Math.floor(mins / 1440) + ' 天前'
  const detail = player.lastSeen > 0 && mins >= 0 ? '上次在线 ' + ago : '离线'
  return { ...base, kind: 'offline', group: '离线', detail }
}

type Friend = ReturnType<typeof friend>
export function friendPages(friends: Friend[]) {
  const kinds = ['game', 'online', 'offline', 'unknown']
  friends.sort(
    (a, b) =>
      kinds.indexOf(a.kind) - kinds.indexOf(b.kind) ||
      a.group.localeCompare(b.group, 'zh-CN') ||
      a.name.localeCompare(b.name, 'zh-CN'),
  )
  const pages: Friend[][] = []
  for (let i = 0; i < friends.length; i += 24) pages.push(friends.slice(i, i + 24))
  return pages
}

export async function renderFriends(ctx: Ctx, list: Friend[], title: string) {
  if (!ctx.puppeteer) throw Error('浏览器服务未启用')
  const photos: string[] = []
  for (let i = 0; i < list.length; i += 6)
    photos.push(...(await Promise.all(list.slice(i, i + 6).map((f) => portrait(ctx, f.avatar)))))
  let groups = 0
  const rows = list
    .map((f, i) => {
      const same = (other: Friend) => other?.kind === f.kind && other.group === f.group
      let heading = ''
      if (!same(list[i - 1])) {
        groups++
        heading = `<h2><span>${escape(f.group)}</span><small>(${list.filter(same).length})</small></h2>`
      }
      return `${heading}<article class="${f.kind}"><img src="${photos[i]}">
      <div><b>${escape(f.name)}</b><span>${escape(f.detail)}</span></div></article>`
    })
    .join('')
  return screenshot(
    ctx,
    `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
<style>
*{box-sizing:border-box}
body{width:450px;margin:0;background:#1d1f23;color:#dce4ec;font:16px/1.3 "Microsoft YaHei","Noto Sans SC",sans-serif}
header,h2,article{display:flex;align-items:center}
header{height:70px;padding:0 18px;background:linear-gradient(120deg,#25415a,#18212b 86%);border-top:2px solid #499bc4;justify-content:space-between;font-size:20px}
header span{color:#90bdd9;font-size:14px}
main{padding:0 16px 14px}
h2{height:45px;margin:0;gap:9px;font-size:17px;font-weight:500;border-top:1px solid #383c43}
h2:first-child{border:0}
small{color:#98a5b3;font-size:13px}
article{height:60px;gap:12px;padding:0 4px;--accent:#8d969f;--name:#b3bac1}
.game{--accent:#a0cb57;--name:#dcf5aa;padding-left:24px}
.online{--accent:#54b4de;--name:#77d5ff}
img{width:45px;height:45px;object-fit:cover;object-position:center top;border-right:3px solid var(--accent)}
.offline img,.unknown img{opacity:.58}
div{min-width:0;flex:1}
span,b{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
b{color:var(--name);font-size:17px;font-weight:500}
article span{font-size:14px;color:var(--accent);margin-top:2px}
</style><header>Steam 好友列表<span>${escape(title)}</span></header><main>${rows}</main></html>`,
    450,
    84 + groups * 45 + list.length * 60,
  )
}
