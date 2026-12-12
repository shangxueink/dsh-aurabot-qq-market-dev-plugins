import { Schema, type Ctx } from '@aurabot/plugin-api'

export const toolNames = ['balance_now']
export const toolSummary = '查询账户当前余额或额度上限。'

export const name = '查余额'
export const usage =
  '在权限等级 4 以上（含 4）的私聊中查询余额。指令「余额」直接请求账户接口，工具由模型按需调用。中转站填写完整 HTTPS 查询地址与独立密钥。'
export const reloadOnConfig = true
export const config = Schema.object({
  registerCommand: Schema.boolean().default(false).description('是否注册指令'),
  provideTool: Schema.boolean().default(true).description('是否提供工具'),
  deepseekKey: Schema.string().role('secret').default('').description('DeepSeek 官方 API Key'),
  relayUrl: Schema.string()
    .default('')
    .description('中转站余额接口完整 URL，例如 https://example.org/api/user/self'),
  relayKey: Schema.string().role('secret').default('').description('中转站访问令牌'),
  relayUser: Schema.string().default('').description('中转站 New-Api-User 用户编号，可留空'),
  quotaPerDollar: Schema.number()
    .min(1)
    .default(500000)
    .description('每美元对应的 quota 单位数，按中转站配置填写'),
})

const number = (v: unknown) =>
  typeof v === 'number' || (typeof v === 'string' && v.trim()) ? Number(v) : NaN
function amount(value: unknown, currency: unknown) {
  const n = number(value)
  if (!Number.isFinite(n)) return ''
  const unit = String(currency || '').toUpperCase()
  return n.toFixed(2) + (/^[A-Z]{3}$/.test(unit) ? ' ' + unit : '')
}
function parse(body: any, scale: number) {
  if (!body || body.success === false) return ''
  if (Array.isArray(body.balance_infos))
    return body.balance_infos
      .map((b: any) => amount(b?.total_balance, b?.currency))
      .filter(Boolean)
      .join('，')
  const data = body.data ?? body
  if (Number.isFinite(number(data.quota))) return amount(number(data.quota) / scale, 'USD')
  for (const key of ['balance', 'total_balance', 'remain', 'remaining', 'total_available']) {
    const value = amount(data[key], data.currency)
    if (value) return value
  }
  for (const key of ['hard_limit_usd', 'system_hard_limit_usd']) {
    const value = amount(data[key], 'USD')
    if (value) return '额度上限 ' + value + '（非余额）'
  }
  return ''
}

export function apply(ctx: Ctx) {
  const cfg = ctx.config
  async function request(raw: string, key: string, user = '') {
    if (!ctx.http) return 'HTTP 服务未启用'
    try {
      const url = new URL(raw)
      if (url.protocol !== 'https:' || url.username || url.password || url.hash)
        return '请配置安全的 HTTPS 查询地址'
      const headers: Record<string, string> = { Authorization: 'Bearer ' + key }
      if (user) {
        if (!/^\d+$/.test(user)) return '用户编号格式不正确'
        headers['New-Api-User'] = user
      }
      const response = await ctx.http.fetch(url.href, {
        method: 'GET',
        redirect: 'error',
        headers,
        signal: AbortSignal.timeout(10000),
      })
      if (!response.ok) return '查询失败（HTTP ' + response.status + '）'
      const body = await response.json()
      return parse(body, cfg.quotaPerDollar ?? 500000) || '未识别余额，请检查接口配置'
    } catch {
      return '查询失败，请检查连接和接口配置'
    }
  }
  async function query(source?: string) {
    const tasks: Promise<string>[] = []
    const official = cfg.deepseekKey?.trim()
    const relay = cfg.relayKey?.trim()
    if (source !== 'relay' && official)
      tasks.push(
        request('https://api.deepseek.com/user/balance', official).then((v) => 'DeepSeek · ' + v),
      )
    if (source !== 'official' && relay && cfg.relayUrl?.trim())
      tasks.push(
        request(cfg.relayUrl.trim(), relay, cfg.relayUser?.trim()).then((v) => '中转站 · ' + v),
      )
    else if (source !== 'official' && (relay || cfg.relayUrl?.trim()))
      tasks.push(Promise.resolve('请补全中转站地址和令牌'))
    if (!tasks.length) return '请在查余额插件中设置账户密钥。'
    return (await Promise.all(tasks)).join('\n')
  }
  if (cfg.registerCommand)
    ctx
      .command('余额')
      .alias('查余额')
      .authority(4)
      .description('查询账户余额')
      .action(async ({ session }) => {
        if (!cfg.registerCommand || session.type !== 'private' || !(session.authority >= 4)) return
        await session.send(await query())
      })
  if (cfg.provideTool !== false)
    ctx.tool((turn) => {
      const allowed = () =>
        cfg.provideTool !== false &&
        turn.target?.type === 'private' &&
        (turn.session?.authority ?? 0) >= 4
      if (!allowed()) return []
      return {
        name: 'balance_now',
        description: '查询当前已配置账户的可用余额，按返回币种回答。不得将额度上限当作剩余余额。',
        async execute({ source } = {} as { source?: string }) {
          if (!allowed()) return { ok: false, message: '无权限' }
          return { message: await query(source) }
        },
      }
    })
}
