import { readResults } from './read-results.js'
import { Schema, defineTool, type Context, type ManagedBrowser } from 'aurabot'

export const toolGroups = {
  search_sites: {
    summary: '按关键词搜索网站',
    actions: {
      bing: 'bing_search',
      google: 'google_search',
      bilibili: 'bilibili_video_search',
    },
  },
}
export const toolNames = Object.values(toolGroups.search_sites.actions)

export const reusable = true
export const name = '网页搜索'
export const usage =
  '先启用 **浏览器** 服务，再勾选允许模型使用的搜索引擎。可以在聊天里说「用必应搜索 FFmpeg 官方文档，并给我链接」。'
export const inject = ['tools']
export const reloadOnConfig = true
export const config = Schema.object({
  bing: Schema.boolean().default(true).title('必应搜索'),
  bilibili: Schema.boolean().default(false).title('B站搜索'),
  google: Schema.boolean().default(false).title('谷歌搜索'),
})

const engines = {
  bing: {
    name: '必应搜索',
    tool: 'bing_search',
    url: 'https://cn.bing.com/search',
    param: 'q',
    ready: '#b_results .b_algo h2 a',
  },
  bilibili: {
    name: 'B站搜索',
    tool: 'bilibili_video_search',
    url: 'https://search.bilibili.com/video',
    param: 'keyword',
    ready: '.bili-video-card h3, .video-list h3, .video-item .title',
  },
  google: {
    name: '谷歌搜索',
    tool: 'google_search',
    url: 'https://www.google.com/search',
    param: 'q',
    ready: '#search a h3, #rso a h3',
  },
}
type Engine = keyof typeof engines
type Browser = Omit<ManagedBrowser, 'newPage'> & {
  newPage(): Promise<
    Awaited<ReturnType<ManagedBrowser['newPage']>> & {
      waitForSelector(selector: string, options: { timeout: number }): Promise<unknown>
    }
  >
}

export function apply(ctx: Context) {
  async function run(engine: Engine, query: unknown) {
    const keyword = typeof query === 'string' ? query.trim() : ''
    if (!keyword || keyword.length > 300)
      return { ok: false, message: '请输入 1 到 300 字的搜索关键词。' }
    const service = ctx.puppeteer
    if (!service) return { ok: false, message: '浏览器服务未启用。' }
    const source = engines[engine]
    const url = new URL(source.url)
    url.searchParams.set(source.param, keyword)
    let browser: Browser | undefined
    try {
      browser = await service.launch<Browser>({ headless: true })
      const page = await browser.newPage()
      await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 20000 })
      await page.waitForSelector(source.ready, { timeout: 7000 }).catch(() => {})
      let results = await page.evaluate(readResults)
      if (!results.length) {
        const verification = await page.evaluate(
          () =>
            !!document.querySelector(
              'form[action*="/sorry/"], #b_captcha, #captcha-form, iframe[src*="recaptcha/api2/bframe"]',
            ) ||
            /verify you are human|unusual traffic|检测到异常流量|验证你是人类/i.test(
              document.body?.innerText || '',
            ),
        )
        if (verification)
          return { ok: false, message: source.name + '要求人工验证，本次没有取得搜索结果。' }
        if (engine === 'bing') {
          url.searchParams.set('format', 'rss')
          await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 12000 })
          results = await page.evaluate(readResults)
        }
      }
      if (!results.length)
        return {
          ok: false,
          message: source.name + '未返回可读取的结果，页面可能为空或需要验证。',
          query: keyword,
        }
      const message = results
        .map((r, i) => i + 1 + '. ' + r.title + '\n' + r.url + (r.snippet ? '\n' + r.snippet : ''))
        .join('\n\n')
      return { ok: true, source: source.name, query: keyword, results, message }
    } catch (error) {
      ctx.logger.warn(
        source.name + '请求失败',
        error instanceof Error ? error.message : String(error),
      )
      return { ok: false, message: source.name + '暂时不可用，请检查浏览器服务与站点连接。' }
    } finally {
      await browser?.close().catch(() => {})
    }
  }

  for (const engine of Object.keys(engines) as Engine[]) {
    const enabled = () => ctx.config[engine] ?? engine === 'bing'
    const source = engines[engine]
    const tool = defineTool({
      name: source.tool,
      description: source.name + '。使用浏览器按关键词检索，返回结果标题、网页摘要和来源链接。',
      args: Schema.object({ query: Schema.string().required().description('搜索关键词') }),
      run: ({ query }) => run(engine, query),
    })
    ctx.tool(() => enabled() && ctx.puppeteer ? tool : null)
  }
}
