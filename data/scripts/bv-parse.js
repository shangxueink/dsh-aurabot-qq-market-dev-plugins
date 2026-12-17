import { Schema, h } from 'aurabot'

export const name = 'BV 号解析'
export const description =
  '自动解析 BV 号、哔哩哔哩视频链接或 b23.tv 短链，可保留分享标题并在链接后发送视频。'
export const version = '1.2.2'
export const toolNames = []
export const reloadOnConfig = true
export const author = 'shangxueink'
export const tags = ['哔哩哔哩', '链接解析', '实用工具']
export const usage =
  '单独发送 BV 号、视频链接或 `b23.tv` 短链即可解析。带提问、引用或 @ 机器人的分享会留给聊天处理。默认只回复播放链接。开启「是否发送视频」后，指令和自动解析都会在原回复后单独发送对应分 P 的视频。受限、超大或下载失败时保留原回复。'

const DEFAULT_TEMPLATE =
  '{{TITLE}}bilibili.com/blackboard/webplayer/mbplayer.html?bvid={{BV}}&p={{P}}&autoplay=true'

export const config = Schema.object({
  mode: Schema.union(['仅指令', '仅中间件', '指令加中间件'])
    .role('radio')
    .default('仅中间件')
    .title('解析方式'),
  command: Schema.string().default('bv').title('指令名称'),
  includeTitle: Schema.boolean()
    .default(false)
    .title('保留链接中的标题')
    .description('开启后若分享消息中带【标题】则一并输出'),
  sendVideo: Schema.boolean()
    .default(false)
    .title('是否发送视频')
    .description('先回复解析结果，再下载并发送公开 MP4 视频。'),
  maxVideoMB: Schema.number()
    .min(1)
    .step(1)
    .default(50)
    .title('单个视频上限（MB）')
    .description('仅用于 BV 号解析。超限时尝试更低清晰度，仍超限则只发链接。'),
  template: Schema.string()
    .role('textarea', { rows: [2, 4] })
    .default(DEFAULT_TEMPLATE)
    .title('回复模板（`{{BV}}` 为视频号，`{{TITLE}}` 为链接中的标题，`{{P}}` 为分 P 序号）'),
})

const mbplayer = /mbplayer/i
const videoId = /\b(BV[0-9A-Za-z]{10})\b/
const short =
  /(?:^|[^a-z0-9./_-])(?:https?:\/\/)?(?:www\.)?(b23\.tv|bili(?:22|23|33|2233)\.cn)\/([a-z0-9]+)/i
const directLink =
  /(?:https?:\/\/)?(?:(?:www\.|m\.)?bilibili\.com\/video\/)?\b(BV[0-9A-Za-z]{10})\b/i
const shareTitle = /(【[^】\r\n]+】)\s*$/

// A question with a link belongs to chat. Only intercept a standalone share.
function standaloneShare(session) {
  if (session.quote || session.replyTo || session.elements?.some((el) => el.type === 'at' || el.type === 'quote'))
    return false
  const text = String(session.content || '').trim().replace(/^【[^】\r\n]+】\s*/, '')
  return /^(?:BV[\da-z]{10}|(?:https?:\/\/)?(?:(?:www|m)\.)?bilibili\.com\/video\/BV[\da-z]{10}|(?:https?:\/\/)?(?:www\.)?(?:b23\.tv|bili(?:22|23|33|2233)\.cn)\/[\da-z]+)\/?(?:[?#][\x21-\x7e]*)?$/i.test(text)
}

function partOf(rest) {
  const query = /^\?([^\s#]*)/.exec(rest)?.[1]
  const part = Number(new URLSearchParams(query).get('p'))
  return Number.isSafeInteger(part) && part > 1 ? part : undefined
}

function videoInfo(id, title, part) {
  return { id, ...(title && { title }), ...(part && { part }) }
}

export async function resolveVideoInfo(text, request = fetch) {
  const source = String(text || '')
  if (!source || mbplayer.test(source)) return
  const directMatch = directLink.exec(source)
  if (directMatch) {
    const id = directMatch[1]
    const title = shareTitle.exec(source.slice(0, directMatch.index))?.[1]
    return videoInfo(id, title, partOf(source.slice(directMatch.index + directMatch[0].length)))
  }
  const match = short.exec(source)
  if (!match) return
  const urlOffset = match[0].search(
    /(?:https?:\/\/|(?:www\.)?(?:b23\.tv|bili(?:22|23|33|2233)\.cn))/i,
  )
  const title = shareTitle.exec(source.slice(0, match.index + Math.max(0, urlOffset)))?.[1]
  let url = new URL('https://' + match[1] + '/' + match[2])
  const part = partOf(source.slice(match.index + match[0].length))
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
    if (id) return videoInfo(id, title, part || partOf(url.search))
  }
}

export function formatReply(video, tpl, includeTitle = false) {
  const template = !tpl || tpl === DEFAULT_TEMPLATE.replace('{{P}}', '1') ? DEFAULT_TEMPLATE : tpl
  const raw = template.replaceAll('{{BV}}', video.id).replaceAll('{{P}}', String(video.part || 1))
  const title = includeTitle && video.title ? video.title : ''
  if (raw.includes('{{TITLE}}')) {
    return (
      title ? raw.replace(/\{\{TITLE\}\}\s*/g, `${title} `) : raw.replace(/\{\{TITLE\}\}\s*/g, '')
    ).trimStart()
  }
  return title ? `${title} ${raw}` : raw
}

const headers = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Referer: 'https://www.bilibili.com/',
}

class VideoError extends Error {}

async function readVideo(request, file, limit, signal) {
  const url = new URL(file.url)
  if (url.protocol === 'http:') url.protocol = 'https:'
  if (
    url.protocol !== 'https:' ||
    url.port ||
    url.username ||
    url.password ||
    !/\.bilivideo\.(?:com|cn)$/i.test(url.hostname)
  )
    throw new VideoError('视频下载地址无效')
  const response = await request(url, { headers, signal, redirect: 'error' })
  const size = Number(response.headers.get('content-length'))
  if (response.status !== 200 || !response.body || size > limit) {
    await response.body?.cancel()
    throw new VideoError(size > limit ? '视频超过大小限制' : '视频下载返回 HTTP ' + response.status)
  }
  const chunks = []
  let length = 0
  for await (const chunk of response.body) {
    length += chunk.byteLength
    if (length > limit) throw new VideoError('视频超过大小限制')
    chunks.push(chunk)
  }
  const bytes = Buffer.concat(chunks, length)
  if (
    (size && size !== length) ||
    (file.size > 0 && Number(file.size) !== length) ||
    bytes.toString('ascii', 4, 8) !== 'ftyp'
  )
    throw new VideoError('视频文件不完整或格式无效')
  return bytes
}

async function downloadVideo(request, video, limit, signal) {
  const bvid = video.id
  const api = async (path, params) => {
    const url = new URL('https://api.bilibili.com/x/' + path)
    url.search = new URLSearchParams({ bvid, ...params }).toString()
    const response = await request(url, { headers, signal, redirect: 'error' })
    if (!response.ok) {
      await response.body?.cancel()
      throw new VideoError('B 站接口返回 HTTP ' + response.status)
    }
    const result = await response.json()
    if (result.code !== 0 || !result.data) throw new VideoError('无法获取公开视频信息')
    return result.data
  }
  const info = await api('web-interface/view')
  const cid = video.part ? info.pages?.[video.part - 1]?.cid : info.pages?.[0]?.cid || info.cid
  if (!Number.isSafeInteger(cid) || cid <= 0) throw new VideoError('未找到对应分 P')

  for (const qn of [32, 16]) {
    const play = await api('player/playurl', { cid, qn, fnval: 1, platform: 'html5' })
    const file = play.durl?.[0]
    if (Number(play.is_preview) === 1) throw new VideoError('仅提供试看版本')
    if (play.durl?.length !== 1 || !file?.url || file.size > limit) continue
    return readVideo(request, file, limit, signal)
  }
  throw new VideoError('没有符合大小限制的完整 MP4')
}

export function apply(ctx, settings) {
  const recentlySent = new Map()
  const commands = new WeakSet()
  const request = (url, options) => (ctx.http ? ctx.http.fetch(url, options) : fetch(url, options))
  const lookup = (text) => resolveVideoInfo(text, request).catch(() => undefined)
  const reply = (video) => formatReply(video, settings?.template, Boolean(settings?.includeTitle))
  async function sendResult(session, video) {
    await session.send(reply(video))
    if (!settings?.sendVideo || session.bot?.supports?.('video', session.type) === false) return
    const mb = Number(settings.maxVideoMB)
    const limit = (Number.isSafeInteger(mb) && mb >= 1 ? mb : 50) * 1024 * 1024
    let stage = '下载'
    try {
      const bytes = await ctx.scope.run(
        (signal) => downloadVideo(request, video, limit, signal),
        AbortSignal.timeout(120_000),
      )
      stage = '发送'
      await session.send([h.video('data:video/mp4;base64,' + bytes.toString('base64'))])
    } catch (error) {
      if (!ctx.scope.isActive) return
      const reason =
        error instanceof VideoError
          ? error.message
          : error?.name === 'TimeoutError'
            ? '请求超时'
            : stage + '失败'
      ctx.logger.warn('视频未发送（' + video.id + '）：' + reason)
    }
  }
  const mode = settings?.mode || '仅中间件'
  const command = String(settings?.command ?? 'bv').trim()
  if (!['仅指令', '仅中间件', '指令加中间件'].includes(mode)) throw Error('请选择有效的解析方式')
  if (mode !== '仅中间件' && !/^[\p{L}\p{N}_-]+$/u.test(command))
    throw Error('指令名称只接受文字、数字、下划线和连字符')
  if (mode !== '仅指令') {
    ctx.middleware(
      async (session, next) => {
        if (commands.has(session) || session.author?.isBot || session.userId === session.selfId)
          return next()
        if (!standaloneShare(session)) return next()
        const video = await lookup(String(session.content || ''))
        if (!video) return next()
        const key = JSON.stringify([
          session.platform,
          session.selfId,
          session.channelId,
          video.id,
          video.part || 1,
        ])
        const now = Date.now()
        if ((recentlySent.get(key) || 0) > now) return next()
        recentlySent.delete(key)
        recentlySent.set(key, now + 30_000)
        if (recentlySent.size > 1024) recentlySent.delete(recentlySent.keys().next().value)
        try {
          await sendResult(session, video)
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
        commands.add(session)
        const video = await lookup(String(value || ''))
        if (!video) return session.send('请输入 BV 号或有效的 B 站短链')
        await sendResult(session, video)
      })
  }
}
