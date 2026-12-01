import React from 'react'
import { prepareAudio } from './audio'
import styles from './panel.css'

interface SampleInfo { name: string; seconds: number; transcript: string }
interface Status { installed: boolean; enabled: boolean; sample: SampleInfo | null }

export default function Panel({ running = true }: { running?: boolean }) {
  const [status, setStatus] = React.useState<Status | null>(null)
  const [file, setFile] = React.useState<File | null>(null)
  const [transcript, setTranscript] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  const [message, setMessage] = React.useState('')
  const input = React.useRef<HTMLInputElement>(null)
  React.useEffect(() => {
    let active = true
    if (running) call<Status>('/reference').then(result => {
      if (!active) return
      if (result.ok === false) throw Error(result.message || '读取参考音频失败')
      setStatus(result)
    }).catch(error => { if (active) setMessage(error.message) })
    return () => { active = false }
  }, [running])

  async function save() {
    if (!file || busy) return
    setBusy(true)
    setMessage('')
    try {
      const pcm = await prepareAudio(file)
      const result = await call<Status>('/reference', { name: file.name, transcript, pcm })
      if (!result.ok) throw Error(result.message || '保存失败')
      setStatus(result)
      setFile(null)
      setTranscript('')
      if (input.current) input.current.value = ''
      setMessage(result.message || '参考音色已保存')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '读取音频失败，请换用 WAV 文件')
    } finally { setBusy(false) }
  }

  async function install() {
    setBusy(true)
    try {
      const result = await call<Status>('/install', {})
      if (!result.ok) throw Error(result.message || '安装失败')
      setStatus(previous => previous && { ...previous, installed: result.installed, enabled: result.enabled })
      setMessage('VoxCPM 语音脚本已就绪。')
    } catch (error) { setMessage((error as Error).message) }
    finally { setBusy(false) }
  }

  return <ui.Card title="参考音色" desc="在「服务 → 自定义服务」可生成语音合成模板。保存参考音色后，插件会安装 tts.mjs 或替换未修改的模板。">
    <style>{styles}</style>
    <div className="voxcpm-reference">
      {running && status && <p>语音合成{status.installed ? '由 VoxCPM 接管' : status.enabled ? '正使用其他脚本' : '尚未安装脚本'}。{status.sample
        ? '当前音色：' + status.sample.name + '（' + status.sample.seconds.toFixed(1) + ' 秒）'
        : '尚未设置参考音色。'}</p>}
      <p>选一段不超过 40 秒、能代表说话人平常声音的录音。使用自然音调、清晰连续的单人说话声，避开频繁叹气、白噪声、尖叫或刻意压低嗓音的片段。</p>
      <label>参考音频<input type="file" ref={input} accept="audio/*" disabled={!running || busy}
        onChange={e => { setFile(e.target.files?.[0] || null); setMessage('') }} /></label>
      <label>录音逐字稿（可选）<textarea rows={3} value={transcript} maxLength={2000} disabled={!running || busy}
        placeholder="填写录音里实际说的话，供精细克隆使用" onChange={e => setTranscript(e.target.value)} /></label>
      <p>样本保存在本机。每次合成会将样本、逐字稿和待朗读文字发送到 ModelBest。</p>
      <div><ui.Btn disabled={!running || !file || busy} onClick={save}>{busy ? '正在处理…' : '保存参考音色'}</ui.Btn></div>
      {running && status?.sample && !status.installed && <div><ui.Btn disabled={busy} onClick={install}>安装 VoxCPM 语音脚本</ui.Btn></div>}
      <span role="status">{running ? message : '启用插件后可上传参考音频。'}</span>
    </div>
  </ui.Card>
}
