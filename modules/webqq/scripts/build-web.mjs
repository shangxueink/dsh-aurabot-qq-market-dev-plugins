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
// Stapxs v3.5.2 hides its login screen until window.load. Its optional pinyin
// download starts during idle time and can hold window.load open indefinitely.
const pinyinAppend = 'e.dataset.ssqqPinyinLib="true",document.body.appendChild(e)'
const appendAfterLogin = 'e.dataset.ssqqPinyinLib="true",document.readyState==="complete"?document.body.appendChild(e):window.addEventListener("load",()=>document.body.appendChild(e),{once:true})'
let patchedPath = ''
let revision = ''
for (const [name, data] of Object.entries(unzipSync(bytes))) {
  if (name.endsWith('/')) continue
  const path = resolve(name)
  if (!path.startsWith(root + sep)) throw new Error('无效的发行包路径')
  await mkdir(dirname(path), { recursive: true })
  if (name.endsWith('.js') && Buffer.from(data).includes(pinyinAppend)) {
    const source = Buffer.from(data).toString('utf8')
    if (patchedPath || source.split(pinyinAppend).length !== 2) throw new Error('WebQQ 拼音库入口不唯一')
    const patched = source.replace(pinyinAppend, appendAfterLogin)
    await writeFile(path, patched)
    patchedPath = name.slice('dist/'.length)
    revision = createHash('sha256').update(patched).digest('hex')
  } else {
    await writeFile(path, data)
  }
}
if (!patchedPath) throw new Error('WebQQ 发行包的拼音库加载方式已改变，请重新验证登录页')
// Workbox treats hash-named assets as immutable. Revise the precache entry
// so existing installations also receive the corrected bundle.
const serviceWorker = resolve(root, 'sw.js')
const worker = await readFile(serviceWorker, 'utf8')
const entry = 'url:' + JSON.stringify(patchedPath) + ',revision:null'
if (!worker.includes(entry)) throw new Error('未找到 WebQQ 主程序的离线缓存项')
await writeFile(serviceWorker, worker.replace(entry, 'url:' + JSON.stringify(patchedPath) + ',revision:' + JSON.stringify(revision)))
