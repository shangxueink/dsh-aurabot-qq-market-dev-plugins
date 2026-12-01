import type { Ctx } from '@aurabot/plugin-api'
import { loadSample, maxRequest, parseSample, saveSample, summary } from './sample.js'
import { synthesize } from './modelbest.js'

export const name = 'VoxCPM 参考音色语音'
interface LocalServices {
  active(slot: string): boolean
  registerTts(provider: { name: string; run(args: { text: string; outDir: string }): Promise<string> }): () => void
}

export function apply(ctx: Ctx) {
  const local = ctx.get<LocalServices>('local-scripts')
  if (!local?.registerTts) throw Error('请更新 AuraBot 主框架，以支持社区自定义语音提供方')
  const file = ctx.dataDir('reference.json')
  ctx.effect(local.registerTts({ name, async run({ text, outDir }) {
    const sample = await loadSample(file)
    if (!sample) throw Error('请先在 VoxCPM 插件面板保存参考音频')
    return synthesize(text, outDir, sample, ctx.signal)
  } }))
  ctx.server.get('/reference', async () => {
    const sample = await loadSample(file)
    return { ok: true, enabled: local.active('tts'), sample: sample && summary(sample) }
  })
  ctx.server.post('/reference', async req => {
    const body = await ctx.server.raw(req, maxRequest)
    const sample = parseSample(JSON.parse(body.toString('utf8')))
    await saveSample(file, sample)
    return { ok: true, sample: summary(sample) }
  })
}
