import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Ctx } from 'aurabot'

export const toolNames = [] as const
export const name = '新年配色方案'
export const botScoped = false
export const usage = '[启用后打开外观 → 主题配色](?aurabotTab=appearance)，选择「朱砂春联」或「元宵灯饰」。悬停或点击配色可展开另一种深浅样式。'

function spring(dark: boolean) {
  const gold = dark ? '#FFE9AD' : '#FFDF91'
  return { icon: [
    { fill: dark ? '#DC392C' : '#C3211C',
      d: 'M11.2 .85Q12 .05 12.8 .85L23.15 11.2Q23.95 12 23.15 12.8L12.8 23.15Q12 23.95 11.2 23.15L.85 12.8Q.05 12 .85 11.2Z' },
    { fill: gold, d: 'M15.8 17.7H8.2V16.5H15.8ZM15.5 15.7H8.5V14.5H15.5ZM18.4 13.7H5.6V12.4H18.4Z' },
    { fill: gold, d: 'M12.8 19.4Q13.6 12.5 18.9 10.3L18.1 9C13.5 11.1 11.7 14.6 11.2 19.4Z' },
    { fill: gold, d: 'M11.2 13.1Q9.5 10.3 5.9 9L5.1 10.4Q8.1 11.3 9.6 13.3Z' },
    { fill: gold, d: 'M15.4 11.6H8.6V5.9H15.4ZM14 10.4V9.35H10V10.4ZM14 8.15V7.1H10V8.15Z' },
  ] }
}

function lantern(dark: boolean) {
  const edge = dark ? '#FDAC55' : '#C85010'
  const silk = dark ? '#FFE6A5' : '#FFB743'
  return { icon: [
    { fill: edge, d: 'M11.4 0H12.6V3H11.4ZM8.5 2H15.5V5H8.5ZM8.5 15H15.5V18H8.5ZM11.3 17H12.7V20H11.3ZM11 20H13L14 23.8H10Z' },
    { fill: edge, d: 'M2 10C2 5.8 6.4 3.5 12 3.5S22 5.8 22 10S17.6 16.5 12 16.5S2 14.2 2 10Z' },
    { fill: silk, d: 'M8 5C2.2 6.7 2.2 13.3 8 15C5.6 12.8 5.6 7.2 8 5ZM16 5C21.8 6.7 21.8 13.3 16 15C18.4 12.8 18.4 7.2 16 5ZM11.4 4.6C6.7 5.2 6.7 14.8 11.4 15.4ZM12.6 4.6C17.3 5.2 17.3 14.8 12.6 15.4Z' },
    { fill: dark ? '#88C7AB' : '#397F70', d: 'M10.7 19.3A1.3 1.3 0 1 0 13.3 19.3A1.3 1.3 0 1 0 10.7 19.3Z' },
  ] }
}

export function apply(ctx: Ctx) {
  const instance = ctx.instanceId.slice(ctx.id.length + 1)
  const prefix = '/ext/' + ctx.id + (instance ? '/i/' + instance : '')
  function scene(file: string) {
    function route(animated: boolean) {
      const path = '/theme/' + file + (animated ? '-breeze.svg' : '-still.svg')
      ctx.server.get(path, async (_, res) => {
        const svg = await readFile(join(ctx.pluginDir, 'assets', file + '.svg'), 'utf8')
        const body = animated ? svg : svg.replace(/<(?:animate|animateTransform|set)\b[^>]*\/>/g, '')
        res.setHeader('Cache-Control', 'private, max-age=3600')
        res.setHeader('Content-Security-Policy', "default-src 'none'; img-src data:; sandbox")
        ctx.server.send(res, 200, Buffer.from(body), 'image/svg+xml')
      })
      return prefix + path
    }
    return { scene: route(false), idleScene: route(true) }
  }

  const springDots = '#BD2821 #FFF6E6 #FFE0CB'
  ctx.theme('ext-spring-couplets', {
    name: '朱砂春联',
    order: 1,
    mode: 'light',
    brand: spring(false),
    ...scene('spring-light'),
    dots: springDots,
    trim: '#EAC5B1 #E8BDA7 #C33227 #FFF0D9 #EAD1C2',
    colors:
      '#FDF3E9 #FAEADF #FDF7F2 #F7E9DF #2C0E08 #64382A #85503F #AD241E #B62A24 #FFFFFF #FBC4AA #AB521D #35683D #E3F1DF #8F500B #FBEACD #A62220 #FFDFD9 #735E55 #F2E8DF',
    alternate: {
      mode: 'dark',
      brand: spring(true),
      ...scene('spring-dark'),
      dots: springDots,
      trim: '#9B7057 #91654D #C33227 #FFEAD4 #795A4D',
      colors:
        '#1A0F0F #271718 #291A19 #201212 #FFF0D6 #E7CBAE #C09E88 #FF9077 #F16C51 #260C06 #602822 #FFC37A #9FCE95 #293B2A #F2C56D #453825 #FF9C91 #4C292B #C1A997 #392928',
    },
  })
  const lanternDots = '#C35C0A #FFE2C9 #D2DED0'
  ctx.theme('ext-lantern-night', {
    name: '元宵灯饰',
    order: 2,
    mode: 'dark',
    brand: lantern(true),
    ...scene('lantern-dark'),
    dots: lanternDots,
    trim: '#4C6363 #405758 #735839 #FFBE70 #58736B',
    colors:
      '#0B1D21 #11272A #142C2F #0F2325 #FFF2DC #D5DCCC #A0BCB6 #FFBA6D #F5AE58 #231100 #514734 #FFD28D #68DA96 #163D30 #FFD078 #443828 #FFAA95 #522F29 #B2C5C1 #273F42',
    alternate: {
      mode: 'light',
      brand: lantern(false),
      ...scene('lantern-light'),
      dots: lanternDots,
      trim: '#FBD7B8 #F3D5B9 #FFE2C6 #C35707 #ECDAC8',
      colors:
        '#FDF7F2 #F5F5EC #FFFBF6 #F7EEE5 #221007 #5A4232 #785E4A #A84506 #BF5508 #FFFFFF #FFE3C9 #AC5718 #226842 #E1F2DF #8C5016 #FEEACA #AB3123 #FCE0D9 #746353 #F1E9DE',
    },
  })
}
