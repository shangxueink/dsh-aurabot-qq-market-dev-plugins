import type { Ctx } from '@aurabot/plugin-api'
import type { Video } from './video.js'

const sites = {
  抖音: ['https://www.douyin.com/', /^\/video\/\d+/],
  小黑盒: ['https://www.xiaoheihe.cn/', /^\/(?:app\/)?bbs\/link\/[\w-]+/],
  红果短剧: ['https://hongguoduanju.com/rank/hot-drama', /^\/player\/[\w-]+/],
  小红书: ['https://www.xiaohongshu.com/explore', /^\/(?:explore|discovery\/item)\/[0-9a-f]{16,}/i],
} as const

export type Site = keyof typeof sites
export const subscriptions = ['B站', ...Object.keys(sites)] as const
export function pickSite(input: unknown): Site | 'B站' | undefined {
  const available = subscriptions.filter((s) =>
    Array.isArray(input) ? input.includes(s) : s === 'B站',
  )
  return available[Math.floor(Math.random() * available.length)] as Site | 'B站' | undefined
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
    evaluate(script: string): Promise<Card[]>
  }>
  close(): Promise<void>
}
export type Candidate = Video & { site?: Site; url?: string }
export async function feed(ctx: Ctx, site: Site, profile: string): Promise<Candidate[]> {
  if (!ctx.puppeteer) throw Error('请先启用浏览器服务，以浏览' + site)
  const [home, pattern] = sites[site]
  const browser = await ctx.puppeteer.launch<Browser>({
    headless: true,
    userDataDir: ctx.dataDir('profiles', profile, site),
  })
  try {
    const page = await browser.newPage()
    await page.goto(home, { waitUntil: 'domcontentloaded', timeout: 30000 })
    const selectors = {
      抖音: '[data-e2e-vid],a[href*="/video/"],a[href*="modal_id="]',
      小黑盒: 'a[href*="/bbs/link/"]',
      红果短剧: 'a[href*="series_id="],a[href*="/player/"]',
      小红书: 'a[href*="/explore/"],a[href*="/discovery/item/"]',
    }
    await page.waitForSelector(selectors[site], { timeout: 12000 }).catch(() => {})
    const cards =
      await page.evaluate(`Array.from(document.querySelectorAll('a[href],[data-e2e-vid]')).slice(0,500).map(a=>{
 const row=a.closest('article,li,section,[class*="card"]')||a.parentElement||a
 const desc=(row.innerText||'').trim().slice(0,500)
 const id=a.getAttribute('data-e2e-vid')
 return {href:id?new URL('/video/'+id,location.href).href:a.href,title:(a.getAttribute('aria-label')?.replace(/^查看/,'')||a.title||a.innerText||a.querySelector("img")?.alt||desc).trim().slice(0,120),desc}
 })`)
    const result: Candidate[] = []
    const origin = new URL(home).origin
    for (const c of cards) {
      if (!c.title || !URL.canParse(c.href)) continue
      const url = new URL(c.href)
      if (url.origin !== origin || url.username || url.password) continue
      const id = url.searchParams.get(site === '红果短剧' ? 'series_id' : 'modal_id')
      if (id && /^\d+$/.test(id)) {
        if (site === '红果短剧') url.pathname = '/player/' + id
        if (site === '抖音') url.pathname = '/video/' + id
      }
      if (!pattern.test(url.pathname)) continue
      url.hash = ''
      for (const key of [...url.searchParams.keys()])
        if (site !== '小红书' || !['xsec_token', 'xsec_source'].includes(key))
          url.searchParams.delete(key)
      result.push({
        site,
        url: url.href,
        bvid: site + ':' + url.pathname.split('/').filter(Boolean).at(-1),
        title: c.title,
        desc: c.desc,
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
