import { openSession } from './web-session.js'

export interface SpacePost {
  content: string
  images: Buffer[]
  ugc_right: number
  target_uins?: number[]
}

const uploadUrl = 'https://up.qzone.qq.com/cgi-bin/upload/cgi_upload_image'
const publishUrl =
  'https://h5.qzone.qq.com/proxy/domain/taotao.qzone.qq.com/cgi-bin/emotion_cgi_publish_v6'

export async function publishQzone(
  http: Pick<NonNullable<import('aurabot').Ctx['http']>, 'fetch'>,
  uin: string,
  post: SpacePost,
  session: () => Promise<{ cookies: string }>,
  checkActive: () => void,
  signal?: AbortSignal,
): Promise<{ tid: string }> {
  const limited = post.ugc_right === 16 || post.ugc_right === 128
  const targets = [...new Set(post.target_uins ?? [])]
  if (!/^[1-9]\d{4,11}$/.test(uin) || !post.content.trim()) throw Error('发布账号或正文无效')
  if (
    ![1, 4, 16, 64, 128].includes(post.ugc_right) ||
    limited !== Boolean(targets.length) ||
    targets.length > 200 ||
    targets.some((id) => !/^[1-9]\d{4,11}$/.test(String(id)))
  )
    throw Error('说说可见范围或好友名单无效')
  if (
    post.images.length > 9 ||
    post.images.some((bytes) => !bytes.length || bytes.length > 16 * 1024 * 1024)
  )
    throw Error('配图为空或超过大小限制')
  const { fields, key, headers, request } = await openSession(http, uin, session, checkActive, signal)
  const pictures: string[] = []
  for (const bytes of post.images) {
    const response = await request(
      uploadUrl,
      new URLSearchParams({
        uin,
        p_uin: uin,
        zzpaneluin: uin,
        skey: fields.get('skey') || '',
        p_skey: key,
        refer: 'shuoshuo',
        albumtype: '7',
        uploadtype: '1',
        output_type: 'jsonhtml',
        jsonhtml_callback: 'callback',
        charset: 'utf-8',
        output_charset: 'utf-8',
        filename: 'image',
        base64: '1',
        picfile: bytes.toString('base64'),
      }),
      'POST',
    )
    const pic = response.data
    if (!pic?.albumid || !pic.lloc || !(pic.width > 0 && pic.height > 0))
      throw Error('QQ 空间没有确认收到配图')
    pictures.push(
      [
        '',
        pic.albumid,
        pic.lloc,
        pic.sloc || pic.lloc,
        pic.type || 0,
        pic.height,
        pic.width,
        '',
        pic.height,
        pic.width,
      ].join(','),
    )
  }

  const form = new URLSearchParams({
    hostuin: uin,
    con: post.content,
    ugc_right: String(post.ugc_right),
    who: '1',
    feedversion: '1',
    ver: '1',
    format: 'json',
    syn_tweet_verson: '1',
    paramstr: '1',
    to_sign: '0',
    code_version: '1',
    richtype: pictures.length ? '1' : '',
    richval: pictures.join('\t'),
    qzreferrer: headers.Referer,
  })
  if (limited) form.set('allow_uins', targets.join('|'))
  const result = await request(publishUrl, form, 'POST')
  const tid = result.t1_tid || result.tid
  if (typeof tid !== 'string' || !tid.trim())
    throw Error('发布回执缺少说说 ID，请先检查空间动态再重试')
  return { tid }
}
