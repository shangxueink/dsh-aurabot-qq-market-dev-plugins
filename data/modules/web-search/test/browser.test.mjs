import test from 'node:test'
import assert from 'node:assert/strict'
import { apply } from '../lib/index.js'

function site(config = {}, results = []) {
  const tools = new Map()
  const factories = []
  const urls = []
  let close = 0
  const browser = {
    async newPage() {
      return {
        async goto(url) {
          urls.push(new URL(url))
        },
        async waitForSelector() {},
        async evaluate() {
          return results.shift()
        },
      }
    },
    async close() {
      close++
    },
  }
  const ctx = {
    config,
    tool(factory) {
      factories.push(factory)
      const t = factory()
      if (t) tools.set(t.name.replace(/^aura-tool-/, ''), t)
    },
    puppeteer: {
      async launch() {
        return browser
      },
    },
  }
  apply(ctx)
  return {
    tools,
    available: () => factories.map(factory => factory()).filter(Boolean),
    urls,
    ctx,
    closed: () => close,
    run: (name = 'bing_search') => tools.get(name).execute({ query: '猫 & 狗' }),
  }
}
const result = [{ title: 'a', snippet: 'b', url: 'https://example.org/' }]
test('默认只有必应，空页面经浏览器取 RSS，人工验证停止，关闭页面', async () => {
  const h = site({}, [[], false, result, [], true])
  assert.deepEqual([...h.tools.keys()], ['bing_search'])
  assert.equal((await h.run()).ok, true)
  assert.equal(h.urls[1].searchParams.get('format'), 'rss')
  assert.match((await h.run()).message, /人工验证/)
  assert.equal(h.urls.length, 3)
  assert.equal(h.closed(), 2)
})
test('按配置启用搜索工具，浏览器构造安全查询，关闭浏览器服务时返回诊断', async () => {
  const h = site({ bing: false, bilibili: true, google: true }, [result, result])
  assert.deepEqual([...h.tools.keys()], ['bilibili_video_search', 'google_search'])
  for (const name of h.tools.keys()) assert.deepEqual((await h.run(name)).results, result)
  assert.deepEqual(
    h.urls.map((url) => url.hostname),
    ['search.bilibili.com', 'www.google.com'],
  )
  for (const url of h.urls) assert.deepEqual([...url.searchParams.values()], ['猫 & 狗'])
  assert.equal(h.closed(), 2)
  h.ctx.puppeteer = undefined
  assert.deepEqual(h.available(), [])
  assert.match((await h.run('google_search')).message, /浏览器服务未启用/)
})
