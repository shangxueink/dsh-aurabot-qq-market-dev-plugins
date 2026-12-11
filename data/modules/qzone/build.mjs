import { execFileSync } from 'node:child_process'
import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { schemaDefaults, schemaToSettings } from '@aurabot/plugin-api'

const root = fileURLToPath(new URL('.', import.meta.url))
const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc')
for (const project of ['tsconfig.json', 'tsconfig.client.json']) {
  execFileSync(process.execPath, [tsc, '-p', project], { cwd: root, stdio: 'inherit' })
}

await build({
  absWorkingDir: root,
  entryPoints: ['src/space-api.ts'],
  outfile: 'lib/space-api.js',
  bundle: true,
  external: ['./web-session.js'],
  platform: 'node',
  format: 'esm',
  target: 'es2022',
  minifyWhitespace: true,
  legalComments: 'none',
})

const { profileSchema } = await import('./lib/config.js')
await build({
  define: {
    PROFILE_FIELDS: JSON.stringify(schemaToSettings(profileSchema)),
    PROFILE_DEFAULTS: JSON.stringify(schemaDefaults(profileSchema)),
  },
  absWorkingDir: root,
  entryPoints: ['client/client.ts'],
  outfile: 'dist/panel.js',
  bundle: true,
  alias: { react: '../../../scripts/host-react.js' },
  format: 'iife',
  globalName: 'AuraPanel',
  footer: { js: 'return AuraPanel.default;' },
  loader: { '.css': 'text' },
  platform: 'browser',
  target: 'es2022',
  charset: 'utf8',
  minifyWhitespace: true,
  legalComments: 'none',
})
