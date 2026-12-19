import { routeKey } from './store.js'
import { randomUUID } from 'node:crypto'
import {
  h,
  resolveSubscriptionTarget,
  subscriptionTargetFields,
  subscriptionChange,
  subscriptionReply,
  subscriptionStrategyFields,
  type SubscriptionDecision,
} from 'aurabot'
import {
  Schema,
  type Ctx,
  type Session,
  type ToolContext,
  type ToolSpec,
  type Target,
  type SubscriptionSubject,
} from 'aurabot'
import { openStore, room, sameAuthor, type Route, type Update } from './store.js'

export const toolNames = ['bili_dynamic_subscribe', 'bili_dynamic_list', 'bili_dynamic_unsubscribe']
export const toolSummary =
  '查看、添加或取消当前机器人群聊或本人私聊的 B 站 UP 主动态订阅，可能同步关注或取关。'

export const name = '哔哩哔哩动态订阅'
export const inject = ['bilibili', 'database', 'subscriptions']
export const usage =
  '先在「平台账号管理」扫码登录哔哩哔哩。权限 4 及以上可 @机器人 说「订阅 UID 123456 的动态到本群」「把这个 UP 主的动态推送到我的私聊」，也可附 UP 主空间链接并指定当前机器人的白名单群。首次订阅可能自动关注，最后一处退订时只撤销插件新增的关注。同一来源订阅到多个群时，请明确选择全部推送、每次随机一群或只改到指定群。群主或权限 4 及以上的用户可直接引用一条播报说「以后别播这个了」，只取消当前群的这个来源。没有原消息时，可以先问「本群有哪些订阅？最近播报了什么？」'
export const config = Schema.object({
  accountUid: Schema.dynamic('bilibili.accounts')
    .title('动态来源账号')
    .default('')
    .description('从「平台账号管理」已登录的 B 站账号中选择。仅一个账号时自动使用，多账号时请选择。仅影响新订阅。'),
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
  const service = () => ctx.require<Service>('bilibili')
  function scoped<T>(target: Target, fn: () => T): T {
    return ctx.withProfile ? ctx.withProfile(target, fn) : fn()
  }
  const store = await openStore(ctx)
  const router = ctx.subscriptions!
  const authorId = (uid: string) => 'up:' + uid
  const token = (r: Route) => r.binding || r.account + ':' + r.since
  router.register({
    cancel({ feature, target, binding, valid }) {
      return serial(async () => {
        const key = room(target, target.selfId, store.partition(target))
        const record = store.state.routes.find(
          (r) =>
            routeKey(r) === key && authorId(r.uid) === feature && token(r) === binding,
        )
        const authorized = () => active() && valid() && !!allowed(target, target.selfId)
        if (!record || !authorized())
          return { ok: false, message: '该 UP 主的原订阅已失效，未修改。' }
        return { ok: true, message: await scoped(target, () => remove(record, '本会话', authorized)) }
      })
    },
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
        if (!store.current(r)) continue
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
          binding: token(r),
          mode: r.mode,
        })
      }
      return [...entries.values()]
    },
  })
  const monitors = new Map<string, () => void>()
  let stopped = false
  const active = () => !stopped && ctx.root.config.enabled && !ctx.root.config.debug
  const watchKey = (account: string, id = '') => JSON.stringify([account, id])
  function sync() {
    const routes = store.state.routes.filter(store.current)
    const accounts = new Map(routes.map(r => [watchKey(r.account, ctx.profileScope?.(r.target).id), r]))
    for (const [uid, stop] of monitors)
      if (!accounts.has(uid)) {
        stop()
        monitors.delete(uid)
      }
    for (const [key, route] of accounts)
      if (!monitors.has(key)) {
        scoped(route.target, () => {
          const api = service().account(route.account)
          if (!api.dynamics?.watch) throw Error('请更新主框架以使用关注动态监听。')
          monitors.set(key, api.dynamics.watch())
        })
      }
  }
  function allowed(target: Target, selfId: string) {
    const bot = ctx.bots.get(target.botId, target.platform)
    if (!active() || !bot || bot.selfId !== selfId || bot.status !== 'online') return
    if (
      ctx.accessOf({
        bot,
        authority: 1,
        userId: target.type === 'private' ? target.id : '',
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
        (r) => routeKey(r) === key && sameAuthor(r, item.accountUid, item.authorUid),
      )
      const rest = store.state.pending.filter((p) => p !== job)
      if (!r || (ctx.profileScope?.(r.target).id || '') !== (item.sourceProfile || '') || job.at < Date.now() - 86400000) {
        await store.commit({ pending: rest })
        continue
      }
      if (job.retryAt && Date.now() < job.retryAt) continue
      const feature = authorId(item.authorUid)
      if (!store.current(r) || !allowed(r.target, r.selfId)) continue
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
          binding: token(r),
        })
      }
      try {
        const event = r.partition ? JSON.stringify([r.partition, item.dynamicId]) : item.dynamicId
        const result = await scoped(r.target, () => router.publish({
          feature,
          source: { ...r.target, selfId: r.selfId },
          content: parts,
          key: event,
          distribution: {
            event,
            candidates: store.state.routes
              .filter(
                (row) =>
                  store.current(row) && (row.partition || '') === (r.partition || '') &&
                  sameAuthor(row, item.accountUid, item.authorUid) && row.since <= item.publishedAt,
              )
              .map(token),
          },
          expiresAt: job.at + 86400000,
        }))
        for (const { target, ids } of result.receipts) {
          const destination = room(target, target.selfId, store.partition(target))
          const binding = store.state.routes.find(
            (row) => row.uid === item.authorUid && routeKey(row) === destination,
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
      !monitors.has(watchKey(item.accountUid, item.sourceProfile)) ||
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
    if (!active() || session.userId === session.bot.selfId) return
    if (subscriptionReply(ctx, session)) return void ctx.requestTurn?.(session)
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
  const revision = () => JSON.stringify(Reflect.get(ctx.root.config, 'runtimeProfiles') || [])
  let profileRevision = revision()
  function refresh() {
    if (!active()) return
    const next = revision()
    if (next !== profileRevision) {
      for (const stop of monitors.values()) stop()
      monitors.clear()
      profileRevision = next
    }
    sync()
  }
  sync()
  ctx.on('config', refresh)
  ctx.setInterval(
    () => {
      refresh()
      if (store.state.pending.length && active()) return serial(flush)
    },
    60000,
    '重试待发 B站动态',
  )

  function selected() {
    const accounts = service().accounts()
    const id = String(ctx.config.accountUid || '').trim()
    if (id) return accounts.includes(id) ? id : ''
    return accounts.length === 1 ? accounts[0] : ''
  }

  function decline(message: string): never {
    throw new Refusal(message)
  }
  class Refusal extends Error {}
  async function remove(record: Route, label: string, authorized: () => boolean) {
    const key = routeKey(record)
    const uid = record.uid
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
    const done = '已取消' + label + ' 对 UID ' + uid + ' 的动态订阅。'
    if (!undo) return done + '已保留账号原有关注或其他群需要的关注。'
    try {
      if (
        authorized() &&
        (await service().account(record.account).internal('unfollowUser', { uid })) === true
      )
        return done + '已撤销插件添加的关注。'
    } catch {}
    return done + '站内取关未确认，请检查账号。'
  }
  async function manage(
    turn: Turn,
    op: string,
    args: Record<string, unknown>,
    decide?: SubscriptionDecision,
  ) {
    const selection = await resolveSubscriptionTarget(ctx, turn, args)
    if (!selection.ok) return decline(selection.message)
    return scoped(selection.target, () => manageSelected(selection, turn, op, args, decide))
  }
  async function manageSelected(
    selection: Extract<Awaited<ReturnType<typeof resolveSubscriptionTarget>>, { ok: true }>,
    turn: Turn, op: string, args: Record<string, unknown>, decide?: SubscriptionDecision,
  ) {
    const { request: msg, target, selfId: self, label } = selection
    const partition = store.partition(target)
    const source = turn.target!
    const cross = source.id !== target.id || source.type !== target.type
    const authorized = () => active() && selection.valid() && partition === store.partition(target)
    if (!authorized()) decline('权限或会话已变化。')
    const key = room(target, self, partition)
    const here = () => store.state.routes.filter((r) => routeKey(r) === key)
    if (op === 'list') {
      const routes = here()
      return routes.length
        ? label + ' 订阅的哔哩哔哩 UID 为 ' + routes.map((r) => r.uid).join('、')
        : label + ' 还没有动态订阅。'
    }
    const quote = msg.replyId ? store.quote(source, self, msg.replyId) : undefined
    const uid = String(args.uid || quote?.uid || '').trim()
    if (!numeric(uid) || (!contains(msg.text, uid) && quote?.uid !== uid))
      decline('请明确提供博主 UID，或引用这个群里对应的动态推送。')
    if (cross && target.type === 'group' && uid === target.id && msg.text.split(uid).length < 3)
      decline('请分开写明 UID 和群号。')
    if (quote && quote.uid !== uid) decline('引用的博主与指定 UID 不同，请确认。')
    const record = here().find((r) => r.uid === uid)
    if (op === 'remove') {
      if (!record) return label + ' 没有订阅 UID ' + uid + '。'
      if (msg.replyId && (!quote || cross))
        decline('无法确认本会话的引用来源，请用 subscription_records 核对。')
      if (
        quote &&
        (record.since > quote.at ||
          record.account !== quote.account ||
          (quote.binding ? token(record) !== quote.binding : !!record.binding))
      )
        decline('这是旧订阅的推送，请重新指定 UID。')
      return remove(record, label, authorized)
    }
    const pool = store.state.routes.filter(
      (r) =>
        store.current(r) && (r.partition || '') === partition &&
        r.uid === uid &&
        r.selfId === self &&
        r.target.platform === target.platform &&
        r.target.botId === target.botId &&
        r.target.type !== 'private',
    )
    const strategy =
      target.type === 'private'
        ? undefined
        : decide!(
            '该 UP 主的动态',
            JSON.stringify([uid, pool.map((r) => [routeKey(r), token(r), r.mode]).sort()]),
            !record && pool.length > 0,
          )
    if (record && !strategy) return label + ' 已订阅 UID ' + uid + '，无需重复添加。'
    const removed = new Set(
      strategy === 'replace'
        ? pool.filter((r) => r !== record).map((r) => routeKey(r))
        : [],
    )
    const retained = store.state.routes.filter(
      (r) => !pool.includes(r) || !removed.has(routeKey(r)),
    )
    const routes: Route[] = retained.map((r) =>
      strategy && pool.includes(r) ? { ...r, mode: strategy === 'one' ? 'one' : 'all' } : r,
    )
    const pending = store.state.pending.filter(
      (p) => !removed.has(p.key) || p.item.authorUid !== uid,
    )
    const note =
      strategy === 'replace'
        ? '已更换推送群。'
        : strategy === 'one'
          ? '每次随机一群。'
          : strategy
            ? '全部推送。'
            : ''
    async function persist(next: Route[], managed: string[]) {
      const unused = [...new Set(pool.map((r) => r.account))].filter(
        (account) =>
          managed.includes(account + ':' + uid) && !next.some((r) => sameAuthor(r, account, uid)),
      )
      if (!authorized()) decline('权限或会话已变化。')
      await store.commit({
        routes: next,
        pending,
        managed: managed.filter((tag) => !unused.some((account) => tag === account + ':' + uid)),
      })
      sync()
      let warning = ''
      for (const account of unused) {
        try {
          if (
            authorized() &&
            (await service().account(account).internal('unfollowUser', { uid })) === true
          )
            continue
        } catch {}
        warning = '原账号的站内取关未确认，请检查账号。'
      }
      return note + warning
    }
    if (record) {
      return label + ' 已订阅 UID ' + uid + '。' + (await persist(routes, store.state.managed))
    }
    if (!allowed(target, self)) decline('请确认机器人在线且目标群已获准接收消息。')
    const account = selected()
    if (!account) decline('请先在「平台账号管理」登录 B 站，再从「动态来源账号」中选择可用账号。')
    if (account === uid) decline('关注动态流不能订阅来源账号自身。')
    const api = service().account(account)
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
    const result = await persist(
      [
        ...routes,
        {
          account,
          uid,
          partition,
          binding: randomUUID(),
          mode: strategy === 'one' ? 'one' : 'all',
          target,
          selfId: self,
          since: Math.floor(Date.now() / 1000) * 1000,
        },
      ],
      following || managed.includes(tag) ? managed : [...managed, tag],
    )
    return '已为' + label + ' 订阅 UID ' + uid + ' 的新图文动态。' + result
  }
  ctx.tool((where: Turn) => {
    if (
      !where.target ||
      !where.session?.platformTurn ||
      !(where.session.authority >= 4) ||
      !where.selfId ||
      !active()
    )
      return null
    const common = subscriptionTargetFields
    const uid = {
      type: 'string',
      description:
        '用户指定的哔哩哔哩博主 UID 或从 space.bilibili.com/数字 中提取的 UID，引用推送时省略',
    }
    const tool = (op: string, name: string, description: string): ToolSpec => ({
      name,
      description:
        description +
        '。仅按用户明确要求操作，权限 4 起可管理本会话、当前机器人的指定白名单群或请求者本人私聊。权限不足时如实说明。',
      properties:
        op === 'list'
          ? common
          : { ...common, uid, ...(op === 'add' ? subscriptionStrategyFields(ctx, where) : {}) },
      required: ['messageId'],
      execute: (args) =>
        serial(async () =>
          op === 'add'
            ? subscriptionChange(ctx, where, args, (turn, input, decide) =>
                manage(turn, op, input, decide),
              )
            : manage(where, op, args),
        ).then(
          (message) => (typeof message === 'string' ? { ok: true, message } : message),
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
      tool('list', 'bili_dynamic_list', '查看目标会话的哔哩哔哩动态订阅'),
      tool(
        'remove',
        'bili_dynamic_unsubscribe',
        '取消图文动态推送。用户引用动态说取关或别再推时直接用本工具，最后一处取消会撤销插件新增的关注',
      ),
    ]
  })
}
