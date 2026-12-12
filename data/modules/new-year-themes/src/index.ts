import type { Ctx } from '@aurabot/plugin-api'
export const toolNames = [] as const

export const name = '新年配色方案'
export const botScoped = false
export const usage = '启用后打开 **外观 → 配色方案**，选择浅色的「朱砂春联」或暗色的「元宵灯市」。'

export function apply(ctx: Ctx) {
  ctx.theme('ext-spring-couplets', {
    styles: {
      sidebar: {
        'border-block-start': '3px solid #A33328',
        background: 'linear-gradient(165deg,#fff8e8,#fbf6ec 45%,#f3e1c2)',
      },
      sidebarHeader: { 'border-block-end': '2px solid #BD8A35' },
      activeEntry: { 'box-shadow': 'inset 3px 0 #AD3025' },
      breadcrumb: {
        'border-block-end': '1px solid #BD8A35',
        background: 'linear-gradient(90deg,#fff5de,#fbf6ec)',
      },
      breadcrumbDecoration: {
        width: '48px',
        height: '10px',
        'background-image':
          'repeating-linear-gradient(45deg,transparent 0 4px,#ad3025 4px 6px,transparent 6px 10px),repeating-linear-gradient(-45deg,transparent 0 4px,#bd8a35 4px 6px,transparent 6px 10px)',
      },
    },
    name: '朱砂春联',
    mode: 'light',
    dots: '#AD3025 #BD8A35 #FFF5DE',
    colors:
      '#F7F0E2 #FBF6EC #FFFDF8 #F1E6D4 #30231C #635046 #786559 #992C25 #A33328 #FFFFFF #F6DDD3 #9D702F #326543 #E3EEDC #845318 #F5E9CC #A92822 #F6DEDA #665D50 #EDE7DD',
  })
  ctx.theme('ext-lantern-night', {
    styles: {
      sidebar: {
        background: 'linear-gradient(160deg,#42272c,#2a2329 40%,#211b21)',
        'border-block-start': '2px solid #a8834c',
      },
      breadcrumb: {
        background: 'linear-gradient(90deg,#39272c,#2a2329)',
        'border-block-end': '1px solid #96723f',
      },
      breadcrumbDecoration: {
        width: '66px',
        height: '24px',
        'background-image':
          'radial-gradient(ellipse 8px 7px at 12px 12px,#f4bd62 15%,#df6954 60%,#a63a32 99%,transparent),radial-gradient(ellipse 8px 7px at 38px 9px,#f4bd62 15%,#df6954 60%,#a63a32 99%,transparent),linear-gradient(#bd8a35,#bd8a35),linear-gradient(#bd8a35,#bd8a35)',
        'background-size': '100% 100%,100% 100%,1px 23px,1px 20px',
        'background-repeat': 'no-repeat',
        'background-position': '0 0,0 0,12px 0,38px 0',
      },
      card: { 'border-color': '#65503c' },
    },
    name: '元宵灯市',
    mode: 'dark',
    dots: '#F3BE61 #DF6954 #36282C',
    colors:
      '#211B21 #2A2329 #352A2E #291F24 #FAEBD9 #D7C1AE #B19B91 #F6C36E #F4BD62 #382511 #4D3932 #F08B66 #A5D597 #293B2A #F2C56D #453825 #FF9C91 #4C292B #B9A8A0 #373035',
  })
}
