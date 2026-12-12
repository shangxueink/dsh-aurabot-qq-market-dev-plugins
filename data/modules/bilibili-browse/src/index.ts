import { readFileSync, existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Ctx, Target, ToolSpec } from '@aurabot/plugin-api'
import { Client } from './client.js'
import { Library } from './video.js'
import { Journal } from './journal.js'
import { frames } from './frames.js'
import { sharing } from './share.js'
import { feed, openLogin, subscriptions, type Site, type Candidate } from './sources.js'
import type { Session } from '@aurabot/plugin-api'
import { browse } from './browse.js'
import { accountKey, archiveLegacy, adoptLegacy, type Account, type Legacy } from './migration.js'

export { config } from './settings.js'
export const toolNames = ['bili_recent_shares', 'bili_send_shot']
export const toolSummary = ({ tools }: { tools: readonly string[] }) =>
  tools.includes('bili_send_shot') ? '回顾 B 站分享、发送公开视频帧。' : '回顾本会话最近的 B 站分享及来源。'

export const name = '网上冲浪'
export const botScoped = false
export const usage =
  '每轮从订阅中随机选一个平台。默认只浏览 B 站，其他平台需浏览器服务。值得分享才私聊主人。开启群推送后，每轮最多自动分享给一个匹配的群或频道。'
export const configSections = [
  { title: '账号', fields: ['cookie'] },
  {
    title: '浏览节奏',
    fields: ['subscriptions', 'autoBrowse', 'intervalHours', 'maxRunsPerDay', 'perRun', 'offpeak'],
  },
  {
    title: '选片与画面',
    fields: ['minViews', 'maxAgeDays', 'vision', 'visionFrames', 'shotLibrary'],
  },
  {
    title: '分享与审批',
    fields: [
      'shareToGroups',
      'groupWhitelist',
      'destinations',
      'shareLimit',
      'pendingHours',
      'queueLimit',
      'shareHistory',
      'autoContext',
    ],
  },
]
const settings = configSections.flatMap((section) => section.fields)
export function apply(ctx: Ctx) {
  const api = new Client(
    () => String(ctx.config.cookie || ''),
    (url, init) =>
      ctx.scope.run((signal) => fetch(url, { ...init, signal }), init?.signal ?? undefined),
  )
  const videos = new Library(api)
  const online = () => ctx.bots.list().filter((b) => b.status === 'online' && b.selfId)
  const findBot = (a: Account) =>
    online().find((b) => b.platform === a.platform && b.selfId === a.selfId)
  const findSelf = (t: Target) => {
    const bot = ctx.bots.get(t.botId, t.platform)
    return bot?.status === 'online' ? bot.selfId : undefined
  }
  const legacyActive = () => {
    const service = ctx.get<{ accounts?: unknown }>('bilibili')
    return !!service && !service.accounts
  }
  const active = () => ctx.scope.isActive && ctx.root.config.enabled !== false && !legacyActive()
  const dirs = (...parts: string[]) => ctx.dataDir(...parts)
  const archive = dirs('legacy')
  const known = new Map<string, ReturnType<typeof open>>()
  function open(account: Account) {
    const key = accountKey(account)
    const journal = new Journal(dirs('account-' + key + '.json'))
    if (!journal.data.account) {
      journal.data.account = { platform: account.platform, selfId: account.selfId }
      journal.save()
    }
    const shots = frames(ctx, api, key)
    const share = sharing(ctx, journal, active, account)
    const scope = () => {
      const target = ((ctx.config.destinations as Target[]) || []).find(
        (t) => t.platform === account.platform && findSelf(t) === account.selfId,
      )
      const bot = target ? ctx.bots.get(target.botId, target.platform) : findBot(account)
      if (!bot) throw Error('该机器人未在线')
      return { bot, target: target || { type: 'private' as const, id: bot.selfId } }
    }
    const duty = browse(ctx, videos, journal, shots, share, () => active() && !!findBot(account), {
      profile: key,
      interests: () => journal.data.interests || [],
      think(prompt) {
        const { bot, target } = scope()
        return ctx.think(bot, target, prompt, {
          key: 'bilibili-browse',
          title: '网上冲浪',
          noTools: true,
          timeoutMs: 120000,
        })
      },
      cooldown() {
        const { bot, target } = scope()
        return ctx.thinkCooldown(bot, target, 'bilibili-browse')
      },
    })
    return { journal, shots, share, duty }
  }
  function profile(account: Account) {
    if (!account?.selfId || !account.platform) throw Error('请选择机器人账号')
    const key = accountKey(account)
    let result = known.get(key)
    if (!result) {
      result = open({ platform: account.platform, selfId: account.selfId })
      known.set(key, result)
    }
    const legacyFile = join(archive, 'journal.json')
    if (!result.journal.data.migrated && existsSync(archive)) {
      const info = new Journal(dirs('migration.json')).data
      const old = new Journal(legacyFile)

      adoptLegacy(
        result.journal,
        old,
        account,
        info.interests || [],
        archive,
        dirs('frames-' + key),
      )
    }
    return result
  }
  function accounts() {
    const list = new Map<string, Account>()
    for (const bot of online())
      list.set(accountKey(bot), { platform: bot.platform, selfId: bot.selfId })
    for (const name of readdirSync(dirs())) {
      if (!/^account-[a-f0-9]{64}\.json$/.test(name)) continue
      const a = new Journal(dirs(name)).data.account
      if (a && !list.has(accountKey(a))) list.set(accountKey(a), a)
    }
    return [...list.values()]
  }
  ctx.inject(['bilibili-legacy-browsing'], () => {
    const old = ctx.get<Legacy>('bilibili-legacy-browsing')!
    const prior = old.settings()
    const marker = new Journal(dirs('migration.json'))
    if (marker.data.migrated) return
    archiveLegacy(old, archive)
    const saved = ctx.root.config.ext?.[ctx.id] || {}
    const patch = Object.fromEntries(
      settings
        .filter((key) => key !== 'cookie' && key in prior && !(key in saved))
        .map((key) => [key, prior[key]]),
    )
    marker.data.interests = Array.isArray(prior.keywords)
      ? prior.keywords.filter((k) => typeof k === 'string')
      : []
    if (Object.keys(patch).length) ctx.updateConfig(patch)
    marker.data.migrated = true
    marker.save()
  })
  const sharingEnabled = (a: Account) => !!ctx.config.shareHistory && !!a?.selfId && !!a.platform
  const previews = new Map<string, { item: Candidate; at: number }>()
  const windows = new Set<Awaited<ReturnType<typeof openLogin>>>()
  ctx.on('dispose', () => Promise.all([...windows].map((b) => b.close().catch(() => {}))))
  ctx.provide('bilibili-browse', {
    async check(session: Session, action: string, value: string) {
      const account = { platform: session.platform, selfId: session.selfId }
      const key = accountKey(account)
      const scope = JSON.stringify([key, session.bot.id, session.userId])
      const valid = () =>
        !!account.selfId &&
        session.type === 'private' &&
        session.authority >= 5 &&
        active() &&
        !ctx.root.config.debug &&
        findBot(account)?.id === session.bot.id
      if (!valid()) return '仅支持当前在线账号的主人私聊，请关闭调试模式。'
      if (action === 'share') {
        const preview = previews.get(scope)
        if (!preview || Date.now() - preview.at > 300000)
          return '请先读取一个站点，5 分钟内可推送预览的第一条。'
        if (!/^[1-9]\d{4,11}$/.test(value)) return '请指定测试群号。'
        previews.delete(scope)
        return profile(account).share.previewShare(
          { ...session.target, type: 'group', id: value },
          { ...preview.item, part: 1, at: preview.at, thought: '【群推送测试】' },
        )
      }
      if (!subscriptions.includes(value)) return '不支持该站点。'
      if (action === 'login') {
        if (value === 'B站') {
          const status = await api.account()
          return status.loggedIn
            ? 'B站已登录。'
            : 'B站未登录，请在网上冲浪配置中设置 Cookie，勿发到聊天。'
        }
        const browser = await openLogin(ctx, value as Site, key)
        if (!valid()) {
          await browser.close()
          return '会话已变更。'
        }
        windows.add(browser)
        ctx.setTimeout(() => {
          windows.delete(browser)
          return browser.close().catch(() => {})
        }, 180000)
        return '已在宿主打开' + value + '，请自行登录并关闭窗口后再读取。3 分钟后自动关闭。'
      }
      previews.delete(scope)
      const rows: Candidate[] =
        value === 'B站' ? await videos.list() : await feed(ctx, value as Site, key)
      if (!rows.length || !valid()) return '未读到内容或机器人已切换。'
      if (previews.size >= 64) previews.delete(previews.keys().next().value!)
      previews.set(scope, { item: rows[0], at: Date.now() })
      return (
        value +
        ' · 读到 ' +
        rows.length +
        ' 条。待分享第一条《' +
        rows[0].title +
        '》。5 分钟内可用「验收 群推送 群号 确认」。'
      )
    },
    state: (a: Account) => ({
      history: sharingEnabled(a)
        ? profile(a)
            .journal.data.history.filter((v) => v.public !== false && !v.site)
            .map((v) => ({
              kind: 'watch',
              at: v.at,
              item: { bvid: v.bvid, title: v.title, author: v.author, cover: v.cover },
            }))
        : [],
    }),
    publicShots: (a: Account) =>
      sharingEnabled(a)
        ? profile(a)
            .shots.list()
            .filter((s) => s.public)
        : [],
  })
  ctx.on('chat/quote-source', ({ target, selfId, messageId }) =>
    selfId && ctx.scope.isActive
      ? profile({ platform: target.platform, selfId }).journal.quoteSource(
          target,
          selfId,
          messageId,
        )
      : undefined,
  )
  ctx.prompt(({ target }) => {
    const selfId = target && findSelf(target)
    if (!target || !selfId || ctx.config.autoContext === false) return
    const { journal } = profile({ platform: target.platform, selfId })
    const latest = journal.recent(target, selfId)[0]
    const lines: string[] = []
    if (latest) {
      const summary = latest.bvid
        ? JSON.stringify({
            BV: latest.bvid,
            标题: latest.title,
            链接: latest.url,
            简介: latest.desc?.slice(0, 160),
          })
        : latest.source.slice(0, 420)
      lines.push(
        '你在 ' + new Date(latest.at).toISOString() + ' 已向当前会话分享视频。视频资料：' + summary,
        '可调用 bili_recent_shares 查看当前会话最近五条分享的完整来源和精选评论。',
      )
    }
    const owner =
      target.type === 'private' &&
      ctx.services
        .get('identity-directory')
        ?.level({ kind: 'user', id: target.id, platform: target.platform, botId: target.botId }) >=
        4
    if (owner) {
      const watched = journal.data.history.find(
        (v) =>
          v.public !== false &&
          !journal.data.deliveries.some((d) =>
            d.video ? d.video.bvid === v.bvid : d.source.split('\n').includes('BV 号：' + v.bvid),
          ),
      )
      if (watched)
        lines.push(
          '本账号另有一条浏览记录，尚无分享回执：' +
            JSON.stringify({
              时间: new Date(watched.at).toISOString(),
              BV: watched.bvid,
              标题: watched.title.slice(0, 160),
            }),
        )
    }
    return lines.length ? lines.join('\n') : undefined
  })
  ctx.tool(({ target }) => {
    const selfId = target && findSelf(target)
    if (!target || !selfId) return null
    const { journal, shots } = profile({ platform: target.platform, selfId })
    const tools: ToolSpec[] = [
      {
        name: 'bili_recent_shares',
        description:
          '查询此账号向当前会话最近分享的五条网上冲浪内容和截图的来源、时间、简介及热评。',
        properties: {},
        execute: () =>
          ctx.scope.isActive && findSelf(target) === selfId
            ? { shares: journal.recent(target, selfId) }
            : { ok: false, message: '原机器人已离线或已切换账号' },
      },
    ]
    const canSendShot = () =>
      active() &&
      ctx.config.shareHistory &&
      ctx.config.vision &&
      ctx.bots.get(target.botId, target.platform)?.supports('image', target.type)
    if (canSendShot())
      tools.push({
        name: 'bili_send_shot',
        description: '发送这个机器人看过的公开视频帧到当前会话',
        properties: { query: { type: 'string', description: '视频标题或 BV 号' } },
        async execute({ query }) {
          const bot = ctx.bots.get(target.botId, target.platform)
          if (!canSendShot() || !bot || bot.selfId !== selfId || bot.status !== 'online')
            return { ok: false, message: '原机器人已离线或已切换账号' }
          const item = shots
            .list()
            .find((s) => s.public && (s.title + ' ' + s.bvid).includes(String(query || '')))
          if (!item) return { ok: false, message: '没有匹配的视频帧' }
          const image = ctx.h.image(
            'data:image/jpeg;base64,' + readFileSync(item.path).toString('base64'),
          )
          const receipt =
            target.type === 'private'
              ? await bot.sendPrivateMessage(target.id, image)
              : await bot.sendMessage(target.id, image)
          if (!ctx.text.sent(receipt)) return { ok: false }
          const viewed = journal.data.history.find(
            (v) => v.public !== false && v.bvid === item.bvid && v.at === item.at,
          )
          journal.recordDelivery(target, selfId, receipt, { ...viewed, ...item }, ctx.text.sent)
          return {
            ok: true,
            source: item.preview ? '进度条预览帧' : '视频截帧',
            second: item.second,
          }
        },
      })
    return tools
  })
  ctx.middleware(async (session, next) => {
    const match = /^(分享|跳过)\s+([a-f\d]{8})$/i.exec(session.content.trim())
    if (!match || session.type !== 'private' || !(session.authority >= 4) || !session.selfId)
      return next()
    const { share, journal } = profile(session)
    if (!journal.pending().some((p) => p.id === match[2])) return next()
    await share.decide(match[2], match[1] === '分享')
    await session.send('已处理 ' + match[2])
  })
  ctx.setInterval(
    async () => {
      if (!active() || !ctx.config.autoBrowse) return
      const accounts = new Map(online().map((bot) => [accountKey(bot), bot]))
      for (const account of accounts.values()) {
        try {
          await profile(account).duty.run()
        } catch (error) {
          ctx.logger.warn('网上冲浪失败', account.platform, account.selfId, error)
        }
      }
    },
    60000,
    '网上冲浪',
  )
  async function selected(req: any) {
    const body = await ctx.server.body(req)
    const a = accounts().find((a) => a.platform === body.platform && a.selfId === body.selfId)
    if (!a) throw Error('请选择已有机器人账号')
    return { body, a, ...profile(a) }
  }
  ctx.server.get('/accounts', () => ({ accounts: accounts(), legacyActive: legacyActive() }))
  ctx.server.post('/state', async (req) => {
    const { journal, shots } = await selected(req)
    return {
      interests: journal.data.interests || [],
      history: journal.data.history,
      shares: journal.data.deliveries,
      pending: journal.pending(),
      lastRun: journal.data.lastRun,
      shots: shots
        .list()
        .slice(0, 80)
        .map(({ md5, bvid, title, second, preview }) => ({ md5, bvid, title, second, preview })),
    }
  })
  ctx.server.post('/interests', async (req) => {
    const { body, journal } = await selected(req)
    if (
      !Array.isArray(body.interests) ||
      body.interests.length > 50 ||
      body.interests.some((v) => typeof v !== 'string' || v.length > 80)
    )
      throw Error('最多 50 个兴趣，每个不超过 80 字')
    journal.data.interests = [
      ...new Set<string>(body.interests.map((v) => v.trim()).filter(Boolean)),
    ]
    journal.save()
    return { ok: true }
  })
  ctx.server.get('/account', () => api.account())
  ctx.server.post('/browse', async (req) => {
    const { duty } = await selected(req)
    if (!active()) throw Error('请更新或停用旧版哔哩哔哩插件后再浏览')
    return duty.run(true)
  })
  ctx.server.post('/decide', async (req) => {
    const { body, share } = await selected(req)
    if (typeof body.accept !== 'boolean') throw Error('请选择同意或跳过')
    return share.decide(String(body.id), body.accept)
  })
}
