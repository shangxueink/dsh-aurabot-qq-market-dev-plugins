import React from 'react'
import styles from './panel.css'

interface Feedback {
  userId: string
  nickname: string
  groups: string
  topics: string
  todayCount: number
  totalCount: number
}

interface Board {
  rows: Feedback[]
  perUserPerDay: number
}

declare function call(path: '/board'): Promise<(Board & { ok: true }) | { ok: false; message?: string }>
declare function call(
  path: '/reset',
  body: { userId: string },
): Promise<{ ok: boolean; message?: string }>

export default function TellOwnerPanel({
  toast,
  running = true,
}: {
  running?: boolean
  toast(message: string, kind?: string): void
}) {
  const [board, setBoard] = React.useState<Board>()
  const [busy, setBusy] = React.useState('')
  React.useEffect(() => {
    if (!running) return
    let active = true
    call('/board')
      .then((result) => {
        if (!active) return
        if (result.ok) setBoard(result)
        else toast(result.message || '无法读取反馈次数', 'err')
      })
      .catch((error) => {
        if (active) toast(error.message, 'err')
      })
    return () => {
      active = false
    }
  }, [running])

  async function reset(userId: string) {
    setBusy(userId)
    try {
      const result = await call('/reset', { userId })
      toast(
        result.message || (result.ok ? '已重置' : '重置失败'),
        result.ok ? 'ok' : 'err',
      )
      const updated = await call('/board')
      if (updated.ok) setBoard(updated)
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'err')
    } finally {
      setBusy('')
    }
  }

  const limit = board?.perUserPerDay ?? 2
  const desc =
    '按发起人汇总：谁、在哪个群、反馈了什么主题、今天已经反馈几次。每人每天上限 ' +
    (limit > 0 ? limit + ' 条' : '不限') +
    '；需要给某人再放额度，点对应行的「重置今日」。'
  return (
    <div className="ab-grid tell-owner-panel">
      <style>{styles}</style>
      <ui.Card title="反馈次数看板" desc={desc}>
        {!running ? (
          <ui.Empty icon="📋" text="启用后可查看反馈记录" />
        ) : !board ? (
          <ui.Empty icon="⏳" text="加载中…" />
        ) : !board.rows.length ? (
          <ui.Empty icon="📋" text="还没有任何反馈记录" />
        ) : (
          <>
            <div className="ab-small ab-muted feedback-total">
              共 {board.rows.length} 位发起者
            </div>
            <div className="feedback-scroll">
              <table>
                <thead>
                  <tr>
                    {[
                      '发起者名称（ID）',
                      '群组名称 / ID',
                      '主题',
                      '今日反馈次数',
                      '操作',
                    ].map((label) => (
                      <th scope="col" key={label}>
                        {label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {board.rows.map((row) => (
                    <tr key={row.userId}>
                      <td>
                        <b>{row.nickname || '（未知昵称）'}</b>
                        <span className="ab-small ab-muted">
                          {' '}
                          ({JSON.parse(row.userId)[2]})
                        </span>
                      </td>
                      <td className="ab-small">{row.groups || '—'}</td>
                      <td className="ab-small">{row.topics || '—'}</td>
                      <td className="feedback-count">
                        <b data-over={limit > 0 && row.todayCount >= limit}>
                          {row.todayCount}
                        </b>
                        <span className="ab-small ab-muted">
                          {' '}
                          / 累计 {row.totalCount}
                        </span>
                      </td>
                      <td>
                        <ui.Btn
                          small
                          disabled={Boolean(busy) || row.todayCount === 0}
                          onClick={() => reset(row.userId)}
                        >
                          {busy === row.userId ? '重置中…' : '重置今日'}
                        </ui.Btn>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </ui.Card>
    </div>
  )
}
