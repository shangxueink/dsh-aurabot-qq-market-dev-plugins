import assert from 'node:assert/strict'
import test from 'node:test'
import { publishQzone } from '../lib/publish.js'

const uin = '12345'
const session = async () => ({ cookies: 'uin=o12345; p_skey=test' })
const post = {
  content: '图文测试',
  images: [Buffer.from('abc')],
  ugc_right: 16,
  target_uins: [12345, 56789],
}

test('图片上传成功后一次性提交正文、图片与指定名单', async (t) => {
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, { body, redirect }) => {
    assert.equal(redirect, 'error')
    calls.push({ url: new URL(url), body })
    return calls.length === 1
      ? new Response(
          'frameElement.callback(' +
            JSON.stringify({
              code: 0,
              data: { albumid: 'a', lloc: 'p', type: 2, width: 400, height: 504 },
            }) +
            ')',
        )
      : Response.json({ code: 0, t1_tid: 'tid1' })
  })
  assert.equal((await publishQzone({ fetch }, uin, post, session, () => {})).tid, 'tid1')
  assert.equal(calls.length, 2)
  assert.equal(calls[0].url.hostname, 'up.qzone.qq.com')
  assert.equal(calls[0].body.get('picfile'), 'YWJj')
  assert.equal(calls[1].url.hostname, 'h5.qzone.qq.com')
  assert.equal(calls[1].body.get('allow_uins'), '12345|56789')
  assert.equal(calls[1].body.get('ugc_right'), '16')
  assert.equal(calls[1].body.get('con'), post.content)
  assert.match(calls[1].body.get('richval'), /,p,p,/)
})

test('名单无效、账号错配或上传失败时不提交说说', async (t) => {
  const request = t.mock.method(globalThis, 'fetch', async () => Response.json({ code: -1 }))
  await assert.rejects(
    publishQzone({ fetch }, uin, { ...post, target_uins: [] }, session, () => {}),
    /名单/,
  )
  await assert.rejects(
    publishQzone({ fetch }, '88888', post, session, () => {}),
    /账号/,
  )
  assert.equal(request.mock.callCount(), 0)
  await assert.rejects(
    publishQzone({ fetch }, uin, post, session, () => {}),
    /错误/,
  )
  assert.equal(request.mock.callCount(), 1)
})
