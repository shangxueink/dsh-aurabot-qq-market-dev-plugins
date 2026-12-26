import { test } from 'node:test'
import assert from 'node:assert/strict'
import { apply } from '../lib/index.js'

test('只渲染原文，不把文本解析成标签，不经过会话或发送接口', async () => {
  const calls = []
  const audio = { type: 'voice', attrs: { url: 'base64://Zg==' } }
  let service
  apply({
    provide(key, value) { assert.equal(key, 'tts'); service = value },
    h: (type, attrs) => ({ type, attrs }),
    renderer: {
      async renderOnly(node, options) {
        calls.push([node, options])
        return options.singleVoice ? [audio] : [audio, { type: 'text' }, audio]
      },
    },
  })
  const text = '<draw/> & 你好'
  assert.deepEqual(await service.render(text), [audio, audio])
  assert.equal(await service.say(text), audio)
  assert.deepEqual(calls, [false, true].map(singleVoice => [{ type: 'voice', attrs: { text } }, { singleVoice }]))
  await assert.rejects(service.say('  '), /朗读文本/)
  assert.equal(calls.length, 2)
})

test('不支持内容渲染的宿主不注册残缺服务', () => {
  assert.throws(() => apply({}), /升级/)
})
