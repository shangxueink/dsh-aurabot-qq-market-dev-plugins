import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { optimizeWeb, previewQueue, scheduleList, searchKeys } from '../scripts/web-performance.mjs'

test('多音字逐字组合，保留常用全拼和首字母，每种最多 16 条', () => {
  function pinyin(text, options) {
    assert.equal(options.compact, false)
    assert.equal(options.heteronym, true)
    assert.ok(text.length <= 128)
    return Array.from(text, () => options.style === 'normal' ? ['Xing', 'Hang'] : ['X', 'H'])
  }
  assert.deepEqual(searchKeys(pinyin, '行行'), {
    main: ['xingxing', 'xinghang', 'hangxing', 'hanghang'],
    short: ['xx', 'xh', 'hx', 'hh'],
  })
  const long = searchKeys(pinyin, '行'.repeat(1000))
  assert.equal(long.main.length, 16)
  assert.equal(long.short.length, 16)
})

test('会话排序合并，持续来消息也能看到最新状态，后台降低频率', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  globalThis.document = { hidden: false }
  t.after(() => { delete globalThis.document })
  const frames = []
  let seq = 0
  const update = scheduleList(() => frames.push(seq))
  for (; seq < 750; seq++) update()
  t.mock.timers.tick(79)
  assert.deepEqual(frames, [])
  t.mock.timers.tick(1)
  assert.deepEqual(frames, [750])
  document.hidden = true
  seq++
  update()
  t.mock.timers.tick(499)
  assert.deepEqual(frames, [750])
  t.mock.timers.tick(1)
  assert.deepEqual(frames, [750, 751])
})

test('登录时会话预览分批加载，重复会话去重，断线清空待请求列表', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const sent = []
  const enqueue = previewQueue(row => sent.push(row))
  for (let i = 1; i <= 20; i++) enqueue({ group_id: i })
  enqueue({ group_id: 1, pinned: true })
  t.mock.timers.tick(0)
  assert.equal(sent.length, 8)
  assert.equal(sent[0].pinned, true)
  t.mock.timers.tick(120)
  assert.equal(sent.length, 16)
  assert.equal(sent[15].group_id, 16)
  enqueue.reset()
  t.mock.timers.tick(500)
  assert.equal(sent.length, 16)
  enqueue({ user_id: 42 })
  t.mock.timers.tick(0)
  assert.equal(sent.at(-1).user_id, 42)
})

test('构建产物使用受限的拼音索引和会话列表，变更上游时拒绝静默漏打补丁', async () => {
  const root = new URL('../dist/assets/js/', import.meta.url)
  const entry = (await readdir(root)).find(name => /^main-.*\.js$/.test(name))
  const js = await readFile(new URL(entry, root), 'utf8')
  assert.ok(js.includes(searchKeys.toString()))
  assert.ok(js.includes(previewQueue.toString()))
  assert.ok(js.includes(scheduleList.toString()))
  assert.equal(js.match(/b\(WebQQList,/g)?.length, 2)
  assert.doesNotMatch(js, /e\.messageList\.splice\(0,e\.messageList\.length,\.\.\.t\)/)
  assert.throws(() => optimizeWeb('unknown'), /上游版本/)
})
