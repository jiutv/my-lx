/**
 * my-lx worker：落雪自定义源的中转取链接口
 *
 * 路由：
 *   GET /health                    → { ok: true }
 *   GET /url/:source/:id/:quality  → { code: 0, msg: 'ok', data: { url } }
 *
 * 约定：code !== 0 表示失败，msg 会原样展示给用户
 *
 * 各平台接入说明（实测）：
 *   kw 酷我：antiserver 免登录直链，稳定可用（默认档 128k/320k/flac）
 *   wy 网易：官方 enhance/player/url，需在 Worker secret 配置 WY_COOKIE（MUSIC_U=...）
 *   tx QQ ：官方 vkey，需在 Worker secret 配置 TX_COOKIE；返回试听片段会自动丢弃
 *   kg/mg ：免费歌曲可尝试，付费/会员返回清晰提示
 */

const ALLOWED_SOURCES = new Set(['kw', 'wy', 'kg', 'tx', 'mg', 'qs'])
const ALLOWED_QUALITY = new Set(['128k', '320k', 'flac', 'flac24bit'])

import { createHash, randomBytes } from 'node:crypto'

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
 */
async function resolveUrl({ source, id, quality, env }) {
  // 冒烟测试：在 wrangler.toml 里配置 DEMO_URL 后直接返回
  if (env?.DEMO_URL) return env.DEMO_URL

  if (source === 'kw') return resolveKw(id, quality)
  if (source === 'wy') return resolveWy(id, quality, env)
  if (source === 'tx') return resolveTx(id, quality, env)
  if (source === 'kg') return resolveKg(id, quality)
  if (source === 'mg') return resolveMg(id, quality)
  if (source === 'qs') return resolveQs(id, quality)

  throw httpError(501, `${source} 源暂未接入，当前支持 酷我/网易云/QQ/酷狗/咪咕/汽水`)
}

/**
 * 酷我取链：antiserver.convert_url3，免登录稳定可用
 */
async function resolveKw(id, quality) {
  const BR = { '128k': '128kmp3', '320k': '320kmp3', 'flac': 'flac', 'flac24bit': 'flac24bit' }
  const br = BR[quality] || '128kmp3'
  const rid = String(id).startsWith('MUSIC_') ? id : `MUSIC_${id}`

  const api = `https://antiserver.kuwo.cn/anti.s?type=convert_url3&br=${br}&rid=${encodeURIComponent(rid)}&format=mp3&response=url`

  let resp
  try {
    resp = await fetch(api, { headers: { 'User-Agent': UA, Referer: 'https://www.kuwo.cn/' }, redirect: 'follow' })
  } catch (e) {
    throw httpError(502, '酷我接口请求失败: ' + e?.message)
  }
  if (!resp.ok) throw httpError(resp.status || 502, `酷我接口 HTTP ${resp.status}`)

  const text = await resp.text()
  let data; try { data = JSON.parse(text) } catch (e) {}
  let playUrl = data?.url
  if (!playUrl) {
    const t = text.trim()
    if (t.startsWith('http://') || t.startsWith('https://')) playUrl = t
  }
  if (!playUrl) throw httpError(404, data?.msg || '该歌曲在酷我无可用音源（可能为会员专享）')

  return playUrl
}

/**
 * 网易云取链：官方 enhance/player/url
 * 需在 Worker 配置 WY_COOKIE（取 music.163.com 登录后的 Cookie，核心是 MUSIC_U）
 * 免登录时免费歌曲 128k 也可能返回 null（版权限制），此时返回清晰提示
 */
async function resolveWy(id, quality, env) {
  if (!env?.WY_COOKIE) {
    throw httpError(401, '网易云需配置 Worker 变量 WY_COOKIE（music.163.com 登录后的 Cookie，含 MUSIC_U）后才能取链')
  }
  const BR = { '128k': 128000, '320k': 320000, 'flac': 999000, 'flac24bit': 999000 }
  const br = BR[quality] || 128000
  const ids = encodeURIComponent(`[${id}]`)
  const api = `https://music.163.com/api/song/enhance/player/url?ids=${ids}&br=${br}`

  let resp
  try {
    resp = await fetch(api, {
      headers: { 'User-Agent': UA, Referer: 'https://music.163.com/', Cookie: env.WY_COOKIE },
    })
  } catch (e) {
    throw httpError(502, '网易云接口请求失败: ' + e?.message)
  }
  const data = await resp.json().catch(() => null)
  const item = data?.data?.[0]
  const playUrl = item?.url
  if (!playUrl) {
    const reason = item?.freeTrialInfo ? '网易云仅返回试听片段（非完整曲）' : '该歌曲在网易云无可用音源（可能需会员或已下架）'
    throw httpError(404, reason)
  }
  return playUrl
}

/**
 * QQ 音乐取链：官方 vkey（fcg_music_express_mobile3）
 * 需在 Worker 配置 TX_COOKIE（y.qq.com 登录后的 Cookie）
 * LX 传入的 id 是 songmid；filename 按音质档位选择 V600/M800/F000 前缀
 * 返回试听片段（RS01/RS02）自动丢弃
 */
async function resolveTx(songmid, quality, env) {
  if (!env?.TX_COOKIE) {
    throw httpError(401, 'QQ音乐需配置 Worker 变量 TX_COOKIE（y.qq.com 登录后的 Cookie）后才能取链')
  }
  // 音质 → filename 前缀（V600=128 m4a, M800=320 mp3, F000=flac, RS01=24bit 试听需过滤）
  const PREFIX = { '128k': 'C4000', '320k': 'M800', 'flac': 'F000', 'flac24bit': 'F000' }
  const pre = PREFIX[quality] || 'C4000'
  const filename = `${pre}${songmid}.${quality === '128k' ? 'm4a' : quality === 'flac' || quality === 'flac24bit' ? 'flac' : 'mp3'}`

  const guid = '358847622'
  const api = `https://c.y.qq.com/base/fcgi-bin/fcg_music_express_mobile3.fcg?format=json2&guid=${guid}&songmid=${encodeURIComponent(songmid)}&filename=${encodeURIComponent(filename)}&loginUin=0&hostUin=0&platform=yqq&needNewCode=0&cid=205361747`

  let resp
  try {
    resp = await fetch(api, {
      headers: { 'User-Agent': UA, Referer: 'https://y.qq.com/', Cookie: env.TX_COOKIE },
    })
  } catch (e) {
    throw httpError(502, 'QQ接口请求失败: ' + e?.message)
  }
  const data = await resp.json().catch(() => null)
  const item = data?.data?.items?.[0]
  const vkey = item?.vkey
  if (!vkey) {
    throw httpError(404, 'QQ未返回 vkey（歌曲可能需会员或该音质无版权）')
  }
  const playUrl = `https://dl.stream.qqmusic.qq.com/${filename}?vkey=${vkey}&guid=${guid}&fromtag=66`
  return playUrl
}

/**
 * 酷狗取链：v5 签名直连（gateway.kugou.com/v5/url）
 * 免登录可取免费歌曲；付费/会员歌曲会返回 60 秒试听片段，自动丢弃并提示。
 * MD5 走 node:crypto（需开启 nodejs_compat）。
 */
const KG_V5_SIGN_A = 'OIlwieks28dk2k092lksi2UIkp'
const KG_V5_KEY_SEED = '57ae12eb6890223e355ccfcb74edf70d'

const kgMd5 = (s) => createHash('md5').update(String(s)).digest('hex')
const kgRandomGuid = () => randomBytes(16).toString('hex')
const kgSortedParams = (obj, sep) => {
  const keys = Object.keys(obj).sort()
  return keys.map((k, i) => k + '=' + obj[k] + (i !== keys.length - 1 ? sep : '')).join('')
}

async function resolveKg(hash, quality) {
  const normalizedHash = String(hash || '').toLowerCase()
  if (!normalizedHash) throw httpError(400, '缺少酷狗歌曲 hash')

  const qMap = { '128k': '128', '320k': '320', 'flac': 'flac', 'flac24bit': 'flac' }
  const mid = kgRandomGuid()
  const appid = '1005'
  const userid = '0'
  const key = kgMd5(normalizedHash + KG_V5_KEY_SEED + appid + mid + userid)

  const params = {
    quality: qMap[quality] || '128',
    hash: normalizedHash,
    mid,
    appid,
    userid,
    key,
    album_id: '0',
    album_audio_id: '0',
    clienttime: Math.floor(Date.now() / 1000),
    token: '',
    area_code: 1,
    module: '',
    ssa_flag: 'is_fromtrack',
    clientver: '12029',
    vipType: 6,
    ptype: 0,
    auth: '',
    mtype: 0,
    behavior: 'play',
    pid: 2,
    dfid: '-',
    pidversion: 3001,
    secret: kgRandomGuid(),
  }
  const signature = kgMd5(KG_V5_SIGN_A + kgSortedParams(params, '') + KG_V5_SIGN_A)
  const api = 'https://gateway.kugou.com/v5/url?' + kgSortedParams(params, '&') + '&signature=' + signature

  let resp
  try {
    resp = await fetch(api, {
      headers: {
        'User-Agent': 'Android800-AndroidPhone-12029-56-0-starlive-ctnet(13)',
        'KG-THash': '595ff94',
        'KG-FAKE': userid,
        'KG-Rec': '1',
        'KG-RC': '1',
        'x-router': 'tracker.kugou.com',
      },
    })
  } catch (e) {
    throw httpError(502, '酷狗接口请求失败: ' + e?.message)
  }
  const body = await resp.json().catch(() => ({}))

  // 试听片段识别：存在 hash_offset(end_ms) 即 60 秒试听，拒绝当正曲
  if (body.hash_offset && body.hash_offset.end_ms) {
    throw httpError(403, '酷狗仅返回试听片段（该歌曲可能需会员或已下架）')
  }
  // 付费阻断
  if (Array.isArray(body.fail_process) && body.fail_process.length) {
    throw httpError(403, '酷狗拒绝取链（该歌曲需会员购买）')
  }

  const playUrl = Array.isArray(body.url) ? body.url[0] : null
  if (!playUrl || !/^https?:\/\//.test(playUrl)) {
    throw httpError(404, '酷狗未返回可用直链（该歌曲可能需会员或已下架）')
  }
  // 统一转 https，避免播放器混合内容拦截
  return playUrl.replace(/^http:\/\//, 'https://')
}

/**
 * 咪咕取链：官方 PC 接口（app.c.vip.migu.cn strategy/pc/listen）
 * 免费歌曲返回完整直链；付费/会员曲返回 60 秒试听片段，自动识别并拒绝。
 * ID 格式：contentId:copyrightId（由源脚本拼接），也兼容纯 copyrightId。
 */

// 音质 → 咪咕 toneFlag / 音质目录转换
const MG_TONE_FLAG = { '128k': 'PQ', '320k': 'HQ', 'flac': 'SQ', 'flac24bit': 'ZQ24' }
const MG_PATH = {
  LQ: '全曲试听/Mp3_64_22_16',
  PQ: '标清高清/MP3_128_16_Stero',
  HQ: '标清高清/MP3_320_16_Stero',
  SQ: '歌曲下载/flac',
  ZQ24: '歌曲下载/flac_24bit',
}
const MG_EXT = { LQ: '.mp3', PQ: '.mp3', HQ: '.mp3', SQ: '.flac', ZQ24: '.flac' }

// 把咪咕返回的默认(128k)直链按目标音质目录/后缀转换
function convertMiguUrl(url, toneFlag) {
  const clean = String(url || '').split('?')[0]
  const from = Object.keys(MG_PATH).find((k) => clean.includes(MG_PATH[k]))
  if (!from) return url // 无法识别目录时原样返回
  let converted = clean.replace(MG_PATH[from], MG_PATH[toneFlag])
  if (MG_EXT[from] && converted.toLowerCase().endsWith(MG_EXT[from].toLowerCase())) {
    converted = converted.slice(0, -MG_EXT[from].length) + MG_EXT[toneFlag]
  }
  // 保留原查询串（签名/时间戳）
  const q = String(url).includes('?') ? '?' + String(url).split('?')[1] : ''
  return converted + q
}

async function resolveMg(id, quality) {
  // 解析 contentId:copyrightId
  let contentId = ''
  let copyrightId = ''
  if (id.includes(':')) {
    [contentId, copyrightId] = id.split(':')
  } else {
    copyrightId = id
  }
  if (!copyrightId) throw httpError(400, '缺少咪咕歌曲 copyrightId')

  const toneFlag = MG_TONE_FLAG[quality] || 'PQ'
  // 先按目标 toneFlag 请求；若接口不支持高音质，会回落默认 128k 再做目录转换
  const api = `https://app.c.vip.migu.cn/MIGUM3.0/strategy/pc/listen/v1.0?contentId=${encodeURIComponent(contentId)}&copyrightId=${encodeURIComponent(copyrightId)}&resourceType=2&toneFlag=PQ`

  let resp
  try {
    resp = await fetch(api, {
      headers: { Channel: '014X031', 'User-Agent': UA, Accept: 'application/json' },
    })
  } catch (e) {
    throw httpError(502, '咪咕接口请求失败: ' + e?.message)
  }
  const body = await resp.json().catch(() => null)
  if (String(body?.code) !== '000000') {
    throw httpError(404, `咪咕未返回直链（code=${body?.code || '未知'}，歌曲可能需会员或已下架）`)
  }
  // 试听片段识别：auditionsLength 存在即试听
  if (body?.data?.auditionsLength) {
    throw httpError(403, '咪咕仅返回试听片段（该歌曲可能需会员或已下架）')
  }
  let playUrl = body?.data?.url
  if (!playUrl || !/^https?:\/\//.test(playUrl)) {
    throw httpError(404, '咪咕未返回可用直链（该歌曲可能需会员或已下架）')
  }
  // 音质目录转换到目标档
  playUrl = convertMiguUrl(playUrl, toneFlag)
  return playUrl.replace(/^http:\/\//, 'https://')
}

/**
 * 汽水音乐取链：官方 seo_track（beta-luna.douyin.com / api.qishui.com）
 * 免登录提供明文 AAC，覆盖 128k/320k；加密 CENC 档自动跳过。
 * ID：LX 传入的 songmid（可能带 qs_ 前缀），即抖音 track_id。
 */
const QS_DETAIL_HOSTS = [
  'https://beta-luna.douyin.com/luna/h5/seo_track',
  'https://api.qishui.com/luna/h5/seo_track',
]
const QS_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148'

async function resolveQs(songmid, quality) {
  // 汽水官方只覆盖 128k(higher) / 320k(highest)
  if (quality !== '128k' && quality !== '320k') {
    throw httpError(400, `汽水仅支持 128k/320k 明文档（当前请求 ${quality}）`)
  }
  const trackId = String(songmid || '').replace(/^qs_/, '').trim()
  if (!trackId) throw httpError(400, '缺少汽水 track_id')

  const want = quality === '128k' ? 'higher' : 'highest'
  let lastError = '无可用直链'

  for (const host of QS_DETAIL_HOSTS) {
    let resp
    try {
      resp = await fetch(`${host}?track_id=${encodeURIComponent(trackId)}`, {
        headers: { 'User-Agent': QS_UA, Accept: 'application/json', Referer: 'https://music.douyin.com/' },
      })
    } catch (e) {
      lastError = e?.message || lastError
      continue
    }
    const d = await resp.json().catch(() => null)

    // 接口返回业务错误（如 SEO页面歌曲未知）
    if (d?.status_code) {
      lastError = d?.status_info?.status_msg || `汽水接口错误 ${d.status_code}`
      continue
    }

    let videoModel = d?.track_player?.video_model
    if (typeof videoModel === 'string') {
      try { videoModel = JSON.parse(videoModel) } catch (e) { videoModel = null }
    }
    const list = (videoModel && videoModel.video_list) || []
    // 只取明文未加密档
    const usable = list.filter((v) => v && (v.main_url || v.backup_url) && (!v.encryption_method || v.encryption_method === 'none'))
    if (!usable.length) {
      lastError = '该曲目无明文播放档（可能为加密CENC或需会员）'
      continue
    }
    const picked = usable.find((v) => v.video_meta?.quality === want) || usable[usable.length - 1]
    const url = picked && (picked.main_url || picked.backup_url)
    if (url) return String(url).replace(/\\u0026/g, '&')
    lastError = '播放地址为空'
  }

  throw httpError(404, '汽水官方取链失败: ' + lastError)
}
