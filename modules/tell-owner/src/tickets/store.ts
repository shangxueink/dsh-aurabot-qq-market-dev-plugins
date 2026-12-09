import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import type { Ticket, TicketMedia } from './types.js'

export interface TicketStoreOptions {
  dir: string
}

function safeMkdir(p: string): void {
  if (!existsSync(p)) mkdirSync(p, { recursive: true })
}

function oneLine(s: string): string {
  return String(s == null ? '' : s)
    .replace(/\r?\n+/g, ' ')
    .replace(/\|/g, '\\|')
    .trim()
}

function kindLabel(kind: string): string {
  if (kind === 'image') return '图片'
  if (kind === 'file') return '文件'
  if (kind === 'record') return '语音'
  if (kind === 'video') return '视频'
  if (kind === 'face') return '表情'
  return kind || '附件'
}

function statusLabel(status: Ticket['status']): string {
  if (status === 'done') return '✅ 已处理'
  if (status === 'closed') return '🔒 已关闭'
  return '🟡 待处理'
}

export const submitterKey = (t: Ticket['target'], userId: string) =>
  JSON.stringify([t.platform, t.botId, userId])

export class TicketStore {
  private dir: string
  private jsonPath: string
  private mdPath: string
  private mediaDir: string
  private tickets: Ticket[]
  private resetsPath: string
  private userResets: Record<string, number>

  constructor(opts: TicketStoreOptions) {
    this.dir = opts.dir
    safeMkdir(this.dir)
    this.mediaDir = join(this.dir, 'media')
    safeMkdir(this.mediaDir)
    this.jsonPath = join(this.dir, 'tickets.json')
    this.mdPath = join(this.dir, 'tickets.md')
    this.resetsPath = join(this.dir, 'feedback-resets.json')
    this.tickets = this.load()
    this.userResets = this.loadResets()

    this.flush()
  }

  get mediaPath(): string {
    return this.mediaDir
  }

  private load(): Ticket[] {
    if (existsSync(this.jsonPath)) {
      try {
        const raw = JSON.parse(readFileSync(this.jsonPath, 'utf8'))
        if (Array.isArray(raw)) return raw as Ticket[]
      } catch (error) {}
    }
    return []
  }

  nextId(): string {
    let max = 0
    for (const t of this.tickets) {
      const n = parseInt(t.id, 10)
      if (Number.isFinite(n) && n > max) max = n
    }
    return String(max + 1)
  }

  add(input: Omit<Ticket, 'id' | 'createdAt' | 'status'>): Ticket {
    const ticket: Ticket = {
      id: this.nextId(),
      createdAt: Date.now(),
      status: 'open',
      ...input,
    }
    this.tickets.push(ticket)
    this.flush()
    return ticket
  }

  get(id: string): Ticket | undefined {
    return this.tickets.find((t) => t.id === String(id))
  }

  all(): Ticket[] {
    return this.tickets.slice()
  }

  userSummaries(
    dayStart: number,
    dayEnd: number,
  ): Array<{
    userId: string
    nickname: string
    groups: string
    topics: string
    todayCount: number
    totalCount: number
    lastAt: number
  }> {
    const map = new Map<
      string,
      {
        userId: string
        nickname: string
        groupSet: Set<string>
        topics: string[]
        todayCount: number
        totalCount: number
        lastAt: number
      }
    >()
    for (const t of this.tickets) {
      const uid = submitterKey(t.target, t.userId)
      let agg = map.get(uid)
      if (!agg) {
        agg = {
          userId: uid,
          nickname: t.nickname || '',
          groupSet: new Set<string>(),
          topics: [],
          todayCount: 0,
          totalCount: 0,
          lastAt: 0,
        }
        map.set(uid, agg)
      }
      if (t.nickname) agg.nickname = t.nickname
      agg.groupSet.add(t.chatKind === 'group' ? `群 ${t.groupId}` : `私聊 ${t.userId}`)
      if (t.summary && agg.topics.length < 5) agg.topics.push(t.summary)
      agg.totalCount += 1
      if (t.createdAt > agg.lastAt) agg.lastAt = t.createdAt
    }
    const out: Array<{
      userId: string
      nickname: string
      groups: string
      topics: string
      todayCount: number
      totalCount: number
      lastAt: number
    }> = []
    for (const agg of map.values()) {
      const resetAt = this.userResets[agg.userId] || 0
      const from = Math.max(dayStart, resetAt)
      agg.todayCount = this.tickets.filter(
        (t) =>
          submitterKey(t.target, t.userId) === agg.userId &&
          t.createdAt >= from &&
          t.createdAt < dayEnd,
      ).length
      out.push({
        userId: agg.userId,
        nickname: agg.nickname,
        groups:
          JSON.parse(agg.userId).slice(0, 2).join(' / ') +
          ' · ' +
          Array.from(agg.groupSet).join('、'),
        topics: agg.topics.join(' / '),
        todayCount: agg.todayCount,
        totalCount: agg.totalCount,
        lastAt: agg.lastAt,
      })
    }

    out.sort((a, b) => b.todayCount - a.todayCount || b.lastAt - a.lastAt)
    return out
  }

  open(): Ticket[] {
    return this.tickets.filter((t) => t.status === 'open')
  }

  resolve(id: string, replyText: string): Ticket | undefined {
    const t = this.get(id)
    if (!t) return undefined
    t.status = 'done'
    t.resolvedAt = Date.now()
    t.replyText = replyText
    this.flush()
    return t
  }

  close(id: string): Ticket | undefined {
    const t = this.get(id)
    if (!t) return undefined
    t.status = 'closed'
    t.resolvedAt = Date.now()
    this.flush()
    return t
  }

  remove(id: string): Ticket | undefined {
    const idx = this.tickets.findIndex((t) => t.id === String(id))
    if (idx < 0) return undefined
    const [t] = this.tickets.splice(idx, 1)

    for (const m of t.media || []) {
      if (m.file) {
        try {
          const p = join(this.mediaDir, m.file)
          if (existsSync(p)) unlinkSync(p)
        } catch (error) {}
      }
    }
    this.flush()
    return t
  }

  countUserBetween(userId: string, dayStart: number, dayEnd: number): number {
    const resetAt = this.userResets[String(userId)] || 0
    const from = Math.max(dayStart, resetAt)
    return this.tickets.filter(
      (t) =>
        submitterKey(t.target, t.userId) === userId && t.createdAt >= from && t.createdAt < dayEnd,
    ).length
  }

  resetUser(userId: string): void {
    this.userResets[String(userId)] = Date.now()
    this.flush()
  }

  private loadResets(): Record<string, number> {
    if (existsSync(this.resetsPath)) {
      try {
        const raw = JSON.parse(readFileSync(this.resetsPath, 'utf8'))
        if (raw && typeof raw === 'object' && !Array.isArray(raw))
          return raw as Record<string, number>
      } catch (error) {}
    }
    return {}
  }

  saveMedia(buffer: Buffer, filename: string): string {
    try {
      const target = join(this.mediaDir, filename)
      writeFileSync(target, buffer)
      return filename
    } catch (error) {
      return ''
    }
  }

  renderMarkdown(): string {
    const lines: string[] = []
    lines.push('# 工单列表')
    lines.push('')
    lines.push(
      '> 本文件由「转告主人反馈」插件自动维护，请勿手动修改；程序以同目录的 tickets.json 为准。',
    )
    lines.push('')
    if (!this.tickets.length) {
      lines.push('（暂无工单）')
      lines.push('')
      return lines.join('\n')
    }
    const openCount = this.tickets.filter((t) => t.status === 'open').length
    lines.push(`共 ${this.tickets.length} 张，待处理 ${openCount} 张。`)
    lines.push('')
    lines.push('| # | 状态 | 时间 | 来源 | 发送者 | 内容 | 多媒体 |')
    lines.push('|---|---|---|---|---|---|---|')
    for (const t of this.tickets) {
      const time = new Date(t.createdAt).toLocaleString('zh-CN', { hour12: false })
      const from = t.chatKind === 'group' ? `群 ${t.groupId}` : `私聊 ${t.userId}`
      const who = `${oneLine(t.nickname || '')}(${t.userId})`
      const mediaText =
        t.media && t.media.length ? t.media.map((m) => kindLabel(m.kind)).join('、') : '—'
      lines.push(
        `| #${t.id} | ${statusLabel(t.status)} | ${oneLine(time)} | ${from} | ${who} | ${oneLine(t.summary || t.original)} | ${mediaText} |`,
      )
    }
    lines.push('')

    const withDetail = this.tickets.filter(
      (t) => (t.media && t.media.length) || t.status === 'done' || t.original,
    )
    if (withDetail.length) {
      lines.push('## 详情')
      lines.push('')
      for (const t of withDetail) {
        lines.push(`### #${t.id} · ${statusLabel(t.status)}`)
        if (t.original && t.original !== t.summary) lines.push(`- 原话：${oneLine(t.original)}`)
        if (t.media && t.media.length) {
          for (const m of t.media) {
            lines.push(`- ${kindLabel(m.kind)}：${m.file ? `media/${m.file}` : oneLine(m.url)}`)
          }
        }
        if (t.status === 'done' && t.replyText) {
          const at = t.resolvedAt
            ? new Date(t.resolvedAt).toLocaleString('zh-CN', { hour12: false })
            : ''
          lines.push(`- 处理回执（${at}）：${oneLine(t.replyText)}`)
        }
        lines.push('')
      }
    }
    return lines.join('\n')
  }

  flush(): void {
    try {
      writeFileSync(this.jsonPath, JSON.stringify(this.tickets, null, 2), 'utf8')
    } catch (error) {}
    try {
      writeFileSync(this.resetsPath, JSON.stringify(this.userResets, null, 2), 'utf8')
    } catch (error) {}
    try {
      const tmp = this.mdPath + '.tmp'
      writeFileSync(tmp, this.renderMarkdown(), 'utf8')
      renameSync(tmp, this.mdPath)
    } catch (error) {}
  }
}
