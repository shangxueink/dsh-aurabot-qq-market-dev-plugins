import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, lstatSync } from 'node:fs'
import { join } from 'node:path'

const fields = [
  'autoBrowse',
  'intervalHours',
  'maxRunsPerDay',
  'perRun',
  'offpeak',
  'keywords',
  'minViews',
  'maxAgeDays',
  'vision',
  'visionFrames',
  'shotLibrary',
  'destinations',
  'shareLimit',
  'pendingHours',
  'queueLimit',
  'shareHistory',
]
// Export only the known legacy files for the currently configured Bilibili login.
export function legacyBrowsing(config: () => Record<string, unknown>, directory: string) {
  return {
    settings() {
      const value = config()
      return Object.fromEntries(fields.filter((k) => k in value).map((k) => [k, value[k]]))
    },
    *files() {
      const cookie = String(config().cookie || '')
      const user =
        /\bDedeUserID=(\d+)\b/.exec(cookie)?.[1] || /\bSESSDATA=([^;]+)/.exec(cookie)?.[1] || 'anonymous'
      const key = createHash('sha256').update(user).digest('hex').slice(0, 24)
      const journal = join(directory, key + '-browsing.json')
      if (existsSync(journal) && lstatSync(journal).isFile())
        yield { name: 'journal.json', bytes: readFileSync(journal) }
      const frames = join(directory, 'frames-' + key)
      if (!existsSync(frames) || !lstatSync(frames).isDirectory()) return
      for (const f of readdirSync(frames, { withFileTypes: true })) {
        if (f.isFile() && /^[a-f0-9]{32}\.jpg(?:\.json)?$/.test(f.name))
          yield { name: f.name, bytes: readFileSync(join(frames, f.name)) }
      }
    },
  }
}
