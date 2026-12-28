/**
 * my-lx worker：落雪自定义源的中转取链接口
 *
 * 路由：
 *   GET /health                    → { ok: true }
 *   GET /url/:source/:id/:quality  → { code: 0, msg: 'ok', data: { url } }
 *
 * 约定：code !== 0 表示失败，msg 会原样展示给用户
 */

const ALLOWED_SOURCES = new Set(['kw', 'wy', 'kg', 'tx', 'mg'])
const ALLOWED_QUALITY = new Set(['128k', '320k', 'flac', 'flac24bit'])

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36'

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  },
})

const httpError = (status, message) => Object.assign(new Error(message), { status })

export default {
  async fetch(request, env) {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return json({ code: 1, msg: '只支持 GET' }, 405)
    }

    const url = new URL(request.url)

    if (url.pathname === '/health') {
      return json({ ok: true, time: new Date().toISOString() })
    }

    const match = url.pathname.match(/^\/url\/([a-z]+)\/([^/]+)\/([^/]+)$/)
    if (!match) return json({ code: 1, msg: '接口不存在' }, 404)

    const [, source, rawId, quality] = match
    if (!ALLOWED_SOURCES.has(source)) return json({ code: 1, msg: '不支持的源: ' + source }, 400)
    if (!ALLOWED_QUALITY.has(quality)) return json({ code: 1, msg: '不支持的音质: ' + quality }, 400)

    try {
      const playUrl = await resolveUrl({ source, id: decodeURIComponent(rawId), quality, env })
      return json({ code: 0, msg: 'ok', data: { url: playUrl } })
    } catch (err) {
      console.log('[my-lx] resolve failed:', source, quality, err?.message)
      return json({ code: 1, msg: err?.message || '取链失败' }, err?.status || 502)
    }
  },
}

/**
 * 解析歌曲直链
 *
 * 已实测可用：酷我(kw) —— antiserver 接口，无需鉴权，返回真实可播放直链。
 * 其余平台(wy/kg/tx/mg)：上游对普通歌曲返回会员限制 / 需签名，未硬编码未验证端点，
 * 统一返回清晰提示，方便后续按抓包真实契约再接入。
 *
 * @param {{ source: string, id: string, quality: string, env: Record<string, string> }} params
 * @returns {Promise<string>} 可直接播放的 http(s) 直链
 */
async function resolveUrl({ source, id, quality, env }) {
  // 冒烟测试：在 wrangler.toml 里配置 DEMO_URL 后，整条链路直接返回这个地址
  if (env?.DEMO_URL) return env.DEMO_URL

  if (source === 'kw') return resolveKw(id, quality)

  // 其余源未接入，给出可读提示（msg 会展示给用户）
  throw httpError(501, `${source} 源暂未接入取链（上游需会员/签名），当前仅酷我可用`)
}

/**
 * 酷我取链：antiserver.convert_url3
 * 实测：无需 cookie/csrf，返回 { code:200, url }，url 为可直接下载的直链
 */
async function resolveKw(id, quality) {
  // 音质 → 酷我 br 参数
  const BR = {
    '128k': '128kmp3',
    '320k': '320kmp3',
    'flac': 'flac',
    'flac24bit': 'flac24bit',
  }
  const br = BR[quality] || '128kmp3'
  // rid 形如 MUSIC_<mid>，也兼容调用方直接传纯数字
  const rid = String(id).startsWith('MUSIC_') ? id : `MUSIC_${id}`

  const api = `https://antiserver.kuwo.cn/anti.s?type=convert_url3&br=${br}&rid=${encodeURIComponent(rid)}&format=mp3&response=url`

  let resp
  try {
    resp = await fetch(api, {
      headers: { 'User-Agent': UA, Referer: 'https://www.kuwo.cn/' },
      redirect: 'follow',
    })
  } catch (e) {
    throw httpError(502, '酷我接口请求失败: ' + e?.message)
  }

  if (!resp.ok) throw httpError(resp.status || 502, `酷我接口 HTTP ${resp.status}`)

  const text = await resp.text()
  let data
  try { data = JSON.parse(text) } catch (e) { data = null }

  // 两种返回形态：JSON { code, url } 或纯文本 URL
  let playUrl = data?.url
  if (!playUrl) {
    const t = text.trim()
    if (t.startsWith('http://') || t.startsWith('https://')) playUrl = t
  }

  if (!playUrl) {
    const msg = data?.msg || '该歌曲在酷我无可用音源（可能为会员专享）'
    throw httpError(404, msg)
  }

  return playUrl
}
