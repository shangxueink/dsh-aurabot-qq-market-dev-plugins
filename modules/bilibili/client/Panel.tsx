import React from 'react'
import styles from './panel.css'

interface State {
  history: { bvid: string; part: number; title: string; thought: string }[]
  pending: {
    id: string
    item: { title: string }
    target: { platform: string; botId: string; id: string }
  }[]
  shots: { md5: string; bvid: string; title: string; second: number }[]
  lastRun: number
}
declare const call: <T>(
  path: string,
  body?: object,
) => Promise<T & { ok?: boolean; message?: string }>
export default function BilibiliPanel({
  toast,
  running = true,
}: {
  running?: boolean
  toast(message: string, kind?: string): void
}) {
  const [state, setState] = React.useState<State | null>(null)
  const [account, setAccount] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  const read = async () => {
    const result = await call<State>('/state')
    if (result.ok === false) throw Error(result.message || '读取浏览记录失败')
    return result
  }
  React.useEffect(() => {
    if (!running) return () => {}
    let mounted = true
    read()
      .then((s) => {
        if (mounted) setState(s)
      })
      .catch((e) => {
        if (mounted) toast(String(e), 'err')
      })
    return () => {
      mounted = false
    }
  }, [running])
  async function act(path: string, body?: object) {
    if (busy) return
    setBusy(true)
    try {
      const r = await call<{
        loggedIn?: boolean
        name?: string
        uid?: string
        count?: number
      }>(path, body)
      if (r.ok === false) throw Error(r.message || '操作失败')
      if (path === '/account')
        setAccount(r.loggedIn ? r.name + ' · ' + r.uid : '匿名浏览')
      if (path === '/browse') toast('本轮浏览 ' + (r.count || 0) + ' 个视频')
      setState(await read())
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'err')
    } finally {
      setBusy(false)
    }
  }
  if (!running)
    return (
      <ui.Card title="账号与浏览">
        启用后可检查登录、查看浏览记录和审批分享。
      </ui.Card>
    )
  const button = (label: string, fn: () => unknown) => (
    <ui.Btn small disabled={busy} onClick={fn}>
      {label}
    </ui.Btn>
  )
  return (
    <div className="ab-grid bilibili-panel">
      <style>{styles}</style>
      <ui.Card title="账号与浏览" desc={account || undefined}>
        <div className="account-actions">
          {button('检查登录', () => act('/account'))}
          {button('浏览一轮', () => act('/browse', {}))}
          <a
            href="https://passport.bilibili.com/login"
            target="_blank"
            rel="noreferrer"
          >
            登录哔哩哔哩
          </a>
        </div>
      </ui.Card>
      {state && (
        <ui.Card title="待批分享">
          {state.pending.length
            ? state.pending.map((p) => (
                <ui.Row
                  key={p.id}
                  label={p.item.title}
                  hint={[p.target.platform, p.target.botId, p.target.id].join(
                    ' / ',
                  )}
                >
                  {button('同意发送', () =>
                    act('/decide', { id: p.id, accept: true }),
                  )}
                  {button('跳过', () =>
                    act('/decide', { id: p.id, accept: false }),
                  )}
                </ui.Row>
              ))
            : '暂无待批分享'}
        </ui.Card>
      )}
      {state && (
        <ui.Card title="最近浏览">
          {state.history.length
            ? state.history.slice(0, 25).map((v) => (
                <ui.Row
                  key={v.bvid + '/' + v.part}
                  label={v.title}
                  hint={v.thought}
                >
                  <a
                    href={
                      'https://www.bilibili.com/video/' +
                      encodeURIComponent(v.bvid) +
                      '?p=' +
                      v.part
                    }
                    target="_blank"
                    rel="noreferrer"
                  >
                    查看视频
                  </a>
                </ui.Row>
              ))
            : '暂无记录'}
        </ui.Card>
      )}
      {state?.shots.length ? (
        <ui.Card title="视频帧">
          {state.shots.map((v) => (
            <ui.Row key={v.md5} label={v.title}>
              {v.second + ' 秒'}
            </ui.Row>
          ))}
        </ui.Card>
      ) : null}
    </div>
  )
}
