import { readFileSync } from 'node:fs'
import type { Ctx } from 'aurabot'

export const name = '说人话'
export const toolNames: string[] = []
export const botScoped = false
export const usage =
  '为私聊和群聊补充中文表达规则和对话示例。保留当前人格，所有机器人共用。启用后会增加系统提示词长度。'

export function apply(ctx: Ctx) {
  const body = readFileSync(new URL('../assets/human.md', import.meta.url), 'utf8').trim()
  if (!body) throw new Error('说人话的提示词文件为空')
  ctx.rule(
    body +
      '\n\n以上规则和示例只指导中文表达。保留当前人格、发言时机、消息格式和工具权限。' +
      '遇到不确定的事，优先遵循“知道什么、做过什么，就说什么”，先说已知情况，不猜结论。',
  )
}
