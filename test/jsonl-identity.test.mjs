import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { jsonlBackend } from '../data/modules/database-jsonl/lib/index.js'

test('身份记录重复提交不追加日志，无数据变化的补列也能在重启后读到', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-jsonl-identity-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'records.jsonl')
  const backend = jsonlBackend(path)
  const original = {
    name: 'identity_subject',
    fields: { id: { type: 'string' } },
    config: { primary: 'id' },
    rows: [{ id: 'u' }],
    sequence: 0,
  }
  backend.commit([original], [])
  const size = statSync(path).size
  backend.commit([structuredClone(original)], [])
  assert.equal(statSync(path).size, size)
  const upgraded = structuredClone(original)
  upgraded.fields.channelNicknames = { type: 'json', initial: [] }
  backend.commit([upgraded], [])
  assert.deepEqual(jsonlBackend(path).load(), [upgraded])
})
