import assert from 'node:assert/strict'
import test from 'node:test'
import { spaceApi } from '../lib/space-api.js'

const api = () =>
  spaceApi(
    { fetch },
    '12345',
    async () => ({ cookies: 'uin=o12345; p_skey=test' }),
    () => {},
  )
test('好友动态解析 JSONP 中的 undefined 尾项并保留正文原文', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url.searchParams.get('scope'), '0')
    assert.equal(options.method, 'GET')
    return new Response(
      "_cb({code:0,data:{data:[{appid:'311',key:'abc',uin:'23456',abstime:42,html:'undefined',nickname:'测试'},undefined]}})",
    )
  })
  assert.deepEqual((await api().feeds()).feeds, [
    { appid: 311, key: 'abc', uin: '23456', time: 42, html: 'undefined', nickname: '测试' },
  ])
})
test('对账区分明确的空列表与缺失数据，删除需要成功回执', async (t) => {
  let response = { code: 0, total: 0, msglist: null }
  t.mock.method(globalThis, 'fetch', async () => Response.json(response))
  assert.deepEqual(await api().list(), { total: 0, msglist: [] })
  response = { code: 0, total: 3 }
  await assert.rejects(api().list(), /列表不完整/)
  response = { subcode: 0 }
  await assert.rejects(api().remove('test'), /成功状态/)
})
