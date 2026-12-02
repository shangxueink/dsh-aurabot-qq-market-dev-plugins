import { Schema, type Ctx } from '@aurabot/plugin-api'
import { mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises'
import { basename, join, relative, isAbsolute } from 'node:path'
import { createHash } from 'node:crypto'
import { installation, type LocalScripts } from './installation.js'
import { maxSamples, parseSample, saveSample, wav, type Sample } from './sample.js'

export const name = 'VoxCPM 参考音色语音'
export const usage = '1. 确认 **FFmpeg** 服务可用，然后选择一段不超过 **40 秒**的清晰单人录音。\n2. 填写录音逐字稿并保存设置。\n3. 打开 **服务 → 自定义服务** 测试合成。每次合成都会向 ModelBest 发送参考音频、逐字稿和待朗读文本。'
export const config = Schema.object({
  referenceAudio: Schema.path({
    allowCreate: true,
    filters: ['.wav', '.mp3', '.ogg', '.m4a', '.aac', '.flac', '.opus', '.webm'],
  })
    .required()
    .title('参考音频')
    .description('选择或上传一段不超过 40 秒的清晰单人录音。'),
  transcript: Schema.string()
    .role('textarea', { rows: [3, 8] })
    .required()
    .pattern(/^[\s\S]{1,2000}$/)
    .title('录音逐字稿（必填）')
    .description('逐字填写录音里实际说的话。合成时会将录音、逐字稿和朗读文本发送给 ModelBest。'),
})

async function migrate(ctx: Ctx, file: string, root: string) {
  let legacy
  try {
    legacy = JSON.parse(await readFile(file, 'utf8'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
    throw error
  }
  // Old audio-only samples can be selected again after supplying their missing transcript.
  const pcm = parseSample({ ...legacy, transcript: legacy.transcript?.trim() || '旧音频' })
  const bytes = wav(pcm)
  const name = '原参考音频-' + createHash('sha256').update(bytes).digest('hex').slice(0, 16) + '.wav'
  await mkdir(root, { recursive: true })
  try {
    await writeFile(join(root, name), bytes, { flag: 'wx', mode: 0o600 })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
  if (legacy.transcript?.trim())
    ctx.updateConfig({ referenceAudio: 'data/files/' + name, transcript: pcm.transcript })
}

export async function apply(ctx: Ctx) {
  const local = ctx.get<LocalScripts>('local-scripts')
  if (!local?.install) throw Error('请启用自定义服务')
  const file = ctx.dataDir('reference.json')
  const root = ctx.dataDir('files')
  const scripts = installation(local, file, ctx.dataDir('tts-installation.json'))
  if (!ctx.config.referenceAudio && !ctx.config.transcript) await migrate(ctx, file, root)
  const { referenceAudio, transcript } = ctx.config
  if (!referenceAudio || !transcript?.trim()) return
  const source = await realpath(join(ctx.baseDir, referenceAudio))
  const path = relative(await realpath(root), source)
  if (!path || path.startsWith('..') || isAbsolute(path) || !(await stat(source)).isFile())
    throw Error('请选择插件文件夹中的参考音频')
  if (!ctx.ffmpeg?.path()) throw Error('请启用 FFmpeg 服务并安装 FFmpeg，以读取参考音频')
  // Force a standalone audio/container demuxer to avoid resolving playlists or external streams.
  const audio = await ctx.ffmpeg.run(
    [
      '-nostdin',
      '-v',
      'error',
      '-protocol_whitelist',
      'file,pipe',
      '-format_whitelist',
      'wav,mp3,ogg,mov,aac,flac,matroska,webm',
      '-i',
      source,
      '-map',
      '0:a:0',
      '-t',
      '41',
      '-ac',
      '1',
      '-ar',
      '24000',
      '-f',
      's16le',
      'pipe:1',
    ],
    { timeoutMs: 15000 },
  )
  if (audio.stdout.byteLength > maxSamples * 2) throw Error('参考音频不得超过 40 秒')
  const sample: Sample = parseSample({
    name: basename(source),
    transcript,
    pcm: Buffer.from(audio.stdout).toString('base64'),
  })
  await ctx.scope.run(() => saveSample(file, sample))
  scripts.reconcile(true)
  let digest = local.digest('tts')
  const unwatch = local.watch(() => {
    const current = local.digest('tts')
    if (digest === current) return
    digest = current
    try {
      scripts.reconcile(false)
    } catch (error) {
      ctx.logger.warn(String(error))
    }
  })
  ctx.on('dispose', () => {
    unwatch()
    scripts.dispose()
  })
}
