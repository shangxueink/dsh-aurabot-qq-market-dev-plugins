const series = (count, render) => Array.from({ length: count }, (_, i) => render(i)).join('\n')
const rib = k => `M${46 * k} -158 C${255 * k} -148 ${255 * k} 146 ${46 * k} 158`
const body = rib(-1) + 'H46 C255 146 255 -148 46 -158Z'

function silk() {
  const ribs = [-1, -.875, -.59, -.21, .21, .59, .875, 1]
  return series(ribs.length - 1, i => {
    const a = ribs[i], b = ribs[i + 1]
    const panel = rib(a) + `H${46 * b} C${255 * b} 146 ${255 * b} -148 ${46 * b} -158Z`
    return `<path d="${panel}" fill="url(#fold)"/>`
  }) + '<g fill="none" stroke-linecap="round">' + ribs.map(k =>
    `<path d="${rib(k)}" stroke="#ffefd0" stroke-width="3" opacity=".58"/>
    <path d="${rib(k)}" stroke="url(#bamboo)" stroke-width="${Math.abs(k) > .8 ? 1.2 : 2}"/>`
  ).join('\n') + '</g>'
}

function collar() {
  return `<path d="M-52 2C-52 -19 52 -19 52 2V18H-52Z" fill="url(#brass)" stroke="#ba6322"/>
    <path d="M-52 3C-52 -17 52 -17 52 3V15C52 -4 -52 -4 -52 15Z" fill="#6c2c0d" opacity=".62"/>
    <g stroke="#ffda87" stroke-width="1.2" fill="none">
      ${series(9, i => {
        const x = (i - 4) * 11
        return `<path transform="translate(${x} ${-5 + 9 * x * x / 2500}) rotate(${x * .45})" d="M-5 2Q0 -7 5 2Q0 8 -5 2ZM-1 1H1"/>`
      })}
    </g>
    <ellipse cy="17" rx="52" ry="11" fill="url(#base)" stroke="url(#brass)" stroke-width="2.5"/>
    <ellipse cy="17" rx="8" ry="4" fill="url(#brass)" stroke="#944410"/>`
}

const duration = '5.6s'
const samples = (render) => Array.from({ length: 65 }, (_, i) => render(i / 64)).join(';')
const gust = t => t <= 0 || t >= 1 ? 0 : Math.sin(Math.PI * t) ** 2 * (1 - t) * 2.4
function swing(y, amplitude, cycles, delay = 0) {
  const values = samples(time => {
    const t = (time - delay) / (1 - delay)
    const angle = amplitude * gust(t) * Math.sin(t * Math.PI * 2 * cycles)
    return `${angle.toFixed(3)} 0 ${y}`
  })
  return `<animateTransform attributeName="transform" type="rotate" dur="${duration}" values="${values}"/>`
}

function threads() {
  return series(6, i => {
    const curve = time => {
      const drift = (depth, amount) => {
        const t = (time - .044 - .075 * depth) / .88
        const phase = t * (5.25 + i * .11) * Math.PI * 2 - i * .16
        return (amount * gust(t) * (Math.sin(phase) + .32 * Math.sin(phase * .52))).toFixed(1)
      }
      return `M0 0C${drift(.1, 4)} 24 ${drift(.5, 23)} 49 ${drift(1, 49)} 87`
    }
    return `<path id="thread${i}" d="${curve(0)}"><animate attributeName="d" dur="${duration}" values="${samples(curve)}"/></path>`
  })
}

function fringe() {
  const shades = ['#ad3926', '#ff8b52', '#ffba75', '#dc422a', '#ff6137', '#ffce89']
  return series(36, i => {
    const side = i / 35 * 2 - 1
    const spread = side * 8 + Math.sin(i * 37) * 1.2
    return `<use href="#thread${i % 6}" transform="translate(${(side * 6.5).toFixed(1)} 228) skewX(${spread.toFixed(1)})"
      stroke="${shades[i % 6]}" stroke-width="${i % 3 === 0 ? 2.8 : 1.75}"/>`
  })
}

export function lantern(mode) {
  const dark = mode === 'dark'
  return `<defs>
  <radialGradient id="glow">
    <stop stop-color="#ffce75" stop-opacity="${dark ? .64 : .56}"/>
    <stop offset=".44" stop-color="#ffb752" stop-opacity="${dark ? .26 : .25}"/>
    <stop offset=".74" stop-color="#fc9543" stop-opacity=".09"/>
    <stop offset="1" stop-color="#ff9545" stop-opacity="0"/>
  </radialGradient>
  <radialGradient id="paper" cx=".5" cy=".57" r=".59">
    <stop stop-color="#fffcd7"/><stop offset=".34" stop-color="#ffdb8a"/>
    <stop offset=".68" stop-color="#ffac60"/><stop offset=".87" stop-color="#e58942"/>
    <stop offset="1" stop-color="#a54b20"/>
  </radialGradient>
  <linearGradient id="fold">
    <stop stop-color="#913809" stop-opacity=".21"/><stop offset=".18" stop-color="#fff5ca" stop-opacity=".06"/>
    <stop offset=".5" stop-color="#fffae0" stop-opacity=".2"/><stop offset=".85" stop-color="#fff2bd" stop-opacity=".08"/>
    <stop offset="1" stop-color="#b9540a" stop-opacity=".14"/>
  </linearGradient>
  <linearGradient id="bamboo" x2="0" y2="1">
    <stop stop-color="#8b380f"/><stop offset=".48" stop-color="#df7b23"/>
    <stop offset=".72" stop-color="#e49332"/><stop offset="1" stop-color="#a84919"/>
  </linearGradient>
  <linearGradient id="brass">
    <stop stop-color="#9d4615"/><stop offset=".16" stop-color="#f9ac44"/><stop offset=".36" stop-color="#fff1ad"/>
    <stop offset=".54" stop-color="#df8d32"/><stop offset=".74" stop-color="#ffe999"/>
    <stop offset="1" stop-color="#954111"/>
  </linearGradient>
  <radialGradient id="base" cy=".94" r=".83">
    <stop stop-color="#ffbe58"/><stop offset="1" stop-color="#75300e"/>
  </radialGradient>
  <radialGradient id="jade" cx=".33" cy=".24" r=".8">
    <stop stop-color="#f5ffda"/><stop offset=".29" stop-color="#b9d796"/>
    <stop offset=".74" stop-color="#76a776"/><stop offset="1" stop-color="#306758"/>
  </radialGradient>
  <linearGradient id="cord" x2="0" y2="1">
    <stop stop-color="#e1994a" stop-opacity="0"/><stop offset="1" stop-color="#ffbd62"/>
  </linearGradient>
  <pattern id="weave" width="11" height="19" patternUnits="userSpaceOnUse" patternTransform="rotate(9)">
    <path d="M1 0V19M5 6v10M8 0v7m0 2v10" stroke="#fff4bc" stroke-opacity=".2" stroke-width=".7"/>
    <path d="M3 2v13M6 10v8M10 0v19" stroke="#a54110" stroke-opacity=".1" stroke-width=".65"/>
  </pattern>
  <g id="cloud" fill="#ffcf80" fill-opacity=".25" stroke="#b95217" stroke-width="1.2" stroke-linejoin="round">
    <path d="M-4 10C-17 16 -29 10 -28 1S-10 -12 -4 -6C-3 -17 11 -21 22 -17C31 -14 30 -5 24 -2C39 -9 53 -2 51 6C50 14 35 17 29 12Q26 22 9 20C0 19 -2 31 17 33C40 35 48 28 61 39Q67 46 78 44Q62 51 53 44C45 37 28 42 16 41C-9 40 -16 21 -4 10Z"/>
    <path d="M-4 10C6 3 -7 -4 -14 2S-7 12 -7 6M24 -2C16 5 5 0 9 -6S19 -7 16 -4M29 12Q31 3 39 6Q43 11 37 10M-4 19C-4 7 17 15 19 6" fill="none"/>
  </g>
  <g id="collar">${collar()}</g>
  ${threads()}
</defs>
<g transform="translate(1256 767)">
  <g>
  ${swing(-449, 2.45, 2.15)}
  <ellipse cy="37" rx="485" ry="417" fill="url(#glow)"/>
  <g opacity="${dark ? 1 : .51}">
    <rect x="-2" y="-449" width="4" height="258" fill="url(#cord)"/>
    <path d="M0 -180C-21 -200 21 -200 0 -180Z" stroke="url(#brass)" stroke-width="3" fill="none"/>
    <use href="#collar" transform="translate(0 -154) scale(1 -1)"/>
    <path d="${body}" fill="url(#paper)"/>
    <path d="${body}" fill="url(#weave)"/>
    <use href="#cloud" transform="translate(-118 -3) rotate(-12) scale(.85)" opacity=".72"/>
    <use href="#cloud" transform="translate(107 -48) scale(-.56 .56)" opacity=".48"/>
    ${silk()}
    <use href="#collar" y="155"/>
    <g>
    ${swing(172, 6.5, 3.25, .055)}
    <path d="M0 172V228" stroke="#db8c36" stroke-width="3"/>
    <path d="M0 177Q-6 182 0 187Q6 182 0 177" fill="url(#brass)" stroke="#a55613"/>
    <circle cy="199" r="12" fill="url(#jade)" stroke="#ffdb85" stroke-width=".9"/>
    <ellipse cx="-4" cy="194" rx="2.6" ry="1.6" fill="#fffde5" opacity=".8"/>
    <g fill="none">${fringe()}</g>
    <rect x="-6" y="211" width="12" height="8" fill="url(#brass)" rx="3"/>
    <path d="M-6 218H6L8 230Q0 233 -8 230Z" fill="url(#brass)" stroke="#b25b1b"/>
    <path d="M-6 222H6M-7 226H7" stroke="#a75615"/>
    </g>
  </g>
  </g>
</g>`
}
