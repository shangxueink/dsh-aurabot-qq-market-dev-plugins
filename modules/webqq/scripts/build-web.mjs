import { createHash } from 'node:crypto'
import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve, sep } from 'node:path'
import { unzipSync } from 'fflate'

const release = 'https://github.com/Stapxs/Stapxs-QQ-Lite-2.0/releases/download/v3.5.2/Stapxs.QQ.Lite-3.5.2-web.zip'
const digest = 'a1e36827313601ce21b2d6abcc8d716b0fb37ce6157164d00daed906c111aee7'
async function download() {
  const response = await fetch(release)
  if (!response.ok) throw new Error('下载 WebQQ 失败 HTTP ' + response.status)
  return Buffer.from(await response.arrayBuffer())
}
const bytes = process.env.WEBQQ_ARCHIVE ? await readFile(process.env.WEBQQ_ARCHIVE) : await download()
if (createHash('sha256').update(bytes).digest('hex') !== digest) throw new Error('WebQQ 发行包校验失败')
const root = resolve('dist')
// The root component is already mounted here. Waiting for window.load leaves
// the login overlay up while optional map or pinyin scripts are pending.
const bootStart = 'window.onload=async()=>{var Ze;await C.init()'
const bootEnd = '},window.onbeforeunload='
let patchedPath = ''
let revision = ''
for (const [name, data] of Object.entries(unzipSync(bytes))) {
  if (name.endsWith('/')) continue
  const path = resolve(name)
  if (!path.startsWith(root + sep)) throw new Error('无效的发行包路径')
  await mkdir(dirname(path), { recursive: true })
  if (name.endsWith('.js') && Buffer.from(data).includes(bootStart)) {
    const source = Buffer.from(data).toString('utf8')
    if (patchedPath || source.split(bootStart).length !== 2 || source.split(bootEnd).length !== 2 ||
        source.indexOf(bootEnd) < source.indexOf(bootStart)) throw new Error('WebQQ 启动入口已改变')
    const patched = source.replace(bootStart, 'queueMicrotask(async()=>{var Ze;await C.init()')
      .replace(bootEnd, '}),window.onbeforeunload=')
    await writeFile(path, patched)
    patchedPath = name.slice('dist/'.length)
    revision = createHash('sha256').update(patched).digest('hex')
  } else {
    await writeFile(path, data)
  }
}
if (!patchedPath) throw new Error('WebQQ 发行包的启动方式已改变，请重新验证登录页')
// Workbox treats hash-named assets as immutable. Revise the precache entry
// so existing installations also receive the corrected bundle.
const serviceWorker = resolve(root, 'sw.js')
const worker = await readFile(serviceWorker, 'utf8')
const entry = 'url:' + JSON.stringify(patchedPath) + ',revision:null'
if (!worker.includes(entry)) throw new Error('未找到 WebQQ 主程序的离线缓存项')
await writeFile(serviceWorker, worker.replace(entry, 'url:' + JSON.stringify(patchedPath) + ',revision:' + JSON.stringify(revision)))
