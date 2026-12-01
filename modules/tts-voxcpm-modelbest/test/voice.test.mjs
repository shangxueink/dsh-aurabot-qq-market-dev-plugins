import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createHash } from 'node:crypto'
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
  let script = '', cleanup
  const digest = () => script && createHash('sha256').update(script).digest('hex')
  const local = {
    active: () => !!script, digest, watch: () => () => {},
    install(slot, source, previous) {
      assert.equal(slot, 'tts')
      assert.ok(!script || digest() === previous || source === script)
      script = source
      return digest()
    },
    remove(slot, expected) {
      if (digest() !== expected) return {ok: false}
      script = ''
      return {ok: true}
    },
  }
  const ctx = { get: () => local, effect: fn => { cleanup = fn }, signal: new AbortController().signal,
    logger: console, dataDir: n => join(dir,n), server: { raw: async data => Buffer.from(JSON.stringify(data)),
      get: (p, fn) => handlers.status = fn, post: (p, fn) => { handlers[p] = fn } } }
  apply(ctx)
  await handlers['/reference'](sample)
  await assert.rejects(handlers['/reference']({ pcm: pcm(maxSamples + 1) }), /40 秒/)
  await assert.rejects(handlers['/reference']({ pcm: '@@@' }), /不完整/)
  assert.equal((await handlers.status()).installed, true)
  assert.match(script, /export/)
  assert.ok(!script.includes('__VOXCPM_REFERENCE_JSON__'))
  cleanup()
  assert.equal(script, '')
  apply(ctx)
  assert.ok(script)
  script = ''
  cleanup()
  apply(ctx)
  assert.equal(script, '', '手动删除后重新加载仍然关闭')
  await handlers['/install']()
  assert.ok(script)
  script = '// user edit'
  cleanup()
  assert.equal(script, '// user edit')
  assert.deepEqual((await handlers.status()).sample, { name: sample.name, transcript: sample.transcript, seconds: 0.1 })
})
