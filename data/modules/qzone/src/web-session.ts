function parseJson(source: string) {
  return JSON.parse(source)
}

export type SessionProvider = () => Promise<{ cookies: string }>
export async function openSession(
  http: Pick<NonNullable<import('aurabot').Ctx['http']>, 'fetch'>,
  uin: string,
  session: SessionProvider,
  checkActive: () => void,
  signal?: AbortSignal,
) {
  checkActive()
  const { cookies } = await session()
  const fields = new Map<string, string>()
  for (const part of (cookies || '').split(';')) {
    const match = /^\s*(uin|p_uin|skey|p_skey)=([^;\s]+)\s*$/.exec(part)
    if (match) fields.set(match[1], match[2])
  }
  const ids = [fields.get('uin'), fields.get('p_uin')].filter(Boolean)
  const key = fields.get('p_skey')
  if (!key || !ids.length || ids.some((id) => id!.replace(/^o?0*/, '') !== uin))
    throw Error('QQ 空间登录态不可用或与当前账号不符')
  let token = 5381
  for (const ch of key) token = (token * 33 + ch.charCodeAt(0)) >>> 0
  const headers = {
    Cookie: [...fields].map(([k, v]) => k + '=' + v).join('; '),
    Referer: 'https://user.qzone.qq.com/' + uin,
    Origin: 'https://user.qzone.qq.com',
  }
  async function request(
    url: string,
    params: URLSearchParams,
    method: 'GET' | 'POST',
    parse = parseJson,
  ) {
    checkActive()
    const timeout = AbortSignal.timeout(60000)
    const endpoint = new URL(url)
    if (
      endpoint.protocol !== 'https:' ||
      !['h5.qzone.qq.com', 'up.qzone.qq.com'].includes(endpoint.hostname)
    )
      throw Error('非 QQ 空间接口')
    if (method === 'GET') endpoint.search = params.toString()
    endpoint.searchParams.set('g_tk', String(token & 0x7fffffff))
    const response = await http.fetch(endpoint, {
      method,
      body: method === 'POST' ? params : undefined,
      headers,
      redirect: 'error',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    })
    if (!response.ok) throw Error('QQ 空间返回 HTTP ' + response.status)
    const text = await response.text()
    const start = text.indexOf('{'),
      end = text.lastIndexOf('}')
    if (start < 0 || end <= start) throw Error('QQ 空间未返回有效回执')
    let result
    try {
      result = parse(text.slice(start, end + 1))
    } catch {
      throw Error('无法解析 QQ 空间回执')
    }
    if (Number(result.code ?? 0) !== 0 || Number(result.subcode ?? 0) !== 0)
      throw Error(
        'QQ 空间返回错误 ' +
          [result.code, result.subcode].filter((v) => v != null).join('/') +
          ' ' +
          String(result.message || result.msg || '').slice(0, 120),
      )
    return result
  }

  return { fields, key, headers, request }
}
