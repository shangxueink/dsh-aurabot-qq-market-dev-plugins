import { synthesize } from './modelbest.js'
import { loadSample } from './sample.js'

export default async function tts({ text, outDir }: { text: string; outDir: string }) {
  const sample = await loadSample('__VOXCPM_REFERENCE_JSON__')
  if (!sample) throw Error('请先在 VoxCPM 插件面板保存参考音频')
  return synthesize(text, outDir, sample, AbortSignal.timeout(58_000))
}
