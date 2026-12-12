import type { Ctx, ToolSpec } from '@aurabot/plugin-api'
import { Schema } from '@aurabot/plugin-api'
import { legacyBrowsing } from './legacy.js'
import { Client } from './client.js'
import { Library } from './video.js'

export const toolNames = ['bili_watch', 'bili_search']
export const toolSummary = '搜索 B 站视频，查看分 P、简介、字幕和热评。'

export const name = '哔哩哔哩'
export const usage =
  '告诉机器人关键词即可搜索 B 站视频，也可以发送 BV 号或视频链接查看分 P、简介、字幕和热评。自动浏览和主动分享由「网上冲浪」插件提供。'
export const config = Schema.object({
  cookie: Schema.string().role('secret').default('').description('B 站账号 Cookie，匿名浏览可留空'),
})
export function apply(ctx: Ctx) {
  const api = new Client(
    () => String(ctx.config.cookie || ''),
    (url, init) =>
      ctx.scope.run((signal) => fetch(url, { ...init, signal }), init?.signal ?? undefined),
  )
  const videos = new Library(api)
  ctx.provide(
    'bilibili-legacy-browsing',
    legacyBrowsing(() => ctx.root.config.ext?.[ctx.id] || {}, ctx.dataDir()),
  )
  ctx.server.get('/account', () => api.account())
  ctx.tool(({ target }) => {
    if (!target) return null
    const field = (description: string) => ({ type: 'string', description })
    const video = field('视频地址或 BV 号，可带 ?p=2')
    const tools: ToolSpec[] = [
      {
        name: 'bili_watch',
        description: '查看 B 站视频资料、指定分 P、字幕和热评',
        properties: { link: video },
        required: ['link'],
        execute: ({ link }) => videos.watch(String(link)),
      },
      {
        name: 'bili_search',
        description: '搜索 B 站视频，可不填关键词查看热门',
        properties: { query: field('关键词') },
        execute: ({ query }) => videos.list(String(query || '')).then((list) => list.slice(0, 8)),
      },
    ]
    return tools
  })
}
