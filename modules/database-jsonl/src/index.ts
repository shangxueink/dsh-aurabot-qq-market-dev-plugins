import { randomUUID } from 'node:crypto'
import { rmSync, accessSync, constants, closeSync, existsSync, fsyncSync, ftruncateSync, mkdirSync, openSync, readFileSync, renameSync, statSync, truncateSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

type Value = string | number | null | bigint | Uint8Array
type Statement = [string, Value[]]
type Run = (sql: string, params: Value[]) => void
interface Context {
  dataDir(...parts: string[]): string
  provide(name: string, service: object): unknown
}

function encode(value: unknown) {
  return JSON.stringify(value, (_key, v) => typeof v === 'bigint' ? { integer: String(v) }
    : v instanceof Uint8Array ? { bytes: Buffer.from(v).toString('base64') } : v)
}
function decode(line: string): Statement[] {
  const batch = JSON.parse(line, (_key, v) => v && typeof v === 'object' && 'bytes' in v
    ? Buffer.from(v.bytes, 'base64') : v && typeof v === 'object' && 'integer' in v ? BigInt(v.integer) : v)
  if (!Array.isArray(batch) || batch.some(s => !Array.isArray(s) || s.length !== 2 ||
    typeof s[0] !== 'string' || !Array.isArray(s[1]))) throw Error('JSONL 数据库事务格式无效')
  return batch
}

export function jsonlBackend(path: string) {
  mkdirSync(dirname(path), { recursive: true })
  let compactAfter = 8 * 1024 * 1024
  return {
    path: ':memory:',
    replaceSnapshot(rows: Iterable<Statement>, verify: (restore: (run: Run) => void) => void) {
      const temp = path + '.' + randomUUID() + '.new'
      try {
        const fd = openSync(temp, 'wx', 0o600)
        try {
          for (const statement of rows) writeFileSync(fd, encode([statement]) + '\n')
          fsyncSync(fd)
        } finally { closeSync(fd) }
        verify(jsonlBackend(temp).restore)
        renameSync(temp, path)
      } finally { rmSync(temp, {force:true}) }
    },
    restore(run: Run) {
      if (!existsSync(path)) return
      const bytes = readFileSync(path)
      const end = bytes.lastIndexOf(10) + 1
      // A missing newline is a partially written transaction after an interrupted append.
      for (const line of bytes.subarray(0, end).toString('utf8').split('\n')) {
        if (line) for (const [sql, params] of decode(line)) run(sql, params)
      }
      if (end < bytes.length) truncateSync(path, end)
    },
    commit(batch: Statement[], snapshot: () => Iterable<Statement>) {
      const size = existsSync(path) ? statSync(path).size : 0
      if (size >= compactAfter) {
        const temp = path + '.new'
        const fd = openSync(temp, 'w', 0o600)
        try {
          for (const statement of snapshot()) writeFileSync(fd, encode([statement]) + '\n')
          fsyncSync(fd)
        } finally { closeSync(fd) }
        renameSync(temp, path)
        compactAfter = Math.max(8 * 1024 * 1024, statSync(path).size * 2)
        return
      }
      const fd = openSync(path, 'a', 0o600)
      try {
        writeFileSync(fd, encode(batch) + '\n')
        fsyncSync(fd)
      } catch (error) {
        ftruncateSync(fd, size)
        fsyncSync(fd)
        throw error
      } finally { closeSync(fd) }
    },
  }
}

export const name = 'JSONL 数据库'
export const kind = 'service'
export function openDatabaseBackend(ctx: Pick<Context,'dataDir'>) {
  return jsonlBackend(ctx.dataDir('database.jsonl'))
}
export function apply(ctx: Context) {
  const path = ctx.dataDir('database.jsonl')
  ctx.provide('database-backend', openDatabaseBackend(ctx))
  return { testService() {
    accessSync(dirname(path), constants.R_OK | constants.W_OK)
    if (existsSync(path)) accessSync(path, constants.R_OK | constants.W_OK)
    return { ok:true, message:'JSONL 日志目录可读写' }
  } }
}
