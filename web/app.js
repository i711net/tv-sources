/* 网页版播放器：读取同站点的 channels.json / config.json */
(() => {
  'use strict'
  const $ = (id) => document.getElementById(id)
  const video = $('video')
  const IS_HTTPS = location.protocol === 'https:'
  const FAV_GROUP = '★ 收藏'

  const store = {
    get(k, d) { try { const v = localStorage.getItem('tv:' + k); return v == null ? d : JSON.parse(v) } catch { return d } },
    set(k, v) { try { localStorage.setItem('tv:' + k, JSON.stringify(v)) } catch { /* 无痕模式等 */ } },
  }

  const state = {
    groups: [],
    group: store.get('group', ''),
    query: '',
    onlyWeb: store.get('onlyWeb', true),
    favs: new Set(store.get('favs', [])),
    current: null,     // { channel, group }
    lineIndex: 0,
    tried: new Set(),
    hls: null,
    stallTimer: null,
  }

  // ---------- 线路能否在浏览器里播 ----------
  function webReason(line) {
    if (IS_HTTPS && /^http:/i.test(line.url)) return '仅App：http 地址，浏览器会拦截'
    if (line.referrer || line.ua) return '仅App：需要特定请求头'
    if (!/^https?:/i.test(line.url)) return '仅App：非网页协议'
    if (/\.(flv|ts)(\?|$)/i.test(line.url)) return '仅App：格式浏览器不支持'
    return ''
  }
  const webOk = (line) => !webReason(line)
  const channelWebOk = (ch) => ch.lines.some(webOk)
  const chKey = (group, ch) => `${group}|${ch.name}`

  // ---------- 载入数据 ----------
  async function load() {
    try {
      const [data, cfg] = await Promise.all([
        fetch('channels.json', { cache: 'no-cache' }).then((r) => r.json()),
        fetch('config.json', { cache: 'no-cache' }).then((r) => r.json()).catch(() => null),
      ])
      state.groups = data.groups || []
      $('siteName').textContent = data.name || '电视直播'
      document.title = data.name || '电视直播'
      const t = new Date(data.updatedAt)
      if (!isNaN(t)) $('updated').textContent = `更新于 ${t.toLocaleString('zh-CN', { hour12: false })}`
      if (cfg) applyConfig(cfg)
    } catch (e) {
      $('overlayText').textContent = '频道列表加载失败，请稍后刷新'
      return
    }
    $('onlyWeb').checked = state.onlyWeb
    if (!groupNames().includes(state.group)) state.group = groupNames()[state.favs.size ? 1 : 0] || ''
    renderGroups()
    renderChannels()
    const last = store.get('last', null)
    if (last) {
      const g = state.groups.find((x) => x.group === last.group)
      const ch = g?.channels.find((c) => c.name === last.name)
      if (ch) select(last.group, ch, false)
    }
  }

  function applyConfig(cfg) {
    if (cfg.announcement) { $('notice').textContent = cfg.announcement; $('notice').hidden = false }
    const u = cfg.urls || {}
    $('urlFongmi').textContent = u.fongmi || ''
    $('urlM3u').textContent = u.m3u || ''
    $('urlTxt').textContent = u.txt || ''
    $('urlMirror').textContent = u.mirrorM3u || ''
  }

  // ---------- 分组 / 频道列表 ----------
  function groupNames() {
    const names = state.groups.map((g) => g.group)
    return state.favs.size ? [FAV_GROUP, ...names] : names
  }

  function channelsOf(groupName) {
    if (groupName === FAV_GROUP) {
      const out = []
      for (const g of state.groups) for (const ch of g.channels) if (state.favs.has(chKey(g.group, ch))) out.push({ group: g.group, ch })
      return out
    }
    const g = state.groups.find((x) => x.group === groupName)
    return g ? g.channels.map((ch) => ({ group: g.group, ch })) : []
  }

  function visibleChannels() {
    let list
    const q = state.query.trim().toLowerCase()
    if (q) {
      list = []
      for (const g of state.groups) for (const ch of g.channels) if (ch.name.toLowerCase().includes(q)) list.push({ group: g.group, ch })
    } else {
      list = channelsOf(state.group)
    }
    const total = list.length
    if (state.onlyWeb) list = list.filter((x) => channelWebOk(x.ch))
    $('hiddenCount').textContent = total - list.length ? `隐藏 ${total - list.length} 个` : ''
    return list
  }

  function renderGroups() {
    const box = $('groups')
    box.innerHTML = ''
    for (const name of groupNames()) {
      const b = document.createElement('button')
      const count = channelsOf(name).filter((x) => !state.onlyWeb || channelWebOk(x.ch)).length
      b.innerHTML = `${esc(name)}<b>${count}</b>`
      b.className = name === state.group && !state.query ? 'on' : ''
      b.onclick = () => {
        state.group = name
        state.query = ''
        $('search').value = ''
        store.set('group', name)
        renderGroups()
        renderChannels()
      }
      box.appendChild(b)
    }
  }

  function renderChannels() {
    const ul = $('channels')
    ul.innerHTML = ''
    const list = visibleChannels()
    if (!list.length) {
      ul.innerHTML = `<li class="empty">${state.query ? '没有找到这个频道' : state.onlyWeb ? '这个分组的频道都只能在电视 App 里播放<br>可以取消上面的勾选查看' : '这个分组没有频道'}</li>`
      return
    }
    const frag = document.createDocumentFragment()
    for (const { group, ch } of list) {
      const li = document.createElement('li')
      const best = ch.lines[0]?.state || 'unknown'
      const sub = [state.query ? group : '', `${ch.lines.length} 条线路`].filter(Boolean).join(' · ')
      li.innerHTML = `
        <span class="ico">${ch.logo ? `<img loading="lazy" src="${attrEsc(ch.logo)}" alt="" referrerpolicy="no-referrer" onerror="this.remove()">` : esc(ch.name.slice(0, 2))}</span>
        <span class="nm"><div>${esc(ch.name)}</div><small>${esc(sub)}</small></span>
        <span class="dot ${best}" title="${stateText(best)}"></span>`
      if (state.current && state.current.channel === ch) li.classList.add('on')
      li.onclick = () => select(group, ch, true)
      frag.appendChild(li)
    }
    ul.appendChild(frag)
  }

  function stateText(s) {
    return { ok: '最近一次检测可用', unsure: '检测不确定（可能限制海外访问）', dead: '最近检测失败', unknown: '未检测' }[s] || ''
  }

  // ---------- 选台 / 播放 ----------
  function select(group, ch, userAction) {
    state.current = { channel: ch, group }
    state.tried = new Set()
    store.set('last', { group, name: ch.name })
    const first = ch.lines.findIndex(webOk)
    state.lineIndex = first >= 0 ? first : 0
    renderNow()
    renderChannels()
    play()
    if (userAction && window.matchMedia('(max-width: 860px)').matches) window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  function renderNow() {
    const cur = state.current
    if (!cur) return
    const { channel: ch, group } = cur
    $('nowName').textContent = ch.name
    $('nowMeta').textContent = `${group} · ${ch.lines.length} 条线路`
    const img = $('nowLogo')
    if (ch.logo) { img.src = ch.logo; img.hidden = false; img.onerror = () => { img.hidden = true } } else img.hidden = true
    const fav = $('btnFav')
    fav.hidden = false
    fav.textContent = state.favs.has(chKey(group, ch)) ? '★' : '☆'

    const box = $('lines')
    box.innerHTML = ''
    ch.lines.forEach((ln, i) => {
      const b = document.createElement('button')
      const reason = webReason(ln)
      const bits = [ln.quality, ln.manual ? '自建' : '', ln.tags.includes('Geo-blocked') ? '限地区' : '', ln.tags.includes('Not 24/7') ? '非全天' : ''].filter(Boolean)
      b.innerHTML = `<span class="dot ${ln.state}"></span>线路 ${i + 1}${bits.length ? ` <small>${esc(bits.join(' · '))}</small>` : ''}`
      b.title = reason || stateText(ln.state)
      if (reason) b.classList.add('na')
      if (i === state.lineIndex) b.classList.add('on')
      b.onclick = () => { state.lineIndex = i; state.tried = new Set(); renderNow(); play() }
      box.appendChild(b)
    })
  }

  function overlay(text, loading) {
    const o = $('overlay')
    if (text == null) { o.classList.add('hide'); return }
    o.classList.remove('hide')
    $('spinner').hidden = !loading
    $('overlayText').innerHTML = text
  }

  function stop() {
    clearTimeout(state.stallTimer)
    if (state.hls) { state.hls.destroy(); state.hls = null }
    video.removeAttribute('src')
    video.load()
  }

  function play() {
    stop()
    const ch = state.current.channel
    const line = ch.lines[state.lineIndex]
    state.tried.add(state.lineIndex)
    const reason = webReason(line)
    if (reason) return failover(reason.replace('仅App：', '这条线路') + '，请在电视 App 里观看')

    overlay(`正在打开 ${esc(ch.name)} · 线路 ${state.lineIndex + 1}`, true)
    state.stallTimer = setTimeout(() => failover('连接超时'), 15000)

    if (window.Hls && Hls.isSupported()) {
      const hls = new Hls({ enableWorker: true, lowLatencyMode: false, manifestLoadingTimeOut: 12000 })
      state.hls = hls
      hls.on(Hls.Events.ERROR, (_, d) => {
        if (!d.fatal) return
        if (d.type === Hls.ErrorTypes.MEDIA_ERROR) { hls.recoverMediaError(); return }
        failover(d.details === 'manifestLoadError' ? '无法读取（可能是跨域限制或源已失效）' : '播放出错')
      })
      hls.loadSource(line.url)
      hls.attachMedia(video)
    } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = line.url
    } else {
      return failover('浏览器不支持这种直播格式')
    }
    video.play().catch(() => {})
  }

  function failover(why) {
    stop()
    const ch = state.current.channel
    const next = ch.lines.findIndex((ln, i) => !state.tried.has(i) && webOk(ln))
    if (next >= 0) {
      overlay(`线路 ${state.lineIndex + 1}：${esc(why)}<br>正在换到线路 ${next + 1}…`, true)
      state.lineIndex = next
      renderNow()
      setTimeout(play, 800)
    } else {
      overlay(`${esc(why)}<br>${ch.lines.length > 1 ? '所有能在网页播放的线路都试过了。' : ''}可以换个频道，或在电视 App 里观看`, false)
    }
  }

  video.addEventListener('playing', () => { clearTimeout(state.stallTimer); overlay(null) })
  video.addEventListener('error', () => { if (!state.hls && state.current) failover('播放失败') })

  // ---------- 交互 ----------
  $('search').addEventListener('input', (e) => { state.query = e.target.value; renderGroups(); renderChannels() })
  $('onlyWeb').addEventListener('change', (e) => { state.onlyWeb = e.target.checked; store.set('onlyWeb', state.onlyWeb); renderGroups(); renderChannels() })
  $('btnFav').addEventListener('click', () => {
    const cur = state.current
    if (!cur) return
    const k = chKey(cur.group, cur.channel)
    state.favs.has(k) ? state.favs.delete(k) : state.favs.add(k)
    store.set('favs', [...state.favs])
    if (!groupNames().includes(state.group)) state.group = groupNames()[0]
    renderNow(); renderGroups(); renderChannels()
  })
  $('btnSubs').addEventListener('click', () => $('subs').showModal())
  document.querySelectorAll('[data-copy]').forEach((b) => b.addEventListener('click', async () => {
    const text = $(b.dataset.copy).textContent
    try { await navigator.clipboard.writeText(text); b.textContent = '已复制' } catch { b.textContent = '请手动复制' }
    setTimeout(() => { b.textContent = '复制' }, 1500)
  }))

  document.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT' || $('subs').open || !state.current) return
    const list = visibleChannels()
    const i = list.findIndex((x) => x.ch === state.current.channel)
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const n = list[(i + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length]
      if (n) select(n.group, n.ch, false)
    } else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault()
      const lines = state.current.channel.lines
      state.lineIndex = (state.lineIndex + (e.key === 'ArrowRight' ? 1 : -1) + lines.length) % lines.length
      state.tried = new Set()
      renderNow(); play()
    }
  })

  function esc(s) { return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])) }
  function attrEsc(s) { return esc(s) }

  load()
})()
