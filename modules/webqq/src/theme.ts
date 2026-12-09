function receiveTheme() {
  if (window === parent) return
  const mapping = {
    'color-main': 'accFill',
    'color-bg': 'canvas',
    'color-font': 'ink',
    'color-font-1': 'sub',
    'color-font-2': 'sub',
    'color-font-r': 'accInk',
    'color-font-1-r': 'accInk',
    'color-card': 'surface',
    'color-card-1': 'panel',
    'color-card-2': 'sunk',
    'color-green': 'ok',
    'color-yellow': 'warn',
    'color-red': 'err',
    'color-bg-yellow': 'warnBg',
  }
  window.addEventListener('message', (event) => {
    const theme = event.data
    if (event.source !== parent || theme?.type !== 'aurabot:theme' || !theme.colors) return
    if (document.referrer && event.origin !== new URL(document.referrer).origin) return
    const declarations = []
    for (const [name, key] of Object.entries(mapping)) {
      const hex = theme.colors[key]
      if (typeof hex !== 'string' || !/^#[0-9a-f]{6}$/i.test(hex)) return
      declarations.push('--' + name + ':' + hex + '!important')
      const rgb = hex
        .slice(1)
        .match(/../g)!
        .map((v) => parseInt(v, 16))
      declarations.push('--' + name + '-rgb:' + rgb.join(',') + '!important')
    }
    const dark = theme.mode === 'dark'
    const root = document.documentElement
    root.dataset.scheme = String(theme.scheme)
    root.style.colorScheme = dark ? 'dark' : 'light'
    let sheet = document.getElementById('aurabot-webqq-theme')
    if (!sheet) {
      sheet = document.createElement('style')
      sheet.id = 'aurabot-webqq-theme'
      document.head.append(sheet)
    }
    sheet.textContent =
      ':root,body,#app{' +
      declarations.join(';') +
      '}body{background-color:var(--color-bg)!important;color:var(--color-font)!important}'
  })
}
export const themeScript = '(' + receiveTheme.toString() + ')()'
