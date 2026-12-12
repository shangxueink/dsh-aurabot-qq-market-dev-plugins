// 署名：shangxueink
// 源文件：https://github.com/shangxueink/dsh-aurabot-qq-market-dev-plugins/blob/main/data/scripts/bv-parse.js
import { Schema } from '@aurabot/plugin-api'

export const name = 'BV 号解析'
export const description =
  '自动识别消息中的 BV 号、哔哩哔哩视频链接或 b23.tv 短链并输出播放链接，支持保留分享标题与防循环解析。'
export const version = '1.1.2'
export const toolNames = []
export const reloadOnConfig = true
export const author = 'shangxueink'
export const tags = ['哔哩哔哩', '链接解析', '实用工具']
export const usage =
  '把 BV 号、哔哩哔哩视频链接或 `b23.tv` 短链发到聊天里即可解析。可切换为指令模式、选择是否保留链接中的标题，并在回复模板中用 `{{BV}}` 与 `{{TITLE}}` 占位。'

const DEFAULT_TEMPLATE =
  '{{TITLE}}bilibili.com/blackboard/webplayer/mbplayer.html?bvid={{BV}}&p=1&autoplay=true'

export const config = Schema.object({
  mode: Schema.union(['仅指令', '仅中间件', '指令加中间件'])
    .role('radio')
    .default('仅中间件')
    .title('解析方式'),
  command: Schema.string().default('bv').title('指令名称'),
  includeTitle: Schema.boolean()
    .default(false)
    .title('保留链接中的标题')
    .description('默认关闭，仅输出解析后的链接；开启后若分享消息中带【标题】则一并输出'),
  template: Schema.string()
    .role('textarea', { rows: [2, 4] })
    .default(DEFAULT_TEMPLATE)
    .title('回复模板（`{{BV}}` 为视频号，`{{TITLE}}` 为链接中的标题）'),
})

const mbplayer = /mbplayer/i
const videoId = /\b(BV[0-9A-Za-z]{10})\b/
const short =
  /(?:^|[^a-z0-9./_-])(?:https?:\/\/)?(?:www\.)?(b23\.tv|bili(?:22|23|33|2233)\.cn)\/([a-z0-9]+)/i
const directLink =
  /(?:https?:\/\/)?(?:(?:www\.|m\.)?bilibili\.com\/video\/)?\b(BV[0-9A-Za-z]{10})\b/i
const shareTitle = /(【[^】\r\n]+】)\s*$/

export async function resolveVideoInfo(text, request = fetch) {
  const source = String(text || '')
  if (!source || mbplayer.test(source)) return
  const directMatch = directLink.exec(source)
  if (directMatch) {
    const id = directMatch[1]
    const title = shareTitle.exec(source.slice(0, directMatch.index))?.[1]
    return title ? { id, title } : { id }
  }
  const match = short.exec(source)
  if (!match) return
  const urlOffset = match[0].search(
    /(?:https?:\/\/|(?:www\.)?(?:b23\.tv|bili(?:22|23|33|2233)\.cn))/i,
  )
  const title = shareTitle.exec(source.slice(0, match.index + Math.max(0, urlOffset)))?.[1]
  let url = new URL('https://' + match[1] + '/' + match[2])
  const signal = AbortSignal.timeout(5000)
  for (let i = 0; i < 4; i++) {
    const response = await request(url, { redirect: 'manual', signal })
    await response.body?.cancel()
    const location = response.headers.get('location')
    if (response.status < 300 || response.status >= 400 || !location) return
    url = new URL(location, url)
    if (
      url.protocol !== 'https:' ||
      url.port ||
      url.username ||
      url.password ||
      !/^(?:(?:www\.|m\.)?bilibili\.com|(?:www\.)?(?:b23\.tv|bili(?:22|23|33|2233)\.cn))$/i.test(
        url.hostname,
      )
    )
      return
    if (mbplayer.test(url.href)) return
    const id = videoId.exec(url.pathname)?.[1]
    if (id) return title ? { id, title } : { id }
  }
}

export function formatReply(video, tpl, includeTitle = false) {
  const raw = (tpl || DEFAULT_TEMPLATE).replaceAll('{{BV}}', video.id)
  const title = includeTitle && video.title ? video.title : ''
  if (raw.includes('{{TITLE}}')) {
    return (
      title ? raw.replace(/\{\{TITLE\}\}\s*/g, `${title} `) : raw.replace(/\{\{TITLE\}\}\s*/g, '')
    ).trimStart()
  }
  return title ? `${title} ${raw}` : raw
}

export function apply(ctx, settings) {
  const recentlySent = new Map()
  const lookup = (text) => resolveVideoInfo(text).catch(() => undefined)
  const reply = (video) => formatReply(video, settings?.template, Boolean(settings?.includeTitle))
  const mode = settings?.mode || '仅中间件'
  const command = String(settings?.command ?? 'bv').trim()
  if (!['仅指令', '仅中间件', '指令加中间件'].includes(mode)) throw Error('请选择有效的解析方式')
  if (mode !== '仅中间件' && !/^[\p{L}\p{N}_-]+$/u.test(command))
    throw Error('指令名称只接受文字、数字、下划线和连字符')
  if (mode !== '仅指令') {
    ctx.middleware(
      async (session, next) => {
        if (session.author?.isBot || session.userId === session.selfId) return next()
        const video = await lookup(String(session.content || ''))
        if (!video) return next()
        const key = JSON.stringify([session.platform, session.selfId, session.channelId, video.id])
        const now = Date.now()
        if ((recentlySent.get(key) || 0) > now) return next()
        recentlySent.delete(key)
        recentlySent.set(key, now + 30_000)
        if (recentlySent.size > 1024) recentlySent.delete(recentlySent.keys().next().value)
        try {
          await session.send(reply(video))
        } catch (error) {
          recentlySent.delete(key)
          throw error
        }
      },
      { name: 'bv-parse', before: 'llm' },
    )
  }
  if (mode !== '仅中间件') {
    ctx
      .command(command + ' <id:string>')
      .description('解析 BV 号或 B 站短链')
      .action(async ({ session }, value) => {
        const video = await lookup(String(value || ''))
        await session.send(video ? reply(video) : '请输入 BV 号或有效的 B 站短链')
      })
  }
}
