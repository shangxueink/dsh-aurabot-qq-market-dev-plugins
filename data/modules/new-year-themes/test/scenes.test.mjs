import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { apply } from '../lib/index.js'

const themes = new Map()
const routes = new Map()
const id = 'new-year-themes'
apply({
  id, instanceId: id, pluginDir: fileURLToPath(new URL('../', import.meta.url)),
  theme(key, theme) { themes.set(key, theme) },
  server: {
    get(path, handler) { routes.set('/ext/' + id + path, handler) },
    send(res, code, body, type) {
      assert.equal(code, 200)
      assert.equal(type, 'image/svg+xml')
      res.svg = body.toString()
    },
  },
})

async function svg(path) {
  const res = { setHeader() {} }
  await routes.get(path)({}, res)
  return res.svg
}

for (const key of ['ext-lantern-night', 'ext-spring-couplets']) {
  const theme = themes.get(key)
  for (const variant of [theme, theme.alternate]) {
    test(key + ' ' + variant.mode + ' has a still background and a single gust', async () => {
      const still = await svg(variant.scene)
      const moving = await svg(variant.idleScene)
      assert.doesNotMatch(still, /<(?:set|animate\w*)\b/)
      assert.doesNotMatch(moving, /indefinite/)
      if (key === 'ext-lantern-night') {
        const swings = [...moving.matchAll(/<animateTransform [^>]*values="([^"]+)"/g)]
        assert.equal(swings.length, 2)
        const curves = [...moving.matchAll(/<animate attributeName="d" [^>]*values="([^"]+)"/g)]
        assert.ok(curves.length)
        for (const [, frames] of [...swings, ...curves]) {
          const values = frames.split(';')
          assert.equal(values[0], values.at(-1))
          assert.ok(new Set(values).size > 2)
        }
      } else {
        assert.match(moving, /<set attributeName="filter"/)
        assert.match(moving, /<animate attributeName="dx"/)
        assert.match(moving, /<animate attributeName="scale" [^>]*values="0;[^"]+;0"/)
      }
    })
  }
}
