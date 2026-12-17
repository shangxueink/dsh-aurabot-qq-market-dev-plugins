import assert from 'node:assert/strict'
import { existsSync, readdirSync } from 'node:fs'
import test from 'node:test'

const modules = new URL('../data/modules/', import.meta.url)
const resident = new Set(['web-search', 'autolike', 'emoji-react'])
const withoutTools = new Set(['webqq', 'database-jsonl', 'new-year-themes', 'model-switch', 'human'])

test('社区模块为每种工具选择加载方式，概览中不复制参数表', async () => {
  const names = new Set()
  for (const item of readdirSync(modules, { withFileTypes: true })) {
    if (!item.isDirectory() || item.name.startsWith('.')) continue
    const id = item.name
    // 已移除的插件可能还留有本地构建产物，和发布脚本一样只扫描有清单的目录。
    if (!existsSync(new URL(id + '/package.json', modules))) continue
    const { toolNames, toolSummary } = await import(new URL(id + '/lib/index.js', modules))
    assert.ok(Array.isArray(toolNames), id)
    assert.equal(toolNames.length === 0, withoutTools.has(id), id)
    for (const name of toolNames) {
      assert.match(name, /^[a-z][a-z0-9_]*$/, id)
      assert.ok(!names.has(name), id + ' duplicate ' + name)
      names.add(name)
    }
    if (withoutTools.has(id) || resident.has(id)) {
      assert.equal(toolSummary, undefined, id)
      continue
    }
    const value = typeof toolSummary === 'function' ? toolSummary({ tools: toolNames }) : toolSummary
    assert.ok(typeof value === 'string' && value.trim() && value.length <= 200, id)
    assert.doesNotMatch(value, /[\r\n]|"properties"|"required"/, id)
  }
})

test('普通成员只看到商品查询，倒放插件说明实际发送方式', async () => {
  const roco = await import(new URL('roco-merchant/lib/index.js', modules))
  assert.doesNotMatch(roco.toolSummary({ tools: ['roco_merchant_current'] }), /订阅|取消/)
  assert.match(roco.toolSummary({ tools: roco.toolNames }), /订阅/)
  const gif = await import(new URL('reverse-gif/lib/index.js', modules))
  assert.match(gif.toolSummary, /发送.*不返回本地文件/)
})
