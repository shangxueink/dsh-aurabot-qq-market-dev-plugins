interface Palette { name: string; mode: 'light' | 'dark'; colors: string; dots: string }
interface Context { theme(id: string, palette: Palette): () => void }

export const name = '新年配色方案'

export function apply(ctx: Context) {
  ctx.theme('ext-spring-couplets', {
    name: '朱砂春联', mode: 'light', dots: '#AD3025 #BD8A35 #FFF5DE',
    colors: '#F7F0E2 #FBF6EC #FFFDF8 #F1E6D4 #30231C #635046 #786559 #992C25 #A33328 #FFFFFF #F6DDD3 #9D702F #326543 #E3EEDC #845318 #F5E9CC #A92822 #F6DEDA #665D50 #EDE7DD',
  })
  ctx.theme('ext-lantern-night', {
    name: '元宵灯市', mode: 'dark', dots: '#F3BE61 #DF6954 #36282C',
    colors: '#211B21 #2A2329 #352A2E #291F24 #FAEBD9 #D7C1AE #B19B91 #F6C36E #F4BD62 #382511 #4D3932 #F08B66 #A5D597 #293B2A #F2C56D #453825 #FF9C91 #4C292B #B9A8A0 #373035',
  })
}
