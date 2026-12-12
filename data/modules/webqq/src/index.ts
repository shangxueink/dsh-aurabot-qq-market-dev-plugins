import { icon } from './client.js'
import { themeScript } from './theme.js'
import { createServer } from 'node:http'
import { readFile, readdir } from 'node:fs/promises'
import { hostname } from 'node:os'
import { extname, join } from 'node:path'
import type { Ctx } from '@aurabot/plugin-api'

export const toolNames = [] as const

export const name = 'WebQQ'
export const botScoped = false
export const usage =
  '启用后打开控制台侧栏的 **WebQQ**。在连接页填写 OneBot 服务地址及对应凭据，再点击「连接」。'
const mime: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.ttf': 'font/ttf',
  '.md': 'text/plain; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
}

const pagePath = '/webqq/'

async function staticFiles(root: string) {
  const files = new Map<string, string>()
  async function walk(prefix: string) {
    for (const entry of await readdir(join(root, prefix), { withFileTypes: true })) {
      const name = prefix + entry.name
      if (entry.isDirectory()) await walk(name + '/')
      else if (entry.isFile()) files.set('/' + name, join(root, name))
    }
  }
  await walk('')
  if (!files.has('/index.html')) throw new Error('WebQQ 安装包缺少静态首页')
  files.set('/', files.get('/index.html')!)
  return files
}

function serveFiles(files: Map<string, string>) {
  return createServer(async (req, res) => {
    const address = req.socket.localAddress
    const port = req.socket.localPort
    const hosts = [address, address?.includes(':') ? '[' + address + ']' : address, hostname()]
    if (address === '127.0.0.1' || address === '::1') hosts.push('localhost')
    if (
      !hosts.some(
        (host) => host && req.headers.host?.toLowerCase() === host.toLowerCase() + ':' + port,
      )
    ) {
      res.writeHead(403).end()
      return
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD' }).end()
      return
    }
    let path: string
    try {
      path = decodeURIComponent((req.url || '/').split('?')[0])
    } catch {
      res.writeHead(400).end()
      return
    }
    if (path === '/' || path === '/webqq' || path === '/index.html') {
      res
        .writeHead(307, {
          Location: pagePath + new URL(req.url!, 'http://localhost').search,
          'Cache-Control': 'no-store',
        })
        .end()
      return
    }
    if (path === '/sw.js') {
      res
        .writeHead(200, { 'Content-Type': mime['.js'], 'Cache-Control': 'no-store' })
        .end(
          req.method === 'HEAD'
            ? undefined
            : "self.addEventListener('install', e => e.waitUntil(self.skipWaiting())); self.addEventListener('activate', e => e.waitUntil(self.registration.unregister()));",
        )
      return
    }
    if (path.startsWith(pagePath)) path = '/' + path.slice(pagePath.length)
    if (path === '/aurabot-theme.js') {
      res
        .writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' })
        .end(req.method === 'HEAD' ? undefined : themeScript)
      return
    }
    const file = files.get(path)
    if (!file) {
      res.writeHead(404).end()
      return
    }
    try {
      const raw = req.method === 'HEAD' ? undefined : await readFile(file)
      const data =
        raw && file.endsWith('index.html')
          ? raw
              .toString('utf8')
              .replace('</head>', '<script src="./aurabot-theme.js"></script></head>')
          : raw
      res
        .writeHead(200, {
          'Content-Type': mime[extname(file)] || 'application/octet-stream',
          'X-Content-Type-Options': 'nosniff',
        })
        .end(data)
    } catch {
      res.writeHead(500).end()
    }
  })
}

export async function apply(ctx: Ctx) {
  const files = await staticFiles(join(ctx.baseDir, 'dist'))
  await ctx.page({
    path: '/webqq',
    name,
    icon,
    group: 'platform',
    entry: pagePath,
    createServer: () => serveFiles(files),
  })
}
