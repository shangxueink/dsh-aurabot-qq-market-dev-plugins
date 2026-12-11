import { createAssets } from './media/assets.js'
import { createArchive } from './media/archive.js'
import { schemaDefaults, type ConnectedBot as Bot, type Ctx } from '@aurabot/plugin-api'
import { account } from './account.js'
import { audience, createDiary } from './diary.js'
import { createSocial } from './social.js'

import { profileSchema, type Config } from './config.js'
import { accountHint, accountProfiles, isOneBotAccount } from './profiles.js'

export { config } from './config.js'
export const name = 'QQ 空间'
export const botScoped = false
export const usage =
  '选择通过 **OneBot v11** 接入的 QQ 账号，勾选「为此账号启用 QQ 空间」并保存。日记、可见范围和互动排期按账号分别设置。'

export function apply(ctx: Ctx) {
  const defaults = schemaDefaults(profileSchema) as Omit<Config, 'botId'>
  const qqBots = () => ctx.bots.list().filter((bot) => bot.platform === 'qq')
  const profiles = () =>
    accountProfiles(
      ctx.config,
      qqBots().map((bot) => bot.id),
      defaults,
    )
  const enabledProfiles = () =>
    profiles().filter((row) => {
      const bot = ctx.bots.get(row.botId, 'qq')
      return row.enabled && bot && isOneBotAccount(bot)
    })
  const profile = (id: string) => enabledProfiles().find((row) => row.botId === id)
  const connections = new Map<string, ReturnType<typeof connect>>()
  function connect(bot: Bot) {
    const selfId = bot.selfId
    const settings = () => {
      const selected = profile(bot.id)
      if (!selected) throw Error('此账号的 QQ 空间已停用')
      return selected
    }
    const selected: ReturnType<typeof account> = account(
      ctx,
      bot,
      settings,
      (): boolean =>
        connections.get(bot.id)?.selected === selected &&
        bot.status === 'online' &&
        bot.selfId === selfId &&
        ctx.bots.get(bot.id, 'qq') === bot &&
        !!profile(bot.id),
    )
    return {
      bot,
      selfId,
      selected,
      diary: createDiary(ctx, selected),
      archive: createArchive(ctx, selected),
      social: createSocial(ctx, selected),
    }
  }
  ctx.on('dispose', () => {
    for (const acct of connections.values()) acct.archive.dispose()
    connections.clear()
  })
  function online(id: string) {
    const bot = ctx.bots.get(id, 'qq')
    const old = connections.get(id)
    if (
      old &&
      (old.bot !== bot || old.selfId !== bot?.selfId || bot.status !== 'online' || !profile(id))
    ) {
      old.archive.dispose()
      connections.delete(id)
    }
    if (!bot?.selfId || bot.status !== 'online' || !profile(id)) return
    if (!connections.has(id)) connections.set(id, connect(bot))
    return connections.get(id)
  }
  function requireAccount(req: Parameters<typeof ctx.server.query>[0]) {
    const id = ctx.server.query(req).botId
    const enabled = enabledProfiles()
    const acct = online(id || (enabled.length === 1 ? enabled[0].botId : ''))
    if (!acct) throw Error('请选择已启用 QQ 空间的在线机器人')
    return acct
  }
  function selectionHint() {
    const bots = qqBots()
    return accountHint(ctx.config, bots.length, bots.filter(isOneBotAccount))
  }
  let lastHint = ''
  async function eachAccount(run: (acct: ReturnType<typeof connect>) => Promise<unknown>) {
    if (ctx.root.config.enabled === false) return
    const rows = enabledProfiles()
    const hint = selectionHint()
    if (hint && hint !== lastHint) ctx.logger.warn(hint)
    lastHint = hint
    for (const id of new Set([...connections.keys(), ...rows.map((row) => row.botId)])) {
      const acct = online(id)
      if (acct) {
        try {
          await run(acct)
        } catch (error) {
          ctx.logger.warn('QQ 空间任务失败', id, String(error))
        }
      }
    }
  }
  ctx.middleware(async (session, next) => {
    const acct = session.platform === 'qq' && online(session.bot.id)
    if (
      acct &&
      acct.bot === session.bot &&
      acct.selected.settings().middlewareEnabled &&
      session.content.trim()
    )
      acct.diary.remember(session.userName || session.userId, session.content)
    return next()
  })
  ctx.setInterval(
    () =>
      eachAccount(async (acct) => {
        await acct.diary.tick()
        await acct.social.tick()
      }),
    60_000,
  )
  if (profiles().some((row) => row.enabled && row.commands))
    ctx
      .command('diary')
      .alias('日记')
      .action(async ({ session }) => {
        const acct = online(session.bot.id)
        if (
          !acct ||
          !acct.selected.settings().commands ||
          session.platform !== 'qq' ||
          session.bot.id !== acct.bot.id ||
          !(session.authority >= 4)
        )
          return
        await acct.diary.write(false)
        await session.send('空间日记已发布')
      })
  ctx.tool(({ target, level, sessionId }) => {
    if (target?.platform !== 'qq' || level !== 'full') return null
    const acct = online(target.botId)
    if (!acct) return null
    return {
      name: 'qq_send_qzone',
      description: '在当前机器人的 QQ 空间发布一条说说。可见范围由空间设置决定，可收窄为仅自己。',
      parameters: {
        type: 'object',
        properties: {
          content: { type: 'string' },
          images: { type: 'array', items: { type: 'string' } },
          visibility: { type: 'string', enum: ['self'] },
        },
        required: ['content'],
      },
      async execute({ content, visibility, images }) {
        if (!ctx.turnFromOwner(sessionId)) return { ok: false, message: '只有主人能要求发布说说' }
        return acct.diary.post(
          String(content || ''),
          visibility,
          Array.isArray(images)
            ? images.filter((url): url is string => typeof url === 'string')
            : [],
        )
      },
    }
  })

  ctx.server.get('/accounts', () => {
    const bots = qqBots()
    const accounts = bots.filter(isOneBotAccount).map((bot) => ({ id: bot.id, selfId: bot.selfId }))
    return {
      ok: true,
      accounts,
      qqIds: bots.map((bot) => bot.id),
      hint: accountHint(ctx.config, bots.length, accounts),
    }
  })
  ctx.server.get('/state', (req) => {
    const id = ctx.server.query(req).botId
    const rows = enabledProfiles()
    const acct = online(id || (rows.length === 1 ? rows[0].botId : ''))
    if (!acct)
      return {
        ok: true,
        online: false,
        reason: selectionHint() || '请选择已启用 QQ 空间的在线机器人',
      }
    return {
      ok: true,
      online: true,
      botId: acct.bot.id,
      history: acct.diary.history(),
      plan: acct.diary.plan(),
      social: acct.social.state(),
    }
  })
  ctx.setInterval(() => eachAccount((acct) => acct.archive.collect()), 300_000)
  ctx.server.get('/archive', (req) => requireAccount(req).archive.state())
  ctx.server.post('/archive/collect', (req) => requireAccount(req).archive.collect())
  const assets = createAssets(ctx)
  ctx.server.get('/diary/image', (req, res) => {
    try {
      const bytes = assets.read(ctx.server.query(req).id)
      ctx.server.send(res, 200, bytes, ctx.media.inspect(bytes).mime)
    } catch {
      ctx.server.send(res, 404, '', 'text/plain')
    }
  })
  ctx.server.get('/privacy', (req) => ({
    ok: true,
    ...audience(requireAccount(req).selected.settings()),
  }))
  ctx.server.get('/friends', async (req) => ({
    ok: true,
    friends: await requireAccount(req).selected.call('get_friend_list', {}),
  }))
  ctx.server.post('/diary/preview', (req) => requireAccount(req).diary.write(true))
  ctx.server.post('/diary/run', async (req) =>
    requireAccount(req).diary.write(false, (await ctx.server.body(req)).visibility),
  )
  ctx.server.post('/diary/delete', async (req) =>
    requireAccount(req).diary.remove(String((await ctx.server.body(req)).tid || '')),
  )
  ctx.server.post('/diary/sync', (req) => requireAccount(req).diary.syncHistory())
  ctx.server.post('/social/run', (req) => requireAccount(req).social.run())
}
