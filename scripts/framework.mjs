import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

export const repo = resolve(import.meta.dirname, '..')

export function findFramework() {
  const override = process.env.AURABOT_FRAMEWORK_DIR
  const candidates = override
    ? [resolve(override)]
    : [
        resolve(repo, '../../..'), // <framework>/plugins/<owner>/<repo>
        resolve(repo, '../dsh-aurabot'),
        // 旧检出目录仍可使用，实际身份以框架清单和接口版本为准。
        resolve(repo, '../dsh-aurabot-qq'),
        resolve(repo, '../dsh-aurabot-qq-v2'),
      ]
  for (const dir of candidates) {
    if (!existsSync(join(dir, 'scripts/dsh.mjs'))) continue
    let pkg
    try {
      pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    } catch {
      continue
    }
    if (pkg.name !== 'dsh-aurabot-qq' || !/^2\./.test(pkg.version) || !(pkg.aurabot?.api >= 3)) continue
    for (const file of ['index.mjs', 'index.ts', 'aurabot.d.ts']) {
      if (!existsSync(join(dir, 'packages/sdk', file)))
        throw Error('请更新主框架 v2 分支，缺少 ' + join(dir, 'packages/sdk', file))
    }
    if (!existsSync(join(dir, 'node_modules/esbuild/package.json')))
      throw Error('请先在 ' + dir + ' 执行 pnpm install --frozen-lockfile。')
    return dir
  }
  throw Error('未找到 AuraBot v2。请在主框架下运行 pnpm clone，或设置 AURABOT_FRAMEWORK_DIR 指向主框架源码根目录。')
}
