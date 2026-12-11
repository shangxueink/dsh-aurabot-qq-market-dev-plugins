import React from 'react'
declare const call: (
  path: string,
) => Promise<{ loggedIn?: boolean; name?: string; uid?: string; ok?: boolean; message?: string }>
export default function Panel({
  running = true,
  toast,
}: {
  running?: boolean
  toast(message: string, kind?: string): void
}) {
  const [account, setAccount] = React.useState('')
  async function check() {
    try {
      const result = await call('/account')
      if (result.ok === false) throw Error(result.message || '读取账号失败')
      setAccount(result.loggedIn ? `${result.name} · ${result.uid}` : '匿名浏览')
    } catch (err) {
      toast(String(err), 'err')
    }
  }
  return (
    <ui.Card title="B 站账号" desc={account || undefined}>
      <ui.Btn disabled={!running} onClick={check}>
        检查登录
      </ui.Btn>
    </ui.Card>
  )
}
