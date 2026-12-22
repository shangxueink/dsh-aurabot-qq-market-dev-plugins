// Applied only to the pinned, SHA-256 verified Stapxs QQ Lite 3.5.2 web release.
// Keep these helpers self-contained: their source is embedded into the browser module.
export function searchKeys(pinyin, text) {
  // compact:true builds the full Cartesian product before it returns. Limit the
  // alternatives at every syllable, including repeated polyphonic characters.
  const input = String(text).slice(0, 128)
  function keys(style) {
    let result = ['']
    for (const readings of pinyin(input, { style, heteronym: true, compact: false })) {
      const next = new Set()
      outer: for (const prefix of result) {
        for (const syllable of readings) {
          next.add(prefix + syllable.toLowerCase())
          if (next.size === 16) break outer
        }
      }
      result = [...next]
    }
    return result
  }
  return { main: keys('normal'), short: keys('first_letter') }
}

export function scheduleList(refresh) {
  let timer
  return () => {
    if (timer !== undefined) return
    timer = setTimeout(() => {
      timer = undefined
      refresh()
    }, document.hidden ? 500 : 80)
  }
}

export function previewQueue(request) {
  const pending = new Map()
  let timer
  function flush() {
    timer = undefined
    let count = 0
    for (const [id, contact] of pending) {
      pending.delete(id)
      request(contact)
      if (++count === 8) break
    }
    if (pending.size) timer = setTimeout(flush, 120)
  }
  function enqueue(contact) {
    pending.set(contact.user_id ?? contact.group_id, contact)
    if (timer === undefined) timer = setTimeout(flush, 0)
  }
  enqueue.reset = () => {
    clearTimeout(timer)
    timer = undefined
    pending.clear()
  }
  return enqueue
}

export function optimizeWeb(source) {
  function patch(from, to) {
    const index = source.indexOf(from)
    if (index < 0 || index !== source.lastIndexOf(from)) {
      throw Error('WebQQ 性能补丁不匹配，请检查上游版本：' + from.slice(0, 65))
    }
    source = source.slice(0, index) + to + source.slice(index + from.length)
  }

  // No layout timer or remote dictionary download on the login screen.
  patch('Pu($(document.getElementById("login-wave"))),', '')
  patch('Tu();const Wo=', 'const Wo=')
  patch(
    '{main:e.pinyin(t,{heteronym:!0,compact:!0,style:"normal"}).map(i=>i.join("").toLowerCase()),short:e.pinyin(t,{heteronym:!0,compact:!0,style:"first_letter"}).map(i=>i.join("").toLowerCase())}',
    '(' + searchKeys + ')(e,t)',
  )
  patch('Math.min(e+100,t.length)', 'Math.min(e+24,t.length)')
  patch('Ii()?Ia(r):Au(r),vr(r)', 'Au(r),vr(r)')

  // The pinned bundle calls os() both on each message and from its Vue watcher.
  // Only coalesce presentation. Events, unread counters and history stay synchronous.
  patch('function os(){const t=vt(),e=ot(),i=Sm()',
    'const os=(' + scheduleList + ')(webqqRefresh);function webqqRefresh(){const t=vt(),e=ot(),i=Sm()')
  // Vue 3.5 resumes a paused watcher with the latest pending changes. Avoid a
  // deep traversal of the entire contact map for every socket frame in a burst.
  patch(',ut(()=>O.baseOnMsgList,()=>{if(C.isDesktop())',
    ';const webqqWatch=ut(()=>O.baseOnMsgList,()=>{webqqWatch.pause();setTimeout(()=>webqqWatch.resume(),80);if(C.isDesktop())')
  // TransitionGroup measures every old and new row even when the pane is hidden.
  patch('Q8={class:"friend-view"}', `WebQQList=Be({
    inheritAttrs:false,
    setup(props,{attrs,slots}) {
      return () => n('div',{id:attrs.id,class:attrs.class,style:attrs.style},slots.default())
    }
  }),Q8={class:"friend-view"}`)
  for (const id of ['message-list-body', 'group-assist-message-list-body']) {
    patch('b(An,{id:"' + id + '",name:"onmsg"', 'b(WebQQList,{id:"' + id + '",name:"onmsg"')
  }

  // Keep full messages for the conversation, but avoid laying out long previews or
  // decoding full-size avatars for every offscreen row.
  patch('class:X("friend-body"+', 'style:{contentVisibility:"auto",containIntrinsicHeight:"auto 54px"},class:X("friend-body"+')
  patch('t.data.longNick??"":t.data.raw_msg)', 't.data.longNick??"":String(t.data.raw_msg??"").slice(0,128))')
  patch('src:t.data.user_id?"https://q1.qlogo.cn/g?b=qq&s=0&nk="+t.data.user_id:"https://p.qlogo.cn/gh/"+t.data.group_id+"/"+t.data.group_id+"/0"',
    'decoding:"async",src:t.data.user_id?"https://q1.qlogo.cn/g?b=qq&s=100&nk="+t.data.user_id:"https://p.qlogo.cn/gh/"+t.data.group_id+"/"+t.data.group_id+"/100"')
  // Pinia already uses assignment on chat switch. Avoid turning a full history
  // into one function argument per message (V8's argument limit).
  patch('e.messageList.splice(0,e.messageList.length,...t)', 'e.messageList=t')

  // Limit one-message preview requests on login. Cancel stale work on disconnect.
  patch('function va(t){const e=Ue()', 'const va=(' + previewQueue + ')(webqqHistory);function webqqHistory(t){const e=Ue()')
  patch('Ki(),hr.reset(),t)', 'Ki(),hr.reset(),va.reset(),t)')
  patch('static onclose(e,i,s,o){const', 'static onclose(e,i,s,o){va.reset();hr.reset();const')
  patch('s.userList.forEach(_=>{_.always_top&&va(_)})', 'va(f)')
  for (const id of ['user_id', 'group_id']) {
    patch('r=r.filter((l,c,m)=>m.findIndex(g=>g.' + id + '==l.' + id + ')==c)',
      'r=r.filter((seen=>l=>{const id=String(l.' + id + ');return !seen.has(id)&&seen.add(id)})(new Set))')
  }
  patch(
    'l=l.filter((m,g,f)=>f.findIndex(h=>h.user_id==m.user_id)==g),l.forEach(m=>{const g=s.userList.find(f=>f.user_id==m.user_id||f.group_id==m.user_id);g&&(s.baseOnMsgList.set(Number(m.user_id),g),va(g))})',
    `const contacts=new Map(s.userList.map(item=>[es(item),item]))
    for(const item of l){
      const id=Number(item.user_id),contact=contacts.get(id)
      if(!contact)continue
      contacts.delete(id)
      s.baseOnMsgList.set(id,contact)
      va(contact)
    }`,
  )
  return source
}
