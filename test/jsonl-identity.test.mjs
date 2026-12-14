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
  upgraded.fields.is_bot = { type: 'boolean', initial: false }
  backend.commit([upgraded], [])
  assert.deepEqual(jsonlBackend(path).load(), [upgraded])
  upgraded.rows[0].is_bot = true
  backend.commit([upgraded], [])
  assert.deepEqual(jsonlBackend(path).load(), [upgraded])
})

test('读取、替换与增量提交均隔离可变引用，原地修改标记不会漏写', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-jsonl-marker-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'records.jsonl')
  const db = jsonlBackend(path)
  const table = {
    name: 'identity_subject', fields: { is_bot: { type: 'boolean' } },
    config: { primary: 'id' }, rows: [{ id: 'u', is_bot: false }], sequence: 0,
  }
  db.replace([table])
  table.rows[0].is_bot = true
  db.commit([table], [])
  const loaded = db.load()
  assert.equal(loaded[0].rows[0].is_bot, true)
  loaded[0].rows[0].is_bot = false
  db.commit(loaded, [])
  assert.deepEqual(jsonlBackend(path).load(), loaded)
})
