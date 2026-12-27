import { isSchema, schemaToSettings } from 'aurabot'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, join, relative, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { crc32, deflateRawSync } from 'node:zlib'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const MODULES = existsSync(join(ROOT, 'data/modules')) ? join(ROOT, 'data/modules') : join(ROOT, 'modules')
const DIST = join(ROOT, 'dist')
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
  const pnpm = cmd === 'pnpm' && process.env.npm_execpath
  if (pnpm && /\.[cm]?js$/i.test(pnpm)) {
    execFileSync(process.execPath, [pnpm, ...args], { cwd, stdio: 'inherit' })
  } else execFileSync(pnpm || cmd, args, { cwd, stdio: 'inherit' })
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
  if (basename(dir) === 'human' && existsSync(join(dir, 'data/human.md'))) names.push('data/human.md', 'data/nsfw-agents.md')
  if (!names.includes(main))
    throw new Error(`构建后找不到入口 ${main}，检查 package.json 的 main 和 tsconfig 的 outDir`)
  const files = new Map()
  for (const name of names) files.set(name, readFileSync(join(dir, name)))
  return files
}

async function buildAndPackage(dir, pkg) {
  // 与干净的 CI 检出一致，避免把已删除源码留下的编译文件装入 ZIP。
  for (const name of ['lib', 'dist']) rmSync(join(dir, name), { recursive: true, force: true })
  run('pnpm', ['run', 'build'], dir)

  const main = pkg.main || 'lib/index.js'
  const files = collect(dir, main)
  const entry = await import(pathToFileURL(join(dir, main)).href)
  const config = entry.config ?? entry.Config
  const settings = isSchema(config) ? schemaToSettings(config) : undefined
  const metadata = { ...pkg.aurabot }
  if (settings) metadata.settings = settings
  for (const key of ['reusable', 'scoped']) {
    if (typeof entry[key] === 'boolean') metadata[key] = entry[key]
  }
  if (typeof entry.usage === 'string') metadata.usage = entry.usage
  if (typeof entry.panel === 'string') metadata.panel = entry.panel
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
  if (!DRY && process.env.GITHUB_ACTIONS !== 'true') throw Error('请在 GitHub Actions 运行发行工作流')
  if (!DRY && !REPO) throw new Error('缺 GITHUB_REPOSITORY（CI 里才有），本地请加 --dry-run')

  const state = Object.create(null)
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
    if (!/^(?:@[a-z0-9][a-z0-9-]{0,38}\/)?[a-z0-9][a-z0-9-]{0,39}$/.test(pkg.name ?? '') ||
        !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(pkg.version ?? ''))
      throw Error('请检查插件包名或版本号：' + pkgPath)
    if (seen.has(pkg.name)) throw Error('插件包名重复：' + pkg.name)
    seen.add(pkg.name)
    const manifestPath = join(DIST, 'manifests', entry.name, 'package.json')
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

  writeJson(join(DIST, '.aurabot', 'versions.json'), state)
  const validator = process.env.AURABOT_MARKET_VALIDATOR
  if (!DRY && !validator) throw Error('发布必须使用市场校验器')
  if (validator && marketManifests.length) {
    run(process.execPath, [validator, '--packed', '--verify-zips', ...marketManifests], ROOT)
  }
  for (const { pkg, result } of pending) {
    console.log(`${pkg.name}@${pkg.version} → ${result.file}（${result.size} 字节）`)
  }

  if (DRY) {
    mkdirSync(DIST, { recursive: true })
    writeFileSync(join(DIST, 'registry.jsonl'), preview.length ? preview.join('\n') + '\n' : '')
    console.log('dry-run：产物在 dist/，没有发 Release、没有提交')
    return
  }

  console.log('已生成 ' + pending.length + ' 个发行包，交由发布任务替换 Release。')
}

await main()
