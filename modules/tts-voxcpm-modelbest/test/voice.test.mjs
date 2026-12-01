import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { synthesize } from '../lib/modelbest.js'
import { maxSamples, parseSample, wav } from '../lib/sample.js'
import { apply } from '../lib/index.js'

const pcm = n => Buffer.alloc(n * 2).toString('base64')
const sample = { name: 'test.wav', pcm: pcm(2400), transcript: '样本' }

test('两次合成都重新上传样本，每次只使用当次的云端路径', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'voxcpm-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  let uploads = 0
  const refs = []
  const request = async (url, options) => {
    const path = new URL(url).pathname
    if (path.endsWith('/upload')) {
      assert.deepEqual(Buffer.from(await options.body.get('files').arrayBuffer()), wav(sample))
      return Response.json(['/tmp/ref-' + ++uploads])
    }
    if (path.endsWith('/call/generate')) {
      const { data } = JSON.parse(options.body)
      refs.push(data[2].path)
      assert.deepEqual(data.slice(3,5), [true, '样本'])
      return Response.json({ event_id: 'id' })
    }
    if (path.endsWith('/generate/id')) return new Response('event: heartbeat\ndata: null\n\nevent: complete\ndata: [{"path":"/tmp/result.wav"}]\n\n')
    assert.equal(path, '/gradio_api/file=/tmp/result.wav')
    return new Response(wav(sample))
  }
  const speak = () => synthesize('测试', dir, sample, new AbortController().signal, request)
  const a = await speak(), b = await speak()
  assert.notEqual(a,b)
  assert.deepEqual(await readFile(a), wav(sample))
  assert.deepEqual(refs, ['/tmp/ref-1', '/tmp/ref-2'])
})

test('接受 40 秒，拒绝多一个采样点，替换失败仍可读取原音色', async t => {
  parseSample({ pcm: pcm(maxSamples) })
  const dir = await mkdtemp(join(tmpdir(), 'voxcpm-sample-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const handlers = {}
  const ctx = { get: () => ({ active: () => true, registerTts: () => () => {} }), effect() {}, dataDir: n => join(dir,n),
    server: { raw: async data => Buffer.from(JSON.stringify(data)), get: (p, fn) => handlers.status = fn, post: (p, fn) => handlers.save = fn } }
  apply(ctx)
  await handlers.save(sample)
  await assert.rejects(handlers.save({ pcm: pcm(maxSamples + 1) }), /40 秒/)
  await assert.rejects(handlers.save({ pcm: '@@@' }), /不完整/)
  assert.deepEqual((await handlers.status()).sample, { name: sample.name, transcript: sample.transcript, seconds: 0.1 })
})
