// 离线构建：data/ + sources/ + site.config.json → dist/
// Cloudflare Pages 的构建命令就是它，不联网、几秒完成。
// 用法：node scripts/build.mjs [--mirror]   --mirror 额外把订阅文件复制到 mirror/（给 jsDelivr 备用线路用）
import { cpSync, rmSync, existsSync } from 'node:fs'
import {
  p, readJson, readText, writeText, writeJson, loadConfig, parseM3u, splitName, baseId,
  qualityRank, lineKey, nowIso,
} from './lib.mjs'

const MIRROR = process.argv.includes('--mirror')
const cfg = loadConfig()
const snapshot = readJson(p('data/channels.json'), { streams: [], updatedAt: '' })
const status = readJson(p('data/status.json'), {})
const rename = readJson(p('sources/rename.json'), {})
const manualParsed = parseM3u(readText(p('sources/manual.m3u')))
const exclude = new Set(
  readText(p('sources/exclude.txt'))
    .split('\n').map((s) => s.trim()).filter((s) => s && !s.startsWith('#')),
)
const rules = cfg.groupRules
  .filter((r) => r.match && r.group)
  .map((r) => ({ re: new RegExp(r.match), group: r.group, from: Array.isArray(r.from) ? r.from : null }))
const dropAfter = Number(cfg.check.dropAfterDeadDays || 3)

function finalName(name) {
  return rename[name] || name
}
function finalGroup(name, group) {
  for (const r of rules) if (r.re.test(name) && (!r.from || r.from.includes(group))) return r.group
  return group
}
function isDropped(url, manual) {
  if (manual && !cfg.check.applyToManual) return false
  const st = status[lineKey(url)]
  return !!st && (st.deadDays || 0) >= dropAfter
}

// ---------- 汇总所有线路 ----------
const lines = []
let order = 0
for (const m of manualParsed.items) {
  const { name, quality, tags } = splitName(m.rawName)
  if (!name) continue
  const n = finalName(name)
  lines.push({
    name: n,
    group: m.group || finalGroup(n, '我的频道'),
    tvgId: baseId(m.tvgId),
    logo: m.logo,
    quality, tags,
    url: m.url, referrer: m.referrer, ua: m.ua,
    manual: true,
    order: order++,
  })
}
for (const s of snapshot.streams) {
  const n = finalName(s.name)
  lines.push({ ...s, name: n, group: finalGroup(n, s.group), manual: false, order: order++ })
}

// ---------- 过滤 ----------
const stats = { excluded: 0, dropped: 0, hidden: 0 }
const filtered = lines.filter((l) => {
  if (exclude.has(l.name) || exclude.has(l.url) || (l.tvgId && exclude.has(l.tvgId))) { stats.excluded++; return false }
  if (isDropped(l.url, l.manual)) { stats.dropped++; return false }
  if (!l.manual && cfg.hideGeoBlocked && l.tags?.includes('Geo-blocked')) { stats.hidden++; return false }
  if (!l.manual && cfg.hideNot247 && l.tags?.includes('Not 24/7')) { stats.hidden++; return false }
  return true
})

// ---------- 按 分组 + 频道名 合并成多线路 ----------
const groups = new Map()
for (const l of filtered) {
  if (!groups.has(l.group)) groups.set(l.group, new Map())
  const g = groups.get(l.group)
  if (!g.has(l.name)) g.set(l.name, { name: l.name, logo: '', tvgId: '', manual: false, order: l.order, lines: [] })
  const ch = g.get(l.name)
  if (!ch.logo && l.logo) ch.logo = l.logo
  if (!ch.tvgId && l.tvgId) ch.tvgId = l.tvgId
  if (l.manual) ch.manual = true
  ch.order = Math.min(ch.order, l.order)
  const st = status[lineKey(l.url)]
  ch.lines.push({
    url: l.url,
    quality: l.quality || '',
    tags: l.tags || [],
    referrer: l.referrer || '',
    ua: l.ua || '',
    manual: !!l.manual,
    state: st?.last || 'unknown',
    lastOk: st?.lastOk || '',
  })
}

const stateRank = { ok: 0, unknown: 1, unsure: 2, dead: 3 }
const collator = new Intl.Collator('zh-Hans-CN', { numeric: true })
const groupIndex = (g) => {
  const i = cfg.groupOrder.indexOf(g)
  return i < 0 ? 999 : i
}
const naturalGroups = new Set(['央视', 'CGTN'])

const result = [...groups.entries()]
  .sort((a, b) => groupIndex(a[0]) - groupIndex(b[0]) || collator.compare(a[0], b[0]))
  .map(([group, chMap]) => {
    const channels = [...chMap.values()]
    channels.sort((a, b) => {
      if (a.manual !== b.manual) return a.manual ? -1 : 1
      if (naturalGroups.has(group) || group === '卫视') return collator.compare(a.name, b.name)
      return a.order - b.order
    })
    for (const ch of channels) {
      ch.lines.sort((a, b) =>
        (b.manual - a.manual) ||
        (stateRank[a.state] - stateRank[b.state]) ||
        (a.tags.length - b.tags.length) ||
        (qualityRank(b.quality) - qualityRank(a.quality)))
      delete ch.order
    }
    return { group, channels }
  })

// ---------- 输出 ----------
rmSync(p('dist'), { recursive: true, force: true })
const epg = [...new Set([...cfg.epg, ...manualParsed.epg])]
const version = nowIso().replace(/[-:T]/g, '').slice(0, 12)
const totalChannels = result.reduce((n, g) => n + g.channels.length, 0)
const totalLines = result.reduce((n, g) => n + g.channels.reduce((m, c) => m + c.lines.length, 0), 0)

// live.m3u —— 电视 App、网页版、其他播放器（APTV / TiviMate / VLC）通用
const m3u = [`#EXTM3U${epg.length ? ` x-tvg-url="${epg.join(',')}"` : ''}`,
  `# ${cfg.siteName} · 生成时间 ${nowIso()} · ${totalChannels} 个频道 / ${totalLines} 条线路`]
for (const { group, channels } of result) {
  for (const ch of channels) {
    for (const ln of ch.lines) {
      const a = [`tvg-name="${ch.name}"`]
      if (ch.tvgId) a.unshift(`tvg-id="${ch.tvgId}"`)
      if (ch.logo) a.push(`tvg-logo="${ch.logo}"`)
      a.push(`group-title="${group}"`)
      m3u.push(`#EXTINF:-1 ${a.join(' ')},${ch.name}`)
      if (ln.referrer) m3u.push(`#EXTVLCOPT:http-referrer=${ln.referrer}`)
      if (ln.ua) m3u.push(`#EXTVLCOPT:http-user-agent=${ln.ua}`)
      m3u.push(ln.url)
    }
  }
}
const m3uText = m3u.join('\n') + '\n'
writeText(p('dist/live.m3u'), m3uText)

// live.txt —— 「频道名,地址#地址」格式，兼容只认 TXT 的老播放器
const txt = []
for (const { group, channels } of result) {
  txt.push(`${group},#genre#`)
  for (const ch of channels) txt.push(`${ch.name},${ch.lines.map((l) => l.url).join('#')}`)
}
writeText(p('dist/live.txt'), txt.join('\n') + '\n')

// live.json —— fongmi/TV（影视）的直播配置，App 里只需要填这一个地址
const mirrorBase = `https://gcore.jsdelivr.net/gh/${cfg.githubRepo}@${cfg.branch}/mirror`
const liveJson = {
  lives: [
    { name: cfg.siteName, url: `${cfg.siteUrl}/live.m3u`, ...(epg.length ? { epg: epg[0] } : {}) },
    { name: `${cfg.siteName}（备用）`, url: `${mirrorBase}/live.m3u`, ...(epg.length ? { epg: epg[0] } : {}) },
  ],
}
writeJson(p('dist/live.json'), liveJson)

// config.json —— App / 网页启动时读取：版本号、公告、更新、各订阅地址
const config = {
  name: cfg.siteName,
  version,
  updatedAt: nowIso(),
  sourcesUpdatedAt: snapshot.updatedAt || '',
  announcement: cfg.announcement || '',
  app: cfg.app || {},
  counts: { channels: totalChannels, lines: totalLines, groups: Object.fromEntries(result.map((g) => [g.group, g.channels.length])) },
  urls: {
    m3u: `${cfg.siteUrl}/live.m3u`,
    txt: `${cfg.siteUrl}/live.txt`,
    fongmi: `${cfg.siteUrl}/live.json`,
    mirrorM3u: `${mirrorBase}/live.m3u`,
    mirrorFongmi: `${mirrorBase}/live.json`,
  },
}
writeJson(p('dist/config.json'), config)

// channels.json —— 网页版播放器用的结构化数据
writeJson(p('dist/channels.json'), { name: cfg.siteName, version, updatedAt: config.updatedAt, groups: result }, false)

// 网页版
cpSync(p('web'), p('dist'), { recursive: true })

// Cloudflare Pages 响应头：订阅文件允许跨域、短缓存，改源后几分钟内生效
writeText(p('dist/_headers'), `/*
  X-Content-Type-Options: nosniff

/live.m3u
  Access-Control-Allow-Origin: *
  Content-Type: audio/x-mpegurl; charset=utf-8
  Cache-Control: public, max-age=300

/live.txt
  Access-Control-Allow-Origin: *
  Content-Type: text/plain; charset=utf-8
  Cache-Control: public, max-age=300

/*.json
  Access-Control-Allow-Origin: *
  Cache-Control: public, max-age=300

/vendor/*
  Cache-Control: public, max-age=604800
`)

if (MIRROR) {
  writeText(p('mirror/live.m3u'), m3uText)
  writeJson(p('mirror/live.json'), {
    lives: [{ name: `${cfg.siteName}（备用）`, url: `${mirrorBase}/live.m3u`, ...(epg.length ? { epg: epg[0] } : {}) }],
  })
  writeText(p('mirror/README.md'), '自动生成的备用订阅（通过 jsDelivr 访问），不要手改。\n')
}

console.log(`构建完成：${result.length} 个分组，${totalChannels} 个频道，${totalLines} 条线路`)
console.log(`  手工剔除 ${stats.excluded} · 失效下架 ${stats.dropped} · 设置隐藏 ${stats.hidden}`)
console.log('  ' + result.map((g) => `${g.group} ${g.channels.length}`).join(' · '))
if (!existsSync(p('dist/index.html'))) console.warn('  ! 没有找到网页版 index.html')
