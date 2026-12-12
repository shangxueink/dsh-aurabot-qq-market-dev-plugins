import { test } from 'node:test'
import assert from 'node:assert/strict'
import { driver } from '../lib/driver.js'
import { install } from '../lib/index.js'
function picture(w = 400, h = 300) {
  const buf = Buffer.alloc(33)
  buf.write('89504e470d0a1a0a', 0, 'hex')
  buf.write('IHDR', 12)
  buf.writeUInt32BE(w, 16)
  buf.writeUInt32BE(h, 20)
  return buf
}
test('Windows 和 Linux 固定执行入口，坐标边界、按键、文本白名单', async () => {
  for (const os of ['win32', 'linux']) {
    const calls = []
    const run = driver(
      'desktop',
      '',
      async (...args) => {
        calls.push(args)
        return picture()
      },
      os,
    )
    const shot = await run({ action: 'screen' })
    assert.equal(shot.width, 400)
    await run({ action: 'click', x: 0, y: 299 }, shot)
    await run({ action: 'swipe', x: 3, y: 4, x2: 399, y2: 299 }, shot)
    await run({ action: 'type', text: 'hello world' }, shot)
    await run({ action: 'key', key: 'enter' }, shot)
    for (const bad of [
      { action: 'click', x: 400, y: 7 },
      { action: 'click', x: -1, y: 2 },
      { action: 'type', text: 'x;echo bad' },
      { action: 'key', key: 'win' },
      { action: 'exec' },
    ])
      await assert.rejects(run(bad, shot))
    assert.equal(calls.length, 5)
    assert.equal(calls[0][0], os === 'win32' ? 'python' : 'python3')
    assert.deepEqual(calls[0][1], calls[3][1])
    assert.equal(JSON.parse(calls[3][2]).text, 'hello world')
  }
})
test('安卓只控制指定设备，旋转后拒绝操作，不接收任意 shell', async () => {
  const calls = []
  let png = picture()
  const mock = async (...args) => {
    calls.push(args)
    return png
  }
  const run = driver('android', 'emulator-5554', mock)
  const shot = await run({ action: 'screen' })
  await run({ action: 'click', x: 22, y: 80 }, shot)
  assert.deepEqual(calls[2], ['adb', ['-s', 'emulator-5554', 'shell', 'input', 'tap', '22', '80']])
  png = picture(300, 400)
  await assert.rejects(run({ action: 'click', x: 5, y: 6 }, shot), /尺寸/)
  await assert.rejects(driver('android', 'a;id', mock)({ action: 'screen' }))
  assert.equal(calls.length, 5)
})
test('主人私聊授权、单次有效截图、会话隔离、失效后拒绝', async (t) => {
  let builder
  const ctx = {
    config: { enabled: true, allowControl: false },
    scope: { isActive: true },
    tool: (f) => (builder = f),
    turnFromOwner: () => true,
    harness: { attachments: { admitPromptContent: async () => [{ attachment: 'a' }] } },
  }
  let count = 0
  install(ctx, async () => {
    count++
    return { png: picture(), width: 400, height: 300 }
  })
  const session = { userId: '1', authority: 5, platformTurn: true }
  const tool = (sessionId = 's', type = 'private') =>
    builder({ sessionId, session, target: { id: '1', type } })
  const shot = { action: 'screen' }
  assert.deepEqual(tool(), [])
  ctx.config.allowControl = true
  assert.deepEqual(tool('s', 'group'), [])
  const a = tool()
  const out = await a.execute(shot)
  assert.equal(a.render(null, out)[1].attachment, 'a')
  const click = { action: 'click', frame: out.message.split('frame=')[1], x: 4, y: 3 }
  assert.equal((await tool('other').execute(click)).ok, false)
  const result = await a.execute(click)
  assert.equal(result.ok, true)
  assert.equal((await a.execute(click)).ok, false)
  const future = Date.now() + 50000
  t.mock.method(Date, 'now', () => future)
  assert.equal((await a.execute({ ...click, frame: result.message.split('frame=')[1] })).ok, false)
  session.authority = 4
  assert.deepEqual(tool(), [])
  assert.equal((await a.execute(shot)).ok, false)
  session.authority = 5
  session.platformTurn = false
  assert.equal((await a.execute(shot)).ok, false)
  assert.equal(count, 2)
})
