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
 * 解析歌曲直链 —— 这里是你要自己实现的部分
 *
 * @param {{ source: string, id: string, quality: string, env: Record<string, string> }} params
 * @returns {Promise<string>} 可直接播放的 http(s) 直链
 */
async function resolveUrl({ source, id, quality, env }) {
  // 冒烟测试：在 wrangler.toml 里配置 DEMO_URL 后，整条链路会直接返回这个地址
  if (env?.DEMO_URL) return env.DEMO_URL

  // TODO: 按平台实现解析，例如：
  //   if (source === 'kw') return resolveKw(id, quality, env)
  //   if (source === 'kg') return resolveKg(id, quality, env)
  //   ...
  // 提示：Worker 里可直接用全局 fetch() 请求上游接口，拿到直链后 return 即可

  throw httpError(501, `resolveUrl 尚未实现：source=${source} id=${id} quality=${quality}`)
}
