import { execFileSync } from 'node:child_process'
import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const root = fileURLToPath(new URL('.', import.meta.url))
const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc')
for (const project of ['tsconfig.json', 'tsconfig.client.json']) {
  execFileSync(process.execPath, [tsc, '-p', project], { cwd: root, stdio: 'inherit' })
}

// AuraBot invokes the bundle as a function body with React, ui and call in scope.
const { profileSchema } = await import('./lib/config.js')
await build({
  define: { PROFILE_FIELDS: JSON.stringify(profileSchema.toSettings()), PROFILE_DEFAULTS: JSON.stringify(profileSchema.defaults()) },
  absWorkingDir: root,
  entryPoints: ['client/client.ts'],
  outfile: 'dist/panel.js',
  bundle: true,
  alias: { react: '../../scripts/host-react.js' },
  format: 'iife',
  globalName: 'AuraPanel',
  footer: { js: 'return AuraPanel.default;' },
  loader: { '.css': 'text' },
  platform: 'browser',
  target: 'es2022',
  charset: 'utf8',
})
