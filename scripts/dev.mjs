import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const repo = resolve(import.meta.dirname, '..')
const override = process.env.AURABOT_FRAMEWORK_DIR
const candidates = override
  ? [resolve(override)]
  : [resolve(repo, '../dsh-aurabot-qq'), resolve(repo, '../dsh-aurabot-qq-v2'), resolve(repo, '../../..')]
const framework = candidates.find((dir) => {
  if (!existsSync(join(dir, 'scripts/dsh.mjs'))) return false
  try {
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    return pkg.name === 'dsh-aurabot-qq' && /^2\./.test(pkg.version) && pkg.aurabot?.api >= 3
  } catch {
    return false
  }
})
if (!framework) {
  console.error(
    '未找到 AuraBot V2。请将 dsh-aurabot-qq 放在插件仓库旁，或设置 AURABOT_FRAMEWORK_DIR 指向主框架根目录。',
  )
  process.exitCode = 1
} else if (!existsSync(join(framework, 'node_modules/esbuild/package.json'))) {
  console.error('请先在 ' + framework + ' 执行 pnpm install --frozen-lockfile。')
  process.exitCode = 1
} else {
  const launcher = join(framework, 'scripts/dsh.mjs')
  process.chdir(framework)
  process.argv = [
    process.execPath,
    launcher,
    'dev',
    '--plugin-repo=' + repo,
    ...process.argv.slice(2),
  ]
  await import(pathToFileURL(launcher).href)
}
