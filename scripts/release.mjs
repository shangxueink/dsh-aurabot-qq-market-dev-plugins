import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { basename, delimiter, dirname, join, relative, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { crc32, deflateRawSync } from 'node:zlib'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const MODULES = join(ROOT, 'data', 'modules')
const DIST = join(ROOT, 'dist')
const STATE_FILE = join(ROOT, '.aurabot', 'versions.json')
const DRY = process.argv.includes('--dry-run')
const REPO = process.env.GITHUB_REPOSITORY || ''

const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'))
const writeJson = (path, value) => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify(value, null, 2) + '\n')
}
function previewOwner() {
  if (process.env.AURABOT_PREVIEW_OWNER) return process.env.AURABOT_PREVIEW_OWNER
  if (REPO) return REPO.split('/')[0]
  try {
    const origin = execFileSync('git', ['remote', 'get-url', 'origin'], {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    return /github\.com[/:]([a-z0-9-]+)\/[^/]+$/i.exec(origin.trim())?.[1] || 'preview'
  } catch {
    return 'preview'
  }
}

function run(cmd, args, cwd) {
  const env = { ...process.env }
  if (args.includes('--ignore-scripts')) delete env.npm_config_allow_scripts
  if (cmd === 'npm' && process.platform === 'win32') {
    const cli = [
      env.npm_execpath,
      ...[dirname(process.execPath), ...(env.PATH || '').split(delimiter)].map((dir) =>
        join(dir, 'node_modules/npm/bin/npm-cli.js'),
      ),
    ].find((path) => path && basename(path) === 'npm-cli.js' && existsSync(path))
    if (!cli) throw new Error('找不到 npm-cli.js，请通过 npm 运行构建')
    execFileSync(process.execPath, [cli, ...args], { cwd, env, stdio: 'inherit' })
  } else execFileSync(cmd, args, { cwd, env, stdio: 'inherit' })
}

function makeZip(files) {
  const locals = []
  const centrals = []
  let offset = 0
  for (const [name, data] of [...files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const path = Buffer.from(name, 'utf8')
    const body = deflateRawSync(data, { level: 9 })
    const head = Buffer.alloc(30)
    head.writeUInt32LE(0x04034b50, 0)
    head.writeUInt16LE(20, 4)
    head.writeUInt16LE(0x0800, 6)
    head.writeUInt16LE(8, 8)
    head.writeUInt16LE(0x21, 12)
    head.writeUInt32LE(crc32(data), 14)
    head.writeUInt32LE(body.length, 18)
    head.writeUInt32LE(data.length, 22)
    head.writeUInt16LE(path.length, 26)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    head.copy(central, 6, 4, 30)
    central.writeUInt32LE(offset, 42)
    locals.push(head, path, body)
    centrals.push(central, path)
    offset += head.length + path.length + body.length
  }
  const dir = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(files.size, 8)
  end.writeUInt16LE(files.size, 10)
  end.writeUInt32LE(dir.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, dir, end])
}

function walk(dir, base, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) walk(path, base, out)
    else if (entry.isFile()) out.push(relative(base, path).split(sep).join('/'))
  }
  return out
}

function collect(dir, main) {
  const names = []
  for (const name of ['package.json', 'README.md', 'LICENSE']) {
    if (existsSync(join(dir, name))) names.push(name)
  }
  for (const sub of ['lib', 'dist', 'assets', 'docs']) {
    if (existsSync(join(dir, sub))) names.push(...walk(join(dir, sub), dir))
  }
  if (!names.includes(main))
    throw new Error(`构建后找不到入口 ${main}，检查 package.json 的 main 和 tsconfig 的 outDir`)
  const files = new Map()
  for (const name of names) files.set(name, readFileSync(join(dir, name)))
  return files
}

function ensureRelease(tag, asset, sha256) {
  let release
  try {
    release = JSON.parse(
      execFileSync('gh', ['release', 'view', tag, '--json', 'assets'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }),
    )
  } catch {
    execFileSync(
      'gh',
      [
        'release',
        'create',
        tag,
        asset,
        '--target',
        process.env.GITHUB_SHA || 'main',
        '--title',
        tag,
        '--notes',
        'sha256: ' + sha256,
      ],
      { stdio: 'inherit' },
    )
    return
  }
  const published = release.assets.find((entry) => entry.name === basename(asset))
  if (!published || published.digest !== 'sha256:' + sha256) {
    throw Error(tag + ' 已发布的文件与当前构建不同，请递增插件版本')
  }
}

async function buildAndPackage(dir, pkg) {
  if (existsSync(join(dir, 'package-lock.json'))) {
    run(
      'npm',
      [
        'update',
        '@aurabot/plugin-api',
        '--package-lock-only',
        '--prefer-online',
        '--ignore-scripts',
        '--no-audit',
      ],
      dir,
    )
    run('npm', ['ci', '--ignore-scripts'], dir)
  } else run('npm', ['install', '--ignore-scripts', '--no-package-lock'], dir)
  run('npm', ['run', 'build'], dir)

  const main = pkg.main || 'lib/index.js'
  const files = collect(dir, main)
  const entry = await import(pathToFileURL(join(dir, main)).href)
  const settings = (entry.config ?? entry.Config)?.toSettings?.()
  const metadata = { ...pkg.aurabot }
  if (settings?.length) metadata.settings = settings
  if (entry.configSections?.length) metadata.configSections = entry.configSections
  files.set(
    'package.json',
    Buffer.from(JSON.stringify({ ...pkg, aurabot: metadata }, null, 2) + '\n'),
  )
  const buffer = makeZip(files)

  const tag = `${pkg.name.replace(/^@/, '').replace('/', '-')}-v${pkg.version}`
  const file = `${tag}.zip`
  mkdirSync(DIST, { recursive: true })
  writeFileSync(join(DIST, file), buffer)

  const sha256 = createHash('sha256').update(buffer).digest('hex')
  const url = `https://github.com/${REPO}/releases/download/${tag}/${file}`
  return { tag, file, url, sha256, size: buffer.length }
}

async function main() {
  if (process.env.GITHUB_ACTIONS !== 'true') throw Error('请在 GitHub Actions 运行发行工作流')
  if (!DRY && !REPO) throw new Error('缺 GITHUB_REPOSITORY（CI 里才有），本地请加 --dry-run')

  const state = existsSync(STATE_FILE) ? readJson(STATE_FILE) : {}
  const seen = new Set()
  const pending = []
  const marketManifests = []
  const preview = []
  const owner = DRY ? previewOwner() : undefined

  for (const entry of readdirSync(MODULES, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue
    const dir = join(MODULES, entry.name)
    const pkgPath = join(dir, 'package.json')
    if (!existsSync(pkgPath)) continue

    const pkg = readJson(pkgPath)
    if (seen.has(pkg.name)) throw Error('插件包名重复：' + pkg.name)
    seen.add(pkg.name)
    const manifestPath = join(DIST, 'manifests', entry.name, 'package.json')
    const tag = pkg.name.replace(/^@/, '').replace('/', '-') + '-v' + pkg.version
    const released = state[pkg.name]
    const asset = released?.artifact
    const publishedUrl =
      'https://github.com/' + REPO + '/releases/download/' + tag + '/' + tag + '.zip'
    if (
      !DRY &&
      released?.version === pkg.version &&
      asset?.url === publishedUrl &&
      /^[0-9a-f]{64}$/.test(asset.sha256) &&
      Number.isSafeInteger(asset.size) &&
      asset.size > 0
    ) {
      if (process.argv.includes('--check-unchanged')) {
        console.log(`校验已发布模块的源码构建：${pkg.name}@${pkg.version}`)
        await buildAndPackage(dir, pkg)
      }
      console.log(`- ${pkg.name}@${pkg.version} 已发布`)
      writeJson(manifestPath, pkg)
      marketManifests.push(manifestPath)
      continue
    }

    console.log(`+ 构建 ${pkg.name}@${pkg.version}`)
    const result = await buildAndPackage(dir, pkg)
    const url = DRY ? 'https://preview.invalid/' + result.file : result.url
    state[pkg.name] = {
      version: pkg.version,
      artifact: { url, sha256: result.sha256, size: result.size },
    }
    writeJson(manifestPath, pkg)
    marketManifests.push(manifestPath)
    pending.push({ pkg, result })
    if (DRY) preview.push(JSON.stringify({ url: manifestPath, owner }))
  }

  for (const name of Object.keys(state)) if (!seen.has(name)) delete state[name]
  writeJson(join(DIST, '.aurabot', 'versions.json'), state)
  const validator = process.env.AURABOT_MARKET_VALIDATOR
  if (validator && marketManifests.length) {
    run(process.execPath, [validator, '--packed', ...marketManifests], ROOT)
  }
  for (const { pkg, result } of pending) {
    console.log(`${pkg.name}@${pkg.version} → ${result.file}（${result.size} 字节）`)
  }

  if (DRY) {
    mkdirSync(DIST, { recursive: true })
    writeFileSync(join(DIST, 'registry.jsonl'), preview.join('\n') + '\n')
    console.log('dry-run：产物在 dist/，没有发 Release、没有提交')
    return
  }

  for (const { result } of pending) {
    ensureRelease(result.tag, join(DIST, result.file), result.sha256)
  }
  writeJson(STATE_FILE, state)
  run('git', ['add', '--', '.aurabot/versions.json'], ROOT)
  let dirty = true
  try {
    execFileSync('git', ['diff', '--cached', '--quiet', '--', '.aurabot/versions.json'], {
      cwd: ROOT,
      stdio: 'ignore',
    })
    dirty = false
  } catch {
    dirty = true
  }
  if (!dirty) {
    console.log('产物和上次一致，没有需要提交的回写')
    return
  }
  run(
    'git',
    [
      '-c',
      'user.name=aurabot-bot',
      '-c',
      'user.email=aurabot-bot@users.noreply.github.com',
      'commit',
      '-m',
      'chore: 更新插件发布记录 [skip ci]',
      '--',
      '.aurabot/versions.json',
    ],
    ROOT,
  )
  run('git', ['push'], ROOT)
}

await main()
