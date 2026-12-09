import React from 'react'
import styles from './panel.css'

interface Status {
  ffmpegOk: boolean
  ffmpeg?: string
  sourceLabel?: string
  source?: string
  targetMinutes: number
  proxyMode?: string
  proxy?: string
  commandEnabled: boolean
  commandName?: string
}

interface PanelProps {
  running?: boolean
  toast(message: string, kind?: string): void
}

export default function PlaymusicPanel({ running = true, toast }: PanelProps) {
  const [info, setInfo] = React.useState<Status | null>(null)
  const [busy, setBusy] = React.useState(false)
  const [refresh, setRefresh] = React.useState(0)

  React.useEffect(() => {
    if (!running) return
    let active = true
    setBusy(true)
    call<Status>('/status')
      .then((result) => {
        if (active) {
          if (result.ok === false) throw Error(result.message || '读取点歌状态失败')
          setInfo(result)
        }
      })
      .catch((error) => {
        if (active) toast(error.message, 'err')
      })
      .finally(() => {
        if (active) setBusy(false)
      })
    return () => {
      active = false
    }
  }, [running, refresh])

  if (!running)
    return (
      <ui.Card title="点歌状态">插件已停用。可以先保存点歌配置，启用后在这里查看运行状态。</ui.Card>
    )
  return (
    <div className="ab-grid playmusic-panel">
      <style>{styles}</style>
      <ui.Card
        title="点歌状态"
        desc="只读。检查本机 ffmpeg 与当前搜索配置。"
        extra={
          <ui.Btn disabled={busy} onClick={() => setRefresh((value) => value + 1)}>
            {busy ? '读取中…' : '刷新'}
          </ui.Btn>
        }
      >
        {!info ? (
          <ui.Empty icon="⏳" text={busy ? '加载中…' : '暂时无法读取点歌状态'} />
        ) : (
          <>
            <ui.Row label="ffmpeg">
              <span className={info.ffmpegOk ? 'program-ready' : 'program-missing'}>
                {info.ffmpegOk ? info.ffmpeg || '已找到' : '没找到（下载点歌会失败）'}
              </span>
            </ui.Row>
            <ui.Row label="搜索来源">{info.sourceLabel || info.source || '—'}</ui.Row>
            <ui.Row label="音频时长上限">{info.targetMinutes || 0} 分钟</ui.Row>
            <ui.Row label="代理">
              {info.proxyMode === 'direct' ? '直连' : info.proxy || '内置 apifox'}
            </ui.Row>
            <ui.Row label="点歌指令">
              {info.commandEnabled ? '/' + (info.commandName || 'music') : '未注册'}
            </ui.Row>
          </>
        )}
      </ui.Card>
    </div>
  )
}
