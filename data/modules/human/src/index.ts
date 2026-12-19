import { readFileSync } from 'node:fs'
import { Schema, type Ctx } from 'aurabot'

export const name = '说人话 · 系统提示词'
export const toolNames: string[] = []
export const botScoped = false
export const usage = '每行选择一台在线机器人和一组 Markdown。可同时选两份，留空或移除该行则不注入。仅作用于该实例的私聊和群聊。'

const files = ['human.md', 'nsfw-agents.md'] as const
type FileName = typeof files[number]
type Binding = { bot: string; files: FileName[] }
const source = 'human.onlineBots'
const botKey = (platform: string, id: string) => JSON.stringify([platform, id])

export const config = Schema.object({
  bindings: Schema.array(Schema.object({
    bot: Schema.dynamic(source).title('在线机器人').default(''),
    files: Schema.array(Schema.union(files.map(file => Schema.const(file))))
      .role('select').title('Markdown 文件').default([]),
  })).role('table').title('固定系统提示词').default([])
    .description('按平台和适配器实例绑定。重复行合并去重。选中的文件内容会发给模型提供商。'),
})

export function registerPrompts(ctx: Ctx, load: (file: FileName) => string) {
  ctx.schema.set(source, () => Schema.union([
    Schema.const('').title('请选择机器人'),
    ...ctx.bots.list().filter(bot => bot.status === 'online' && bot.platform && bot.id)
      .map(bot => Schema.const(botKey(bot.platform, bot.id))
        .title([bot.nick || bot.name, bot.selfId, bot.platform + '/' + bot.id].filter(Boolean).join(' · '))),
  ]))
  for (const file of files) {
    let cached: string | undefined
    ctx.prompt.section(file, ({ target }) => {
      if (!target || (target.type !== 'private' && target.type !== 'group')) return ''
      const key = botKey(target.platform, target.botId)
      const rows: Binding[] = ctx.config.bindings ?? []
      if (!rows.some(row => row?.bot === key && Array.isArray(row.files) && row.files.includes(file))) return ''
      if (cached === undefined) {
        const text = load(file).trim()
        if (!text) throw Error('提示词文件为空：' + file)
        cached = file === 'human.md'
          ? text + '\n\n以上规则和示例只指导中文表达。保留当前人格、发言时机、消息格式和工具权限。' +
            '遇到不确定的事，优先遵循“知道什么、做过什么，就说什么”，先说已知情况，不猜结论。'
          : text
      }
      return cached
    })
  }
}

export function apply(ctx: Ctx) {
  registerPrompts(ctx, file => readFileSync(new URL('../data/' + file, import.meta.url), 'utf8'))
}
