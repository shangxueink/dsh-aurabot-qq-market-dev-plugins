import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const pnpm = process.env.npm_execpath
if (!pnpm) throw Error('请使用 pnpm run preflight')
function run(dir, ...args) {
  const js = /\.[cm]?js$/i.test(pnpm)
  execFileSync(js ? process.execPath : pnpm, js ? [pnpm, ...args] : args, { cwd: dir, stdio: 'inherit' })
}

let temp
function validatorPath() {
  if (process.env.AURABOT_MARKET_VALIDATOR) return resolve(process.env.AURABOT_MARKET_VALIDATOR)
  // Use the adjacent market checkout when developing several repos together.
  let market
  for (let dir = dirname(root); dir !== dirname(dir); dir = dirname(dir)) {
    const candidate = join(dir, 'dsh-aurabot-qq-market-dev')
    if (existsSync(join(candidate, 'scripts', 'validate-release.mjs'))) {
      market = candidate
      break
    }
  }
  if (!market) {
    temp = mkdtempSync(join(tmpdir(), 'aurabot-preflight-'))
    market = join(temp, 'market')
    execFileSync('git', ['clone', '--depth=1', '--branch=main',
      'https://github.com/aureth-labs/dsh-aurabot-qq-market-dev.git', market], { stdio: 'inherit' })
  }
  if (!existsSync(join(market, 'node_modules', 'typescript')))
    run(market, 'install', '--frozen-lockfile', '--ignore-scripts')
  run(market, 'run', 'build')
  return join(market, 'scripts', 'validate-release.mjs')
}

try {
  const validator = validatorPath()
  if (!existsSync(validator)) throw Error('找不到市场校验器 ' + validator)
  process.env.AURABOT_MARKET_VALIDATOR = validator
  if (!process.env.GITHUB_REPOSITORY_OWNER && !process.env.GITHUB_REPOSITORY && !process.env.AURABOT_PREVIEW_OWNER) {
    const remote = execFileSync('git', ['remote', 'get-url', 'origin'], { cwd: root, encoding: 'utf8' })
    const owner = /github\.com[/:]([a-z0-9-]+)\/[^/]+$/i.exec(remote.trim())?.[1]
    if (!owner) throw Error('无法识别仓库作者，请设置 AURABOT_PREVIEW_OWNER')
    process.env.AURABOT_PREVIEW_OWNER = owner
  }
  execFileSync(process.execPath, [validator], { cwd: root, stdio: 'inherit' })
  run(root, 'run', 'check')
  run(root, 'test')
  if (existsSync(join(root, 'examples', 'auto-reply', 'package.json'))) run(root, 'run', 'check:example')
  run(root, 'run', process.argv.includes('--ci') ? 'release' : 'dry-run')
} finally {
  if (temp) rmSync(temp, { recursive: true, force: true })
}
