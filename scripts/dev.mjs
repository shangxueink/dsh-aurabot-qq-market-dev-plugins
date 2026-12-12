import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { findFramework, repo } from './framework.mjs'

const framework = findFramework()
const launcher = join(framework, 'scripts/dsh.mjs')
process.chdir(framework)
process.argv = [process.execPath, launcher, 'dev', '--plugin-repo=' + repo, ...process.argv.slice(2)]
await import(pathToFileURL(launcher).href)
