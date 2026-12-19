import type { PlatformNotice, Session, Target, ToolSourceMessage } from 'aurabot'
import { identity, verifyInput } from './steam.js'

const other = /不是我|并非我|不是我的|别订|不订|取消|退订|解绑|解除绑定|代订|(?:朋友|好友|同学|他|她|别人)的|给(?:他|她|别人)|我的\s*steam\s*(?:好友(?!码)|朋友)/i
const selfReply = /^(?:对[啊呀的]?|嗯[嗯啊]?|这个|那个|这|那)?[，, ]*(?:就是|是)?我(?:自己)?的(?:\s*(?:steam\s*)?(?:好友码|账号|帐号|主页|码))?[啊呀啦呢哦哈。！!~ ]*$/i

export function mine(text: string) {
  if (other.test(text)) return false
  return /我(?:自己)?的\s*(?:steam|游戏状态|游戏动态|好友码|游戏播报)|绑定我自己|(?:那)?我呢[?？,，\s]*(?:我也)?(?:要|想)?订阅|(?:也)?订阅(?:一下)?我(?:自己)?(?:的|吧|呀|啊|[，,！!\s]|$)/i.test(text)
}

// Only an explicitly labelled friend code can take precedence over a vanity link.
export function friendCode(text: string) {
  if ((text.match(/steamcommunity\.com\//gi)?.length || 0) > 1) return
  const body = text.replace(/(?:https?:\/\/)?(?:www\.)?steamcommunity\.com\/id\/[\w-]+\/?/gi, ' ')
  if (/\/profiles\/|群号|私聊|私信|推送到|代订|另一个|和他|和她|两[个位人]/.test(body)) return
  const codes = body.match(/\d+/g)
  if (codes?.length !== 1) return
  const code = codes[0]
  if (!/(?:好友码(?:是|为)?(?:这个|这个是)?\s*[:：]?\s*\d+|\d+\s*(?:是我(?:自己)?的)?(?:steam\s*)?好友码)/i.test(body)) return
  try {
    if (verifyInput(code, text).steamId) return code
  } catch { /* not a valid Steam identifier */ }
}

type Pending = {
  expires: number
  room: string
  ids: Set<string>
  code?: string
  own: boolean
}
const room = (target: Target, selfId: string) =>
  JSON.stringify([target.platform, target.botId, selfId, target.type, target.id])


// Never use numbers from quoted text, model output or another participant.
export function followups(partition: (t: Target) => string = () => '') {
  const key = (target: Target, selfId: string, user: string) =>
    JSON.stringify([room(target, selfId), user, partition(target)])
  const pending = new Map<string, Pending>()
  function observe(s: Session) {
    if (s.target?.type !== 'group' || !s.messageId || !s.userId || !s.bot.selfId) return false
    const k = key(s.target, s.bot.selfId, s.userId)
    const now = Date.now()
    const previous = pending.get(k)
    if (previous && previous.expires <= now) pending.delete(k)
    if (!pending.has(k) && !/订阅|绑定/.test(s.content)) return false
    const text = (s.elements?.length ? s.elements.filter(e => e.type === 'text')
      .map(e => e.attrs?.content || '').join('') : s.content).trim()
    if (!(s.authority >= 4) || other.test(text) ||
        s.elements?.some(e => e.type === 'at' && e.attrs?.id !== s.bot.selfId)) {
      pending.delete(k)
      return false
    }
    if (/订阅|绑定/.test(text) && /steam|好友码/i.test(text)) {
      // An incidental recap without another player or action does not replace the request.
      if (!/好友码|steamcommunity\.com|\d|绑定|查|列出|去重|私聊/i.test(text) && !mine(text)) return false
      pending.delete(k)
      if ((text.match(/steamcommunity\.com\//gi)?.length || 0) > 1 ||
          /私聊|私信|群\s*\d|群号|去重|查重|退订|[几哪]个|有哪些|订阅列表/.test(text)) return false
      const code = friendCode(text)
      if (!code && (!mine(text) || /\d/.test(text.replace(/steamcommunity\.com\/id\/[\w-]+/gi, '')))) return false
      for (const [id, row] of pending) if (row.expires <= now) pending.delete(id)
      if (pending.size >= 256) pending.delete(pending.keys().next().value!)
      pending.set(k, {
        expires: now + 120_000, room: room(s.target, s.bot.selfId),
        ids: new Set([s.messageId]), code, own: mine(text),
      })
      return false
    }
    const row = pending.get(k)
    if (!row || row.ids.has(s.messageId)) return false
    if (row.ids.size >= 8) {
      pending.delete(k)
      return false
    }
    const number = /^(?:好友码[是为:：\s]*)?(\d{1,17})(?:\s*好友码)?[。！! ]*$/.exec(text)?.[1]
    if (number) {
      if (row.code && row.code !== number) {
        pending.delete(k)
        return false
      }
      try { identity(number) } catch { return false }
      row.code = number
    } else if (selfReply.test(text)) {
      row.own = true
    } else if (!/^好友码[。！! ]*$/.test(text)) {
      if (/steam|好友码|订阅|绑定|不对|算了|发错/i.test(text)) pending.delete(k)
      return false
    }
    row.ids.add(s.messageId)
    return !!row.code && row.own
  }

  function find(target: Target, selfId: string, request: ToolSourceMessage, id: string) {
    const k = key(target, selfId, request.userId)
    const row = pending.get(k)
    if (!row?.code || !row.own || !row.ids.has(id) || request.mentionIds?.length) return
    const valid = () => pending.get(k) === row && row.expires > Date.now()
    if (valid()) return { code: row.code, valid, done: () => { if (valid()) pending.delete(k) } }
  }

  function revoke(notice: PlatformNotice) {
    if (!notice.messageId || notice.type !== 'group') return
    const channel = notice.channelId || notice.guildId
    const source = channel && room({
      platform: notice.platform, botId: notice.botId, type: 'group', id: channel,
    }, notice.selfId)
    for (const [k, row] of pending)
      if ((!source || row.room === source) && row.ids.has(notice.messageId)) pending.delete(k)
  }
  return { observe, find, revoke }
}
