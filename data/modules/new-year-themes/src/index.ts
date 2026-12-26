import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Ctx } from 'aurabot'

export const toolNames = [] as const
export const name = '新年配色方案'
export const botScoped = false
export const usage = '启用后打开 **外观 → 主题配色**，选择「朱砂春联」或「元宵灯饰」。两套配色都支持浅色、深色和跟随系统。'

export function apply(ctx: Ctx) {
  const instance = ctx.instanceId.slice(ctx.id.length + 1)
  const prefix = '/ext/' + ctx.id + (instance ? '/i/' + instance : '')
  function scene(file: string, revision = '') {
    const path = '/theme/' + file + revision + '.svg'
    ctx.server.get(path, async (_, res) => {
      const data = await readFile(join(ctx.pluginDir, 'assets', file + '.svg'))
      res.setHeader('Cache-Control', 'private, max-age=3600')
      res.setHeader('Content-Security-Policy', "default-src 'none'; img-src data:; sandbox")
      ctx.server.send(res, 200, data, 'image/svg+xml')
    })
    return prefix + path
  }

  const springDots = '#BD2821 #FFF6E6 #FFE0CB'
  ctx.theme('ext-spring-couplets', {
    name: '朱砂春联',
    order: 1,
    mode: 'light',
    scene: scene('spring-light'),
    dots: springDots,
    trim: '#EAC5B1 #E8BDA7 #C33227 #FFF0D9 #EAD1C2',
    colors:
      '#FDF3E9 #FAEADF #FDF7F2 #F7E9DF #2C0E08 #64382A #85503F #AD241E #B62A24 #FFFFFF #FBC4AA #AB521D #35683D #E3F1DF #8F500B #FBEACD #A62220 #FFDFD9 #735E55 #F2E8DF',
    alternate: {
      mode: 'dark',
      scene: scene('spring-dark'),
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
    scene: scene('lantern-dark', '-silk'),
    dots: lanternDots,
    trim: '#4C6363 #405758 #735839 #FFBE70 #58736B',
    colors:
      '#0B1D21 #11272A #142C2F #0F2325 #FFF2DC #D5DCCC #A0BCB6 #FFBA6D #F5AE58 #231100 #514734 #FFD28D #68DA96 #163D30 #FFD078 #443828 #FFAA95 #522F29 #B2C5C1 #273F42',
    alternate: {
      mode: 'light',
      scene: scene('lantern-light', '-silk'),
      dots: lanternDots,
      trim: '#FBD7B8 #F3D5B9 #FFE2C6 #C35707 #ECDAC8',
      colors:
        '#FDF7F2 #F5F5EC #FFFBF6 #F7EEE5 #221007 #5A4232 #785E4A #A84506 #BF5508 #FFFFFF #FFE3C9 #AC5718 #226842 #E1F2DF #8C5016 #FEEACA #AB3123 #FCE0D9 #746353 #F1E9DE',
    },
  })
}
