import { roomKey, Schema, type Session as SessionLike, type Ctx as PluginContext, ownerPolicy } from '@aurabot/plugin-api'
import { BUILTIN, runBuiltin, SENSITIVE, type ChatRef } from './table.js'

const { ownerAuthorizationRevision, createMutes } = ownerPolicy

export const configSections = [
  { title: '查询', fields: ['help', 'inspect', 'status', 'mood'] },
  { title: '群聊与权限', fields: ['permissions', 'groupsettings', 'silent', 'active', 'quiet', 'chatty', 'normal'] },
  { title: '会话与记忆', fields: ['effort', 'remember', 'speak', 'reset'] },
]

export const name = '主人命令'

export const reloadOnConfig = true

export const version = '2.0.0-beta.3'

export const description = '主人可以在聊天中查看运行状态、调整回复方式和保存记忆。'

export const usage = BUILTIN.map(item => '- `/' + item.name + '` · ' + item.description).join('\n')

export const Config = Schema.object(Object.fromEntries(BUILTIN.map(item =>
  [item.name, Schema.boolean().default(true).description('/' + item.name + ' · ' + item.description)])))

function chatOf(session: SessionLike): ChatRef {
  const kind = session.isPrivate ? 'private' : 'group'
  return {
    kind,
    chatId: roomKey(session.target),
    groupId: session.isPrivate ? '' : session.channelId,
    userId: session.userId,
    platform: session.platform,
    botId: session.bot.id,
    nickname: session.userName,
    messageId: session.messageId, channelId: session.channelId, guildId: session.guildId, selfId: session.bot.selfId,
  }
}

export function apply(ctx: PluginContext) {
  const mutes = createMutes()
  ctx.provide('mutes', mutes)
  for (const item of BUILTIN) {
    if (ctx.config?.[item.name] === false) continue
    const command = SENSITIVE.has(item.name) ? ctx.private().command(item.name + ' [arg:text]') : ctx.command(item.name + ' [arg:text]')
    command.alias(...item.aliases).description(item.description).authority(4).action(async ({ session, args }) => {
      const chat = chatOf(session as SessionLike)
      const revision = ownerAuthorizationRevision(ctx.root.config)
      const owner = ctx.isOwner(session as SessionLike)
      if (item.name === 'permissions' && /^等级(?:\s|$)/u.test(args.trim())) {
        if (!session.isPrivate || !owner) return session.send('请在管理员私聊中设置成员等级。')
        const match = /^等级\s+(\S+)\s+([0-5])$/u.exec(args.trim())
        if (!match) return session.send('用法：/权限 等级 用户ID 0至3。管理员与拥有者需要验证码绑定。')
        try {
          await session.authorize(match[1], Number(match[2]))
          return session.send('已更新成员等级。')
        } catch(error) { return session.send(error instanceof Error ? error.message : '授权失败') }
      }
      let reply
      try { reply = await runBuiltin(item.name, args, chat, {
        getConfig: () => ctx.root.config,
        setConfig: (next) => ctx.root.update(next),
        mutes,
        chat: ctx.chat,
        mood: ctx.get('mood'),
        memory: ctx.get('memory'),
        bot: () => (session as SessionLike).bot,
        commands: () => ctx.commands(session as SessionLike),
        ownerStillCurrent: () => owner && ctx.isOwner(session as SessionLike) && ownerAuthorizationRevision(ctx.root.config) === revision,
        reasoningFor: async (provider, model) => (await ctx.llm.config.model.list()).find(row => row.provider === provider && row.model === model)?.reasoning,
        log: ctx.logger,
      }) } catch (error) {
        ctx.logger.warn(`执行命令 /${item.name} 出错：`, SENSITIVE.has(item.name) ? '（敏感命令，详情略）' : (error instanceof Error ? error.message : String(error)))
        reply = '命令没执行成功，请先查看当前状态再决定是否重试；详细原因请主人查看本机日志。'
      }
      if (reply) await session.send(reply)
    })
  }
}
