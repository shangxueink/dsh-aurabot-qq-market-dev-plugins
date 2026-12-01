import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

export const sampleRate = 24000
export const maxSamples = sampleRate * 40
export const maxRequest = maxSamples * 2 * 4 / 3 + 32768

export interface Sample {
  name: string
  transcript: string
  pcm: string
}

export function parseSample(input: Partial<Sample>): Sample {
  if (typeof input?.pcm !== 'string' || !input.pcm || input.pcm.length > maxSamples * 2 * 4 / 3)
    throw Error('参考音频须大于 0 秒且不超过 40 秒')
  const bytes = Buffer.from(input.pcm, 'base64')
  if (bytes.length % 2 || !bytes.length || bytes.toString('base64') !== input.pcm) throw Error('参考音频数据不完整')
  const transcript = typeof input.transcript === 'string' ? input.transcript.trim() : ''
  if (!transcript || transcript.length > 2000) throw Error('请填写录音逐字稿（1–2000 字）')
  return { name: String(input.name || '参考音频').slice(0, 160), transcript, pcm: input.pcm }
}

export function summary(sample: Sample) {
  return { name: sample.name, transcript: sample.transcript, seconds: Buffer.byteLength(sample.pcm, 'base64') / (sampleRate * 2) }
}

export async function loadSample(file: string): Promise<Sample | null> {
  try { return parseSample(JSON.parse(await readFile(file, 'utf8'))) }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error }
}

export async function saveSample(file: string, sample: Sample) {
  await mkdir(dirname(file), { recursive: true })
  const tmp = file + '.' + randomUUID() + '.tmp'
  try {
    await writeFile(tmp, JSON.stringify(sample), { mode: 0o600 })
    await rename(tmp, file)
  } finally { await rm(tmp, { force: true }) }
}

export function wav(sample: Sample) {
  const pcm = Buffer.from(sample.pcm, 'base64')
  const header = Buffer.alloc(44)
  header.write('RIFF'); header.writeUInt32LE(36 + pcm.length, 4)
  header.write('WAVEfmt ', 8); header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22)
  header.writeUInt32LE(sampleRate, 24); header.writeUInt32LE(sampleRate * 2, 28)
  header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34)
  header.write('data', 36); header.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([header, pcm])
}
