import type { Ctx } from '@aurabot/plugin-api'
import { loadSample, maxRequest, parseSample, saveSample, summary } from './sample.js'
import { installation, type LocalScripts } from './installation.js'

export const name = 'VoxCPM 参考音色语音'
export function apply(ctx: Ctx) {
  const local = ctx.get<LocalScripts>('local-scripts')
  if (!local?.install) throw Error('请更新 AuraBot 主框架以支持文件式自定义脚本')
  const file = ctx.dataDir('reference.json')
  const scripts = installation(local, file, ctx.dataDir('tts-installation.json'))
  let lastDigest: string | undefined
  // Watch direct file changes as well as templates created in the console.
  const reconcile = (starting = false) => {
    const digest = local.digest('tts')
    if (lastDigest === digest) return
    lastDigest = digest
    try { scripts.reconcile(starting) } catch (error) { ctx.logger.warn(String(error)) }
  }
  reconcile(true)
  const unwatch = local.watch(() => reconcile())
  ctx.effect(() => { unwatch(); scripts.dispose() })
  const status = () => ({ enabled: local.active('tts'), installed: scripts.installed() })
  ctx.server.post('/install', async () => {
    if (!await loadSample(file)) throw Error('请先保存参考音频')
    if (ctx.signal.aborted) throw Error('插件已停用')
    scripts.install()
    return { ok: true, ...status() }
  })
  ctx.server.get('/reference', async () => {
    const sample = await loadSample(file)
    return { ok: true, ...status(), sample: sample && summary(sample) }
  })
  ctx.server.post('/reference', async req => {
    const body = await ctx.server.raw(req, maxRequest)
    const sample = parseSample(JSON.parse(body.toString('utf8')))
    await saveSample(file, sample)
    if (ctx.signal.aborted) throw Error('插件已停用')
    let message = '参考音色已保存，tts.mjs 已就绪。'
    try { scripts.install() } catch (error) { message = '参考音色已保存。' + (error as Error).message }
    return { ok: true, ...status(), sample: summary(sample), message }
  })
}
