import { test } from 'node:test'
import assert from 'node:assert/strict'
import { apply, reusable } from '../lib/index.js'

test('手动打开指令后可使用倒放 GIF，也能单独关闭 AI 工具', () => {
  let command, factory
  apply({
    config: { commandEnabled: true, toolEnabled: false },
    command(name) {
      command = name
      return { description: () => ({ action: fn => assert.equal(typeof fn, 'function') }) }
    },
    tool(fn) { factory = fn },
  })
  assert.equal(command, '倒放GIF')
  assert.deepEqual(factory({ target: { type: 'group' } }), [])
})

test('倒放工具只提供给可发图的在线账号，缺失 FFmpeg 或切换账号时不处理', async () => {
  assert.equal(reusable, false)
  let build, binary
  const target = { type: 'group', platform: 'sandbox', botId: 'test', id: '123' }
  const bot = { selfId: '1', status: 'online', supports: () => false }
  apply({
    config: {},
    scope: { isActive: true },
    ffmpeg: { path: () => binary },
    bots: { get: () => bot },
    defineTool: (tool) => tool,
    tool: (factory) => { build = factory },
  })
  const tools = () => build({ target })
  assert.deepEqual(tools(), [])
  binary = 'ffmpeg'
  assert.deepEqual(tools(), [])
  bot.supports = (kind, type) => kind === 'image' && type === 'group'
  bot.status = 'offline'
  assert.deepEqual(tools(), [])
  bot.status = 'online'
  const tool = tools()
  assert.equal(tool.name, 'reverse_gif')
  bot.selfId = '2'
  assert.match((await tool.execute({ url: 'file' })).message, /账号/)
  binary = undefined
  assert.deepEqual(tools(), [])
})
