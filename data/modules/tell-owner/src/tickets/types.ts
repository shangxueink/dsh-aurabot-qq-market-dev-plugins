import type { Target } from 'aurabot'

export interface TicketMedia {
  file: string

  url: string

  kind: string

  name?: string
}

export interface Ticket {
  partition?: string
  target: Target

  id: string

  createdAt: number

  chatId: string

  chatKind: Target['type']

  groupId: string

  userId: string

  nickname: string

  messageId: string

  summary: string

  original: string

  media: TicketMedia[]

  status: 'open' | 'done' | 'closed'

  resolvedAt?: number

  replyText?: string
}

export type ForwardMode = 'natural' | 'natural-sign'
