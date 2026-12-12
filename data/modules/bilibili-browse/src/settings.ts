import { Schema } from 'aurabot'
import { activeSubscriptions } from './platforms.js'
export const ranges = ['主人私聊', '其他白名单人的私聊', '白名单群'] as const
// 使用面板的动态账号选择器和标准草稿。避免宿主再为同一字段显示原始输入框。
const toggle = (label: string, value = false) =>
  Schema.boolean().default(value).description(label).hidden()
const limit = (label: string, value: number, max: number) =>
  Schema.natural().max(max).default(value).description(label).hidden()
export const config = Schema.object({
  robot: Schema.string().default('').description('冲浪机器人').hidden(),
  accountUid: Schema.string().default('').description('哔哩哔哩账号').hidden(),
  subscriptions: Schema.transform(Schema.array(Schema.string()), activeSubscriptions)
    .default(['B站'])
    .role('checkbox')
    .description('订阅平台')
    .hidden(),
  interests: Schema.array(Schema.string()).default([]).description('感兴趣的话题').hidden(),
  personaInterests: Schema.dict(Schema.array(Schema.string()))
    .default({})
    .description('按人格设置话题')
    .hidden(),
  autoBrowse: toggle('自动浏览', true),
  // 旧配置允许 0～10，加载时归一化，避免升级后无法启用。
  perRun: Schema.transform(Schema.natural().max(10), (n) => Math.min(3, Math.max(1, n)))
    .min(1)
    .max(3)
    .default(3)
    .description('每轮浏览上限')
    .hidden(),
  minViews: limit('B 站最低播放量', 5000, 1000000000),
  maxAgeDays: limit('B 站最大发布天数', 60, 3650),
  vision: toggle('浏览时提取视频画面'),
  shotLibrary: limit('保留的视频帧数量', 120, 1000),
  visionFrames: limit('每个视频截取的帧数', 2, 6),
  pushTo: Schema.array(Schema.union([...ranges]))
    .default(['主人私聊'])
    .role('checkbox')
    .description('推送范围')
    .hidden(),
  shareLimit: limit('每天最多分享几次', 3, 100),
  autoContext: toggle('将本会话最近的冲浪分享加入模型上下文', true),
  shareHistory: toggle('允许日记等插件读取本插件的自主浏览记录和视频帧'),
})
