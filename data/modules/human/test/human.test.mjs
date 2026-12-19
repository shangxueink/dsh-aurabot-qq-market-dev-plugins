import assert from 'node:assert/strict'
import { readFileSync, statSync } from 'node:fs'
import test from 'node:test'
import { schemaToField, schemaToSettings } from 'aurabot'
import { apply, registerPrompts, config } from '../lib/index.js'

const key = (id, platform = 'qq') => JSON.stringify([platform, id])
const target = (id, type = 'private', platform = 'qq') => ({ target: { platform, botId: id, type, id: '123' } })
function setup() {
  const bots = [{ status: 'online', id: 'a', platform: 'qq', selfId: '1' },
    { status: 'offline', id: 'b', platform: 'qq', selfId: '2' }]
  const sections = new Map(), sources = new Map()
  const ctx = {
    config: { bindings: [] },
    bots: { list: () => bots },
    schema: { set: (name, fn) => sources.set(name, fn) },
    prompt: { section: (name, fn) => sections.set(name, fn) },
  }
  return { ctx, bots, sources, sections, render: where => [...sections.values()].map(fn => fn(where)).filter(Boolean) }
}

test('两列配置能被框架识别，在线列表刷新和换号保留实例键', () => {
  const { ctx, bots, sources } = setup()
  apply(ctx)
  const [table] = schemaToSettings(config)
  assert.equal(table.role, 'table')
  const [left, right] = table.item.fields
  assert.equal(left.type, 'select')
  const keys = () => schemaToField(sources.get(left.dynamic.source)(), '').options.map(o => o.value)
  assert.deepEqual(keys(), ['', key('a')])
  bots[0].selfId = '3'
  bots[1].status = 'online'
  assert.deepEqual(keys(), ['', key('a'), key('b')])
  assert.equal(right.role, 'select')
  assert.deepEqual(right.item.options.map(o => o.value), ['human.md', 'nsfw-agents.md'])
  for (const { value } of right.item.options) assert.ok(statSync(new URL('../data/' + value, import.meta.url)).isFile())
})

test('按机器人隔离、双选固定顺序、重复行去重，撤销不残留，后台不注入', () => {
  const { ctx, render } = setup()
  const reads = []
  registerPrompts(ctx, file => { reads.push(file); return file === 'human.md' ? 'A' : 'B' })
  assert.deepEqual(render(target('a')), [])
  ctx.config.bindings = [
    { bot: key('a'), files: ['nsfw-agents.md', 'human.md'] },
    { bot: key('a'), files: ['human.md', '../not-a-file'] },
    { bot: key('b'), files: ['nsfw-agents.md'] },
  ]
  assert.deepEqual(render({}), [])
  assert.deepEqual(render(target('a', 'group', 'other')), [])
  assert.deepEqual(render(target('a')).map(s => s[0]), ['A', 'B'])
  assert.deepEqual(render(target('a', 'group')), render(target('a')))
  assert.deepEqual(render(target('b')), ['B'])
  assert.deepEqual(reads, ['human.md', 'nsfw-agents.md'])
  ctx.config.bindings = []
  assert.deepEqual(render(target('a')), [])
})

test('保留说人话原有正文和所有示例', () => {
  const { ctx, render } = setup()
  ctx.config.bindings.push({ bot: key('a'), files: ['human.md'] })
  apply(ctx)
  const [rule] = render(target('a'))
  const body = readFileSync(new URL('../data/human.md', import.meta.url), 'utf8').trim()
  assert.ok(rule.startsWith(body))
  assert.match(rule, /^## 结论先行/)
  assert.doesNotMatch(rule, /^---|^name:|^description:|rewrites\.md|github\.com/im)
  assert.equal(rule.split('# 对话示例').length, 2)
  assert.deepEqual(
    [...rule.matchAll(/^## (\d+)\. /gm)].map((m) => Number(m[1])),
    Array.from({ length: 20 }, (_, i) => i + 1),
  )
  assert.match(rule, /保留当前人格/)
  assert.match(rule, /不猜结论/)
})
