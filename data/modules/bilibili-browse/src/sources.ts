import type { Ctx, PlatformPage } from 'aurabot'
import type { Video } from './video.js'
import { sites, activeSubscriptions, type Site } from './platforms.js'
import { readPlayerFrames } from './player.js'
import { describeCached, engineOf, type ReadOptions } from './reader.js'
import { frameCount, visionEnabled, type VideoEvidence } from './sampling.js'
export { subscriptions, type Site } from './platforms.js'

export function pickSite(input: unknown, ready: (site: Site | 'B站') => boolean = () => true) {
  const available = (activeSubscriptions(input) as (Site | 'B站')[]).filter(ready)
  return available[Math.floor(Math.random() * available.length)]
}

export function address(site: Site, term = '') {
  if (!term.trim()) return sites[site][0]
  const q = encodeURIComponent(term.trim().slice(0, 80))
  return {
    抖音: 'https://www.douyin.com/search/' + q,
    小红书: 'https://www.xiaohongshu.com/search_result?keyword=' + q,
    小黑盒: 'https://www.xiaoheihe.cn/app/search/list?q=' + q,
    红果短剧: 'https://hongguoduanju.com/search/' + q,
  }[site]
}
type Card = { title: string; desc: string; href: string }
export type Candidate = Video & VideoEvidence & {
  site?: Site
  url?: string
  comments?: string[]
}
const selectors = {
  抖音: '[data-e2e-vid],a[href*="/video/"],a[href*="modal_id="]',
  小红书: 'a[href*="/explore/"],a[href*="/discovery/item/"],a[href*="/search_result/"]',
  小黑盒: 'a[href*="/bbs/link/"]',
  红果短剧: 'a[href*="series_id="],a[href*="/player/"]',
}
const detailUrls = new WeakMap<Candidate, string>()
export function normalizeCards(site: Site, cards: Card[]) {
  const [home, pattern] = sites[site]
  const result: Candidate[] = []
  for (const c of cards) {
    if (!c.title || !URL.canParse(c.href)) continue
    const url = new URL(c.href)
    if (url.origin !== new URL(home).origin || url.username || url.password) continue
    if ((site === '红果短剧' && !url.pathname.startsWith('/player/')) || site === '抖音') {
      const id = url.searchParams.get(site === '抖音' ? 'modal_id' : 'series_id')
      if (id && /^\d+$/.test(id)) url.pathname = (site === '抖音' ? '/video/' : '/player/') + id
    }
    url.pathname = url.pathname.replace(/\/$/, '')
    if (!pattern.test(url.pathname)) continue
    const id = site === '红果短剧' ? url.pathname.slice('/player/'.length) : url.pathname.split('/').at(-1)
    const bvid = site + ':' + id
    if (result.some((v) => v.bvid === bvid)) continue
    const detail = new URL(url)
    detail.hash = ''
    for (const key of [...detail.searchParams.keys()])
      if (site !== '小红书' || !['xsec_token', 'xsec_source'].includes(key))
        detail.searchParams.delete(key)
    url.hash = ''
    url.search = ''
    const entry = {
      site,
      url: url.href,
      bvid,
      title: c.title,
      desc: c.desc || '',
      author: '',
      views: 0,
      aid: 0,
      published: 0,
      cover: '',
    }
    detailUrls.set(entry, detail.href)
    result.push(entry)
  }
  return result
}

export function linkedCard(site: Site, link: string) {
  if (!link.trim() || link.length > 4096) throw Error('请提供有效的详情链接')
  const [item] = normalizeCards(site, [{ href: link, title: site, desc: '' }])
  if (!item) throw Error('请提供' + site + '官网的视频或帖子详情链接，不支持短链或站外链接。')
  return item
}

async function cards(page: PlatformPage, site: Site, term: string) {
  await page.goto(address(site, term))
  await page.waitForSelector(selectors[site], { timeout: 6500 }).catch(() => {})
  const extract = String.raw`(() => {
    const nodes = document.querySelectorAll(${JSON.stringify(selectors[site])})
    return Array.from(nodes).slice(0, 300).map(a => {
      const id = a.getAttribute('data-e2e-vid')
      const row = a.closest('article,li,section,[class*="card"],.bbs-home__content-item') || a.parentElement || a
      const desc = (row.innerText || '').trim().slice(0,500)
      const lines = (a.innerText || '').split(/\n+/).map(t=>t.trim()).filter(Boolean)
      const lv = lines.findIndex(t=>/^Lv\.\d+/.test(t))
      const title = (lv>=0 ? lines[lv+1] : '') || a.getAttribute('aria-label')?.replace(/^查看/,'') ||
        a.title || row.querySelector('[class*="title"]')?.innerText || a.querySelector('img')?.alt ||
        lines.find(s=>!/^\d+$/.test(s)) || desc.split(/\n+/).find(s=>!/^\d+$/.test(s)) || ''
      return {href: id && /^\d+$/.test(id) ? location.origin+'/video/'+id : a.href,
        title:title.trim().slice(0,120),desc}
    })
  })()`
  for (let attempt = 0; ; attempt++) {
    try {
      const list = await page.evaluate<Card[]>(extract)
      return normalizeCards(site, list)
    } catch (e) {
      if (attempt >= 2 || !/context was destroyed|detached|navigation/i.test(String(e))) throw e
      await page.waitForSelector(selectors[site], { timeout: 3000 }).catch(() => {})
    }
  }
}

const detailSelectors = {
  小黑盒: ['.hb-article', '.comment-item__content', '.link-header__user-name,.user-info__name'],
  红果短剧: [
    '[class*="intro"],[class*="description"]',
    '[class*="comment-content"],[class*="commentText"]',
    '[class*="actor-name"]',
  ],
  抖音: [
    '[data-e2e="video-desc"],[data-e2e="detail-video-desc"]',
    '[data-e2e="comment-item"] [data-e2e="comment-level-1"],[data-e2e="comment-item"]',
    '[data-e2e="user-info"] a',
  ],
  小红书: [
    '#detail-desc,.note-content .desc',
    '.comment-item .content',
    '.author-wrapper .name,.author .username',
  ],
}

const manifests = new WeakMap<Candidate, string>()
export async function readDetail(page: PlatformPage, item: Candidate, frames: number,
  engine?: ReturnType<typeof engineOf>, options?: ReadOptions) {
  const site = item.site!
  const url = detailUrls.get(item) || item.url!
  try {
    await page.goto(url)
  } catch (error) {
    // Navigation errors can echo the full URL, including a private note token.
    if (site === '小红书' && /xsec_(?:source|token)=/i.test(String(error)))
      throw Error('小红书详情页未能打开，请检查链接和登录状态。')
    if (site !== '抖音' || !/net::ERR_(?:CONNECTION_RESET|TIMED_OUT|NETWORK_CHANGED)|Navigation timeout|HTTP 50[234]\b/i.test(String(error)))
      throw error
    await page.goto(url)
  }
  const [body, comment, author] = detailSelectors[site]
  await page.waitForSelector(body + ',video,' + comment, { timeout: 4500 }).catch(() => {})
  const data = await page.evaluate<{
    title?: string
    desc: string
    comments: string[]
    author: string
  }>(
    String.raw`(async () => {
      const [body,comment,author]=${JSON.stringify([body, comment, author])}
      const video = document.querySelector('video')
      const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
      if (${site === '抖音'} && video && !document.querySelector(comment)) {
        const visible = el => el.getClientRects().length && !el.disabled
        const toggle = document.querySelector('[data-e2e="video-comment"],[data-e2e="detail-video-comment"]')
          || Array.from(document.querySelectorAll('button,[role="button"]')).find(el =>
            visible(el) && /^评论(?:\s*[\d.]+[万亿]?)?$/.test((el.getAttribute('aria-label') || el.innerText || '').trim()))
        if (toggle && visible(toggle) && toggle.getAttribute('aria-expanded') !== 'true') {
          toggle.click()
          await wait(500)
        }
      }
      if (!${frames > 0}) document.querySelectorAll('video').forEach(v => v.pause())
      const text=sel=>document.querySelector(sel)?.innerText?.trim() || ''
      const meta=document.querySelector('meta[name="description"]')?.content
      return {title:(document.querySelector('meta[property="og:title"]')?.content || document.title || '').trim().slice(0,120),
        desc:(text(body)||meta||'').slice(0,1100),author:text(author).slice(0,70),
        comments:Array.from(document.querySelectorAll(comment)).map(n=>n.innerText?.trim().slice(0,180)).filter(Boolean).slice(0,6)}
    })()`,
  )
  if (item.title === site && data.title) item.title = data.title
  item.desc = data.desc || item.desc
  item.author = data.author || ''
  item.comments = data.comments || []
  if (!frames) {
    item.sampling = 'disabled'
    return []
  }
  const { image, images, manifest, ...evidence } = await readPlayerFrames(page, frames, engine, options)
  Object.assign(item, evidence)
  if (manifest) manifests.set(item, manifest)
  return images ?? (image ? [image] : [])
}

export async function feed(
  ctx: Ctx,
  site: Site,
  term = '',
  seen?: Set<string>,
  onBlocked?: (state: 'login' | 'verify') => void,
  link?: string,
  options: ReadOptions = {}, accountKey = '',
): Promise<Candidate[]> {
  const direct = link === undefined ? undefined : linkedCard(site, link)
  const accounts = ctx.platformAccounts
  if (!accounts) throw Error('请先启用「网上冲浪 → 管理平台账号」。')
  const images = new Map<Candidate, string[]>()
  const pending = new AbortController()
  const release = ctx.on('dispose', () => pending.abort())
  let result: Candidate[]
  try {
    result = await accounts.withPage(
      site,
      async (page) => {
        let rows = direct ? [direct] : await cards(page, site, term)
        if (!rows.length && term) rows = await cards(page, site, '')
        if (!rows.length) throw Error(site + ' 没有可读取的公开内容，请检查登录状态或页面结构。')
        if (seen) {
          const limit = Math.min(3, Math.max(1, Number(ctx.config.perRun) || 3))
          const frames = visionEnabled(ctx.config) ? frameCount(ctx.config.visionFrames) : 0
          for (const row of rows.filter((r) => !seen.has(r.bvid)).slice(0, limit)) {
            if (!ctx.scope.isActive) break
            const shots = await readDetail(page, row, frames, engineOf(ctx), options)
            if (shots.length) images.set(row, shots)
          }
        }
        return rows
      },
      pending.signal,
      onBlocked,
    )
  } finally {
    release()
  }
  for (const [row, shots] of images) {
    if (!ctx.scope.isActive) break
    try {
      row.visual = await describeCached(ctx, JSON.stringify([accountKey, site, row.bvid, !!link]), shots, row.frames || [], row.duration,
        row.sampling === 'current', manifests.get(row), options.ocr)
    } catch {
      ctx.logger.debug('本轮未能识别视频帧')
    }
  }
  return result
}
