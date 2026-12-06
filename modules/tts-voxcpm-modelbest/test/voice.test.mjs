import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { schemaToSettings, validateSchema } from '@aurabot/plugin-api'
import { synthesize } from '../lib/modelbest.js'
import { maxSamples, parseSample, wav } from '../lib/sample.js'
import { apply, config } from '../lib/index.js'

const pcm = (n) => Buffer.alloc(n * 2).toString('base64')
const sample = { name: 'test.wav', pcm: pcm(2400), transcript: '样本' }

test('两次合成都重新上传样本，每次只使用当次的云端路径', async (t) => {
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
      assert.deepEqual(data.slice(3, 5), [true, '样本'])
      return Response.json({ event_id: 'id' })
    }
    if (path.endsWith('/generate/id'))
      return new Response(
        'event: heartbeat\ndata: null\n\nevent: complete\ndata: [{"path":"/tmp/result.wav"}]\n\n',
      )
    assert.equal(path, '/gradio_api/file=/tmp/result.wav')
    return new Response(wav(sample))
  }
  const speak = () => synthesize('测试', dir, sample, new AbortController().signal, request)
  const a = await speak(),
    b = await speak()
  assert.notEqual(a, b)
  assert.deepEqual(await readFile(a), wav(sample))
  assert.deepEqual(refs, ['/tmp/ref-1', '/tmp/ref-2'])
})

test('声明式配置需要参考音频与逐字稿，旧音频可补录，重载保护用户脚本', async (t) => {
  assert.ok(schemaToSettings(config).some((field) => field.type === 'path' && field.path.allowCreate))
  const audioPath = 'data/files/示例.wav'
  for (const transcript of [undefined, '', '  ']) {
    assert.equal(validateSchema(config, { referenceAudio: audioPath, transcript }).ok, false)
    assert.throws(() => parseSample({ ...sample, transcript }), /逐字稿/)
  }
  assert.ok(validateSchema(config, { referenceAudio: audioPath, transcript: '测试' }).ok)
  parseSample({ ...sample, pcm: pcm(maxSamples) })
  assert.throws(() => parseSample({ ...sample, pcm: pcm(maxSamples + 1) }), /40 秒/)
  const dir = await mkdtemp(join(tmpdir(), 'vox-config-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const data = join(dir, 'data')
  await mkdir(join(data, 'files'), { recursive: true })
  await writeFile(join(dir, audioPath), wav(sample))
  let script = '',
    cleanup
  const digest = () => script && createHash('sha256').update(script).digest('hex')
  const local = {
    digest,
    watch: () => () => {},
    install(slot, source, expected) {
      assert.equal(slot, 'tts')
      if (script && digest() !== expected && script !== source) throw Error('已有自定义脚本')
      script = source
      return digest()
    },
    remove(slot, expected) {
      if (digest() !== expected) return { ok: false }
      script = ''
      return { ok: true }
    },
  }
  const ctx = {
    get: () => local,
    config: {},
    baseDir: dir,
    dataDir: (name) => join(data, name),
    updateConfig(patch) {
      Object.assign(this.config, patch)
    },
    on: (event, fn) => { if (event === 'dispose') cleanup = fn },
    scope: { run: work => work(new AbortController().signal) },
    logger: console,
    ffmpeg: {
      path: () => 'ffmpeg',
      run: async (args) => {
        assert.ok(args.includes('24000'))
        return { stdout: Buffer.from(sample.pcm, 'base64') }
      },
    },
  }
  await writeFile(join(data, 'reference.json'), JSON.stringify({ ...sample, transcript: '' }))
  await apply(ctx)
  assert.equal(script, '')
  Object.assign(ctx.config, { referenceAudio: audioPath, transcript: '逐字稿' })
  await apply(ctx)
  assert.match(script, /export/)
  assert.equal(JSON.parse(await readFile(join(data, 'reference.json'))).transcript, '逐字稿')
  cleanup()
  assert.equal(script, '')
  await apply(ctx)
  assert.match(script, /export/)
  script = '// user edit'
  cleanup()
  assert.equal(script, '// user edit')
})
