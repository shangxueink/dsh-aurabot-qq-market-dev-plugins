import React from 'react'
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
declare const call: <T extends Result = Result>(
  path: string,
  body?: object,
) => Promise<T>
interface Props {
  running?: boolean
  toast(message: string, kind?: string): void
  id?: string
  module?: { id: string }
}

export default function QzonePanel({ toast, running = true }: Props) {
  const [state, setState] = React.useState<State | null>(null)
  const [draft, setDraft] = React.useState<Result | null>(null)
  const [busy, setBusy] = React.useState(false)
  const [pending, setPending] = React.useState('')
  const load = async () => setState(await call<State>('/state'))
  React.useEffect(() => {
    if (!running) return
    let active = true
    call<State>('/state')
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
      const r = await call(path, body)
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
  if (!running)
    return <ui.Card title="空间日记">启用后可预览日记和查看发布记录。</ui.Card>
  if (!state?.online)
    return (
      <ui.Card title="QQ 空间">
        {state ? '等待所选 QQ Bot 上线' : '正在读取账号状态…'}
      </ui.Card>
    )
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
      <ui.Card
        title="空间互动"
        desc={'今天已评论 ' + (state.social?.count || 0) + ' 次'}
      >
        {btn('逛一次空间', () => act('/social/run'))}
        {(state.social?.history || []).map((r, i) => (
          <ui.Row key={r.at + '-' + i} label={r.who}>
            {r.text || '点赞'}
          </ui.Row>
        ))}
      </ui.Card>
      <ui.Card title="浏览图归档">
        {btn('归档公开浏览图', () => act('/archive/collect'))}
      </ui.Card>
    </div>
  )
}
