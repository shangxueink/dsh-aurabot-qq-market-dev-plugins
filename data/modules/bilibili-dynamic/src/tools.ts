import {
  subscriptionTargetFields,
  subscriptionChange,
  subscriptionStrategyFields,
  type SubscriptionDecision,
  type Ctx,
  type ToolContext,
  type ToolSpec,
} from 'aurabot'

export class Refusal extends Error {}

export function registerDynamicTools(
  ctx: Ctx,
  active: () => boolean,
  serial: <T>(fn: () => Promise<T>) => Promise<T>,
  manage: (
    turn: ToolContext,
    op: string,
    args: Record<string, unknown>,
    decide?: SubscriptionDecision,
  ) => Promise<string>,
) {
  ctx.tool((where: ToolContext) => {
    if (
      !where.target ||
      !where.session?.platformTurn ||
      !(where.session.authority >= 4) ||
      !where.selfId ||
      !active()
    )
      return null
    const common = subscriptionTargetFields
    const uid = {
      type: 'string',
      description:
        '用户指定的哔哩哔哩博主 UID 或从 space.bilibili.com/数字 中提取的 UID，引用推送时省略',
    }
    const tool = (op: string, name: string, description: string): ToolSpec => ({
      name,
      description:
        description +
        '。仅按用户明确要求操作，权限 4 起可管理本会话、当前机器人的指定白名单群或请求者本人私聊。权限不足时如实说明。',
      properties:
        op === 'list'
          ? common
          : { ...common, uid, ...(op === 'add' ? subscriptionStrategyFields(ctx, where) : {}) },
      required: ['messageId'],
      execute: (args) =>
        serial(async () =>
          op === 'add'
            ? subscriptionChange(ctx, where, args, (turn, input, decide) =>
                manage(turn, op, input, decide),
              )
            : manage(where, op, args),
        ).then(
          (message) => (typeof message === 'string' ? { ok: true, message } : message),
          (e) => ({
            ok: false,
            message:
              e instanceof Refusal
                ? e.message
                : '操作未确认，请检查登录状态和插件日志，并查询当前订阅。',
          }),
        ),
    })
    return [
      tool('add', 'bili_dynamic_subscribe', '订阅博主的新图文动态，未关注时会用来源账号关注'),
      tool('list', 'bili_dynamic_list', '查看目标会话的哔哩哔哩动态订阅'),
      tool(
        'remove',
        'bili_dynamic_unsubscribe',
        '取消图文动态推送。用户引用动态说取关或别再推时直接用本工具，最后一处取消会撤销插件新增的关注',
      ),
    ]
  })
}
