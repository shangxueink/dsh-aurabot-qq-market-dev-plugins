import { Schema, type Ctx } from 'aurabot'

export const toolNames = ['balance_now']
export const toolSummary = '查询 DeepSeek 官方、中转站或两者的余额与额度。'

export const name = '查余额'
export const usage =
  '仅限权限等级 4 及以上的私聊。默认由模型按需查询，可另开「余额」指令。New API 中转站可填以 /v1 结尾的 HTTPS 地址和模型密钥，或按站点说明填写完整余额接口和专用令牌。'
export const reloadOnConfig = true
export const config = Schema.object({
  registerCommand: Schema.boolean().default(false).description('是否注册指令'),
  provideTool: Schema.boolean().default(true).description('是否提供工具'),
  deepseekKey: Schema.string()
    .role('secret')
    .default('')
    .requiredUnless('relayUrl', 'relayKey')
    .title('DeepSeek 官方 API Key 或完整中转站配置')
    .description('官方和中转站至少配置一种。下方已填写中转站地址和密钥时，此处可留空。'),
  relayUrl: Schema.string()
    .default('')
    .description('中转站地址，例如 https://example.org/v1 或完整 HTTPS 余额接口'),
  relayKey: Schema.string()
    .role('secret')
    .default('')
    .description('中转站 API Key 或余额接口访问令牌'),
  relayUser: Schema.string().default('').description('中转站 New-Api-User 用户编号，可留空'),
  quotaPerDollar: Schema.number()
    .min(1)
    .default(500000)
    .description('每美元对应的 quota 单位数，仅用于返回原始 quota 的接口'),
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
  if (!body || body.success === false || body.error) return ''
  if (Array.isArray(body.balance_infos))
    return body.balance_infos
      .map((b: any) => amount(b?.total_balance, b?.currency))
      .filter(Boolean)
      .join('，')
  const data = body.data ?? body
  if (data.unlimited_quota === true) return '令牌不限额，账户余额未知'
  if (data.unlimited_quota === false && Number.isFinite(number(data.total_available)))
    return '令牌剩余额度 ' + amount(number(data.total_available) / scale, 'USD')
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

function billing(subscription: any, usage: any, status: any) {
  const limit = number(subscription?.hard_limit_usd ?? subscription?.system_hard_limit_usd)
  if (!Number.isFinite(limit) || subscription?.error || subscription?.success === false)
    return '无法读取计费额度，请检查中转站是否支持账单接口'
  if (limit === 100000000) return '可能为不限额令牌，无法确认账户余额'
  const used = number(usage?.total_usage)
  const hasUsage = Number.isFinite(used) && used >= 0 && !usage?.error && usage?.success !== false
  const value = hasUsage ? limit - used / 100 : limit
  const site = status?.success === false ? undefined : status?.data
  const unit = site?.quota_display_type
  const rate = number(site?.custom_currency_exchange_rate)
  const symbol = String(site?.custom_currency_symbol ?? '').trim()
  let display = amount(value, '') + ' 计费单位'
  if (
    unit === 'CUSTOM' &&
    rate > 0 &&
    Number.isFinite(rate) &&
    /^[\p{Sc}\p{So}\p{L}]{1,6}$/u.test(symbol)
  )
    display = symbol + amount(value * rate, '')
  else if (unit === 'CNY' || unit === 'USD') display = amount(value, unit)
  else if (unit === 'TOKENS') display = amount(value, '') + ' tokens'
  return hasUsage ? '计费剩余额度 ' + display : '额度上限 ' + display + '（未取得用量，非余额）'
}

export function apply(ctx: Ctx) {
  const cfg = ctx.config
  async function request(raw: string, key: string, user = '', relay = false) {
    const http = ctx.http
    if (!http) return 'HTTP 服务未启用'
    try {
      const url = new URL(raw)
      if (url.protocol !== 'https:' || url.username || url.password || url.hash)
        return '请配置安全的 HTTPS 查询地址'
      const headers: Record<string, string> = { Authorization: 'Bearer ' + key }
      if (user) {
        if (!/^\d+$/.test(user)) return '用户编号格式不正确'
        headers['New-Api-User'] = user
      }
      const signal = AbortSignal.timeout(10000)
      const get = async (href: string, authenticated = true) => {
        const response = await http.fetch(href, {
          method: 'GET',
          redirect: 'error',
          headers: authenticated ? headers : {},
          signal,
        })
        if (!response.ok) return { error: '查询失败（HTTP ' + response.status + '）' }
        return { body: await response.json() }
      }
      if (relay && !url.search && /\/v1\/?$/.test(url.pathname)) {
        const root = url.origin + url.pathname.replace(/\/v1\/?$/, '')
        const base = root + '/v1/dashboard/billing'
        const [subscription, usage, status] = await Promise.all([
          get(base + '/subscription'),
          get(base + '/usage').catch(() => null),
          get(root + '/api/status', false).catch(() => null),
        ])
        return subscription.error || billing(subscription.body, usage?.body, status?.body)
      }
      const { body, error } = await get(url.href)
      if (error) return error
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
        request(cfg.relayUrl.trim(), relay, cfg.relayUser?.trim(), true).then(
          (v) => '中转站 · ' + v,
        ),
      )
    else if (source !== 'official' && (relay || cfg.relayUrl?.trim()))
      tasks.push(Promise.resolve('请补全中转站地址和令牌'))
    if (!tasks.length) return '请在查余额插件中设置所选账户的密钥。'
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
        properties: {
          source: {
            type: 'string',
            enum: ['official', 'relay', 'all'],
            description:
              'official 仅查 DeepSeek 官方，relay 仅查中转站，all 或省略查全部已配置账户。',
          },
        },
        async execute({ source } = {} as { source?: string }) {
          if (!allowed()) return { ok: false, message: '无权限' }
          if (source !== undefined && !['official', 'relay', 'all'].includes(source))
            return { ok: false, message: '账户来源无效' }
          return { message: await query(source) }
        },
      }
    })
}
