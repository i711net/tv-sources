// 每日更新：拉取上游公开列表 → 过滤 → 测源 → 写入 data/
// 用法：
//   node scripts/update.mjs                 拉取 + 测源
//   node scripts/update.mjs --no-check      只拉取，不测源
//   node scripts/update.mjs --local <目录>  从本地 iptv-org/streams 目录读取（调试用）
import {
  p, readJson, readText, writeJson, loadConfig, parseM3u, splitName, baseId,
  lineKey, nowIso, pool,
} from './lib.mjs'

const args = process.argv.slice(2)
const NO_CHECK = args.includes('--no-check')
const LOCAL = args.includes('--local') ? args[args.indexOf('--local') + 1] : ''

const cfg = loadConfig()

async function getText(url, timeoutMs = 30000) {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.text()
}

async function getJsonSafe(url, label) {
  if (!url) return null
  try {
    return JSON.parse(await getText(url))
  } catch (e) {
    console.warn(`  ! ${label} 获取失败（${e.message}），本次跳过`)
    return null
  }
}

// ---------- 1. 拉取上游 ----------
console.log('1) 拉取上游列表')
const streams = []
const failedFiles = []
for (const f of cfg.upstream.files) {
  if (f.enabled === false) continue
  let text
  try {
    text = LOCAL
      ? readText(`${LOCAL}/${f.file}.m3u`, null)
      : await getText(`${cfg.upstream.base}${f.file}.m3u`)
    if (text == null) throw new Error('本地文件不存在')
  } catch (e) {
    console.warn(`  ! ${f.file}.m3u 失败：${e.message}`)
    failedFiles.push(f.file)
    continue
  }
  const { items } = parseM3u(text)
  for (const it of items) {
    const { name, quality, tags } = splitName(it.rawName)
    if (!name) continue
    streams.push({
      name,
      quality,
      tags,
      group: f.group,
      file: f.file,
      tvgId: baseId(it.tvgId),
      feed: String(it.tvgId || '').split('@')[1] || '',
      logo: it.logo || '',
      url: it.url,
      referrer: it.referrer,
      ua: it.ua,
    })
  }
  console.log(`  ${f.file}.m3u → ${items.length} 条`)
}

// 上游全部拉取失败时不覆盖旧数据，避免网络抖动把频道清空
const prev = readJson(p('data/channels.json'), { streams: [] })
if (streams.length === 0) {
  console.error('上游一条都没拉到，保留旧数据，退出。')
  process.exit(LOCAL ? 1 : 0)
}
// 某个文件拉取失败时沿用它上一次的数据
for (const file of failedFiles) {
  const old = prev.streams.filter((s) => s.file === file)
  if (old.length) {
    streams.push(...old)
    console.log(`  沿用 ${file}.m3u 旧数据 ${old.length} 条`)
  }
}

// ---------- 2. 版权下架名单 + 台标 ----------
console.log('2) 版权下架名单 / 台标')
const blocklist = LOCAL ? null : await getJsonSafe(cfg.upstream.blocklist, 'blocklist')
const blocked = new Set((blocklist || []).map((b) => b.channel))
const logos = LOCAL ? null : await getJsonSafe(cfg.upstream.logos, 'logos')
const logoMap = new Map()
for (const l of logos || []) {
  if (!l?.channel || !l?.url) continue
  const k = l.feed ? `${l.channel}@${l.feed}` : l.channel
  if (!logoMap.has(k)) logoMap.set(k, l.url)
  if (!logoMap.has(l.channel)) logoMap.set(l.channel, l.url)
}

const seen = new Set()
const kept = []
let blockedCount = 0
for (const s of streams) {
  if (s.tvgId && blocked.has(s.tvgId)) { blockedCount++; continue }
  if (seen.has(s.url)) continue
  seen.add(s.url)
  if (!s.logo && s.tvgId) s.logo = logoMap.get(`${s.tvgId}@${s.feed}`) || logoMap.get(s.tvgId) || ''
  kept.push(s)
}
console.log(`  下架名单剔除 ${blockedCount} 条，去重后 ${kept.length} 条，台标 ${logoMap.size ? '已匹配' : '未获取'}`)

// ---------- 3. 测源 ----------
const status = readJson(p('data/status.json'), {})
if (!NO_CHECK && cfg.check.enabled !== false) {
  const manual = parseM3u(readText(p('sources/manual.m3u'))).items
  const targets = [
    ...kept.map((s) => ({ url: s.url, referrer: s.referrer, ua: s.ua })),
    ...manual.map((m) => ({ url: m.url, referrer: m.referrer, ua: m.ua })),
  ]
  console.log(`3) 测源 ${targets.length} 条（并发 ${cfg.check.concurrency || 24}）`)
  const results = await pool(targets, cfg.check.concurrency || 24, (t) => probe(t, cfg.check.timeoutMs || 10000))
  const today = nowIso().slice(0, 10)
  const tally = { ok: 0, unsure: 0, dead: 0 }
  targets.forEach((t, i) => {
    const r = results[i]
    const k = lineKey(t.url)
    const st = status[k] || { deadDays: 0 }
    tally[r.result]++
    st.lastCheck = today
    st.last = r.result
    st.detail = r.detail
    if (r.result === 'ok') {
      st.lastOk = today
      st.deadDays = 0
    } else if (r.result === 'dead' && st.lastDeadDay !== today) {
      st.deadDays = (st.deadDays || 0) + 1
      st.lastDeadDay = today
    }
    status[k] = st
  })
  console.log(`  可用 ${tally.ok} · 不确定(可能限海外) ${tally.unsure} · 失效 ${tally.dead}`)
} else {
  console.log('3) 跳过测源')
}

// 清理已经不在任何列表里的状态记录
const manualUrls = parseM3u(readText(p('sources/manual.m3u'))).items.map((m) => lineKey(m.url))
const alive = new Set([...kept.map((s) => lineKey(s.url)), ...manualUrls])
for (const k of Object.keys(status)) if (!alive.has(k)) delete status[k]

writeJson(p('data/channels.json'), {
  _说明: '由 scripts/update.mjs 自动生成，不要手改。要加频道请改 sources/manual.m3u',
  updatedAt: nowIso(),
  source: 'iptv-org/iptv',
  count: kept.length,
  streams: kept,
})
writeJson(p('data/status.json'), status)
console.log('完成：data/channels.json、data/status.json 已更新')

// ---------- 测单条线路 ----------
// ok     = 返回了 m3u8 内容或视频数据
// dead   = 域名不存在 / 拒绝连接 / 404 / 410（确定失效）
// unsure = 403、超时、返回网页等（很可能是限制了海外 IP，不计入失效）
async function probe(t, timeoutMs) {
  const headers = { 'User-Agent': t.ua || 'Mozilla/5.0 (Linux; Android 12) AppleWebKit/537.36 Chrome/120 Safari/537.36' }
  if (t.referrer) headers.Referer = t.referrer
  if (!/^https?:/i.test(t.url)) return { result: 'unsure', detail: '非 http 协议，未检测' }
  try {
    const res = await fetch(t.url, { headers, redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) })
    const code = res.status
    if (code === 404 || code === 410) { res.body?.cancel(); return { result: 'dead', detail: `HTTP ${code}` } }
    if (!res.ok) { res.body?.cancel(); return { result: 'unsure', detail: `HTTP ${code}` } }
    const type = res.headers.get('content-type') || ''
    const head = await readHead(res, 2048)
    if (head.includes('#EXTM3U')) return { result: 'ok', detail: 'm3u8' }
    if (/video|octet-stream|mp2t|x-flv/i.test(type)) return { result: 'ok', detail: type }
    if (head.charCodeAt(0) === 0x47 || head.startsWith('FLV')) return { result: 'ok', detail: 'ts/flv' }
    return { result: 'unsure', detail: `内容不像视频（${type || '无类型'}）` }
  } catch (e) {
    const msg = `${e.cause?.code || e.name || ''} ${e.cause?.message || e.message || ''}`.trim()
    if (/ENOTFOUND|EAI_AGAIN.*NXDOMAIN|ECONNREFUSED|ERR_INVALID_URL|Invalid URL/i.test(msg)) {
      return { result: 'dead', detail: msg.slice(0, 120) }
    }
    return { result: 'unsure', detail: msg.slice(0, 120) || '请求失败' }
  }
}

async function readHead(res, limit) {
  if (!res.body) return ''
  const reader = res.body.getReader()
  const chunks = []
  let size = 0
  try {
    while (size < limit) {
      const { done, value } = await reader.read()
      if (done) break
      chunks.push(value)
      size += value.length
    }
  } finally {
    reader.cancel().catch(() => {})
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('latin1')
}
