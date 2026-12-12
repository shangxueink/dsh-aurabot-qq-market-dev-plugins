import { lstatSync, mkdirSync, readdirSync, realpathSync, symlinkSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { findFramework, repo } from './framework.mjs'

// 同一份源码同时提供 .d.ts 和 Node 运行入口。发行包保留裸导入，由宿主加载。
const source = realpathSync(join(findFramework(), 'packages/sdk'))
const scope = join(repo, 'node_modules', '@aurabot')
const link = join(scope, 'plugin-api')
mkdirSync(scope, { recursive: true })
const current = lstatSync(link, { throwIfNoEntry: false })
if (current && !current.isSymbolicLink())
  throw Error('已有同名目录，未覆盖。请清理旧依赖后重装：' + link)
let target
if (current) {
  try {
    target = realpathSync(link)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
}
if (target !== source) {
  if (current) unlinkSync(link)
  symlinkSync(source, link, process.platform === 'win32' ? 'junction' : 'dir')
}

// 旧项目曾在每个模块下单独安装依赖，Node 和 TypeScript 会优先解析这些副本。
for (const root of ['modules', 'data/modules']) {
  const dir = join(repo, root)
  if (!lstatSync(dir, { throwIfNoEntry: false })) continue
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const local = join(dir, entry.name, 'node_modules', '@aurabot', 'plugin-api')
    if (!lstatSync(local, { throwIfNoEntry: false })) continue
    if (realpathSync(local) !== source)
      throw Error('模块中的旧依赖会覆盖主框架接口。请移走旧副本，再运行 pnpm run link:framework：' + local)
  }
}
console.log('@aurabot/plugin-api → ' + source)
