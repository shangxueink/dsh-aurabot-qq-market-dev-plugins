import type { Ctx } from 'aurabot'
import type { Video } from './video.js'

import { sites, activeSubscriptions, type Site } from './platforms.js'
export { subscriptions, type Site } from './platforms.js'
export function pickSite(input: unknown): Site | 'B站' | undefined {
  const available = activeSubscriptions(input)
  return available[Math.floor(Math.random() * available.length)] as Site | 'B站' | undefined
}

export function address(site: Site, term = '') {
  if (!term.trim()) return sites[site][0]
  const q = encodeURIComponent(term.trim().slice(0, 80))
  return {
    小黑盒: 'https://www.xiaoheihe.cn/app/search/list?q=' + q,
    红果短剧: 'https://hongguoduanju.com/search/' + q,
  }[site]
}

export async function openLogin(ctx: Ctx, site: Site, profile: string) {
  if (!ctx.puppeteer) throw Error('请先启用浏览器服务。')
  const browser = await ctx.puppeteer.launch<Browser>({
    headless: false,
    userDataDir: ctx.dataDir('profiles', profile, site),
  })
  try {
    const page = await browser.newPage()
    await page.goto(sites[site][0], { waitUntil: 'domcontentloaded', timeout: 30000 })
    return browser
  } catch (error) {
    await browser.close()
    throw error
  }
}

type Card = { title: string; desc: string; href: string }
type Browser = {
  newPage(): Promise<{
    goto(url: string, options: object): Promise<unknown>
    waitForSelector(selector: string, options: object): Promise<unknown>
    evaluate(script: string): Promise<Card[] | { cards: Card[]; status: string }>
  }>
  close(): Promise<void>
}
export type Candidate = Video & { site?: Site; url?: string }
export async function feed(ctx: Ctx, site: Site, profile: string, term = ''): Promise<Candidate[]> {
  if (!ctx.puppeteer) throw Error('请先启用浏览器服务，以浏览' + site)
  const [home, pattern] = sites[site]
  const browser = await ctx.puppeteer.launch<Browser>({
    headless: true,
    userDataDir: ctx.dataDir('profiles', profile, site),
  })
  try {
    const page = await browser.newPage()
    await page.goto(address(site, term), { waitUntil: 'domcontentloaded', timeout: 30000 })
    const selectors = {
      小黑盒: 'a[href*="/bbs/link/"]',
      红果短剧: 'a[href*="series_id="],a[href*="/player/"]',
    }
    const extract = `(() => {
      const notice = document.title + ' ' + (document.body?.innerText || '').slice(0, 360)
      const status = /请输入验证码|访问验证|请完成.*验证|安全验证/.test(notice) ? '需要在浏览器完成验证'
        : /访问受限|禁止访问/.test(notice) ? '平台限制了当前网络的访问'
        : /登录后查看|登录后浏览|登录后搜索|登录以查看|请先登录|登录后即可/.test(notice) ? '需要登录后浏览' : ''
      const cards = Array.from(document.querySelectorAll('a[href]')).slice(0,650).map(a=>{
        const row = a.closest('article,li,section,[class*="card"]') || a.parentElement || a
        const desc = (row.innerText || '').trim().slice(0,500)
        const lines = (a.innerText || '').split(/\\n+/).map(t=>t.trim()).filter(Boolean)
        const lv = lines.findIndex(t=>/^Lv\\.\\d+/.test(t))
        const title = (lv>=0 ? lines[lv+1] : '') || a.getAttribute('aria-label')?.replace(/^查看/,'') || a.title ||
          row.querySelector('[class*="title"]')?.innerText || lines[0] || a.querySelector('img')?.alt || desc
        return {href:a.href,title:title.trim().slice(0,120),desc}
      })
      return { cards, status }
    })()`
    let cards: Card[] = []
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await page.waitForSelector(selectors[site], { timeout: 4500 }).catch(() => {})
        const data = await page.evaluate(extract)
        if (!Array.isArray(data) && data.status) throw Error(site + '：' + data.status + '。')
        cards = Array.isArray(data) ? data : data.cards
        if (cards.some((c) => c.title && c.href && /bbs\/link|player\/|series_id=/.test(c.href)))
          break
      } catch (error) {
        if (attempt === 2 || !/context was destroyed|detached|navigation/i.test(String(error)))
          throw error
      }
    }
    const result: Candidate[] = []
    const origin = new URL(home).origin
    for (const c of cards) {
      if (!c.title || !URL.canParse(c.href)) continue
      const url = new URL(c.href)
      if (url.origin !== origin || url.username || url.password) continue
      if (site === '红果短剧') {
        const id = url.searchParams.get('series_id')
        if (id && /^\d+$/.test(id)) url.pathname = '/player/' + id
      }
      if (!pattern.test(url.pathname)) continue
      const bvid = site + ':' + url.pathname.split('/').filter(Boolean).at(-1)
      if (result.some((v) => v.bvid === bvid)) continue
      url.hash = ''
      url.search = ''
      result.push({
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
      })
    }
    if (!result.length) throw Error(site + ' 没有可读取的公开内容，请检查登录状态或页面结构。')
    return result
  } finally {
    await browser.close()
  }
}
