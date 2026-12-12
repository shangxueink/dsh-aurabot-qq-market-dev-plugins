import {
  Schema,
  type Ctx,
  type Target,
  type SubscriptionNotice,
  type SubscriptionDispatcher,
  type SubscriptionDelivery,
} from 'aurabot'
import { createHash, randomInt } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

export const toolNames: string[] = []
export const name = '订阅推送中心'
export const kind = 'service'
export const usage =
  '先在来源群创建订阅。为该来源选择白名单群或私聊，第一条匹配的规则会替代原群投递。没有匹配规则时只投递给原白名单目标。配置后请确认接收人有权查看订阅内容。'
const target = Schema.dynamic('subscriptions.destinations')
export const config = Schema.object({
  rules: Schema.array(
    Schema.object({
      plugin: Schema.string().description(
        '来源插件 ID 或实例 ID，例如 shangxueink/steam-friend-status',
      ),
      origin: Schema.dynamic('subscriptions.destinations').description('订阅所在会话'),
      mode: Schema.union([
        Schema.const('all').description('全部投递'),
        Schema.const('one').description('随机选一个'),
      ])
        .default('all')
        .description('投递策略'),
      targets: Schema.array(target)
        .role('checkbox')
        .default([])
        .description('接收会话（仅白名单）'),
    }),
  )
    .default([])
    .description('分发规则，按顺序匹配'),
})
type Route = { plugin: string; origin: string; targets: string[]; mode: 'all' | 'one' }
type RecordState = {
  expires: number
  selected: string[]
  done: string[]
  attempts: number
  retryAt: number
}
type Address = Target & { selfId: string }
const key = (t: Address) => JSON.stringify([t.platform, t.botId, t.selfId, t.type, t.id])
const same = (a: Target, b: Target) =>
  a.platform === b.platform && a.botId === b.botId && a.type === b.type && a.id === b.id
const ids = (v: unknown): string[] => {
  if (Array.isArray(v)) return v.flatMap(ids)
  if (typeof v === 'string' || typeof v === 'number') return [String(v)]
  const r = v as { id?: string; message_id?: string }
  return r?.id || r?.message_id ? [String(r.id ?? r.message_id)] : []
}
export function destinations(ctx: Ctx) {
  const out = new Map<string, Address>()
  const gate = ctx.root.config.inboundAccess
  if (!gate) return out
  for (const bot of ctx.bots.list()) {
    if (!bot.selfId || bot.status !== 'online') continue
    for (const type of ['group', 'private'] as const) {
      for (const r of (type === 'group' ? gate.groups : gate.privateUsers) ?? []) {
        if (
          !r.id ||
          r.id === '*' ||
          (r.platform !== '*' && r.platform !== bot.platform) ||
          (r.botId && r.botId !== bot.id)
        )
          continue
        const id = String(r.id)
        if (
          ctx.accessOf({
            bot,
            type,
            authority: 1,
            channelId: id,
            userId: type === 'private' ? id : '',
          }) !== 'whitelisted'
        )
          continue
        const t = { platform: bot.platform, botId: bot.id, selfId: bot.selfId, type, id }
        out.set(key(t), t)
      }
    }
  }
  return out
}
export function apply(ctx: Ctx) {
  ctx.schema.set('subscriptions.destinations', () =>
    Schema.union(
      [...destinations(ctx)].map(([value, t]) =>
        Schema.const(value).description(
          t.platform + ' · ' + t.botId + ' · ' + (t.type === 'group' ? '群 ' : '私聊 ') + t.id,
        ),
      ),
    ),
  )
  const file = ctx.dataDir('dispatch.json')
  const ledger: Record<string, RecordState> = existsSync(file)
    ? JSON.parse(readFileSync(file, 'utf8'))
    : {}
  function save() {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file + '.tmp', JSON.stringify(ledger))
    renameSync(file + '.tmp', file)
  }
  const fail = (): SubscriptionDelivery => ({ ok: false, receipts: [] })
  async function deliver(
    plugin: string,
    n: SubscriptionNotice,
    signal?: AbortSignal,
  ): Promise<SubscriptionDelivery> {
    const active = () =>
      !ctx.signal.aborted && !signal?.aborted && ctx.root.config.enabled && !ctx.root.config.debug
    const now = Date.now()
    if (!active() || !n.key || (n.expiresAt ?? Infinity) <= now) return fail()
    const available = destinations(ctx)
    const from = [...available.values()].find((t) => same(t, n.source))
    if (!from) return fail()
    const source = key(from)
    const rule = ((ctx.config.rules as Route[]) ?? []).find(
      (r) => r.origin === source && (r.plugin === plugin || r.plugin === plugin.split('@')[0]),
    )
    const allowed = [...new Set(rule ? rule.targets : [source])].filter((k) => available.has(k))
    if (!allowed.length) return fail()
    const id = createHash('sha256')
      .update(JSON.stringify([plugin, source, n.key]))
      .digest('hex')
    for (const k in ledger) if (ledger[k].expires <= now) delete ledger[k]
    const row = (ledger[id] ??= {
      selected: rule?.mode === 'one' ? [allowed[randomInt(allowed.length)]] : allowed,
      done: [],
      attempts: 0,
      retryAt: 0,
      expires: Math.min(n.expiresAt ?? Infinity, now + 86400000),
    })
    const receipts: SubscriptionDelivery['receipts'] = []
    if (row.done.length === row.selected.length) return { ok: true, receipts }
    if (row.retryAt > now || row.attempts >= 6) return fail()
    row.attempts++
    row.retryAt = now + Math.min(120000, 5000 * 2 ** (row.attempts - 1))
    save()
    for (const k of row.selected) {
      if (!active()) return fail()
      if (row.done.includes(k) || !allowed.includes(k)) continue
      const live = destinations(ctx)
      const t = live.get(k)
      if (!t || !live.has(source)) continue
      try {
        const bot = ctx.bots.get(t.botId, t.platform)
        if (!bot || bot.selfId !== t.selfId) continue
        const receipt =
          t.type === 'private'
            ? await bot.sendPrivateMessage(t.id, n.content)
            : await bot.sendMessage(t.id, n.content)
        if (!ctx.text.sent(receipt)) throw Error('未确认')
        row.done.push(k)
        receipts.push({ target: t, ids: ids(receipt) })
        save()
      } catch {
        ctx.logger.warn(plugin + ' 订阅投递未确认，等待来源重试')
      }
    }
    return { ok: row.selected.length === row.done.length, receipts }
  }
  let queue = Promise.resolve()
  const service: SubscriptionDispatcher = {
    publish(plugin, n, signal) {
      const job = queue.then(() => deliver(plugin, n, signal))
      queue = job.then(
        () => {},
        () => {},
      )
      return job
    },
  }
  ctx.provide('subscriptions', service)
  ctx.on('dispose', () => queue)
}
