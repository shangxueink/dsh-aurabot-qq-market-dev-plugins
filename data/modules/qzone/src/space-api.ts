import JSON5 from 'json5'
import { openSession, type SessionProvider } from './web-session.js'

const proxy = 'https://h5.qzone.qq.com/proxy/domain/'
const mood = proxy + 'taotao.qq.com/cgi-bin/emotion_cgi_'

function parseFeeds(source: string) {
  const json = source.replace(
    /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|\bundefined\b/g,
    (match, quoted) => quoted ?? 'null',
  )
  return JSON5.parse(json)
}

interface RawComment {
  tid?: string | number
  id?: string | number
  uin: string | number
  name: string
  create_time?: number
  createTime2?: string
  content: string
  list_3?: RawComment[]
}
function commentRow(row: RawComment) {
  return {
    comment_id: row.tid == null && row.id == null ? undefined : String(row.tid ?? row.id),
    uin: row.uin,
    name: row.name,
    content: row.content,
    time: Number(row.create_time) || Date.parse(row.createTime2 || '') / 1000 || 0,
  }
}
interface RawPost {
  tid: string
  content: string
  created_time: number
  cmtnum: number
  pic?: unknown[]
}
interface RawFeed {
  appid: string
  uin: string
  key: string
  abstime: number
  nickname: string
  html: string
}

export function spaceApi(
  http: Pick<NonNullable<import('aurabot').Ctx['http']>, 'fetch'>,
  uin: string,
  session: SessionProvider,
  checkActive: () => void,
  signal?: AbortSignal,
) {
  async function load(
    url: string,
    params: Record<string, string>,
    method: 'GET' | 'POST',
    parser?: typeof parseFeeds,
  ) {
    const client = await openSession(http, uin, session, checkActive, signal)
    const result = await client.request(url, new URLSearchParams(params), method, parser)
    if (Number(result.code) !== 0 || result.code == null) throw Error('QQ 空间回执缺少成功状态')
    return result
  }
  return {
    async list(pos = 0, num = 30, owner = uin) {
      const res = await load(
        mood + 'msglist_v6',
        {
          uin: owner,
          pos: String(pos),
          num: String(num),
          ftype: '0',
          sort: '0',
          replynum: '0',
          code_version: '1',
          need_private_comment: '1',
          format: 'jsonp',
          callback: '_preloadCallback',
        },
        'GET',
      )
      const rows = res.msglist ?? (res.total === 0 ? [] : null)
      if (!Number.isInteger(res.total) || res.total < 0 || !Array.isArray(rows))
        throw Error('空间历史列表不完整')
      return {
        total: res.total as number,
        msglist: (rows as RawPost[]).map((row) => ({
          tid: row.tid,
          time: row.created_time,
          content: row.content,
          comment_num: row.cmtnum,
          images: row.pic,
        })),
      }
    },
    async detail(tid: string, owner = uin, num = 30) {
      const res = await load(
        mood + 'msgdetail_v6',
        {
          tid,
          uin: owner,
          pos: '0',
          num: String(num),
          t1_source: '1',
          not_trunc_con: '1',
          need_right: '1',
          format: 'json',
        },
        'GET',
      )
      if (res.tid !== tid || String(res.uin) !== owner) throw Error('空间详情与所选说说不符')
      return {
        tid,
        uin: owner,
        content: String(res.content ?? ''),
        time: Number(res.created_time),
        comments: ((res.commentlist ?? []) as RawComment[]).map((row) => ({
          ...commentRow(row),
          replies: (row.list_3 ?? []).map(commentRow),
        })),
      }
    },
    async feeds(count = 15) {
      const res = await load(
        proxy + 'ic2.qzone.qq.com/cgi-bin/feeds/feeds3_html_more',
        {
          uin,
          scope: '0',
          view: '1',
          filter: 'all',
          flag: '1',
          applist: 'all',
          pagenum: '1',
          count: String(count),
          aisortEndTime: '0',
          aisortOffset: '0',
          aisortBeginTime: '0',
          begintime: '0',
          useutf8: '1',
          outputhtmlfeed: '1',
          format: 'jsonp',
          callback: '_preloadCallback',
        },
        'GET',
        parseFeeds,
      )
      if (!Array.isArray(res.data?.data)) throw Error('未收到好友动态列表')
      return {
        feeds: (res.data.data as (RawFeed | null)[])
          .filter((row): row is RawFeed => !!row && Number(row.appid) === 311)
          .map((row) => ({
            appid: 311,
            uin: row.uin,
            nickname: row.nickname,
            time: Number(row.abstime),
            key: row.key || /\bdata-tid=["']([^"']+)["']/.exec(row.html)?.[1] || '',
            html: row.html,
          })),
      }
    },
    async comment(tid: string, content: string, owner = uin) {
      return load(
        mood + 're_feeds',
        {
          uin,
          hostUin: owner,
          topicId: owner + '_' + tid + '__1',
          content,
          format: 'json',
          qzreferrer: 'https://user.qzone.qq.com/' + uin,
          inCharset: 'utf-8',
          outCharset: 'utf-8',
          ref: 'feeds',
          feedsType: '100',
          private: '0',
          paramstr: '1',
          plat: 'qzone',
          source: 'ic',
          platformid: '52',
        },
        'POST',
      )
    },
    async like(tid: string, owner: string, time: number) {
      const key = 'http://user.qzone.qq.com/' + owner + '/mood/' + tid
      return load(
        proxy + 'w.qzone.qq.com/cgi-bin/likes/internal_dolike_app',
        {
          opuin: uin,
          unikey: key,
          curkey: key,
          appid: '311',
          typeid: '0',
          abstime: String(time),
          fid: tid,
          from: '1',
          active: '0',
          fupdate: '1',
          format: 'json',
          qzreferrer: 'https://user.qzone.qq.com/' + uin,
        },
        'POST',
      )
    },
    async remove(tid: string) {
      return load(
        mood + 'delete_v6',
        {
          hostuin: uin,
          tid,
          topicId: uin + '_' + tid + '__1',
          t1_source: '1',
          format: 'json',
          code_version: '1',
          qzreferrer: 'https://user.qzone.qq.com/' + uin,
        },
        'POST',
      )
    },
  }
}
