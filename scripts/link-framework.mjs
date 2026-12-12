import { lstatSync, mkdirSync, realpathSync, symlinkSync, unlinkSync } from 'node:fs'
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
console.log('@aurabot/plugin-api → ' + source)
