import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'

export interface LocalScripts {
  active(slot: string): boolean
  digest(slot: string): string
  install(slot: string, source: string, previousDigest?: string): string
  remove(slot: string, expectedDigest: string): { ok: boolean }
  watch(listener: () => void): () => void
}

// A missing script means the user removed it. Only resume automatically after our own cleanup.
export function installation(local: LocalScripts, sampleFile: string, stateFile: string) {
  const template = readFileSync(new URL('../dist/tts.template.mjs', import.meta.url), 'utf8')
  const source = template.replace(/(["'])__VOXCPM_REFERENCE_JSON__\1/, () => JSON.stringify(sampleFile))
  if (source === template) throw Error('VoxCPM 语音脚本模板缺少样本位置')
  let state: { hash: string; resume: boolean } = existsSync(stateFile)
    ? JSON.parse(readFileSync(stateFile, 'utf8')) : { hash: '', resume: false }
  function remember(hash: string, resume: boolean) {
    mkdirSync(dirname(stateFile), { recursive: true })
    const tmp = stateFile + '.' + randomUUID() + '.tmp'
    try {
      writeFileSync(tmp, JSON.stringify({ hash, resume }))
      renameSync(tmp, stateFile)
      state = { hash, resume }
    } finally { rmSync(tmp, { force: true }) }
  }
  function install() {
    const hash = local.install('tts', source, state.hash)
    if (hash !== state.hash || state.resume) remember(hash, false)
  }
  function reconcile(starting: boolean) {
    if (!existsSync(sampleFile)) return
    const current = local.digest('tts')
    if (current || (starting && (!state.hash || state.resume))) install()
  }
  function dispose() {
    if (state.hash && local.remove('tts', state.hash).ok) remember(state.hash, true)
  }
  return { install, reconcile, dispose, installed: () => !!state.hash && local.digest('tts') === state.hash }
}
