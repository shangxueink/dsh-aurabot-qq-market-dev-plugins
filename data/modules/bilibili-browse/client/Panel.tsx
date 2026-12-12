import React from 'react'
import styles from './panel.css'

interface Account {
  platform: string
  selfId: string
}
interface Watched {
  site?: string
  url?: string
  bvid: string
  part: number
  title: string
  author?: string
  at: number
  thought: string
}
interface Share {
  at: number
  target: { type: string; id: string }
  source: string
  video?: { bvid: string; title: string; part?: number }
}
interface State {
  interests: string[]
  history: Watched[]
  shares: Share[]
  pending: { id: string; item: Watched; target: { type: string; id: string } }[]
  shots: { md5: string; title: string; second: number; preview?: boolean }[]
}
declare const call: <T>(
  path: string,
  body?: object,
) => Promise<T & { ok?: boolean; message?: string }>
async function request<T>(path: string, body?: object) {
  const value = await call<T>(path, body)
  if (value.ok === false) throw Error(value.message || '操作失败')
  return value
}
const identity = (a: Account) => JSON.stringify([a.platform, a.selfId])
const date = (at: number) => new Date(at).toLocaleString()
const url = (v: { bvid: string; part?: number; url?: string }) =>
  v.url ||
  'https://www.bilibili.com/video/' +
    encodeURIComponent(v.bvid) +
    (v.part && v.part > 1 ? '?p=' + v.part : '')
export default function Panel({
  running = true,
  toast,
}: {
  running?: boolean
  toast(message: string, kind?: string): void
}) {
  const [accounts, setAccounts] = React.useState<Account[]>([])
  const [selected, select] = React.useState('')
  const [legacy, setLegacy] = React.useState(false)
  const [state, setState] = React.useState<State | null>(null)
  const [interests, setInterests] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  const [revision, refresh] = React.useReducer((v) => v + 1, 0)
  const account = accounts.find((a) => identity(a) === selected)
  React.useEffect(() => {
    if (!running) return
    let live = true
    request<{ accounts: Account[]; legacyActive: boolean }>('/accounts')
      .then((res) => {
        if (!live) return
        setAccounts(res.accounts)
        setLegacy(res.legacyActive)
        select((current) =>
          res.accounts.some((a) => identity(a) === current)
            ? current
            : res.accounts[0]
              ? identity(res.accounts[0])
              : '',
        )
      })
      .catch((err) => {
        if (live) toast(String(err), 'err')
      })
    return () => {
      live = false
    }
  }, [running, revision])
  React.useEffect(() => {
    if (!running || !selected) return
    let live = true
    const [platform, selfId] = JSON.parse(selected) as [string, string]
    request<State>('/state', { platform, selfId })
      .then((res) => {
        if (live) {
          setState(res)
          setInterests(res.interests.join('\n'))
        }
      })
      .catch((err) => {
        if (live) toast(String(err), 'err')
      })
    return () => {
      live = false
    }
  }, [running, selected, revision])
  async function act(path: string, body: object = {}) {
    if (busy || !account) return
    setBusy(true)
    try {
      const r = await request<{ count?: number; loggedIn?: boolean; name?: string; uid?: string }>(
        path,
        path === '/account' ? undefined : { ...account, ...body },
      )
      if (path === '/browse') toast(`本轮浏览 ${r.count || 0} 条内容`)
      else if (path === '/account') toast(r.loggedIn ? `${r.name} · ${r.uid}` : '匿名浏览')
      else toast('已保存')
      refresh()
    } catch (err) {
      toast(String(err), 'err')
    } finally {
      setBusy(false)
    }
  }
  if (!running)
    return <ui.Card title="网上冲浪">启用后可管理机器人兴趣、查看历史和审批分享。</ui.Card>
  return (
    <div className="ab-grid bilibili-panel">
      <style>{styles}</style>
      <ui.Card title="机器人账号">
        <div className="account-actions">
          <select
            aria-label="机器人账号"
            disabled={busy}
            value={selected}
            onChange={(e) => {
              setState(null)
              select(e.target.value)
            }}
          >
            {!accounts.length && <option value="">请先连接机器人</option>}
            {accounts.map((a) => (
              <option key={identity(a)} value={identity(a)}>
                {a.platform} · {a.selfId}
              </option>
            ))}
          </select>
          <ui.Btn small disabled={busy} onClick={refresh}>
            刷新
          </ui.Btn>
          <ui.Btn small disabled={busy || !account} onClick={() => act('/account')}>
            检查 B 站登录
          </ui.Btn>
          <ui.Btn small disabled={busy || legacy || !account} onClick={() => act('/browse')}>
            浏览一轮
          </ui.Btn>
        </div>
        {legacy && <p>请先更新或停用旧版「哔哩哔哩」插件，恢复此处的自动浏览。</p>}
      </ui.Card>
      {state && (
        <>
          <ui.Card
            title="账号兴趣"
            desc="每行一个感兴趣的话题。留空时根据人格和该账号的浏览历史选片。"
          >
            <textarea
              aria-label="账号兴趣"
              rows={3}
              value={interests}
              onChange={(e) => setInterests(e.target.value)}
            />
            <ui.Btn
              small
              disabled={busy}
              onClick={() =>
                act('/interests', {
                  interests: interests
                    .split('\n')
                    .map((v) => v.trim())
                    .filter(Boolean),
                })
              }
            >
              保存兴趣
            </ui.Btn>
          </ui.Card>
          <ui.Card title="分享记录">
            {state.shares.length
              ? state.shares.map((s, i) => (
                  <details key={s.at + '/' + i}>
                    <summary>
                      {date(s.at)} · {s.video?.title || s.source.split('\n')[0]} · {s.target.type}/
                      {s.target.id}
                    </summary>
                    <pre>{s.source}</pre>
                    {s.video && (
                      <a href={url(s.video)} target="_blank" rel="noreferrer">
                        打开来源
                      </a>
                    )}
                  </details>
                ))
              : '还没有分享记录'}
          </ui.Card>
          <ui.Card title="最近浏览">
            {state.history.length
              ? state.history.slice(0, 50).map((v) => (
                  <ui.Row
                    key={v.bvid + '/' + v.part}
                    label={v.title}
                    hint={[date(v.at), v.author, v.thought].filter(Boolean).join(' · ')}
                  >
                    <a href={url(v)} target="_blank" rel="noreferrer">
                      {v.site || v.bvid}
                    </a>
                  </ui.Row>
                ))
              : '还没有浏览记录'}
          </ui.Card>
          <ui.Card title="待批分享">
            {state.pending.length
              ? state.pending.map((p) => (
                  <ui.Row key={p.id} label={p.item.title} hint={p.target.type + '/' + p.target.id}>
                    <ui.Btn
                      small
                      disabled={busy}
                      onClick={() => act('/decide', { id: p.id, accept: true })}
                    >
                      同意发送
                    </ui.Btn>
                    <ui.Btn
                      small
                      disabled={busy}
                      onClick={() => act('/decide', { id: p.id, accept: false })}
                    >
                      跳过
                    </ui.Btn>
                  </ui.Row>
                ))
              : '暂无待批分享'}
          </ui.Card>
          {state.shots.length > 0 && (
            <ui.Card title="视频帧">
              {state.shots.map((s) => (
                <ui.Row key={s.md5} label={s.title}>
                  {s.preview ? '进度条预览帧' : '视频截帧'} · {s.second} 秒
                </ui.Row>
              ))}
            </ui.Card>
          )}
        </>
      )}
    </div>
  )
}
