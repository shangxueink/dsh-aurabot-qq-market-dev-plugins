import { h } from 'aurabot'
import {
  Schema,
  type Ctx,
  type Session,
  type ToolContext,
  type ToolSpec,
  type Target,
  type SubscriptionSubject,
} from 'aurabot'
import { openStore, room, sameAuthor, type Update } from './store.js'

export const toolNames = ['bili_dynamic_subscribe', 'bili_dynamic_list', 'bili_dynamic_unsubscribe']
export const toolSummary = '查看、添加或取消群内 B 站图文动态订阅，可能同步关注或取关。'

export const name = '哔哩哔哩动态订阅'
export const inject = ['bilibili', 'database', 'subscriptions']
export const usage =
  '在内置「订阅推送中心」按 UP 主调整接收范围。同一 UP 主的文字、图片和专栏共用连线，不影响其他 UP 主。默认不向任何群推送，订阅名单由模型工具写入数据库。先在服务「哔哩哔哩账号」扫码登录。群里说「订阅 UID 123456 的动态」即可推送新图文，引用推送说「以后别推他的动态了」可取消。权限 4 可管理本群，主人可以指定同一机器人的其他获准群。首次订阅会自动关注，最后一群退订时只撤销插件新增的关注。'
export const config = Schema.object({
  accountUid: Schema.string()
    .default('')
    .description('动态来源账号 UID。只登录了一个哔哩哔哩账号时可留空，多账号时请填入指定账号。'),
})
type Service = {
  accounts(): string[]
  account(uid: string): {
    dynamics: { watch(): () => void }
    internal(action: string, params: { uid: string }): Promise<unknown>
  }
}
type Turn = ToolContext
const numeric = (s: string) => /^[1-9]\d{0,19}$/.test(s)
function contains(text: string, id: string) {
  return text.split(/[^\d]+/).includes(id)
}
function receiptIds(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(receiptIds)
  if (typeof value === 'string' || typeof value === 'number') return [String(value)]
  const obj = value as { id?: string; message_id?: string } | null
  const id = obj?.id ?? obj?.message_id
  return id ? [String(id)] : []
}
export async function apply(ctx: Ctx) {
  const service = ctx.require<Service>('bilibili')
  const store = await openStore(ctx)
  const router = ctx.subscriptions!
  const authorId = (uid: string) => 'up:' + uid
  router.register({
    name: '哔哩哔哩动态',
    emptyHint: '先在群里说「订阅 B 站 UID 123456 的动态」，再刷新查看 UP 主。',
    features(id) {
      const names = new Map<string, string>()
      if (!id) {
        for (const s of store.state.sent) if (s.author) names.set(s.uid, s.author)
        for (const { item } of store.state.pending)
          if (item.authorName) names.set(item.authorUid, item.authorName)
      }
      const entries = new Map<string, SubscriptionSubject>()
      for (const r of store.state.routes) {
        const feature = authorId(r.uid)
        if (id && id !== feature) continue
        if (!entries.has(feature))
          entries.set(feature, {
            id: feature,
            name: names.get(r.uid) || 'UP 主 ' + r.uid,
            identity: 'UID ' + r.uid,
            description: '文字、图片和专栏动态',
            origins: [],
          })
        entries.get(feature)!.origins.push({
          ...r.target,
          selfId: r.selfId,
          binding: r.account + ':' + r.since,
        })
      }
      return [...entries.values()]
    },
  })
  const monitors = new Map<string, () => void>()
  let stopped = false
  const active = () => !stopped && ctx.root.config.enabled && !ctx.root.config.debug
  function sync() {
    const accounts = new Set(store.state.routes.map((r) => r.account))
    for (const [uid, stop] of monitors)
      if (!accounts.has(uid)) {
        stop()
        monitors.delete(uid)
      }
    for (const uid of accounts)
      if (!monitors.has(uid)) {
        const api = service.account(uid)
        if (!api.dynamics?.watch) throw Error('请更新主框架以使用关注动态监听。')
        monitors.set(uid, api.dynamics.watch())
      }
  }
  function allowed(target: Target, selfId: string) {
    const bot = ctx.bots.get(target.botId, target.platform)
    if (
      !active() ||
      target.type === 'private' ||
      !bot ||
      bot.selfId !== selfId ||
      bot.status !== 'online'
    )
      return
    if (
      ctx.accessOf({
        bot,
        authority: 1,
        userId: '',
        channelId: target.id,
        type: target.type,
      } as Parameters<Ctx['accessOf']>[0]) !== 'whitelisted'
    )
      return
    return bot
  }
  let chain = Promise.resolve()
  function serial<T>(fn: () => Promise<T>) {
    const task = chain.then(fn)
    chain = task.then(
      () => {},
      () => {},
    )
    return task
  }

  async function flush() {
    if (!active()) return
    for (const job of store.state.pending) {
      if (!active()) return
      const { item, key } = job
      const r = store.state.routes.find(
        (r) => room(r.target, r.selfId) === key && sameAuthor(r, item.accountUid, item.authorUid),
      )
      const rest = store.state.pending.filter((p) => p !== job)
      if (!r || job.at < Date.now() - 86400000) {
        await store.commit({ pending: rest })
        continue
      }
      if (job.retryAt && Date.now() < job.retryAt) continue
      const feature = authorId(item.authorUid)
      const configured = router.configured(feature)
      if (configured === false) {
        await store.commit({ pending: rest })
        continue
      }
      if (configured === undefined && !allowed(r.target, r.selfId)) continue
      const body = [
        item.authorName + ' 发布了动态',
        item.text,
        'https://t.bilibili.com/' + item.dynamicId,
      ]
        .filter(Boolean)
        .join('\n')
      const parts = [h.text(body), ...item.images.map((url) => h.image(url))]
      const sent = [...store.state.sent]
      const record = (destination: string, ids: string[], account: string) => {
        if (sent.some((s) => s.key === destination && s.dynamicId === item.dynamicId)) return
        sent.push({
          key: destination,
          ids,
          at: Date.now(),
          uid: item.authorUid,
          author: item.authorName,
          dynamicId: item.dynamicId,
          account,
        })
      }
      try {
        const result = await router.publish({
          feature,
          source: { ...r.target, selfId: r.selfId },
          content: parts,
          key: item.dynamicId,
          expiresAt: job.at + 86400000,
        })
        for (const { target, ids } of result.receipts) {
          const destination = room(target, target.selfId)
          const binding = store.state.routes.find(
            (row) => row.uid === item.authorUid && room(row.target, row.selfId) === destination,
          )
          record(destination, receiptIds(ids), binding?.account ?? item.accountUid)
        }
        if (!result.ok) throw Error('平台未确认')
      } catch {
        const attempts = job.attempts + 1
        ctx.logger.warn(
          '动态 ' + item.dynamicId + ' 推送未确认，' + (attempts < 3 ? '稍后重试' : '已停止重试'),
        )
        await store.commit({
          sent,
          pending:
            attempts < 3 ? [...rest, { ...job, attempts, retryAt: Date.now() + 60000 }] : rest,
        })
        continue
      }
      record(key, [], item.accountUid)
      await store.commit({ pending: rest, sent })
    }
  }
  ctx.on('bilibili/feed-update', (item: Update) => {
    if (
      !active() ||
      !monitors.has(item.accountUid) ||
      !['DYNAMIC_TYPE_DRAW', 'DYNAMIC_TYPE_WORD', 'DYNAMIC_TYPE_ARTICLE'].includes(item.type) ||
      (!item.text && !item.images.length)
    )
      return
    return serial(async () => {
      if (!active()) return
      await store.enqueue(item)
      await flush()
    })
  })
  ctx.on(
    'chat/quote-source',
    ({ target, selfId, messageId }: { target: Target; selfId: string; messageId: string }) => {
      const s = store.quote(target, selfId, messageId)
      if (s)
        return {
          at: s.at,
          text:
            '哔哩哔哩动态订阅推送，作者 ' +
            s.author +
            '（UID ' +
            s.uid +
            '），动态 ' +
            s.dynamicId +
            '。如要求取消，使用 bili_dynamic_unsubscribe 并省略 uid。',
        }
    },
  )
  ctx.on('message', (session: Session) => {
    if (!active() || session.type === 'private' || session.userId === session.bot.selfId) return
    const text = session.content.trim()
    const replyId =
      session.quote?.id || session.elements?.find((el) => el.type === 'quote')?.attrs.id
    const quoted = replyId && store.quote(session.target, session.bot.selfId, String(replyId))
    if (
      (quoted && /取关|取消|别.{0,4}推|不要.{0,4}推|停推/.test(text)) ||
      (/订阅|取关|关注|推送/.test(text) &&
        /哔哩哔哩|B站|UID\s*[:：]?\s*\d+|博主.{0,12}动态|动态.{0,12}博主/i.test(text))
    )
      ctx.requestTurn?.(session)
  })
  ctx.on('dispose', () => {
    stopped = true
    for (const stop of monitors.values()) stop()
    monitors.clear()
    return chain
  })
  sync()
  ctx.setInterval(
    () => {
      if (store.state.pending.length && active()) return serial(flush)
    },
    60000,
    '重试待发 B站动态',
  )

  function selected() {
    const accounts = service.accounts()
    const id = String(ctx.config.accountUid || '').trim()
    if (id) return accounts.includes(id) ? id : ''
    return accounts.length === 1 ? accounts[0] : ''
  }

  function decline(message: string): never {
    throw new Refusal(message)
  }
  class Refusal extends Error {}
  async function manage(turn: Turn, op: string, args: Record<string, unknown>) {
    const source = turn.target
    const self = turn.selfId
    const mid = String(args.messageId || turn.session?.messageId || '')
    const read = () => turn.sourceMessage?.(mid)
    const msg = read()
    if (
      !source ||
      source.type === 'private' ||
      !self ||
      !turn.session?.platformTurn ||
      !msg?.userId ||
      !active()
    )
      decline('请在群里直接提出订阅要求，并使用本轮发言的消息 ID。')
    const id = String(args.groupId || source.id).trim()
    const cross = id !== source.id
    const authorized = () => {
      const current = read()
      return (
        active() &&
        turn.session?.platformTurn &&
        current?.userId === msg.userId &&
        Math.min(current.authority, turn.session.authority) >= (cross ? 5 : 4)
      )
    }
    if (!authorized())
      decline(
        cross
          ? '权限不足，只有主人可以管理其他群的订阅。'
          : '你的权限等级不够哦，管理本群订阅需要权限 4 或以上。',
      )
    if (
      cross &&
      (!/^[\w-]{1,128}$/.test(id) ||
        !(numeric(id) ? contains(msg.text, id) : msg.text.includes(id)))
    )
      decline('请在请求里明确写出目标群 ID。')
    const target = { ...source, id }
    const key = room(target, self)
    const here = () => store.state.routes.filter((r) => room(r.target, r.selfId) === key)
    if (op === 'list') {
      const routes = here()
      return routes.length
        ? '群 ' + id + ' 订阅的哔哩哔哩 UID 为 ' + routes.map((r) => r.uid).join('、')
        : '群 ' + id + ' 还没有动态订阅。'
    }
    const quote = msg.replyId ? store.quote(source, self, msg.replyId) : undefined
    const uid = String(args.uid || quote?.uid || '').trim()
    if (!numeric(uid) || (!contains(msg.text, uid) && quote?.uid !== uid))
      decline('请明确提供博主 UID，或引用这个群里对应的动态推送。')
    if (quote && quote.uid !== uid) decline('引用的博主与指定 UID 不同，请确认。')
    const record = here().find((r) => r.uid === uid)
    if (op === 'remove') {
      if (!record) return '群 ' + id + ' 没有订阅 UID ' + uid + '。'
      if (quote && !cross && (record.since > quote.at || record.account !== quote.account))
        decline('这是旧订阅的推送，请重新指定 UID。')
      const routes = store.state.routes.filter((r) => r !== record)
      const pending = store.state.pending.filter((p) => p.key !== key || p.item.authorUid !== uid)
      const tag = record.account + ':' + uid
      const undo =
        store.state.managed.includes(tag) && !routes.some((r) => sameAuthor(r, record.account, uid))
      await store.commit({
        routes,
        pending,
        managed: undo ? store.state.managed.filter((k) => k !== tag) : store.state.managed,
      })
      sync()
      const done = '已取消群 ' + id + ' 对 UID ' + uid + ' 的动态订阅。'
      if (!undo) return done + '已保留账号原有关注或其他群需要的关注。'
      try {
        if (
          authorized() &&
          (await service.account(record.account).internal('unfollowUser', { uid })) === true
        )
          return done + '已撤销插件添加的关注。'
      } catch {}
      return done + '站内取关未确认，请检查账号。'
    }
    if (record) return '群 ' + id + ' 已订阅 UID ' + uid + '，无需重复添加。'
    if (!allowed(target, self)) decline('请确认机器人在线且目标群已获准接收消息。')
    const account = selected()
    if (!account) decline('请先在哔哩哔哩账号服务中登录，多账号时在动态订阅设置中指定来源 UID。')
    if (account === uid) decline('关注动态流不能订阅来源账号自身。')
    const api = service.account(account)
    if (!api.dynamics?.watch) decline('请更新主框架以使用关注动态监听。')
    const following = await api.internal('isFollowing', { uid })
    if (typeof following !== 'boolean') decline('无法确认站内关注状态。')
    const valid = () => authorized() && allowed(target, self) && account === selected()
    if (!valid()) decline('权限或账号已变化，未订阅。')
    if (!following && (await api.internal('followUser', { uid })) !== true)
      decline('站内关注未确认，未订阅。')
    if (!valid()) decline('权限或账号已变化，未保存订阅，请核对站内关注。')
    const tag = account + ':' + uid
    const managed = store.state.managed
    await store.commit({
      routes: [
        ...store.state.routes,
        { account, uid, target, selfId: self, since: Math.floor(Date.now() / 1000) * 1000 },
      ],
      managed: following || managed.includes(tag) ? managed : [...managed, tag],
    })
    sync()
    return '已为群 ' + id + ' 订阅 UID ' + uid + ' 的新图文动态。'
  }
  ctx.tool((where: Turn) => {
    if (
      !where.target ||
      where.target.type === 'private' ||
      !where.session?.platformTurn ||
      !(where.session.authority >= 4) ||
      !where.selfId ||
      !active()
    )
      return null
    const common = {
      messageId: {
        type: 'string',
        description: '本轮提出要求的用户消息 ID，引用时填用户发言 ID，不能填被引用的推送 ID',
      },
      groupId: { type: 'string', description: '默认省略表示本群。仅主人明确提供其他群 ID 时填写' },
    }
    const uid = { type: 'string', description: '用户明确指定的哔哩哔哩博主 UID，引用推送时省略' }
    const tool = (op: string, name: string, description: string): ToolSpec => ({
      name,
      description:
        description + '。仅按用户明确要求操作，权限 4 管本群，5 可指定其他群。权限不足时如实说明。',
      properties: op === 'list' ? common : { ...common, uid },
      required: ['messageId'],
      execute: (args) =>
        serial(() => manage(where, op, args)).then(
          (message) => ({ ok: true, message }),
          (e) => ({
            ok: false,
            message:
              e instanceof Refusal
                ? e.message
                : '操作未确认，请检查登录状态和插件日志，并查询当前订阅。',
          }),
        ),
    })
    return [
      tool('add', 'bili_dynamic_subscribe', '订阅博主的新图文动态，未关注时会用来源账号关注'),
      tool('list', 'bili_dynamic_list', '查看一个群的哔哩哔哩动态订阅'),
      tool(
        'remove',
        'bili_dynamic_unsubscribe',
        '取消图文动态推送。用户引用动态说取关或别再推时直接用本工具，最后一个群取消会撤销插件新增的关注',
      ),
    ]
  })
}
