// 传给 Puppeteer 在网页中执行，这个函数只依赖浏览器 DOM。
export function readResults() {
  const found: Array<{ title: string; url: string; snippet: string }> = []
  const seen = new Set<string>()
  const host = location.hostname
  const bili = /(^|\.)bilibili\.com$/.test(host)
  const bing = /(^|\.)bing\.com$/.test(host)
  const google = /(^|\.)google\.com$/.test(host)
  if (!bili && !bing && !google) return found
  if (bing && /xml/.test(document.contentType)) {
    for (const item of document.querySelectorAll('channel > item')) {
      const title = item.querySelector('title')?.textContent?.trim()
      const url = item.querySelector('link')?.textContent?.trim()
      if (!title || !url || !/^https?:\/\//i.test(url) || seen.has(url)) continue
      found.push({
        title: title.slice(0, 200),
        url,
        snippet: (item.querySelector('description')?.textContent || '').trim().slice(0, 450),
      })
      seen.add(url)
      if (found.length === 8) break
    }
    return found
  }
  const selector = bing
    ? '#b_results .b_algo h2 a'
    : bili
      ? '.bili-video-card h3, .video-list h3, .video-item .title'
      : '#search a h3, #rso a h3'
  for (const heading of document.querySelectorAll<HTMLElement>(selector)) {
    const card = heading.closest(
      bing ? '.b_algo' : bili ? '.bili-video-card,.video-item' : 'div.MjjYud,div.g,div[data-snc]',
    )
    const anchor =
      heading.closest<HTMLAnchorElement>('a[href]') ||
      card?.querySelector<HTMLAnchorElement>('a[href*="/video/"]')
    if (!anchor) continue
    let url = new URL(anchor.href)
    if (bing && url.pathname === '/ck/a') {
      const target = url.searchParams.get('u')
      if (target?.startsWith('a1')) {
        try {
          url = new URL(
            new TextDecoder().decode(
              Uint8Array.from(atob(target.slice(2).replace(/-/g, '+').replace(/_/g, '/')), (c) =>
                c.charCodeAt(0),
              ),
            ),
          )
        } catch {}
      }
    }
    if (!['https:', 'http:'].includes(url.protocol) || seen.has(url.href)) continue
    const title = (heading.title || heading.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 200)
    if (!title) continue
    const snippet =
      card?.querySelector<HTMLElement>(
        bing
          ? '.b_caption p, p'
          : bili
            ? '.bili-video-card__info--bottom,.up-name'
            : '.VwiC3b,.yXK7lf,[data-sncf]',
      )?.innerText || ''
    found.push({ title, url: url.href, snippet: snippet.trim().replace(/\s+/g, ' ').slice(0, 450) })
    seen.add(url.href)
    if (found.length === 8) break
  }
  return found
}
