import type {} from 'minato'
import type { Target } from 'aurabot'
import type { Ctx } from 'aurabot'
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join } from 'node:path'

export type Update = {
  sourceProfile?: string
  accountUid: string
  dynamicId: string
  authorUid: string
  authorName: string
  publishedAt: number
  type: string
  text: string
  images: string[]
}
export type Route = {
  partition?: string
  account: string
  uid: string
  target: Target
  selfId: string
  since: number
  mode?: 'one' | 'all'
  binding?: string
}
type Sent = {
  key: string
  ids: string[]
  at: number
  uid: string
  author: string
  dynamicId: string
  account: string
  binding?: string
}
type Pending = { key: string; item: Update; at: number; attempts: number; retryAt?: number }
type Data = { routes: Route[]; managed: string[]; sent: Sent[]; pending: Pending[] }
export const room = (t: Target, self: string, partition = '') =>
  JSON.stringify([t.platform, t.botId, self, t.type, t.id, ...(partition ? [partition] : [])])
export const routeKey = (r: Route) => room(r.target, r.selfId, r.partition)
export const sameAuthor = (r: Route, account: string, uid: string) =>
  r.account === account && r.uid === uid

type Subscription = {
  partition?: string
  id: string
  scope: string
  account: string
  uid: string
  platform: string
  botId: string
  selfId: string
  kind: string
  groupId: string
  since: number
  mode?: 'one' | 'all'
  binding?: string
}
type History = {
  id: string
  scope: string
  kind: string
  payload: Sent | Pending | { tag: string }
}
declare module 'minato' {
  interface Tables {
    bili_dynamic_subscription: Subscription
    bili_dynamic_history: History
  }
}
const subscriptions = 'bili_dynamic_subscription'
const history = 'bili_dynamic_history'
export async function openStore(ctx: Ctx) {
  const db = ctx.database!
  const scope = ctx.instanceId
  const key = (...fields: string[]) =>
    createHash('sha256')
      .update(JSON.stringify([scope, ...fields]))
      .digest('hex')
  db.extend(
    subscriptions,
    {
      id: 'string',
      scope: 'string',
      partition: { type: 'string', initial: '' },
      account: 'string',
      uid: 'string',
      platform: 'string',
      botId: 'string',
      selfId: 'string',
      kind: 'string',
      groupId: 'string',
      since: 'double',
      binding: 'string',
      mode: { type: 'string', initial: 'all' },
    },
    { primary: 'id' },
  )
  db.extend(
    history,
    { id: 'string', scope: 'string', kind: 'string', payload: 'json' },
    { primary: 'id' },
  )
  const routes: Route[] = (await db.get(subscriptions, { scope })).map(
    ({ account, uid, selfId, since, binding, mode, platform, botId, kind, groupId, partition }) => ({
      ...(partition ? { partition } : {}),
      binding,
      mode,
      account,
      uid,
      selfId,
      since,
      target: { platform, botId, id: groupId, type: kind as Target['type'] },
    }),
  )
  let data: Data = { routes, managed: [], pending: [], sent: [] }
  const records = await db.get(history, { scope })
  for (const { kind, payload } of records) {
    if (kind === 'managed' && 'tag' in payload) data.managed.push(payload.tag)
    if (kind === 'pending' && 'item' in payload) data.pending.push(payload)
    if (kind === 'sent' && 'ids' in payload) data.sent.push(payload)
  }
  data.sent.sort((a, b) => a.at - b.at)
  data.pending.sort((a, b) => a.at - b.at)
  const routeId = (r: Route) => key(routeKey(r), r.uid)
  const partition = (target: Target) => ctx.profileScope?.(target).partition || ''
  const current = (r: Route) => (r.partition || '') === partition(r.target)
  function entries(state: Data) {
    const rows = new Map<string, History>()
    const add = (kind: string, id: string, payload: History['payload']) =>
      rows.set(id, { scope, id, kind, payload })
    for (const tag of state.managed) add('managed', key('managed', tag), { tag })
    for (const s of state.sent) add('sent', key('sent', s.key, s.dynamicId), s)
    for (const p of state.pending) add('pending', key('pending', p.key, p.item.dynamicId), p)
    return rows
  }
  let saved = entries(data)
  async function commit(patch: Partial<Data>, migrate = false) {
    const next = { ...data, ...patch }
    next.sent = next.sent.filter((s) => s.at > Date.now() - 30 * 86400000).slice(-3000)
    next.pending = next.pending.filter((p) => p.at > Date.now() - 86400000).slice(-500)
    const updated = entries(next)
    const obsolete = [...saved.keys()].filter((id) => !updated.has(id))
    const changed = [...updated.values()].filter(
      (row) =>
        !saved.has(row.id) ||
        (row.kind === 'pending' && row.payload !== saved.get(row.id)?.payload),
    )
    if (migrate)
      changed.push({ scope, kind: 'migration', id: key('migration'), payload: { tag: 'v1' } })
    await db.withTransaction(async (tx) => {
      if (patch.routes) {
        const removed = data.routes.filter((r) => !next.routes.includes(r)).map(routeId)
        const added = next.routes
          .filter((r) => !data.routes.includes(r))
          .map((r) => ({
            id: routeId(r),
            scope,
            partition: r.partition || '',
            account: r.account,
            uid: r.uid,
            selfId: r.selfId,
            since: r.since,
            binding: r.binding || '',
            mode: r.mode ?? 'all',
            platform: r.target.platform,
            botId: r.target.botId,
            kind: r.target.type,
            groupId: r.target.id,
          }))
        if (removed.length) await tx.remove(subscriptions, { id: removed })
        if (added.length) await tx.upsert(subscriptions, added)
      }
      if (obsolete.length) await tx.remove(history, { id: obsolete })
      if (changed.length) await tx.upsert(history, changed)
    })
    data = next
    saved = updated
  }
  if (!records.length && !routes.length) {
    const legacy = await readFile(join(ctx.dataDir(), 'subscriptions.json'), 'utf8').catch((e) => {
      if (e.code !== 'ENOENT') throw e
    })
    if (legacy !== undefined) {
      const parsed = JSON.parse(legacy)
      if (!Object.keys(data).every((k) => Array.isArray(parsed?.[k])))
        throw Error('旧版动态订阅数据损坏')
      await commit(parsed, true)
    }
  }
  return {
    get state() {
      return data
    },
    commit, partition, current,
    quote(target: Target, selfId: string, id: string) {
      const key = room(target, selfId, partition(target))
      return data.sent.findLast(
        (s) => s.key === key && s.at > Date.now() - 30 * 86400000 && s.ids.includes(id),
      )
    },
    enqueue(item: Update) {
      const pending = [...data.pending]
      for (const r of data.routes) {
        if ((ctx.profileScope?.(r.target).id || '') !== (item.sourceProfile || '')) continue
        if (!current(r) || !sameAuthor(r, item.accountUid, item.authorUid) || item.publishedAt < r.since) continue
        const key = routeKey(r)
        if (
          data.sent.some((s) => s.key === key && s.dynamicId === item.dynamicId) ||
          pending.some((p) => p.key === key && p.item.dynamicId === item.dynamicId)
        )
          continue
        pending.push({ key, item, attempts: 0, at: Date.now() })
      }
      if (pending.length !== data.pending.length) return commit({ pending })
    },
  }
}
