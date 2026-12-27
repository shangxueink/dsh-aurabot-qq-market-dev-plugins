import {
  resolveSubscriptionTarget,
  subscriptionTargetFields,
  subscriptionChange,
  subscriptionReply,
  subscriptionStrategyFields,
  Schema,
  type SubscriptionDecision,
  type Ctx,
  type ToolContext,
  type ToolSourceMessage,
  type ToolSpec,
  type Session,
} from 'aurabot'
import { randomUUID } from 'node:crypto'
import { steam, Problem, identity, mentionsGroup, verifyInput, type Player } from './steam.js'
import { followups, friendCode, mine } from './followup.js'
import { table, distinct, createSubscriptionStore, type Subscription } from './subscriptions.js'
import { startPolling } from './polling.js'

export const toolGroups = {
  steam_friends: {
    summary: 'Steam 好友状态和播报',
    actions: {
      subscription: 'steam_subscription',
      player_status: 'steam_player_status',
      group_friends: 'steam_group_friends',
    },
  },
}
export const toolNames = Object.values(toolGroups.steam_friends.actions)
export const toolSummary =
  '查看本群 Steam 好友列表图片，凭主页或好友码批量查询 Steam 玩家当前游戏状态，添加、查看或取消本机器人群聊和本人私聊的播报。'

export const name = 'Steam 好友状态订阅'
export const inject = ['database', 'http', 'subscriptions']
export const usage = `**准备工作**　先填写 [Steam Web API Key](https://steamcommunity.com/dev/apikey)，不要在群里发送密钥。只播报公开的游戏变化。

**订阅**　权限 4 及以上可 @机器人 说「把这两位 Steam 好友的游戏状态订阅到本群」，并附上个人主页或好友码。也可以说「推送到群 123456」或「发到我的私聊」。

**查看与查询**　说「查看本群订阅」查看订阅，或说「看看本群 Steam 好友列表」按游戏和在线状态分组查看。只想查询时，附上主页并问「这两个人现在在玩什么？」，不会创建订阅。

**绑定群名片**　说「订阅我的 Steam 好友码 123456」或「绑定 @群友 的 Steam 账号 123456」，可按接收群的群名片播报。已有订阅也能补绑。

**多群推送**　同一来源订阅到多个群时，请明确选择全部推送、每次随机一群或只改到指定群。

**取消订阅**　可以说「取消订阅」。群主或权限 4 及以上的用户可引用一条播报说「以后别播这个了」，只取消当前群的这个来源。找不到原消息时，可以先问「本群有哪些订阅？最近播报了什么？」`
export const config = Schema.object({
  SteamApiKey: Schema.string()
    .role('secret')
    .required()
    .title('Steam Web API Key')
    .description('Steam Web API Key，仅供后台查询公开玩家信息。'),
  interval: Schema.number()
    .min(10)
    .step(1)
    .default(60)
    .description('状态检查间隔（秒），没有可投递的订阅时不请求 Steam。'),
  broadcastWithImage: Schema.boolean()
    .default(true)
    .description('播报附带游戏状态卡片。未启用浏览器服务或渲染失败时只发文字。'),
})
type Turn = ToolContext

function summary(player: Player) {
  if (!player.visible) return '资料未公开'
  return player.game ? '正在玩 ' + player.game : player.online ? '在线，未显示游戏' : '离线或隐身'
}

function binding(request: ToolSourceMessage, value: unknown, count: number, selfId: string, own: boolean) {
  if (value == null && (!own || count !== 1 || request.mentionIds?.length)) return
  if (count !== 1) throw new Problem('绑定群名片时，请一次只提供一个 Steam 玩家。')
  if (value == null || value === 'self') {
    if (!own) throw new Problem('群名片归属还不明确。若只是订阅可省略 memberId；需要绑定时简短问「这个是你的吗？」即可，不要求重复号码或固定句式。')
    return request.userId
  }
  if (value === 'none' && /解除绑定|解绑|取消绑定|使用\s*Steam\s*(?:昵称|名)/i.test(request.text))
    return ''
  if (typeof value === 'string' && value && value !== selfId && request.mentionIds?.includes(value))
    return value
  throw new Problem('绑定其他玩家时，请在原消息中直接 @ 对应的群友。')
}

export function apply(ctx: Ctx) {
  const db = ctx.database!
  const api = steam(ctx)
  const replies = followups()
  ctx.on('message-deleted', notice => replies.revoke(notice))
  ctx.on('message-updated', notice => replies.revoke(notice))

  const store = createSubscriptionStore(ctx, db)
  const { active, instance, serial } = store
  const showFriends = startPolling(ctx, store, api)

  async function manage(turn: Turn, args: Record<string, unknown>, decide?: SubscriptionDecision) {
    const selection = await resolveSubscriptionTarget(ctx, turn, args)
    if (!selection.ok) throw new Problem(selection.message)
    const { request, target, selfId, label, valid } = selection
    const action = String(args.action)
    if (action === 'unsubscribe' && request.replyId)
      throw new Problem('引用播报请使用 subscriptions(actions=cancel)，只传当前请求的 messageId。')
    const scope = instance
    const room = {
      scope,
      platform: target.platform,
      botId: target.botId,
      selfId,
      groupId: target.type === 'group' ? target.id : target.type + ':' + target.id,
      kind: target.type,
    }
    const personal = action === 'subscribe' && target.type === 'group' &&
      turn.target?.type === 'group' && turn.target.id === target.id &&
      !request.mentionIds?.length && (args.memberId == null || args.memberId === 'self')
    const reply = personal ? replies.find(target, selfId, request, String(args.steamRequestId)) : undefined
    function check() {
      if (!active() || !valid() || (reply && !reply.valid())) throw new Problem('当前请求已失效。')
    }
    check()
    if (!['list', 'subscribe', 'unsubscribe', 'status'].includes(action))
      throw new Problem('请选择有效操作。')
    const provided = args.players ?? (args.player ? [args.player] : [])
    if (!Array.isArray(provided) || provided.length > 20 || (args.players && args.player))
      throw new Problem('一次最多提供 20 位玩家，请勿混用 player 和 players。')
    if (action === 'list' || (action === 'status' && !provided.length)) {
      const rows = distinct(await db.get(table, room))
      check()
      if (!rows.length) return label + ' 尚未订阅 Steam 玩家。'
      if (action === 'list')
        return (
          label + ' 的 Steam 订阅：\n' + rows.map((r) => r.steamName + ' · ' + r.steamId).join('\n')
        )
      const lines: string[] = []
      for (let i = 0; i < rows.length; i += 100) {
        const batch = rows.slice(i, i + 100)
        const players = await api.players(batch.map((r) => r.steamId))
        check()
        for (const r of batch) {
          const p = players.get(r.steamId)
          lines.push((p?.name || r.steamName) + ' · ' + (p ? summary(p) : '暂时无法查询'))
        }
      }
      return label + ' 的 Steam 状态：\n' + lines.join('\n')
    }
    const own = !!reply || (!request.mentionIds?.length && mine(request.text))
    const code = reply?.code || (personal && own ? friendCode(request.text) : undefined)
    const inputs = code && provided.length <= 2 && provided.every(value => {
      const input = String(value).trim()
      return input === code || verifyInput(input, request.text).vanity
    }) ? [code] : provided
    if (!inputs.length) throw new Problem('请提供 Steam 玩家主页或好友码。')
    const identities = inputs.map((value) => {
      const input = String(value).trim()
      if (
        args.groupId &&
        target.id !== turn.target?.id &&
        !mentionsGroup(request.text, target.id, input)
      )
        throw new Problem('请将好友码与目标群号分开写明。')
      if (reply && inputs.length === 1 && input === reply.code) return identity(reply.code)
      return verifyInput(input, request.text)
    })
    const ids = new Set<string>()
    for (const identity of identities) {
      ids.add(identity.steamId ?? (await api.resolve(identity.vanity!)))
      check()
    }
    const query = { ...room, steamId: [...ids] }
    if (action === 'unsubscribe')
      return serial(async () => {
        const rows = await db.get(table, query)
        check()
        if (!rows.length) return label + ' 未订阅这些玩家。'
        await db.remove(table, { id: rows.map((r) => r.id) })
        return (
          '已取消' + label + ' 对 ' + rows.map((r) => r.steamName).join('、') + ' 的游戏状态订阅。'
        )
      })
    const memberId =
      action === 'subscribe' && target.type !== 'private'
        ? binding(request, args.memberId, inputs.length, selfId, own)
        : undefined
    const players = await api.players([...ids])
    check()
    const lines = [...ids].map((id) => {
      const player = players.get(id)
      return player ? player.name + '（' + id + '）· ' + summary(player) : id + ' · 未找到'
    })
    if (action === 'status') return lines.join('\n')
    if ([...ids].some((id) => !players.get(id)?.visible))
      throw new Problem('有玩家未找到或资料未公开，本次均未添加。\n' + lines.join('\n'))
    return serial(async () => {
      const bound = await db.get(table, {
        scope,
        platform: target.platform,
        botId: target.botId,
        selfId,
        steamId: [...ids],
      })
      const here = (r: Subscription) =>
        (r.kind || 'group') === room.kind && r.groupId === room.groupId
      const existing = new Set(bound.filter(here).map((r) => r.steamId))
      if (memberId === '' && !existing.size) throw new Problem('当前会话尚未订阅这位玩家。')
      const pool = bound.filter((r) => target.type !== 'private' && r.kind !== 'private' && r.scope === instance)
      const others = pool.filter((r) => !here(r))
      const strategy =
        target.type === 'private'
          ? undefined
          : decide!(
              '该 Steam 玩家',
              JSON.stringify([[...ids].sort(), pool.map((r) => [r.id, r.mode, r.memberId]).sort()]),
              others.some((r) => !existing.has(r.steamId)),
            )
      check()
      function existingMember(steamId: string) {
        const members = new Set(
          pool.filter((r) => r.steamId === steamId && r.memberId).map((r) => r.memberId),
        )
        return members.size === 1 ? [...members][0] : ''
      }
      const added = [...ids]
        .filter((id) => !existing.has(id))
        .map((steamId) => {
          const player = players.get(steamId)!
          return {
            ...room,
            steamId,
            id: randomUUID(),
            mode: strategy === 'one' ? ('one' as const) : ('all' as const),
            requestedBy: request.userId,
            memberId: memberId ?? existingMember(steamId) ?? '',
            steamName: player.name,
            game: player.game,
            gameId: player.gameId,
            started: 0,
            revision: Date.now(),
          }
        })
      check()
      await db.withTransaction(async (tx) => {
        if (added.length) await tx.upsert(table, added)
        if (memberId !== undefined && existing.size)
          await tx.set(table, query, { memberId, revision: Date.now() })
        if (strategy === 'replace' && others.length)
          await tx.remove(table, { id: others.map((r) => r.id) })
        if (strategy && pool.length) {
          const retained = strategy === 'replace' ? pool.filter(here) : pool
          if (retained.length)
            await tx.set(
              table,
              { id: retained.map((r) => r.id) },
              { mode: strategy === 'one' ? 'one' : 'all' },
            )
        }
        check()
      })
      reply?.done()
      return (
        label +
        (memberId === undefined
          ? ''
          : memberId
            ? ' 已绑定该玩家的群名片。'
            : ' 已改用 Steam 昵称。') +
        (strategy === 'one'
          ? ' 已设为随机选一。'
          : strategy === 'replace'
            ? ' 已更换推送群。'
            : strategy
              ? ' 已设为全部推送。'
              : '') +
        ' 已订阅，新增 ' +
        added.length +
        ' 位，已有 ' +
        existing.size +
        ' 位。\n' +
        lines.join('\n')
      )
    })
  }
  ctx.on('message', (s: Session) => {
    if (!active() || s.userId === s.bot.selfId) return
    const followup = replies.observe(s)
    if (
      subscriptionReply(ctx, s) || followup ||
      (/steam|好友码/i.test(s.content) &&
        /订阅|取消|退订|推送|播报|提醒|关注|状态|在玩|绑定|好友列表|好友名单|在线/.test(s.content))
    )
      ctx.requestTurn?.(s)
  })
  ctx.tool((turn: Turn): ToolSpec[] | null => {
    if (
      !turn.target ||
      !turn.session?.platformTurn ||
      !(turn.session.authority >= 4) ||
      !turn.selfId ||
      !active()
    )
      return null
    const playerFields = {
      player: {
        type: 'string',
        description: '单人可用，原样传 Steam 主页链接、好友码或 SteamID64。',
      },
      players: {
        type: 'array',
        items: { type: 'string' },
        minItems: 1,
        maxItems: 20,
        description:
          '同一条消息中的一个或多个 Steam 主页链接、好友码或 SteamID64，原样传入。与 player 二选一。',
      },
    }
    const respond = (task: ReturnType<typeof subscriptionChange>) =>
      task.then(
        (message) => (typeof message === 'string' ? { ok: true, message } : message),
        (e) => ({
          ok: false,
          message:
            e instanceof Problem
              ? e.message
              : 'Steam 操作未确认，请检查网络与数据库，或查询订阅名单。',
        }),
      )
    const execute = (args: Record<string, unknown>) =>
      respond(
        args.action === 'subscribe'
          ? subscriptionChange(ctx, turn, { ...args, steamRequestId: args.messageId }, manage)
          : manage(turn, args),
      )
    const groupTools: ToolSpec[] =
      turn.target.type === 'group'
        ? [
            {
              name: 'steam_group_friends',
              description:
                '用户要看本群 Steam 好友列表或谁在线、谁在玩时调用。直接向本群发送所有订阅玩家分组状态图，无法渲染时发文字。无需重复发送。',
              properties: { messageId: subscriptionTargetFields.messageId },
              required: ['messageId'],
              execute: (args) => respond(showFriends(turn, args)),
            },
          ]
        : []
    return [
      ...groupTools,
      {
        name: 'steam_subscription',
        description:
          '仅按用户明确要求添加、取消、列出 Steam 游戏播报订阅。权限 4 起，仅当前机器人。仅分享链接不订阅。不要索要 API 密钥。本人同时提供自定义主页和好友码时优先传好友码。同一人分条补充或引用确认时，用最新回复的 messageId，可省略 player 让插件核对最近的好友码，不要求照念或重发。',
        properties: {
          action: {
            type: 'string',
            enum: ['subscribe', 'unsubscribe', 'list'],
            description:
              '订阅、退订或列出订阅。首次请求和退订须提供玩家。分条确认本人好友码或多群策略时仍用 subscribe，可省略玩家。',
          },
          ...subscriptionTargetFields,
          ...subscriptionStrategyFields(ctx, turn),
          memberId: {
            type: 'string',
            description:
              '仅单人群订阅时可用。「那我呢，我也要订阅」「是我的好友码」等本人表达填 self。绑定原消息中 @ 的群友时填该群友的平台 ID；解绑改用 Steam 昵称填 none。其余省略，代订不绑定发起人。已有订阅也用 subscribe 补绑或解绑，解绑保留订阅。',
          },
          ...playerFields,
        },
        required: ['action', 'messageId'],
        execute,
      },
      {
        name: 'steam_player_status',
        description:
          '只查当前正在玩的游戏，不写入订阅。可查本条消息提供的玩家，未指定玩家时查目标会话已订阅的所有玩家。',
        properties: { ...subscriptionTargetFields, ...playerFields },
        required: ['messageId'],
        execute: (args) => execute({ ...args, action: 'status' }),
      },
    ]
  })
}
