import { execFile } from 'node:child_process'
import { setTimeout as wait } from 'node:timers/promises'
export type Screen = { width: number; height: number }
export type Job = {
  action: 'screen' | 'click' | 'swipe' | 'key' | 'type'
  x?: number
  y?: number
  x2?: number
  y2?: number
  key?: string
  text?: string
}
export type Run = (program: string, args: string[], input?: string) => Promise<Buffer>
const keys = {
  enter: '66',
  back: '4',
  home: '3',
  tab: '61',
  backspace: '67',
  escape: '111',
  up: '19',
  down: '20',
  left: '21',
  right: '22',
}
export const keyNames = Object.keys(keys)
const desktop = String.raw`import sys,json,time
import pyautogui as p
a=json.load(sys.stdin)
k=a["action"]
w,h=p.size()
if k!="screen" and [w,h]!=a["size"]: raise ValueError("screen changed")
if k=="click": p.click(a["x"],a["y"])
if k=="swipe":
    p.moveTo(a["x"],a["y"])
    p.dragTo(a["x2"],a["y2"],duration=0.4)
if k=="key": p.press("esc" if a["key"] in ("escape","back") else a["key"])
if k=="type": p.write(a["text"],interval=0.04)
time.sleep(0.35)
img=p.screenshot()
if img.size!=(w,h): raise ValueError("scale mismatch")
img.save(sys.stdout.buffer, format="PNG")`
const run: Run = (program, args, input) =>
  new Promise((resolve, reject) => {
    const child = execFile(
      program,
      args,
      { encoding: 'buffer', windowsHide: true, timeout: 18000, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout) => {
        if (error)
          reject(
            new Error(
              program === 'adb'
                ? 'ADB 操作失败，请检查设备授权和序列号。'
                : '桌面操作失败，请检查 Python、PyAutoGUI、主屏缩放和桌面会话。',
            ),
          )
        else resolve(stdout)
      },
    )
    child.stdin?.on('error', () => {})
    child.stdin?.end(input)
  })
function dimensions(png: Buffer) {
  if (
    png.length < 33 ||
    png.toString('hex', 0, 8) !== '89504e470d0a1a0a' ||
    png.toString('ascii', 12, 16) !== 'IHDR'
  )
    throw new Error('未取得有效截图。')
  const width = png.readUInt32BE(16),
    height = png.readUInt32BE(20)
  if (!width || !height || width * height > 24_000_000) throw new Error('截图尺寸超限。')
  return { width, height }
}
function validate(a: Job, s?: Screen) {
  if (a.action === 'screen') return
  if (!s) throw new Error('请先截图。')
  const point = (x = NaN, y = NaN) =>
    Number.isInteger(x) && Number.isInteger(y) && x >= 0 && x < s.width && y >= 0 && y < s.height
  switch (a.action) {
    case 'click':
      if (point(a.x, a.y)) return
      break
    case 'swipe':
      if (point(a.x, a.y) && point(a.x2, a.y2)) return
      break
    case 'type':
      if (typeof a.text === 'string' && /^[a-zA-Z0-9 .,_-]{1,160}$/.test(a.text)) return
      break
    case 'key':
      if (typeof a.key === 'string' && keyNames.includes(a.key)) return
      break
  }
  throw new Error('操作、坐标或输入内容无效。')
}
export function driver(device: string, serial: string, exec = run, os = process.platform) {
  return async (a: Job, s?: Screen) => {
    validate(a, s)
    let png: Buffer
    if (device === 'android') {
      if (serial && !/^[a-zA-Z0-9_.:-]{1,96}$/.test(serial)) throw new Error('设备序列号无效。')
      const adb = (...args: string[]) => exec('adb', [...(serial ? ['-s', serial] : []), ...args])
      const shot = () => adb('exec-out', 'screencap', '-p')
      if (a.action !== 'screen') {
        const current = dimensions(await shot())
        if (current.width !== s?.width || current.height !== s.height)
          throw new Error('屏幕尺寸已改变，请重新截图。')
        const args =
          a.action === 'click'
            ? ['tap', String(a.x), String(a.y)]
            : a.action === 'swipe'
              ? ['swipe', String(a.x), String(a.y), String(a.x2), String(a.y2), '400']
              : a.action === 'key'
                ? ['keyevent', keys[a.key as keyof typeof keys]]
                : ['text', a.text!.replace(/ /g, '%s')]
        await adb('shell', 'input', ...args)
        await wait(350)
      }
      png = await shot()
    } else if (device === 'desktop' && (os === 'linux' || os === 'win32')) {
      png = await exec(
        os === 'win32' ? 'python' : 'python3',
        ['-c', desktop],
        JSON.stringify({ ...a, size: s ? [s.width, s.height] : [] }),
      )
    } else throw new Error('当前设备不支持。')
    return { ...dimensions(png), png }
  }
}
