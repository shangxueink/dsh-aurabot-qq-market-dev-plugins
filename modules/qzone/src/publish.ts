export interface SpacePost {
  content: string
  images: Buffer[]
  ugc_right: number
  target_uins?: number[]
}

const uploadUrl = 'https://up.qzone.qq.com/cgi-bin/upload/cgi_upload_image'
const publishUrl = 'https://h5.qzone.qq.com/proxy/domain/taotao.qzone.qq.com/cgi-bin/emotion_cgi_publish_v6'

/** QQ 空间网页登录态只用于本次请求，不缓存，也不跟随跨站重定向。 */
export async function publishQzone(
  uin: string, post: SpacePost, session: () => Promise<{ cookies: string }>,
  checkActive: () => void, signal?: AbortSignal,
): Promise<{ tid: string }> {
  const limited = post.ugc_right === 16 || post.ugc_right === 128
  const targets = [...new Set(post.target_uins ?? [])]
  if (!/^[1-9]\d{4,11}$/.test(uin) || !post.content.trim()) throw Error('发布账号或正文无效')
  if (![1, 4, 16, 64, 128].includes(post.ugc_right) || limited !== Boolean(targets.length) ||
      targets.length > 200 || targets.some(id => !/^[1-9]\d{4,11}$/.test(String(id)))) throw Error('说说可见范围或好友名单无效')
  if (post.images.length > 9 || post.images.some(bytes => !bytes.length || bytes.length > 16 * 1024 * 1024))
    throw Error('配图为空或超过大小限制')
  checkActive()
  const { cookies } = await session()
  const fields = new Map<string, string>()
  for (const part of (cookies || '').split(';')) {
    const match = /^\s*(uin|p_uin|skey|p_skey)=([^;\s]+)\s*$/.exec(part)
    if (match) fields.set(match[1], match[2])
  }
  const ids = [fields.get('uin'), fields.get('p_uin')].filter(Boolean)
  const key = fields.get('p_skey')
  if (!key || !ids.length || ids.some(id => id!.replace(/^o?0*/, '') !== uin))
    throw Error('QQ 空间登录态不可用或与当前账号不符')
  let token = 5381
  for (const ch of key) token = (token * 33 + ch.charCodeAt(0)) >>> 0
  const headers = { Cookie: [...fields].map(([k, v]) => k + '=' + v).join('; '),
    Referer: 'https://user.qzone.qq.com/' + uin, Origin: 'https://user.qzone.qq.com' }
  async function submit(url: string, body: URLSearchParams) {
    checkActive()
    const timeout = AbortSignal.timeout(60000)
    const response = await fetch(url + '?g_tk=' + (token & 0x7fffffff), { method: 'POST', body, headers,
      redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout })
    if (!response.ok) throw Error('QQ 空间返回 HTTP ' + response.status)
    const text = await response.text()
    const start = text.indexOf('{'), end = text.lastIndexOf('}')
    if (start < 0 || end <= start) throw Error('QQ 空间未返回有效回执')
    let result
    try { result = JSON.parse(text.slice(start, end + 1)) } catch { throw Error('无法解析 QQ 空间回执') }
    if (Number(result.code ?? 0) !== 0 || Number(result.subcode ?? 0) !== 0)
      throw Error('QQ 空间返回错误 ' + [result.code, result.subcode].filter(v => v != null).join('/') + ' ' +
        String(result.message || result.msg || '').slice(0, 120))
    return result
  }

  const pictures: string[] = []
  for (const bytes of post.images) {
    const response = await submit(uploadUrl, new URLSearchParams({ uin, p_uin: uin, zzpaneluin: uin,
      skey: fields.get('skey') || '', p_skey: key, refer: 'shuoshuo', albumtype: '7', uploadtype: '1',
      output_type: 'jsonhtml', jsonhtml_callback: 'callback', charset: 'utf-8', output_charset: 'utf-8',
      filename: 'image', base64: '1', picfile: bytes.toString('base64') }))
    const pic = response.data
    if (!pic?.albumid || !pic.lloc || !(pic.width > 0 && pic.height > 0)) throw Error('QQ 空间没有确认收到配图')
    pictures.push(['', pic.albumid, pic.lloc, pic.sloc || pic.lloc, pic.type || 0, pic.height, pic.width, '', pic.height, pic.width].join(','))
  }

  const form = new URLSearchParams({ hostuin: uin, con: post.content, ugc_right: String(post.ugc_right),
    who: '1', feedversion: '1', ver: '1', format: 'json', syn_tweet_verson: '1', paramstr: '1',
    to_sign: '0', code_version: '1', richtype: pictures.length ? '1' : '', richval: pictures.join('\t'),
    qzreferrer: headers.Referer })
  if (limited) form.set('allow_uins', targets.join('|'))
  const result = await submit(publishUrl, form)
  const tid = result.t1_tid || result.tid
  if (typeof tid !== 'string' || !tid.trim()) throw Error('发布回执缺少说说 ID，请先检查空间动态再重试')
  return { tid }
}
