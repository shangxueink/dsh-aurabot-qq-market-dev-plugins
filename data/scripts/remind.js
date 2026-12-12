// 署名：shangxueink
// 源文件：https://github.com/shangxueink/dsh-aurabot-qq-market-dev-plugins/blob/main/data/scripts/remind.js
import { Schema } from '@aurabot/plugin-api'

export const name = '定时提醒'
export const description =
  '在当前私聊或群聊中用指令设置几分钟后的定时文字提醒，随插件卸载自动清理。'
export const version = '1.0.1'
export const toolNames = []
export const author = 'shangxueink'
export const tags = ['提醒', '效率工具']
export const usage =
  '在聊天中发送 `remind <分钟数> <提醒内容>`（例如 `remind 10 记得喝水`），支持 1～1440 分钟内的定时提醒。'
export const config = Schema.object({})

export function apply(ctx) {
  ctx
    .command('remind <minutes:number> <text:text>')
    .description('在当前会话设置提醒')
    .action(async ({ session }, minutes, text) => {
      const delay = Number(minutes)
      if (!Number.isFinite(delay) || delay <= 0 || delay > 1440 || !text?.trim()) {
        return session.send('请填写 0 到 1440 之间的正数分钟和提醒内容。')
      }
      const target = session.target
      ctx.setTimeout(async () => {
        const bot = ctx.bots.get(target.botId, target.platform)
        if (bot?.status !== 'online') return
        if (target.type === 'private') await bot.sendPrivateMessage(target.id, text)
        else await bot.sendMessage(target.id, text)
      }, delay * 60_000)
      return session.send('已设置提醒。')
    })
}
