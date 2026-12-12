import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { createHash } from 'node:crypto'
import type { ConnectedBot as Bot, Ctx, PlatformNotice, ToolSpec } from '@aurabot/plugin-api'
import type { Config } from './config.js'
import {
  done,
  fail,
  liveBot,
  permits,
  resolve,
  supportsAction,
  visible,
  type Where,
} from './shared.js'

const KEEP = 50
const UNKNOWN = '未知QQ（由QQ过滤）'

export interface FriendRequest {
  flag: string
  userId: string
  comment: string
  at: number
  via?: 'event' | 'doubt'
}
export interface GroupRequest {
  flag: string
  kind: 'add' | 'invite'
  userId: string
  groupId: string
  comment: string
  at: number
}

export const isUnknown = (userId: unknown) => !userId || String(userId) === '0'
export const label = (userId: string) => (isUnknown(userId) ? UNKNOWN : `QQ ${userId}`)
export const cleanId = (value: unknown) => {
  const digits = String(value ?? '').trim()
  return /^\d{5,12}$/.test(digits) ? digits : ''
}
export const groupText = (request: GroupRequest) =>
  request.kind === 'add'
    ? `${request.userId ? `QQ ${request.userId}` : '未知用户'} 申请加入群 ${request.groupId || '未知'}`
    : `${request.userId ? `QQ ${request.userId}` : '有人'} 邀请我加入群 ${request.groupId || '未知'}`

export function pick<T extends { flag: string; userId: string }>(
  list: T[],
  query: { qq?: string; flag?: string; index?: number },
) {
  if (query.flag) return list.find((item) => item.flag === query.flag)
  if (query.index) return list[query.index - 1]
  if (query.qq) return list.find((item) => item.userId === query.qq)
  return list.length === 1 ? list[0] : undefined
}

function store<T>(file: () => string, valid: (item: T) => boolean) {
  return {
    load(): T[] {
      try {
        if (!existsSync(file())) return []
        const data = JSON.parse(readFileSync(file(), 'utf8'))
        return Array.isArray(data) ? data.filter(valid) : []
      } catch {
        return []
      }
    },
    save(list: T[]) {
      const path = file()
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, JSON.stringify(list.slice(-KEEP)))
    },
  }
}

const friendActions = ['add_friend', 'send_friend_add_request']
const groupActions = ['add_group', 'send_group_add_request', 'join_group']
const linkActions = ['join_group_by_url', 'add_group_by_url']

function invitation(value: string) {
  try {
    const url = new URL(value)
    if (
      url.protocol !== 'https:' ||
      !['qm.qq.com', 'qun.qq.com', 'jq.qq.com'].includes(url.hostname) ||
      url.username ||
      url.password ||
      url.port
    )
      return
    for (const field of ['group_code', 'group_id', 'groupcode', 'gc']) {
      const id = cleanId(url.searchParams.get(field))
      if (id) return { id }
    }
    return { url: url.href }
  } catch {
    return
  }
}

function outgoing(ctx: Ctx, where: Where): ToolSpec[] {
  const { bot } = where
  const tools: ToolSpec[] = []
  const text = { type: 'string', description: '验证消息，可选' }
  const send = async (actions: string[], params: Record<string, unknown>, comment: unknown) => {
    const denied = permits(ctx, where, 'requests')
    if (denied) return fail(denied)
    const method = actions.find((a) => supportsAction(bot, a))
    if (!method) return fail('当前网关未提供主动申请接口')
    if (comment != null) {
      const message = ctx.text.clean(String(comment), 'qq_request').trim().slice(0, 120)
      if (!message) return fail('验证消息不可用')
      params.comment = message
    }
    try {
      const options = { timeoutMs: 15000, retries: 0 }
      const result = await bot.internal(method, params, options)
      if (result === false || result?.success === false || result?.ok === false)
        return fail('网关拒绝了申请')
      return done('申请已提交，等待对方处理。')
    } catch {
      return fail('当前网关不支持或尚未确认此次申请，请勿反复提交')
    }
  }
  if (supportsAction(bot, ...friendActions))
    tools.push({
      name: 'qq_request_friend',
      description: '对方明确要求你主动添加好友时，按指定 QQ 号发送申请。此操作需要网关支持。',
      properties: { userId: { type: 'string', description: '对方 QQ 号' }, comment: text },
      required: ['userId'],
      execute: ({ userId, comment }) => {
        const uid = cleanId(userId)
        if (!uid || uid === bot.selfId) return fail('需要有效的目标 QQ 号')
        return send(friendActions, { user_id: Number(uid) }, comment)
      },
    })
  if (supportsAction(bot, ...groupActions, ...linkActions))
    tools.push({
      name: 'qq_request_group',
      description:
        '对方要求你申请加入一个群时，传入群号或完整 QQ 加群链接。没有群号且不支持短链接时，请索取群号。',
      properties: {
        group: { type: 'string', description: '群号或 HTTPS 加群链接' },
        comment: text,
      },
      required: ['group'],
      execute: ({ group, comment }) => {
        const id = cleanId(group)
        if (id) return send(groupActions, { group_id: Number(id) }, comment)
        const info = invitation(String(group))
        if (!info) return fail('请提供正确的群号或 QQ 加群链接')
        if (info.id && supportsAction(bot, ...groupActions))
          return send(groupActions, { group_id: Number(info.id) }, comment)
        if (!supportsAction(bot, ...linkActions)) return fail('网关无法解析该链接，请提供群号')
        return send(linkActions, { url: info.url ?? String(group) }, comment)
      },
    })
  return tools
}

export function useRequests(ctx: Ctx) {
  const settings = () => ctx.config as Config
  const scoped = (bot: Bot, name: string) => {
    const id =
      bot.platform === 'qq'
        ? bot.id
        : createHash('sha256')
            .update(JSON.stringify([bot.platform, bot.id, bot.selfId]))
            .digest('hex')
    return () => ctx.dataDir(`${id}-${name}.json`)
  }
  const friends = (bot: Bot) =>
    store<FriendRequest>(scoped(bot, 'friend-requests'), (item) => Boolean(item?.flag))
  const groups = (bot: Bot) =>
    store<GroupRequest>(scoped(bot, 'group-requests'), (item) => Boolean(item?.flag))
  const busy = new Set<string>()

  function notify(bot: Bot, text: string) {
    if (!settings().notifyRequests || settings().requests === 'off') return
    const owners = (ctx.root.config.owners || []) as Array<{
      platform?: string
      userId?: string
      botId?: string
    }>
    const owner = owners.find(
      (item) => item.platform === bot.platform && (!item.botId || item.botId === bot.id),
    )
    if (owner?.userId)
      bot
        .sendPrivateMessage(String(owner.userId), text)
        .catch((error) => ctx.logger.warn('发送申请通知失败', error.message))
  }

  const comment = (notice: PlatformNotice) =>
    String((notice.data.message as { content?: string })?.content ?? '').slice(0, 80)
  const flag = (notice: PlatformNotice) => String(notice.messageId ?? '')

  ctx.on('friend-request', (notice: PlatformNotice) => {
    const bot = liveBot(ctx, notice.bot, notice.platform)
    if (!bot || !flag(notice)) return
    const box = friends(bot)
    const list = box.load()
    if (list.some((item) => item.flag === flag(notice))) return
    const request = {
      flag: flag(notice),
      userId: String(notice.userId || '0'),
      comment: comment(notice),
      at: Date.now(),
    }
    box.save([...list, request])
    const note = request.comment ? `，验证消息：「${request.comment}」` : ''
    const how = isUnknown(request.userId)
      ? `它是第 ${list.length + 1} 个待处理申请，跟我说「通过第 ${list.length + 1} 个」或「拒绝」就行。`
      : `要通过就跟我说「通过 ${request.userId}」。`
    notify(bot, `有人想加我好友：${label(request.userId)}${note}。${how}`)
  })

  const onGroup = (kind: GroupRequest['kind']) => (notice: PlatformNotice) => {
    const bot = liveBot(ctx, notice.bot, notice.platform)
    if (!bot || !flag(notice)) return
    const box = groups(bot)
    const list = box.load()
    if (list.some((item) => item.flag === flag(notice))) return
    const request = {
      flag: flag(notice),
      kind,
      userId: String(notice.userId || ''),
      groupId: String(notice.guildId || ''),
      comment: comment(notice),
      at: Date.now(),
    }
    box.save([...list, request])
    notify(
      bot,
      `${groupText(request)}${request.comment ? `，验证消息：「${request.comment}」` : ''}。可以让我列出待处理的加群申请再处理。`,
    )
  }
  ctx.on('guild-member-request', onGroup('add'))
  ctx.on('guild-request', onGroup('invite'))

  async function doubtful(bot: Bot, known: FriendRequest[]) {
    if (!supportsAction(bot, 'get_doubt_friends_add_request')) return []
    let rows: unknown
    try {
      rows = await bot.internal(
        'get_doubt_friends_add_request',
        { count: 50 },
        { timeoutMs: 15000 },
      )
    } catch {
      return []
    }
    const seen = new Set(known.map((item) => item.flag))
    const out: FriendRequest[] = []
    for (const row of Array.isArray(rows) ? rows : []) {
      const uid = row?.uid == null ? '' : String(row.uid)
      if (!uid || seen.has(uid)) continue
      seen.add(uid)
      out.push({
        via: 'doubt',
        flag: uid,
        userId: isUnknown(row.user_id) ? '0' : String(row.user_id),
        comment: String(row.msg || row.message || '').slice(0, 80),
        at: 0,
      })
    }
    return out
  }

  async function allFriends(bot: Bot) {
    const events = friends(bot)
      .load()
      .map((item) => ({ ...item, via: 'event' as const }))
    return [...events, ...(await doubtful(bot, events))]
  }

  async function handleFriend(where: Where, request: FriendRequest, approve: boolean) {
    const { bot } = where
    const denied = permits(ctx, where, 'requests')
    if (denied) return fail(denied)
    const action =
      request.via === 'doubt' ? 'set_doubt_friends_add_request' : 'set_friend_add_request'
    if (!supportsAction(bot, action)) return fail('当前网关不支持处理此类好友申请')
    const key = JSON.stringify([bot.platform, bot.id, bot.selfId, 'friend', request.flag])
    if (busy.has(key)) return fail('这条申请正在处理')
    const box = friends(bot)
    if (request.via !== 'doubt' && !box.load().some((item) => item.flag === request.flag))
      return fail('申请已处理')
    busy.add(key)
    const verb = approve ? '通过' : '拒绝'
    try {
      const options = { timeoutMs: 15000, retries: 0 }
      await bot.internal(action, { flag: request.flag, approve }, options)
      box.save(box.load().filter((item) => item.flag !== request.flag))
      return done('已' + verb + ' ' + label(request.userId) + ' 的好友申请')
    } catch {
      return fail(verb + ' ' + label(request.userId) + ' 的好友申请未获确认')
    } finally {
      busy.delete(key)
    }
  }

  const guard =
    <A>(where: Where, run: (args: A) => Promise<unknown>) =>
    (args: A) => {
      const denied = permits(ctx, where, 'requests')
      return denied ? fail(denied) : run(args)
    }

  ctx.tool((context) => {
    const where = resolve(ctx, context)
    if (!where || !visible(ctx, where, 'requests')) return []
    const { bot, target } = where
    const tools: ToolSpec[] = [
      {
        name: 'qq_approve_all_friends',
        description: '仅在对方明确要求通过所有待处理好友申请时调用，包含过滤区，逐条返回处理统计。',
        properties: { confirm: { type: 'boolean', description: '明确要求全部通过时填 true' } },
        required: ['confirm'],
        execute: guard(where, async ({ confirm }: { confirm: boolean }) => {
          if (confirm !== true) return fail('需要明确确认全部通过')
          const requests = await allFriends(bot)
          let accepted = 0
          for (const request of requests) {
            if (permits(ctx, where, 'requests')) break
            const result = await handleFriend(where, request, true)
            if (result.ok) accepted++
          }
          const message =
            '待处理 ' +
            requests.length +
            ' 条，已通过 ' +
            accepted +
            ' 条，未确认 ' +
            (requests.length - accepted) +
            ' 条'
          return requests.length === accepted ? done(message) : fail(message)
        }),
      },
      ...outgoing(ctx, where),
      {
        name: 'qq_list_friend_requests',
        description:
          '列出收到过、尚未处理的好友申请（包括 QQ 号未知、被 QQ 过滤的申请），处理时使用列表里的序号或 flag。',
        execute: guard(where, async () => {
          const list = await allFriends(bot)
          return done(
            list.length
              ? list
                  .map(
                    (item, index) =>
                      `${index + 1}. ${label(item.userId)}${item.comment ? `，验证消息：「${item.comment}」` : ''}（flag: ${item.flag}）`,
                  )
                  .join('\n')
              : '现在没有待处理的好友申请',
          )
        }),
      },
      {
        name: 'qq_handle_friend_request',
        description:
          '通过或拒绝别人加你为好友的申请。用 qq、flag 或 index（从 1 开始）指定其一；只有一个待处理申请时可不填。批量通过请使用专门的全部通过工具。',
        properties: {
          qq: { type: 'string', description: '申请人的 QQ 号，可不填' },
          flag: { type: 'string', description: '待处理列表里的原样 flag，可不填' },
          index: { type: 'integer', description: '待处理列表里的序号，可不填' },
          approve: { type: 'boolean', description: 'true 通过，false 拒绝' },
        },
        required: ['approve'],
        execute: guard(
          where,
          async ({
            qq,
            flag,
            index,
            approve,
          }: {
            qq?: string
            flag?: string
            index?: number
            approve?: boolean
          }) => {
            if (typeof approve !== 'boolean')
              return fail('approve 要写 true（通过）或 false（拒绝）')
            const wantQq = qq ? cleanId(qq) : ''
            if (qq && !wantQq) return fail('QQ 号不对：要 5~12 位数字')
            const wantIndex = index == null ? 0 : Number(index)
            if (!Number.isInteger(wantIndex) || wantIndex < 0)
              return fail('序号要写从 1 开始的整数')
            const query = { qq: wantQq, flag: String(flag ?? '').trim(), index: wantIndex }
            if ([query.qq, query.flag, query.index].filter(Boolean).length > 1)
              return fail('qq、flag、序号只填一个就行')
            const list = await allFriends(bot)
            const request = pick(list, query)
            if (!request)
              return fail(
                list.length > 1 && !query.qq && !query.flag && !query.index
                  ? `有 ${list.length} 个待处理的申请：${list.map((item) => label(item.userId)).join('、')}。说清楚是哪个`
                  : '没找到这条好友申请',
              )
            return handleFriend(where, request, approve)
          },
        ),
      },
    ]
    if (target.type === 'private' && (where.session?.authority ?? 0) >= 4)
      tools.push(
        {
          name: 'qq_list_group_requests',
          description: '列出收到过、尚未处理的加群申请和邀请，处理时使用列表中的 flag。',
          execute: guard(where, async () => {
            const list = groups(bot).load()
            return done(
              list.length
                ? list
                    .map(
                      (item) =>
                        `${groupText(item)}${item.comment ? `，验证消息：「${item.comment}」` : ''}（flag: ${item.flag}）`,
                    )
                    .join('\n')
                : '现在没有待处理的加群申请或邀请',
            )
          }),
        },
        {
          name: 'qq_handle_group_request',
          description:
            '通过或拒绝收到过的加群申请或邀请。flag 从待处理列表原样取得，只有一条时可不填；拒绝时可填 reason。',
          properties: {
            flag: { type: 'string', description: '待处理列表里的 flag，可不填' },
            approve: { type: 'boolean', description: 'true 通过，false 拒绝' },
            reason: { type: 'string', description: '拒绝原因，可不填' },
          },
          required: ['approve'],
          execute: guard(
            where,
            async ({
              flag,
              approve,
              reason,
            }: {
              flag?: string
              approve?: boolean
              reason?: string
            }) => {
              if (typeof approve !== 'boolean')
                return fail('approve 要写 true（通过）或 false（拒绝）')
              const box = groups(bot)
              const list = box.load()
              if (!flag && list.length > 1)
                return fail('有多条待处理的加群申请，请先列出并指定 flag')
              const request = flag ? list.find((item) => item.flag === String(flag)) : list[0]
              if (!request) return fail('没找到这条待处理的加群申请或邀请')
              const key = JSON.stringify([bot.platform, bot.id, bot.selfId, request.flag])
              if (busy.has(key)) return fail('这条申请正在处理')
              busy.add(key)
              const verb = approve ? '通过' : '拒绝'
              try {
                await bot.internal(
                  'set_group_add_request',
                  {
                    flag: request.flag,
                    sub_type: request.kind,
                    approve,
                    ...(reason && !approve ? { reason: String(reason) } : {}),
                  },
                  { timeoutMs: 15000 },
                )
                box.save(box.load().filter((item) => item.flag !== request.flag))
                return done(`已${verb}「${groupText(request)}」`)
              } catch (error) {
                return fail(`${verb}「${groupText(request)}」没成功：${(error as Error).message}`)
              } finally {
                busy.delete(key)
              }
            },
          ),
        },
      )
    return tools.filter((tool) => {
      if (tool.name === 'qq_handle_friend_request' || tool.name === 'qq_approve_all_friends')
        return supportsAction(bot, 'set_friend_add_request', 'set_doubt_friends_add_request')
      if (tool.name === 'qq_handle_group_request')
        return supportsAction(bot, 'set_group_add_request')
      return true
    })
  })
}
