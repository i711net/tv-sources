// 公共工具：读写文件、解析 M3U、整理频道名
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
export const p = (...parts) => join(ROOT, ...parts)

export function readText(file, fallback = '') {
  return existsSync(file) ? readFileSync(file, 'utf8') : fallback
}

export function readJson(file, fallback) {
  if (!existsSync(file)) return fallback
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch (e) {
    throw new Error(`${file} 不是合法的 JSON：${e.message}`)
  }
}

export function writeText(file, text) {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text)
}

export function writeJson(file, data, pretty = true) {
  writeText(file, JSON.stringify(data, null, pretty ? 2 : 0) + '\n')
}

export function loadConfig() {
  const cfg = readJson(p('site.config.json'), null)
  if (!cfg) throw new Error('找不到 site.config.json')
  cfg.siteUrl = String(cfg.siteUrl || '').replace(/\/+$/, '')
  cfg.upstream ??= { files: [] }
  cfg.groupRules ??= []
  cfg.groupOrder ??= []
  cfg.epg ??= []
  cfg.check ??= {}
  return cfg
}

/** 从 #EXTINF 行里取属性，例如 attr(line, 'group-title') */
function attr(line, name) {
  const m = line.match(new RegExp(`${name}="([^"]*)"`))
  return m ? m[1].trim() : ''
}

/**
 * 解析 M3U，返回线路数组：
 * { rawName, tvgId, tvgName, logo, group, url, referrer, ua }
 * 头部的 x-tvg-url / url-tvg 放在 result.epg 里。
 */
export function parseM3u(text) {
  const items = []
  const epg = []
  let cur = null
  let opts = {}
  for (const raw of String(text).replace(/\r/g, '').split('\n')) {
    const line = raw.trim()
    if (!line) continue
    if (line.startsWith('#EXTM3U')) {
      for (const k of ['x-tvg-url', 'url-tvg', 'tvg-url']) {
        const v = attr(line, k)
        if (v) epg.push(...v.split(',').map((s) => s.trim()).filter(Boolean))
      }
    } else if (line.startsWith('#EXTINF')) {
      const comma = line.lastIndexOf('",') >= 0 ? line.indexOf(',', line.lastIndexOf('"')) : line.indexOf(',')
      cur = {
        rawName: comma >= 0 ? line.slice(comma + 1).trim() : '',
        tvgId: attr(line, 'tvg-id'),
        tvgName: attr(line, 'tvg-name'),
        logo: attr(line, 'tvg-logo'),
        group: attr(line, 'group-title'),
        ua: attr(line, 'http-user-agent'),
        referrer: attr(line, 'http-referrer'),
      }
      opts = {}
    } else if (line.startsWith('#EXTVLCOPT:')) {
      const [k, ...rest] = line.slice(11).split('=')
      const v = rest.join('=').trim()
      if (/^http-referr?er$/i.test(k)) opts.referrer = v
      if (/^http-user-agent$/i.test(k)) opts.ua = v
    } else if (line.startsWith('#')) {
      continue
    } else if (cur && /^[a-z][a-z0-9+.-]*:\/\//i.test(line)) {
      const [url] = line.split('|')
      items.push({
        ...cur,
        url: url.trim(),
        referrer: opts.referrer || cur.referrer || '',
        ua: opts.ua || cur.ua || '',
      })
      cur = null
      opts = {}
    }
  }
  return { items, epg: [...new Set(epg)] }
}

/**
 * 把 "CCTV-11 (720p) [Not 24/7]" 拆成
 * { name: 'CCTV-11', quality: '720p', tags: ['Not 24/7'] }
 */
export function splitName(rawName) {
  let name = String(rawName || '').trim()
  const tags = []
  name = name.replace(/\s*\[([^\]]+)\]/g, (_, t) => {
    tags.push(t.trim())
    return ''
  })
  let quality = ''
  name = name.replace(/\s*\((\d{3,4}[pi])\)\s*$/i, (_, q) => {
    quality = q.toLowerCase()
    return ''
  })
  return { name: name.trim(), quality, tags }
}

/** tvg-id "AsianDrama.hk@SD" → "AsianDrama.hk" */
export function baseId(tvgId) {
  return String(tvgId || '').split('@')[0].trim()
}

export function qualityRank(q) {
  const n = parseInt(q, 10)
  return Number.isFinite(n) ? n : 0
}

/** 线路的唯一键，用于测源状态 */
export function lineKey(url) {
  return String(url).trim()
}

export function nowIso() {
  return new Date().toISOString()
}

/** 简单并发池 */
export async function pool(items, size, worker) {
  const results = new Array(items.length)
  let next = 0
  const runners = Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) {
      const i = next++
      results[i] = await worker(items[i], i)
    }
  })
  await Promise.all(runners)
  return results
}
