import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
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
  if (!source) continue
  const spring = 'zhusha-chunlian-' + mode
  const paper = `<defs>
    <pattern id="paper" patternUnits="userSpaceOnUse" width="256" height="256">
      ${sprite(spring, 356, 732, 256, 256)}
    </pattern>
    <g id="print">${sprite(spring, 700, 684, 778, 380)}</g>
    <clipPath id="corner"><path d="M1290 686H1478V620H1290Z"/></clipPath>
  </defs>
  <rect width="100%" height="100%" fill="url(#paper)"/>
  <g clip-path="url(#corner)"><use href="#print" transform="matrix(1 0 -.68 1 903 620)"/></g>
  <use href="#print" x="700" y="684"/>`
  save('spring-' + mode, paper)
}
