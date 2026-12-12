// 署名：shangxueink
// 源文件：https://github.com/shangxueink/dsh-aurabot-qq-market-dev-plugins/blob/main/data/scripts/ping.js
import { Schema } from '@aurabot/plugin-api'

export const name = 'Ping 检测'
export const description = '发送 ping 指令快速检测机器人是否在线并能正常回复当前会话。'
export const version = '1.0.1'
export const toolNames = []
export const author = 'shangxueink'
export const tags = ['检测', '基础工具']
export const usage =
  '在聊天中发送 `ping` 指令。收到 `pong` 表示机器人已能接收并回复当前会话的消息。指令前缀沿用宿主设置。'
export const config = Schema.object({})

export function apply(ctx) {
  ctx
    .command('ping')
    .description('检查机器人是否在线')
    .action(({ session }) => session.send('pong'))
}
