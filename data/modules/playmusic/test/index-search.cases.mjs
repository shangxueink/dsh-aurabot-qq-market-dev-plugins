import { test } from 'node:test'
import assert from 'node:assert/strict'
import { toSeconds, scoreCandidate, fetchJson, searchBili } from '../lib/providers/bilibili.js'
import { searchNetease, songUrlNetease } from '../lib/providers/netease.js'
import { cacheKey } from '../lib/cache/store.js'
import { EmptyResponseError, fetchRace, resolveProxy } from '../lib/utils/fetch-race.js'

export function registerSearchTests({ APIFOX_PROXY, jsonResponse, targetOf, cookieOf }, fixture) {
  test('toSeconds：兼容 "04:12" 与纯秒数', () => {
    assert.equal(toSeconds('04:12'), 252)
    assert.equal(toSeconds('1:00:00'), 3600)
    assert.equal(toSeconds(252), 252)
    assert.equal(toSeconds('252'), 252)
    assert.equal(toSeconds(''), 0)
    assert.equal(toSeconds('abc'), 0)
  })

  test('scoreCandidate：标题含歌名、时长达标的得分更高', () => {
    const good = scoreCandidate(
      { title: '多幸运 韩雪 原唱 完整版', duration: 252, play: 1_000_000 },
      '多幸运',
    )
    const bad = scoreCandidate({ title: '完全无关的视频', duration: 20, play: 10 }, '多幸运')
    assert.ok(good > bad, '匹配的分应高于不匹配的')
  })

  test('fetchJson：能从 HTML 错误页里抠出 JSON', async () => {
    const realFetch = globalThis.fetch
    globalThis.fetch = async () =>
      new Response('<br />错误 <br />{"code":0,"data":[1,2]}', { status: 200 })
    try {
      const j = await fetchJson({ fetch, apifox: fixture.apifox }, 'http://x', { retries: 1 })
      assert.equal(j.code, 0)
      assert.deepEqual(j.data, [1, 2])
    } finally {
      globalThis.fetch = realFetch
    }
  })

  test('resolveProxy：留空走 apifox，direct 只直连，其它地址按前缀代理', () => {
    assert.equal(resolveProxy('').kind, 'apifox')
    assert.deepEqual(resolveProxy('').channels, ['direct', 'proxy'])
    assert.deepEqual(resolveProxy('direct').channels, ['direct'])
    assert.deepEqual(resolveProxy('off').channels, ['direct'])
    assert.equal(resolveProxy('https://px.example.com/').kind, 'prefix')
    assert.deepEqual(resolveProxy('https://px.example.com/').channels, ['direct', 'proxy'])
  })

  test('fetchRace：直连失败时用 apifox 代理的结果', async () => {
    const realFetch = globalThis.fetch
    globalThis.fetch = async (url) => {
      if (String(url) === APIFOX_PROXY) return jsonResponse({ ok: true })
      return new Response('boom', { status: 502 })
    }
    try {
      const res = await fetchRace({ fetch, apifox: fixture.apifox }, 'https://api.example.com/x', {}, { timeoutMs: 2000 })
      assert.deepEqual(await res.json(), { ok: true })
    } finally {
      globalThis.fetch = realFetch
    }
  })

  test('fetchRace：空响应不算成功，全部为空时抛 EmptyResponseError', async () => {
    const realFetch = globalThis.fetch
    globalThis.fetch = async () =>
      new Response('   ', { status: 200, headers: { 'content-type': 'text/plain' } })
    try {
      await assert.rejects(
        () => fetchRace({ fetch, apifox: fixture.apifox }, 'https://api.example.com/x', {}, { timeoutMs: 2000 }),
        (error) => error instanceof EmptyResponseError,
      )
    } finally {
      globalThis.fetch = realFetch
    }
  })

  test('fetchRace：validate 不过关的结果被丢弃，换另一条通道', async () => {
    const realFetch = globalThis.fetch
    globalThis.fetch = async (url) => {
      const isProxy = String(url) === APIFOX_PROXY
      return jsonResponse(isProxy ? { songs: [1] } : { songs: [] })
    }
    try {
      const res = await fetchRace(
        { fetch, apifox: fixture.apifox },
        'https://api.example.com/x',
        {},
        {
          timeoutMs: 2000,
          validate: async (response) => {
            const json = await response.json()
            return Array.isArray(json.songs) && json.songs.length > 0
          },
        },
      )
      assert.deepEqual(await res.json(), { songs: [1] })
    } finally {
      globalThis.fetch = realFetch
    }
  })

  test('searchBili：搜索词仅去空格，过滤翻唱并优先匹配标题', async () => {
    const realFetch = globalThis.fetch
    const payload = {
      code: 0,
      data: [
        {
          bvid: 'BV1aaaaaaaaa',
          video: { title: '多幸运 韩雪 官方MV' },
          stat: { duration: '04:12', video: 1000000 },
          owner: { name: 'UP1' },
        },
        {
          bvid: 'BV2bbbbbbbbb',
          video: { title: '多幸运 翻唱 cover' },
          stat: { duration: '04:05', video: 999999 },
          owner: { name: 'UP2' },
        },
        {
          bvid: 'BV3ccccccccc',
          video: { title: '别的歌' },
          stat: { duration: '03:00', video: 10 },
          owner: { name: 'UP3' },
        },
      ],
    }
    const queries = []
    globalThis.fetch = async (url) => {
      queries.push(new URL(url).searchParams.get('msg'))
      return new Response(JSON.stringify(payload), { status: 200 })
    }
    try {
      const rows = await searchBili({ fetch, apifox: fixture.apifox }, '多幸运 韩雪', { limit: 5, proxy: 'direct' })
      assert.deepEqual(queries, ['多幸运韩雪'])
      assert.equal(rows[0].bvid, 'BV1aaaaaaaaa', '应选官方原唱')
      assert.ok(!rows.some((r) => r.bvid === 'BV2bbbbbbbbb'), '翻唱被排除')
      assert.ok(
        rows.every((r) => r.duration > 0),
        'duration 已转秒',
      )
    } finally {
      globalThis.fetch = realFetch
    }
  })

  test('searchNetease：走公开搜索接口，不发 Cookie', async () => {
    const realFetch = globalThis.fetch
    const seen = []
    globalThis.fetch = async (url, init) => {
      seen.push({ url: String(url), target: targetOf(url, init), cookie: cookieOf(init) })
      return jsonResponse({
        code: 200,
        result: {
          songs: [
            {
              id: 5,
              name: '晴天',
              alias: ['Sunny'],
              artists: [{ name: '周杰伦' }],
              album: { name: '叶惠美' },
              duration: 269000,
            },
          ],
        },
      })
    }
    try {
      const rows = await searchNetease({ fetch, apifox: fixture.apifox }, '晴天 原唱')
      assert.equal(rows.length, 1)
      assert.equal(rows[0].id, 5)
      assert.equal(rows[0].artists, '周杰伦')
      assert.equal(rows[0].durationSec, 269)
      assert.equal(rows[0].alias, 'Sunny')
      const direct = seen.find((s) => s.url.includes('music.163.com'))
      assert.ok(direct, '应有直连请求')
      assert.equal(new URL(direct.url).searchParams.get('s'), '晴天 原唱')
      assert.ok(direct.url.includes('/api/search/get/web'))
      assert.ok(!direct.url.includes('weapi'))
      assert.ok(
        seen.every((s) => s.cookie === undefined),
        '任何通道都不应带 Cookie',
      )
      assert.ok(
        seen.some((s) => s.url === APIFOX_PROXY),
        '默认应同时走 apifox 代理',
      )
    } finally {
      globalThis.fetch = realFetch
    }
  })

  test('songUrlNetease：从 Meting 返回的 JSON 里取直链', async () => {
    const realFetch = globalThis.fetch
    globalThis.fetch = async (url) => {
      const u = String(url)
      if (u.includes('server=netease')) {
        return new Response(JSON.stringify({ url: 'https://cdn.example.com/a.mp3' }), {
          headers: { 'content-type': 'application/json' },
        })
      }
      throw new Error('unexpected ' + u)
    }
    try {
      const r = await songUrlNetease({ fetch, apifox: fixture.apifox }, 5)
      assert.equal(r.url, 'https://cdn.example.com/a.mp3')
      assert.equal(r.type, 'mp3')
    } finally {
      globalThis.fetch = realFetch
    }
  })

  test('cacheKey：平台/参数不同则不同，相同则一致', () => {
    const a = cacheKey({ platform: 'bilibili', key: 'BV1', targetSec: 600, startSec: 0 })
    const b = cacheKey({ platform: 'bilibili', key: 'BV1', targetSec: 600, startSec: 0 })
    const c = cacheKey({ platform: 'netease', key: 'BV1', targetSec: 600, startSec: 0 })
    assert.equal(a, b)
    assert.notEqual(a, c)
  })
}
