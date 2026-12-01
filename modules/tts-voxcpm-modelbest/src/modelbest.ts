import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { wav, type Sample } from './sample.js'

const origin = 'https://voxcpm.modelbest.cn'
const api = origin + '/gradio_api'

function outputUrl(events: string) {
  for (const block of events.split(/\r?\n\r?\n/)) {
    const lines = block.split(/\r?\n/)
    const event = lines.find(line => line.startsWith('event:'))?.slice(6).trim()
    if (event === 'error') throw Error('ModelBest 生成失败，请稍后再试')
    if (event !== 'complete') continue
    const data = JSON.parse(lines.filter(line => line.startsWith('data:')).map(line => line.slice(5)).join('\n'))
    const file = Array.isArray(data) ? data[0] : data
    const url = typeof file === 'string' ? file : file?.url || (file?.path && api + '/file=' + file.path)
    if (!url) break
    const result = new URL(url, origin)
    if (result.origin !== origin) throw Error('ModelBest 返回了其他站点的下载地址')
    return result
  }
  throw Error('ModelBest 未返回合成音频')
}

export async function synthesize(text: string, outDir: string, sample: Sample, signal: AbortSignal, request = fetch) {
  if (!text.trim()) throw Error('合成文本为空')
  if (!sample.transcript?.trim()) throw Error('请填写录音逐字稿')
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(58_000)])
  async function call(url: string | URL, stage: string, options: RequestInit = {}) {
    const result = await request(url, { ...options, signal: deadline, redirect: 'error' })
    if (!result.ok) throw Error(stage + '失败（HTTP ' + result.status + '）')
    return result
  }

  const form = new FormData()
  form.append('files', new Blob([new Uint8Array(wav(sample))], { type: 'audio/wav' }), 'reference.wav')
  const uploaded = await (await call(api + '/upload?upload_id=' + randomUUID(), '上传参考音频', { method: 'POST', body: form })).json()
  if (!Array.isArray(uploaded) || typeof uploaded[0] !== 'string' || !uploaded[0]) throw Error('参考音频上传未得到文件路径')
  const data = [text, '', { path: uploaded[0], meta: { _type: 'gradio.FileData' } }, true, sample.transcript, 2, false, false, 10, 'aurabot']
  const job = await (await call(api + '/call/generate', '提交合成', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ data }),
  })).json()
  if (!job || typeof job !== 'object' || !('event_id' in job) || typeof job.event_id !== 'string' || !job.event_id) throw Error('ModelBest 未返回生成任务编号')
  const events = await call(api + '/call/generate/' + encodeURIComponent(job.event_id), '等待生成', { headers: { accept: 'text/event-stream' } })
  const audio = await call(outputUrl(await events.text()), '下载语音')
  const bytes = Buffer.from(await audio.arrayBuffer())
  if (bytes.length <= 44 || bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WAVE') throw Error('下载结果不是有效的 WAV 音频')
  await mkdir(outDir, { recursive: true })
  const file = join(outDir, 'voxcpm-' + randomUUID() + '.wav')
  await writeFile(file, bytes)
  return file
}
