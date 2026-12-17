import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { apply } from '../lib/index.js'

test('使用本地合并的正文和全部示例注册一条系统规则', () => {
  const rules = []
  apply({ rule: (text) => rules.push(text) })
  assert.equal(rules.length, 1)
  const [rule] = rules
  const body = readFileSync(new URL('../assets/human.md', import.meta.url), 'utf8').trim()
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
