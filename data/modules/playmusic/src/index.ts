import { join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { searchBili, resolveBili, downloadTo } from './providers/bilibili.js'
import { searchNetease, songUrlNetease } from './providers/netease.js'
import { extractAudio } from './audio/ffmpeg.js'
import { PlayCache, cacheKey, type PlaySource } from './cache/store.js'
import { resolveProxy } from './utils/fetch-race.js'

import { Schema, h, type Ctx, type Target } from 'aurabot'
import { readFile } from 'node:fs/promises'

function sendTo(ctx: Ctx, target: Target, content: unknown) {
  const bot = ctx.bots.get(target.botId, target.platform)
  if (!bot) throw Error('点歌使用的机器人已离线')
  return target.type === 'private'
    ? bot.sendPrivateMessage(target.id, content)
    : bot.sendMessage(target.id, content)
}

type Delivery = 'voice' | 'file'
const deliveryLabel = { voice: '语音条', file: 'MP3 文件' } as const

interface Settings {
  source: PlaySource
  targetMinutes: number
  ownerOnly: boolean
  commandEnabled: boolean
  commandName: string
  prompt: string
}

const DEFAULT_PROMPT = "你会点歌（只点原唱，不做翻唱/变声），当前搜索来源：{{source}}。\n有人想听歌或下载歌曲时：\n① 先用 <message> 告诉对方正在点歌，再调用 {{searchTool}}，song 填歌名（可带歌手）；\n② 拿到一张或多张候选表格后，你判断最像「原唱」的那一条，判断维度包括时长、发布者、标题/歌名，\n   调用 {{sendTool}}，传 platform（bilibili 或 netease，用英文名）和它的 id（哔哩哔哩填 BV 号，网易云填歌曲数字 id）；\n③ 想听歌或普通点歌时传 delivery=\"voice\"；想下载、保存或索要 MP3 时传 delivery=\"file\"。插件会把音频发到当前会话并通知结果。\n用户直接给了 BV 号或网易云歌曲 id 时，可跳过搜索而直接 {{sendTool}}。一次只点一首。"

const DEFAULTS: Settings = {
  source: 'both',
  targetMinutes: 10,
  ownerOnly: false,
  commandEnabled: false,
  commandName: 'music',
  prompt: DEFAULT_PROMPT,
}

const SOURCE_LABEL: Record<PlaySource, string> = {
  bilibili: '仅哔哩哔哩',
  netease: '仅网易云',
  both: '哔哩哔哩 + 网易云',
}

function fmtDur(sec: number): string {
  const s = Math.max(0, Math.round(sec || 0))
  const m = Math.floor(s / 60)
  const r = s % 60
  return `${m}:${String(r).padStart(2, '0')}`
}

function esc(text: string): string {
  return String(text == null ? '' : text)
    .replace(/\|/g, '\\|')
    .replace(/\r?\n/g, ' ')
    .trim()
}

export const toolNames = ['shangxue_playmusic_search', 'shangxue_playmusic_sendsong']
export const toolSummary = ({ tools }: { tools: readonly string[] }) =>
  tools.includes('shangxue_playmusic_sendsong')
    ? '搜索歌曲、发送音乐。'
    : '搜索歌曲并查询候选曲目。'

function transport(ctx: Ctx): import('./utils/fetch-race.js').Transport {
  return {
    apifox: (input, init) => ctx.http!.apifox(input, init),
    fetch: (url, init) => ctx.http!.fetch(url, init),
  }
}

export const reusable = true
export const name = '语音点歌'
export const usage =
  '说「点歌 晴天」会收到语音条，说「我想下载晴天」会收到可保存的 **MP3 文件**。请先确认 **FFmpeg** 服务可用。'
export const config = Schema.object({
  source: Schema.union([
    Schema.const('bilibili').title('仅哔哩哔哩'),
    Schema.const('netease').title('仅网易云'),
    Schema.const('both').title('哔哩哔哩 + 网易云'),
  ])
    .default('both')
    .title('搜索来源'),
  targetMinutes: Schema.natural().min(4).max(30).default(10).title('最长时长（分钟）'),
  ownerOnly: Schema.boolean().default(false).title('仅主人可用'),
  commandEnabled: Schema.boolean().default(false).title('注册点歌指令'),
  commandName: Schema.string().default('music').title('指令名'),
  prompt: Schema.string().role('textarea').default(DEFAULT_PROMPT).title('点歌提示词'),
})

export function apply(ctx: Ctx) {
  const downloads = new Set<string>()
  const log = ctx.logger
  const s = (): Settings => ({ ...DEFAULTS, ...ctx.config })

  const tempDir = (ctx as Ctx & { tempDir?: () => string }).tempDir
  const root = tempDir
    ? tempDir()
    : join(
        tmpdir(),
        'aurabot-playmusic-' +
          createHash('sha256').update(ctx.dataDir()).digest('hex').slice(0, 24),
      )
  const cache = new PlayCache(root)
  const toolAllowed = (target?: Target): target is Target =>
    Boolean(
      target &&
      (!s().ownerOnly ||
        (target.type === 'private' &&
          ctx.services.get('identity-directory')?.level({
            kind: 'user',
            id: String(target.id),
            platform: target.platform,
            botId: target.botId,
          }) >= 4)),
    )

  function effective(): { source: PlaySource; targetSec: number } {
    const st = s()
    const source: PlaySource = (['bilibili', 'netease', 'both'] as PlaySource[]).includes(st.source)
      ? st.source
      : 'both'
    const minutes = Math.max(4, Math.min(30, Math.round(Number(st.targetMinutes) || 10)))
    const targetSec = minutes * 60
    return { source, targetSec }
  }

  const PER_LIMIT = 5

  async function searchAll(song: string): Promise<{
    bili: Awaited<ReturnType<typeof searchBili>>
    netease: Awaited<ReturnType<typeof searchNetease>>
    errors: string[]
  }> {
    const { source } = effective()
    const errors: string[] = []
    let bili: Awaited<ReturnType<typeof searchBili>> = []
    let netease: Awaited<ReturnType<typeof searchNetease>> = []
    const wantBili = source === 'bilibili' || source === 'both'
    const wantNetease = source === 'netease' || source === 'both'

    const jobs: Array<Promise<void>> = []
    if (wantBili) {
      jobs.push(
        searchBili(transport(ctx), song, { limit: PER_LIMIT }).then(
          (rows) => {
            bili = rows
          },
          (error) => {
            errors.push('哔哩：' + ((error && (error as Error).message) || error))
          },
        ),
      )
    }
    if (wantNetease) {
      jobs.push(
        searchNetease(transport(ctx), song, { limit: PER_LIMIT }).then(
          (rows) => {
            netease = rows
          },
          (error) => {
            errors.push('网易云：' + ((error && (error as Error).message) || error))
          },
        ),
      )
    }
    await Promise.all(jobs)
    return { bili, netease, errors }
  }

  function renderBiliTable(rows: Awaited<ReturnType<typeof searchBili>>): string {
    const head = '| # | 视频名称 | UP主 | 时长 | BV号 |\n|---|---|---|---|---|'
    const body = rows
      .map(
        (r, i) =>
          `| ${i + 1} | ${esc(r.title)} | ${esc(r.author)} | ${fmtDur(r.duration)} | ${r.bvid} |`,
      )
      .join('\n')
    return `${head}\n${body}`
  }

  function renderNeteaseTable(rows: Awaited<ReturnType<typeof searchNetease>>): string {
    const head = '| # | 歌曲名称 | 作者 | 时长 | id |\n|---|---|---|---|---|'
    const body = rows
      .map(
        (r, i) =>
          `| ${i + 1} | ${esc(r.name + (r.alias ? `（${r.alias}）` : ''))} | ${esc(r.artists)} | ${fmtDur(r.durationSec)} | ${r.id} |`,
      )
      .join('\n')
    return `${head}\n${body}`
  }

  function renderPrompt(): string {
    const st = s()
    const tpl = String(st.prompt || DEFAULT_PROMPT)
    const src = SOURCE_LABEL[effective().source]
    return tpl
      .replace(/\{\{\s*source\s*\}\}/g, src)
      .replace(/\{\{\s*searchTool\s*\}\}/g, 'shangxue_playmusic_search')
      .replace(/\{\{\s*sendTool\s*\}\}/g, 'shangxue_playmusic_sendsong')
      .replace(/\{\{\s*perLimit\s*\}\}/g, String(PER_LIMIT))
  }

  if (!ctx.ffmpeg?.path()) {
    log.warn('[点歌] 没找到 ffmpeg，点歌会失败。请在 FFmpeg 服务页配置或下载 FFmpeg')
  }
  log.info('[点歌] 已启动，缓存目录：' + cache.dir)

  ctx.tool(({ target }) => {
    if (!toolAllowed(target)) return []
    return ctx.defineTool({
      name: 'shangxue_playmusic_search',
      description:
        '点歌第一步：按「歌名（可带歌手）」去配置好的平台（哔哩哔哩 / 网易云）搜原唱候选，只搜不下载。' +
        '每个平台最多返回 5 条，「哔哩+网易云」合计最多 10 条，以 Markdown 表格返回（哔哩：视频名称/UP主/时长/BV号；网易云：歌曲名称/作者/时长/id）。' +
        '拿到表格后，你判断最像用户想听的「原唱」那一条，调用 shangxue_playmusic_sendsong，传 platform（bilibili 或 netease）和它的 id（BV号 / 网易云歌曲id）去下载。' +
        '如果用户直接给了 BV 号（BV 开头）或网易云歌曲 id，可以跳过本工具，直接 sendsong。',
      properties: {
        song: { type: 'string', description: '歌名，可带歌手，例如「多幸运 韩雪」' },
      },
      required: ['song'],
      execute: async (args: any) => {
        const song = String((args && args.song) || '').trim()
        if (!song) return { ok: false, message: '没给歌名' }
        const { bili, netease, errors } = await searchAll(song)
        const total = bili.length + netease.length
        if (!total) {
          return {
            ok: false,
            message:
              `没搜到「${song}」的原唱候选` +
              (errors.length ? '（' + errors.join('；') + '）' : ''),
            errors,
          }
        }
        const parts: string[] = [
          `为「${song}」找到以下候选，挑最像原唱的那一条，把 platform 和它的 id 传给 shangxue_playmusic_sendsong：`,
        ]
        if (bili.length) {
          parts.push(`\n【哔哩哔哩】platform=bilibili（id 用 BV号）\n${renderBiliTable(bili)}`)
        }
        if (netease.length) {
          parts.push(
            `\n【网易云】platform=netease（id 用歌曲数字id）\n${renderNeteaseTable(netease)}`,
          )
        }
        if (errors.length) parts.push(`\n（部分来源失败：${errors.join('；')}）`)
        return {
          ok: true,
          message: parts.join('\n'),
          bilibili: bili.length ? renderBiliTable(bili) : '',
          netease: netease.length ? renderNeteaseTable(netease) : '',
          errors,
        }
      },
    })
  }, [toolNames[0]])

  ctx.tool(({ target }) => {
    if (!toolAllowed(target)) return []
    const account = ctx.bots.get(target.botId, target.platform)
    if (!account || account.status !== 'online') return []
    const selfId = account.selfId
    const current = () => ctx.scope?.isActive !== false && ctx.bots.get(target.botId, target.platform)?.selfId === selfId
    const modes = (['voice', 'file'] as const).filter((mode) => account.supports(mode, target.type))
    if (!modes.length) return []
    return ctx.defineTool({
      name: 'shangxue_playmusic_sendsong',
      description:
        '点歌第二步：按 platform + id 下载歌曲（哔哩哔哩传 BV 号，网易云传歌曲数字 id），根据用户意图选择发送形式。' +
        '一般先用 shangxue_playmusic_search 搜到候选、挑最合适的再把它的 platform 和 id 传进来。' +
        'queued 仅表示已受理，插件会向当前会话发送音频并通知结果。不要重复投递、声称正在播放或猜测在给谁放歌。',
      properties: {
        platform: {
          type: 'string',
          enum: ['bilibili', 'netease'],
          description: '哪个平台：bilibili 或 netease（英文名）',
        },
        id: { type: 'string', description: '哔哩哔哩填 BV 号（BV 开头）；网易云填歌曲数字 id' },
        title: { type: 'string', description: '可选，展示用歌名（不传就用解析出来的标题）' },
        delivery: {
          type: 'string',
          enum: modes,
          description: modes.map((mode) => mode + ' 发送' + deliveryLabel[mode]).join('，'),
        },
      },
      required: ['platform', 'id'],
      execute: async (args: any) => {
        const platform = String((args && args.platform) || '').trim() as 'bilibili' | 'netease'
        let key = String((args && args.id) || '').trim()
        if (platform !== 'bilibili' && platform !== 'netease') {
          return { ok: false, message: 'platform 只能是 bilibili 或 netease' }
        }
        if (!key) return { ok: false, message: '没给 id（BV 号 / 网易云歌曲 id）' }
        const delivery = args.delivery === undefined ? modes[0] : args.delivery
        if (delivery !== 'voice' && delivery !== 'file')
          return { ok: false, message: 'delivery 只能是 voice 或 file' }
        if (
          !toolAllowed(target) ||
          !current() || !modes.includes(delivery) ||
          !account.supports(delivery, target.type)
        )
          return { ok: false, message: '当前会话无法以这种方式发送歌曲' }
        if (platform === 'bilibili') {
          const m = key.match(/BV[0-9A-Za-z]{10}/)
          if (m) key = m[0]
        }
        const job = JSON.stringify([
          selfId,
          target.platform,
          target.botId,
          target.type,
          target.id,
          platform,
          key,
          delivery,
        ])
        if (downloads.has(job))
          return { ok: true, queued: true, message: '本会话已有相同点歌任务，等待插件通知即可。' }
        if (downloads.size >= 4) return { ok: false, message: '点歌任务已满，请稍后再试。' }
        downloads.add(job)
        void playSong(
          ctx,
          cache,
          target,
          platform,
          key,
          String(args?.title || ''),
          effective,
          delivery,
        )
          .then(async (result) => {
            if (!current()) return
            await sendTo(
              ctx,
              target,
              h.text(result.ok ? `《${result.title || key}》点好了。` : result.message),
            )
          })
          .catch((error) => ctx.logger.warn('后台点歌失败', String(error)))
          .finally(() => downloads.delete(job))
        return {
          ok: true,
          queued: true,
          delivery,
          message: '已受理，尚未确认送达。插件会在当前会话通知结果，无需追加回复。',
        }
      },
    })
  }, [toolNames[1]])

  const command = String(s().commandName || 'music')
    .trim()
    .replace(/^[/／]/, '')
  if (s().commandEnabled && /^[\w-]+$/.test(command)) {
    ctx
      .command(command + ' [song:text]')
      .description('搜索歌曲并发送语音')
      .action(async ({ session, rawArgs: args }) => {
        if (!s().commandEnabled) return
        if (s().ownerOnly && !(session.authority >= 4)) return
        const song = args.trim()
        if (!song) return session.send('点歌用法：/' + command + ' 歌名（可带歌手）')
        const selfId = session.bot?.selfId ?? ctx.bots.get(session.target.botId, session.target.platform)?.selfId
        await session.send('正在找《' + song + '》的原唱…')
        const { bili, netease } = await searchAll(song)
        if (ctx.scope?.isActive === false || ctx.bots.get(session.target.botId, session.target.platform)?.selfId !== selfId) return
        const pick = bili[0] || netease[0]
        if (!pick) return session.send('没找到《' + song + '》的原唱')
        const result = bili[0]
          ? await playSong(
              ctx,
              cache,
              session.target,
              'bilibili',
              bili[0].bvid,
              bili[0].title,
              effective,
            )
          : await playSong(
              ctx,
              cache,
              session.target,
              'netease',
              String(netease[0].id),
              netease[0].name,
              effective,
            )
        if (!result.ok) await session.send(result.message)
      })
  }
  ctx.prompt.section('playmusic', ({ target }) => toolAllowed(target) ? renderPrompt() : '')

  ctx.server.get('/status', async () => {
    const bin = ctx.ffmpeg?.path()
    const eff = effective()
    return {
      ok: true,
      ffmpeg: bin || null,
      ffmpegOk: Boolean(bin),
      source: eff.source,
      sourceLabel: SOURCE_LABEL[eff.source],
      targetSec: eff.targetSec,
      targetMinutes: Math.round(eff.targetSec / 60),
      proxyMode: resolveProxy().kind,
      proxyChannels: resolveProxy().channels,
      commandEnabled: Boolean(s().commandEnabled),
      commandName: String(s().commandName || 'music'),
    }
  })
  return {
    _cache: cache,
  }
}

async function playSong(
  ctx: Ctx,
  cache: PlayCache,
  target: Target,
  platform: 'bilibili' | 'netease',
  key: string,
  title: string,
  effective: () => { source: PlaySource; targetSec: number },
  delivery: Delivery = 'voice',
): Promise<{ ok: true; title: string } | { ok: false; message: string }> {
  const label = deliveryLabel[delivery]
  const account = ctx.bots.get(target.botId, target.platform)
  const selfId = account?.selfId
  if (!account?.supports(delivery))
    return { ok: false, message: '该机器人不支持发送' + label }
  const { targetSec } = effective()
  const ck = cacheKey({ platform, key, targetSec, startSec: 0 })
  try {
    const hit = cache.get(ck)
    const track = hit
      ? { bytes: await readFile(hit), title: title || key }
      : await prepareSong(ctx, cache, ck, platform, key, title, targetSec)
    if (ctx.scope?.isActive === false || ctx.bots.get(target.botId, target.platform)?.selfId !== selfId)
      return { ok: false, message: '机器人账号已变化，取消发送' }
    const sent = await sendAudio(ctx, target, track.bytes, track.title, delivery)
    if (!sent) return { ok: false, message: label + '没发出去（可能网关没连上）' }
    return { ok: true, title: track.title }
  } catch (error) {
    if (error instanceof DeliveryUnconfirmed) return { ok: false, message: error.message }
    return { ok: false, message: '点歌失败：' + ((error && (error as Error).message) || error) }
  }
}

async function prepareSong(
  ctx: Ctx,
  cache: PlayCache,
  ck: string,
  platform: 'bilibili' | 'netease',
  key: string,
  title: string,
  targetSec: number,
) {
  const work = join(cache.dir, 'work-' + randomUUID())
  const out = join(work, 'rendered.mp3')
  try {
    let downloadUrl: string
    let resolvedTitle = String(title || '').trim()
    if (platform === 'bilibili') {
      const info = await resolveBili(transport(ctx), key)
      downloadUrl = info.url
      resolvedTitle = resolvedTitle || info.title
    } else {
      const info = await songUrlNetease(transport(ctx), key)
      if (!info.url)
        throw Error('没拿到网易云的下载地址（完整音源的 Meting 后端暂时都不可用，稍后再试）')
      downloadUrl = info.url
    }
    const ext = platform === 'netease' ? '.mp3' : '.mp4'
    const srcFile = join(work, key.replace(/[^0-9A-Za-z]/g, '') + ext)
    await downloadTo(transport(ctx), downloadUrl, srcFile)
    await extractAudio(ctx.ffmpeg, srcFile, out, { startSec: 0, targetSec })
    const bytes = await readFile(out)
    if (!bytes.length) throw Error('转码后的音频为空')
    try {
      cache.publish(ck, out)
    } catch (error) {
      ctx.logger.warn('[点歌] 本地缓存保存失败，本次仍将发送已转码的音频', String(error))
    }
    return { bytes, title: resolvedTitle || key }
  } finally {
    try {
      rmSync(work, { recursive: true, force: true })
    } catch {}
  }
}

class DeliveryUnconfirmed extends Error {}

async function sendAudio(
  ctx: Ctx,
  target: Target,
  bytes: Buffer,
  title: string,
  delivery: Delivery,
) {
  const src = 'data:audio/mpeg;base64,' + bytes.toString('base64')
  const filename =
    title
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
      .trim()
      .replace(/\.mp3$/i, '')
      .slice(0, 100) || '点歌'
  const audio = delivery === 'file' ? h.file(src, filename + '.mp3') : h.voice(src, { name: title })
  const start = Date.now()
  try {
    const receipt = await sendTo(ctx, target, audio)
    return ctx.text.sent(receipt)
  } catch (error) {
    const unconfirmed =
      error instanceof Error &&
      'code' in error &&
      error.code === 'AURABOT_DELIVERY' &&
      'outcome' in error &&
      error.outcome === 'unknown'
    const timeout = error instanceof Error && /超时|timeout|timed?\s*out/i.test(error.message)
    const status = unconfirmed ? '送达未确认' : '发送失败'
    ctx.logger.warn(
      `[点歌] ${target.platform}/${target.type} ${delivery} ${status}，音频 ${bytes.length} 字节，发送耗时 ${Date.now() - start} ms`,
      timeout ? '回执超时' : error instanceof Error ? error.name : '未知错误',
    )
    if (!unconfirmed) throw error
    throw new DeliveryUnconfirmed(
      `《${title}》的${deliveryLabel[delivery]}${timeout ? '等待回执超时' : '未收到有效回执'}，暂时无法确认是否送达。请先检查聊天记录，未收到再点一次。`,
    )
  }
}
