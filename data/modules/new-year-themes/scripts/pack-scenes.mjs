import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { lantern } from './lantern.mjs'

const source = process.argv[2]
const assets = new URL('../assets/', import.meta.url)
mkdirSync(assets, { recursive: true })
function sprite(file, x, y, w, h) {
  const webp = execFileSync('ffmpeg', [
    '-loglevel', 'error', '-i', join(source, file + '.png'),
    '-vf', `crop=${w}:${h}:${x}:${y}`, '-frames:v', '1', '-c:v', 'libwebp', '-quality', '94',
    '-f', 'webp', 'pipe:1',
  ])
  return `<image width="${w}" height="${h}" href="data:image/webp;base64,${webp.toString('base64')}"/>`
}
function save(name, content) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1478 1064">${content}</svg>\n`
  writeFileSync(new URL(name + '.svg', assets), svg)
}

for (const mode of ['light', 'dark']) {
  save('lantern-' + mode, lantern(mode))
  const spring = 'zhusha-chunlian-' + mode
  const images = source
    ? [sprite(spring, 356, 732, 256, 256), sprite(spring, 700, 684, 778, 380)]
    : readFileSync(new URL('spring-' + mode + '.svg', assets), 'utf8').match(/<image [^>]+\/>/g)
  if (images?.length !== 2) throw Error('缺少春联纸纹和图案')
  const paper = `<defs>
    <pattern id="paper" patternUnits="userSpaceOnUse" width="256" height="256">
      ${images[0]}
    </pattern>
    <g id="print">${images[1]}</g>
    <clipPath id="corner"><path d="M1290 686H1478V620H1290Z"/></clipPath>
    <filter id="flutter" filterUnits="userSpaceOnUse" x="678" y="584" width="2000" height="480" color-interpolation-filters="sRGB">
      <feTurbulence x="678" y="584" width="2000" height="4" type="fractalNoise" baseFrequency=".0033 0" seed="5"/>
      <feTile width="2000" height="480" x="678" y="584"/>
      <feOffset x="678" y="584" width="800" height="480"><animate attributeName="dx" from="0" to="-1140" dur="2.9s"/></feOffset>
      <feColorMatrix type="matrix" values="0 0 0 0 .5  0 1 0 0 0  0 0 0 0 0  0 0 0 0 1" result="folds"/>
      <feDisplacementMap x="678" y="584" width="800" height="480" in="SourceGraphic" in2="folds" xChannelSelector="R" yChannelSelector="G" scale="0">
        <animate attributeName="scale" dur="2.9s" values="0;6;24;46;42;32;18;8;4;0"/>
      </feDisplacementMap>
    </filter>
  </defs>
  <rect width="100%" height="100%" fill="url(#paper)"/>
  <g>
    <set attributeName="filter" to="url(#flutter)" dur="2.9s"/>
    <g clip-path="url(#corner)"><use href="#print" transform="matrix(1 0 -.68 1 903 620)"/></g>
    <use href="#print" x="700" y="684"/>
    <use href="#print" transform="translate(700 1444) scale(1 -1)"/>
  </g>`
  save('spring-' + mode, paper)
}
