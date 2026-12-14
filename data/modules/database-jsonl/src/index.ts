import type { Ctx } from 'aurabot'
import { randomUUID } from 'node:crypto'
import {
  accessSync,
  closeSync,
  constants,
  existsSync,
  fsyncSync,
  ftruncateSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  truncateSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

interface Table {
  name: string
  fields: object
  config: { primary: string | string[] }
  sequence: number
  rows: Record<string, unknown>[]
}
type Delta = { table: Omit<Table, 'rows'>; upsert: Table['rows']; remove: string[] }
type Batch = { version: 2; put: Table[]; drop: string[]; changes?: Delta[] }
function rowMap(table: Table) {
  const keys = [table.config.primary].flat()
  return new Map(table.rows.map((row) => [JSON.stringify(keys.map((k) => row[k])), row]))
}
function difference(previous: Table, next: Table) {
  const oldRows = rowMap(previous)
  const { rows, ...metadata } = next
  const table = structuredClone(metadata)
  const snapshot: Table = { ...table, rows: [] }
  const upsert: Table['rows'] = []
  for (const [id, row] of rowMap(next)) {
    const previousRow = oldRows.get(id)
    if (previousRow && isDeepStrictEqual(previousRow, row)) snapshot.rows.push(previousRow)
    else {
      const copy = structuredClone(row)
      snapshot.rows.push(copy)
      upsert.push(copy)
    }
    oldRows.delete(id)
  }
  return { snapshot, delta: { table, upsert, remove: [...oldRows.keys()] } }
}

function read(path: string) {
  const catalog = new Map<string, Table>()
  if (!existsSync(path)) return catalog
  const bytes = readFileSync(path)
  const end = bytes.lastIndexOf(10) + 1
  for (const line of bytes.subarray(0, end).toString('utf8').split('\n')) {
    if (!line) continue
    const batch: Batch = JSON.parse(line)
    if (batch.version !== 2 || !Array.isArray(batch.put) || !Array.isArray(batch.drop))
      throw Error('无效的 JSONL 数据库事务')
    for (const name of batch.drop) catalog.delete(name)
    for (const table of batch.put) {
      if (
        typeof table.name !== 'string' ||
        !Array.isArray(table.rows) ||
        !table.config?.primary ||
        !table.fields
      )
        throw Error('无效的 JSONL 数据表')
      catalog.set(table.name, table)
    }
    for (const { table, upsert, remove } of batch.changes || []) {
      const previous = catalog.get(table.name)
      if (!previous) throw Error('JSONL 事务引用了未知表')
      const rows = rowMap(previous)
      for (const id of remove) rows.delete(id)
      for (const [id, row] of rowMap({ ...table, rows: upsert })) rows.set(id, row)
      catalog.set(table.name, { ...table, rows: [...rows.values()] })
    }
  }
  if (end < bytes.length) truncateSync(path, end)
  return catalog
}
export function jsonlBackend(path: string) {
  mkdirSync(dirname(path), { recursive: true })
  let saved: Map<string, Table> | undefined
  let compactAfter = 8 * 1024 * 1024
  function replace(tables: Table[]) {
    const temp = path + '.' + randomUUID() + '.new'
    try {
      const fd = openSync(temp, 'wx', 0o600)
      try {
        for (const table of tables)
          writeFileSync(fd, JSON.stringify({ version: 2, put: [table], drop: [] }) + '\n')
        fsyncSync(fd)
      } finally {
        closeSync(fd)
      }
      const verified = read(temp)
      if (!isDeepStrictEqual([...verified.values()], tables)) throw Error('JSONL 快照校验失败')
      renameSync(temp, path)
      saved = verified
      compactAfter = Math.max(8 * 1024 * 1024, statSync(path).size * 2)
    } finally {
      rmSync(temp, { force: true })
    }
  }
  return {
    kind: 'records' as const,
    initialized: () => existsSync(path),
    load: () => {
      saved = read(path)
      return structuredClone([...saved.values()])
    },
    replace,
    legacyJournal: join(dirname(path), 'database.jsonl'),
    commit(put: Table[], drop: string[]) {
      saved ??= read(path)
      const snapshots: Table[] = []
      const changes: Delta[] = []
      const create: Table[] = []
      for (const table of put) {
        const previous = saved.get(table.name)
        if (previous && isDeepStrictEqual(previous.config.primary, table.config.primary)) {
          const { snapshot, delta } = difference(previous, table)
          const { rows, ...metadata } = previous
          if (delta.upsert.length || delta.remove.length || !isDeepStrictEqual(metadata, delta.table)) {
            changes.push(delta)
            snapshots.push(snapshot)
          }
        } else create.push(structuredClone(table))
      }
      if (!changes.length && !create.length && !drop.length) return
      const size = existsSync(path) ? statSync(path).size : 0
      if (size >= compactAfter) {
        const state = new Map(saved)
        for (const name of drop) state.delete(name)
        for (const table of put) state.set(table.name, table)
        replace([...state.values()])
        return
      }
      const fd = openSync(path, 'a', 0o600)
      try {
        writeFileSync(fd, JSON.stringify({ version: 2, put: create, drop, changes }) + '\n')
        fsyncSync(fd)
        for (const name of drop) saved.delete(name)
        for (const table of [...create, ...snapshots]) saved.set(table.name, table)
      } catch (error) {
        ftruncateSync(fd, size)
        fsyncSync(fd)
        throw error
      } finally {
        closeSync(fd)
      }
    },
  }
}
export const toolNames = [] as const

export const name = 'JSONL 数据库'
export const botScoped = false
export const usage =
  '启用后在控制台确认切换数据库驱动。框架会迁移并校验现有数据，之后的记录保存在插件数据目录的 `records.jsonl`。'
export const kind = 'service'
export function openDatabaseBackend(ctx: Pick<Ctx, 'dataDir'>) {
  return jsonlBackend(ctx.dataDir('records.jsonl'))
}
export function apply(ctx: Ctx) {
  const backend = openDatabaseBackend(ctx)
  ctx.provide('database-backend', backend)
  return {
    testService() {
      accessSync(dirname(ctx.dataDir('records.jsonl')), constants.R_OK | constants.W_OK)
      backend.load()
      return { ok: true, message: 'JSONL 表数据可读取' }
    },
  }
}
