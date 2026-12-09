import React from 'react'
import type { Config } from '../src/config.js'
import {
  accountHint,
  accountProfiles,
  sections,
  isOneBotAccount,
  type Profile,
  type Settings,
} from '../src/profiles.js'
import styles from './panel.css'

interface Picture {
  id: string
  caption: string
}
interface Diary {
  at: number
  tid: string
  text: string
  deletedAt?: number
  visibility: string
}
interface Result {
  ok: boolean
  message?: string
  text?: string
  media?: Picture[]
  warnings?: string[]
}
interface State extends Result {
  online: boolean
  botId?: string
  history?: Diary[]
  social?: {
    count: number
    history: { at: number; kind: string; who: string; text: string }[]
  }
}
declare const call: <T extends Result = Result>(path: string, body?: object) => Promise<T>
type BotOption = { platform?: string; id: string; selfId?: string; nickname?: string }
declare const PROFILE_FIELDS: Array<{ key: string; label: string; default?: unknown }>
declare const PROFILE_DEFAULTS: Omit<Config, 'botId'>
interface Props {
  running?: boolean
  toast(message: string, kind?: string): void
  accounts?: BotOption[]
  draftSettings: Settings
  settings: Settings
  setSettings(patch: { profiles: Profile[] }): void
}

export default function QzonePanel({
  accounts,
  draftSettings,
  settings,
  setSettings,
  toast,
  running = true,
}: Props) {
  const [selected, select] = React.useState('')
  const [discovery, setDiscovery] = React.useState<{
    accounts: BotOption[]
    qqIds: string[]
    error?: string
  } | null>(null)
  const hasHostAccounts = Array.isArray(accounts)
  React.useEffect(() => {
    if (!running || hasHostAccounts) return
    let active = true
    const failed = (message: string) => {
      if (active)
        setDiscovery({
          accounts: [],
          qqIds: [],
          error: message || '读取 OneBot 账号失败，请重新打开面板。',
        })
    }
    call<Result & { accounts: BotOption[]; qqIds: string[] }>('/accounts')
      .then((result) => {
        if (!result.ok) return failed(result.message || '')
        if (active) setDiscovery(result)
      })
      .catch((error) => failed(String(error)))
    return () => {
      active = false
    }
  }, [running, hasHostAccounts])
  const configured = (accounts ?? []).filter((bot) => bot.platform === 'qq')
  const fallback = !hasHostAccounts && running ? discovery : null
  const ids = fallback?.qqIds ?? configured.map((bot) => bot.id)
  const rows = accountProfiles(draftSettings, ids, PROFILE_DEFAULTS)
  const candidates = hasHostAccounts
    ? configured.filter(isOneBotAccount)
    : (fallback?.accounts ?? [])
  const options = new Map(candidates.map((bot) => [bot.id, bot]))
  const id = options.has(selected) ? selected : options.size === 1 ? [...options.keys()][0] : ''
  const hint = fallback?.error || accountHint(draftSettings, ids.length, candidates)

  const legacy =
    !rows.length && id && !draftSettings?.profiles?.length && !draftSettings?.botId
      ? accountProfiles(draftSettings || {}, [id], PROFILE_DEFAULTS)[0]
      : undefined
  const values = rows.find((row) => row.botId === id) ?? {
    ...(legacy || PROFILE_DEFAULTS),
    enabled: false,
    botId: id,
  }
  const saved = accountProfiles(settings, ids, PROFILE_DEFAULTS).find((row) => row.botId === id)
  const change = (patch: Partial<Profile>) => {
    const next = { ...values, ...patch }
    setSettings({
      profiles: rows.some((row) => row.botId === id)
        ? rows.map((row) => (row.botId === id ? next : row))
        : [...rows, next],
    })
  }
  return (
    <div className="ab-grid">
      <ui.Card title="QQ 空间账号">
        {hint && <p role="status">{hint}</p>}
        <select
          disabled={!options.size}
          className="ab-input"
          aria-label="QQ 空间账号"
          value={id}
          onChange={(event) => select(event.target.value)}
        >
          <option value="">{options.size ? '选择 OneBot 账号' : '暂无 OneBot QQ 账号'}</option>
          {[...options.values()].map((bot) => (
            <option key={bot.id} value={bot.id}>
              {bot.nickname ? bot.nickname + ' · ' : ''}
              {bot.selfId || bot.id}
            </option>
          ))}
        </select>
        {id && (
          <ui.Row label="为此账号启用 QQ 空间">
            <ui.Switch
              label="为此账号启用 QQ 空间"
              on={values.enabled}
              onChange={(enabled) => change({ enabled })}
            />
          </ui.Row>
        )}
      </ui.Card>
      {id &&
        sections.map((section) => (
          <ui.Card key={section.title} title={section.title}>
            {section.fields.map((key) => {
              const field = PROFILE_FIELDS.find((f) => f.key === key)!
              return (
                <ui.Row key={key} label={field.label}>
                  <ui.SchemaField
                    field={field}
                    value={values[key as keyof Config]}
                    onChange={(value) => change({ [key]: value })}
                  />
                </ui.Row>
              )
            })}
          </ui.Card>
        ))}
      {id && saved?.enabled && (
        <AccountActivity key={id} botId={id} running={running} toast={toast} />
      )}
    </div>
  )
}

function AccountActivity({
  botId,
  running,
  toast,
}: {
  botId: string
  running: boolean
  toast: Props['toast']
}) {
  const scoped = (path: string) => path + '?botId=' + encodeURIComponent(botId)
  const [state, setState] = React.useState<State | null>(null)
  const [draft, setDraft] = React.useState<Result | null>(null)
  const [busy, setBusy] = React.useState(false)
  const [pending, setPending] = React.useState('')
  const load = async () => setState(await call<State>(scoped('/state')))
  React.useEffect(() => {
    if (!running) return
    let active = true
    call<State>(scoped('/state'))
      .then((s) => {
        if (active) setState(s)
      })
      .catch((e) => toast(String(e), 'err'))
    return () => {
      active = false
    }
  }, [running])
  async function act(path: string, body: object = {}) {
    if (busy) return
    setBusy(true)
    try {
      const r = await call(scoped(path), body)
      if (!r.ok) throw Error(r.message || '操作失败')
      if (path === '/diary/preview') setDraft(r)
      else setDraft(null)
      await load()
      if (r.message) toast(r.message)
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'err')
    } finally {
      setPending('')
      setBusy(false)
    }
  }
  const btn = (label: string, fn: () => unknown) => (
    <ui.Btn small onClick={fn} disabled={busy}>
      {label}
    </ui.Btn>
  )
  if (!running) return <ui.Card title="空间日记">启用后可预览日记和查看发布记录。</ui.Card>
  if (!state?.online)
    return <ui.Card title="QQ 空间">{state ? '等待所选 QQ Bot 上线' : '正在读取账号状态…'}</ui.Card>
  return (
    <div className="ab-grid qzone-panel">
      <style>{styles}</style>
      <ui.Card title="空间日记" desc={state.botId}>
        <div className="diary-actions">
          {btn('生成预览', () => act('/diary/preview'))}
          {btn('写一篇并发布', () => act('/diary/run'))}
          {btn('核对历史', () => act('/diary/sync'))}
        </div>
        {draft ? (
          <div>
            <p>{draft.text}</p>
            {(draft.media || []).map((p) => (
              <span key={p.id}>{p.caption}</span>
            ))}
            {(draft.warnings || []).map((w) => (
              <p key={w}>{w}</p>
            ))}
          </div>
        ) : null}
        {(state.history || []).map((d) => (
          <ui.Row key={d.tid || d.at} label={new Date(d.at).toLocaleString()}>
            <span>{d.text}</span>
            {d.deletedAt ? (
              '已删除'
            ) : d.tid ? (
              pending === d.tid ? (
                <span>
                  {btn('确认删除', () => act('/diary/delete', { tid: d.tid }))}
                  {btn('取消', () => setPending(''))}
                </span>
              ) : (
                btn('删除', () => setPending(d.tid))
              )
            ) : null}
          </ui.Row>
        ))}
      </ui.Card>
      <ui.Card title="空间互动" desc={'今天已评论 ' + (state.social?.count || 0) + ' 次'}>
        {btn('逛一次空间', () => act('/social/run'))}
        {(state.social?.history || []).map((r, i) => (
          <ui.Row key={r.at + '-' + i} label={r.who}>
            {r.text || '点赞'}
          </ui.Row>
        ))}
      </ui.Card>
      <ui.Card title="浏览图归档">{btn('归档公开浏览图', () => act('/archive/collect'))}</ui.Card>
    </div>
  )
}
