/**
 * @name 我的音乐源
 * @description 单文件版：直接取链，无需 Worker 部署；酷我手机版优先+提示音识别，新歌不再播"下载手机端"提示音
 * @version 1.7.1
 * @author jiutv
 * @homepage https://github.com/jiutv/my-lx
 */

// ======================= 配置 =======================
// 网易云 Cookie：music.163.com 登录后复制浏览器 Cookie（核心是 MUSIC_U=...）
// 留空则网易云免登录取链（免费歌曲）；填了按你的账号权限取高音质
const WY_COOKIE = ''
// QQ音乐 Cookie：y.qq.com 登录后复制浏览器 Cookie
// 留空则 QQ 免登录（普通歌曲）；填了按你的账号权限取
const TX_COOKIE = ''
// 版本检查地址，留空字符串可关闭
const VERSION_URL = 'https://cdn.jsdelivr.net/gh/jiutv/my-lx@main/version.json'

// 本脚本声明支持的源与音质
const SOURCES = {
  kw: { name: '酷我音乐', qualitys: ['128k', '320k', 'flac', 'flac24bit'] },
  wy: { name: '网易云音乐', qualitys: ['128k', '320k', 'flac', 'flac24bit'] },
  tx: { name: 'QQ音乐', qualitys: ['128k', '320k', 'flac', 'flac24bit'] },
  kg: { name: '酷狗音乐', qualitys: ['128k', '320k', 'flac', 'flac24bit'] },
  mg: { name: '咪咕音乐', qualitys: ['128k', '320k', 'flac', 'flac24bit'] },
  qs: { name: '汽水音乐', qualitys: ['128k', '320k'] },
}
// ===================================================

const { EVENT_NAMES, request, on, send, env, version, currentScriptInfo } = globalThis.lx

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36'

// 各平台 musicInfo → 接口需要的歌曲 ID
const getSongId = (source, musicInfo) => {
  switch (source) {
    case 'kw':
    case 'wy':
    case 'tx':
    case 'qs':
      return musicInfo.songmid
    case 'kg':
      return musicInfo.hash
    case 'mg':
      return `${musicInfo.songmid || ''}:${musicInfo.copyrightId || ''}`
    default:
      throw new Error('不支持的源: ' + source)
  }
}

// lx.request 的 Promise 封装，兼容 (err, resp, body) 与 (err, resp) 两种回调形态
const httpGet = (url, headers, timeout = 10000) => new Promise((resolve, reject) => {
  request(url, { method: 'GET', headers, timeout }, (err, resp, body) => {
    if (err) return reject(err)
    const status = resp?.statusCode ?? resp?.status
    let data = body ?? resp?.body
    if (typeof data === 'string') {
      try { data = JSON.parse(data) } catch (e) {}
    }
    if (status && status !== 200) return reject(new Error(data?.msg || data?.status_info?.status_msg || `HTTP ${status}`))
    resolve(data)
  })
})

// 统一：把 http 直链转 https，避免播放器混合内容拦截
const toHttps = (u) => String(u || '').replace(/^http:\/\//, 'https://')

// ======================= 酷我 kw =======================
// 试听片段/提示音识别：
// - URL 含 bitrate$1 是酷我试听片段
// - 588957081.mp3 是酷我"请下载最新手机端播放"提示音文件（新歌被锁时官方接口返回它）
const isKwTrialUrl = (url) => {
  const u = String(url || '')
  return /bitrate\$1[^0-9]/.test(u) || /bitrate\$1$/.test(u) || /\/588957081\.mp3(\?|$)/.test(u)
}

// 返回时长明显短于歌曲真实时长（提示音/试听片段）
const isKwTooShort = (duration, musicInfo) => {
  const expect = Number(musicInfo?.interval ?? musicInfo?.duration)
  const got = Number(duration)
  if (!Number.isFinite(expect) || expect <= 60) return false
  return Number.isFinite(got) && got > 0 && got < expect * 0.5
}

// 后端1：手机版 nmobi（kwplayerhd）—— 官方/网页接口对新歌返回提示音时，手机版能拿完整真歌
async function kwMobile(rid, br, musicInfo) {
  const api = `https://nmobi.kuwo.cn/mobi.s?f=web&user=0&source=kwplayerhd_ar_4.3.0.8_tianbao_T1A_qirui.apk&type=convert_url_with_sign&rid=${encodeURIComponent(rid)}&br=${br}`
  const d = await httpGet(api, { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' })
  const playUrl = d?.data?.url || d?.data?.surl
  if (!playUrl) throw new Error('手机版无数据')
  if (isKwTooShort(d?.data?.duration, musicInfo)) throw new Error('手机版仅返回试听/提示音')
  return String(playUrl).replace(/\\u0026/g, '&')
}

// 后端2：antiserver（免登录免费通道）
async function kwAntiserver(rid, br) {
  const api = `https://antiserver.kuwo.cn/anti.s?type=convert_url3&br=${br}&rid=${encodeURIComponent('MUSIC_' + rid)}&format=mp3&response=url`
  const data = await httpGet(api, { 'User-Agent': UA, Referer: 'https://www.kuwo.cn/' })
  let playUrl = data?.url
  if (!playUrl) {
    const t = (typeof data === 'string') ? data.trim() : ''
    if (t.startsWith('http')) playUrl = t
  }
  if (!playUrl) throw new Error(data?.msg || 'antiserver 无数据')
  return playUrl
}

// 后端3：官方 jiakong mobi
async function kwJiakong(rid, br) {
  const api = `https://mobi.kuwo.cn/mobi.s?f=web&rid=${encodeURIComponent(rid)}&br=${br}&source=jiakong&type=convert_url_with_sign&surl=1`
  const d = await httpGet(api, { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' })
  const playUrl = d?.data?.surl || d?.data?.url
  if (!playUrl) throw new Error('jiakong 无数据')
  return String(playUrl).replace(/\\u0026/g, '&')
}

// 后端4：haitangw 第三方兜底（实测无损档能返回真 FLAC）
const KW_HW_LEVELS = {
  '128k': ['standard'],
  '320k': ['exhigh'],
  flac: ['lossless'],
  flac24bit: ['jymaster', 'hires', 'lossless'],
}
async function kwHaitangw(rid, quality) {
  const levels = KW_HW_LEVELS[quality] || KW_HW_LEVELS['128k']
  let lastError = '无可用直链'
  for (const level of levels) {
    try {
      const d = await httpGet(
        `https://musicapi.haitangw.net/music/kw.php?id=${encodeURIComponent(rid)}&type=json&level=${level}`,
        { 'User-Agent': UA, Accept: 'application/json' },
        6000,
      )
      const url = d?.data?.url || d?.data?.music_url
      if (!d || Number(d.code) !== 200 || !url || url === 'None') {
        lastError = d?.msg || d?.message || lastError
        continue
      }
      // 无损档被静默降级成有损音频（M500/M800 等）则跳过
      if ((quality === 'flac' || quality === 'flac24bit') && /\/(?:M500|M800|C2000|C4000|C6000|O6000)/i.test(url)) {
        lastError = level + ' 仅返回有损音频'
        continue
      }
      return url
    } catch (e) {
      lastError = e?.message || lastError
    }
  }
  throw new Error('haitangw: ' + lastError)
}

async function resolveKw(id, quality, musicInfo) {
  const BR = { '128k': '128kmp3', '320k': '320kmp3', 'flac': 'flac', 'flac24bit': 'flac24bit' }
  const br = BR[quality] || '128kmp3'
  const rid = String(id).replace(/^MUSIC_/, '').trim()
  const isLossless = quality === 'flac' || quality === 'flac24bit'

  // 常规音质优先手机版（能拿被锁新歌的真链接）；无损档优先第三方真 FLAC
  const backends = isLossless
    ? [
        ['haitangw', () => kwHaitangw(rid, quality)],
        ['nmobi', () => kwMobile(rid, br, musicInfo)],
        ['antiserver', () => kwAntiserver(rid, br)],
        ['jiakong', () => kwJiakong(rid, br)],
      ]
    : [
        ['nmobi', () => kwMobile(rid, br, musicInfo)],
        ['antiserver', () => kwAntiserver(rid, br)],
        ['jiakong', () => kwJiakong(rid, br)],
        ['haitangw', () => kwHaitangw(rid, quality)],
      ]

  let lastError = '无可用直链'
  for (const [name, run] of backends) {
    try {
      const url = await run()
      // 试听片段/提示音识别：命中则跳过换下个后端
      if (isKwTrialUrl(url)) { lastError = `${name}: 返回试听片段/提示音`; continue }
      return url
    } catch (e) {
      lastError = `${name}: ${e?.message || lastError}`
    }
  }
  throw new Error('酷我取链失败（可能该歌曲需会员或已下架）: ' + lastError)
}

// ======================= 网易云 wy =======================
async function resolveWy(id, quality) {
  if (!WY_COOKIE) {
    throw new Error('网易云：请在脚本头部填写 WY_COOKIE（music.163.com 登录后的 Cookie）')
  }
  const BR = { '128k': 128000, '320k': 320000, 'flac': 999000, 'flac24bit': 999000 }
  const br = BR[quality] || 128000
  const ids = encodeURIComponent(`[${id}]`)
  const api = `https://music.163.com/api/song/enhance/player/url?ids=${ids}&br=${br}`
  const data = await httpGet(api, { 'User-Agent': UA, Referer: 'https://music.163.com/', Cookie: WY_COOKIE })
  const item = data?.data?.[0]
  const playUrl = item?.url
  if (!playUrl) {
    const reason = item?.freeTrialInfo ? '网易云仅返回试听片段（非完整曲）' : '该歌曲在网易云无可用音源（可能需会员或已下架）'
    throw new Error(reason)
  }
  return playUrl
}

// ======================= QQ tx =======================
async function resolveTx(songmid, quality) {
  if (!TX_COOKIE) {
    throw new Error('QQ音乐：请在脚本头部填写 TX_COOKIE（y.qq.com 登录后的 Cookie）')
  }
  const PREFIX = { '128k': 'C4000', '320k': 'M800', 'flac': 'F000', 'flac24bit': 'F000' }
  const pre = PREFIX[quality] || 'C4000'
  const ext = quality === '128k' ? 'm4a' : (quality === 'flac' || quality === 'flac24bit') ? 'flac' : 'mp3'
  const filename = `${pre}${songmid}.${ext}`
  const guid = '358847622'
  const api = `https://c.y.qq.com/base/fcgi-bin/fcg_music_express_mobile3.fcg?format=json2&guid=${guid}&songmid=${encodeURIComponent(songmid)}&filename=${encodeURIComponent(filename)}&loginUin=0&hostUin=0&platform=yqq&needNewCode=0&cid=205361747`
  const data = await httpGet(api, { 'User-Agent': UA, Referer: 'https://y.qq.com/', Cookie: TX_COOKIE })
  const item = data?.data?.items?.[0]
  const vkey = item?.vkey
  if (!vkey) throw new Error('QQ未返回 vkey（歌曲可能需会员或该音质无版权）')
  return `https://dl.stream.qqmusic.qq.com/${filename}?vkey=${vkey}&guid=${guid}&fromtag=66`
}

// ======================= 酷狗 kg =======================
// v5 签名需要 MD5，LX 桌面端是 Electron，脚本里直接用 Node 内置 crypto
let _kgMd5 = null
function kgMd5(s) {
  if (!_kgMd5) {
    try {
      const crypto = require('crypto')
      _kgMd5 = (x) => crypto.createHash('md5').update(String(x)).digest('hex')
    } catch (e) {
      throw new Error('酷狗取链需要 Node crypto（桌面端可用，移动端暂不支持）')
    }
  }
  return _kgMd5(s)
}
const KG_V5_SIGN_A = 'OIlwieks28dk2k092lksi2UIkp'
const KG_V5_KEY_SEED = '57ae12eb6890223e355ccfcb74edf70d'
function kgRandomGuid() {
  let out = ''
  const hex = '0123456789abcdef'
  for (let i = 0; i < 32; i++) out += hex[Math.floor(Math.random() * 16)]
  return out
}
function kgSortedParams(obj, sep) {
  const keys = Object.keys(obj).sort()
  return keys.map((k, i) => k + '=' + obj[k] + (i !== keys.length - 1 ? sep : '')).join('')
}
async function resolveKg(hash, quality) {
  const normalizedHash = String(hash || '').toLowerCase()
  if (!normalizedHash) throw new Error('缺少酷狗歌曲 hash')
  const qMap = { '128k': '128', '320k': '320', 'flac': 'flac', 'flac24bit': 'flac' }
  const mid = kgRandomGuid()
  const appid = '1005'
  const userid = '0'
  const key = kgMd5(normalizedHash + KG_V5_KEY_SEED + appid + mid + userid)
  const params = {
    quality: qMap[quality] || '128',
    hash: normalizedHash,
    mid, appid, userid, key,
    album_id: '0', album_audio_id: '0',
    clienttime: Math.floor(Date.now() / 1000),
    token: '', area_code: 1, module: '', ssa_flag: 'is_fromtrack',
    clientver: '12029', vipType: 6, ptype: 0, auth: '', mtype: 0,
    behavior: 'play', pid: 2, dfid: '-', pidversion: 3001, secret: kgRandomGuid(),
  }
  const signature = kgMd5(KG_V5_SIGN_A + kgSortedParams(params, '') + KG_V5_SIGN_A)
  const api = 'https://gateway.kugou.com/v5/url?' + kgSortedParams(params, '&') + '&signature=' + signature
  const body = await httpGet(api, {
    'User-Agent': 'Android800-AndroidPhone-12029-56-0-starlive-ctnet(13)',
    'KG-THash': '595ff94', 'KG-FAKE': userid, 'KG-Rec': '1', 'KG-RC': '1',
    'x-router': 'tracker.kugou.com',
  })
  if (body.hash_offset && body.hash_offset.end_ms) throw new Error('酷狗仅返回试听片段（该歌曲可能需会员或已下架）')
  if (Array.isArray(body.fail_process) && body.fail_process.length) throw new Error('酷狗拒绝取链（该歌曲需会员购买）')
  const playUrl = Array.isArray(body.url) ? body.url[0] : null
  if (!playUrl || !/^https?:\/\//.test(playUrl)) throw new Error('酷狗未返回可用直链（该歌曲可能需会员或已下架）')
  return toHttps(playUrl)
}

// ======================= 咪咕 mg =======================
const MG_TONE_FLAG = { '128k': 'PQ', '320k': 'HQ', 'flac': 'SQ', 'flac24bit': 'ZQ24' }
const MG_PATH = {
  LQ: '全曲试听/Mp3_64_22_16', PQ: '标清高清/MP3_128_16_Stero',
  HQ: '标清高清/MP3_320_16_Stero', SQ: '歌曲下载/flac', ZQ24: '歌曲下载/flac_24bit',
}
const MG_EXT = { LQ: '.mp3', PQ: '.mp3', HQ: '.mp3', SQ: '.flac', ZQ24: '.flac' }
function convertMiguUrl(url, toneFlag) {
  const clean = String(url || '').split('?')[0]
  const from = Object.keys(MG_PATH).find((k) => clean.includes(MG_PATH[k]))
  if (!from) return url
  let converted = clean.replace(MG_PATH[from], MG_PATH[toneFlag])
  if (MG_EXT[from] && converted.toLowerCase().endsWith(MG_EXT[from].toLowerCase())) {
    converted = converted.slice(0, -MG_EXT[from].length) + MG_EXT[toneFlag]
  }
  const q = String(url).includes('?') ? '?' + String(url).split('?')[1] : ''
  return converted + q
}
async function resolveMg(id, quality) {
  let contentId = '', copyrightId = ''
  if (id.includes(':')) { [contentId, copyrightId] = id.split(':') } else { copyrightId = id }
  if (!copyrightId) throw new Error('缺少咪咕歌曲 copyrightId')
  const toneFlag = MG_TONE_FLAG[quality] || 'PQ'
  const api = `https://app.c.vip.migu.cn/MIGUM3.0/strategy/pc/listen/v1.0?contentId=${encodeURIComponent(contentId)}&copyrightId=${encodeURIComponent(copyrightId)}&resourceType=2&toneFlag=PQ`
  const body = await httpGet(api, { Channel: '014X031', 'User-Agent': UA, Accept: 'application/json' })
  if (String(body?.code) !== '000000') throw new Error(`咪咕未返回直链（code=${body?.code || '未知'}，歌曲可能需会员或已下架）`)
  if (body?.data?.auditionsLength) throw new Error('咪咕仅返回试听片段（该歌曲可能需会员或已下架）')
  let playUrl = body?.data?.url
  if (!playUrl || !/^https?:\/\//.test(playUrl)) throw new Error('咪咕未返回可用直链（该歌曲可能需会员或已下架）')
  playUrl = convertMiguUrl(playUrl, toneFlag)
  return toHttps(playUrl)
}

// ======================= 汽水 qs =======================
const QS_DETAIL_HOSTS = [
  'https://beta-luna.douyin.com/luna/h5/seo_track',
  'https://api.qishui.com/luna/h5/seo_track',
]
const QS_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148'
async function resolveQs(songmid, quality) {
  if (quality !== '128k' && quality !== '320k') throw new Error(`汽水仅支持 128k/320k 明文档（当前请求 ${quality}）`)
  const trackId = String(songmid || '').replace(/^qs_/, '').trim()
  if (!trackId) throw new Error('缺少汽水 track_id')
  const want = quality === '128k' ? 'higher' : 'highest'
  let lastError = '无可用直链'
  for (const host of QS_DETAIL_HOSTS) {
    try {
      const d = await httpGet(`${host}?track_id=${encodeURIComponent(trackId)}`, {
        'User-Agent': QS_UA, Accept: 'application/json', Referer: 'https://music.douyin.com/',
      })
      if (d?.status_code) { lastError = d?.status_info?.status_msg || `汽水接口错误 ${d.status_code}`; continue }
      let videoModel = d?.track_player?.video_model
      if (typeof videoModel === 'string') { try { videoModel = JSON.parse(videoModel) } catch (e) { videoModel = null } }
      const list = (videoModel && videoModel.video_list) || []
      const usable = list.filter((v) => v && (v.main_url || v.backup_url) && (!v.encryption_method || v.encryption_method === 'none'))
      if (!usable.length) { lastError = '该曲目无明文播放档（可能为加密CENC或需会员）'; continue }
      const picked = usable.find((v) => v.video_meta?.quality === want) || usable[usable.length - 1]
      const url = picked && (picked.main_url || picked.backup_url)
      if (url) return String(url).replace(/\\u0026/g, '&')
      lastError = '播放地址为空'
    } catch (e) {
      lastError = e?.message || lastError
    }
  }
  throw new Error('汽水官方取链失败: ' + lastError)
}

// ======================= 统一入口 =======================
const RESOLVERS = {
  kw: resolveKw, wy: resolveWy, tx: resolveTx, kg: resolveKg, mg: resolveMg, qs: resolveQs,
}

// 响应主程序的取链请求：必须返回 Promise，resolve 的结果是可直接播放的 URL 字符串
on(EVENT_NAMES.request, ({ source, action, info }) => {
  if (action !== 'musicUrl') return Promise.reject(new Error('只支持 musicUrl'))
  if (!RESOLVERS[source]) return Promise.reject(new Error('不支持的源: ' + source))

  let id
  try {
    id = getSongId(source, info.musicInfo)
  } catch (err) {
    return Promise.reject(err)
  }
  if (id == null || id === '') return Promise.reject(new Error(`缺少歌曲 ID（source=${source}）`))

  return RESOLVERS[source](id, info.type, info.musicInfo)
})

// 初始化：告知主程序本脚本支持哪些源
try {
  const sources = {}
  for (const [key, cfg] of Object.entries(SOURCES)) {
    sources[key] = { name: cfg.name, type: 'music', actions: ['musicUrl'], qualitys: cfg.qualitys }
  }
  send(EVENT_NAMES.inited, { sources, openDevTools: false })
} catch (err) {
  console.log('[my-lx] inited 失败:', err)
}

// 可选：有新版本时弹更新提示
const isNewer = (a, b) => {
  const pa = String(a).split('.').map(Number)
  const pb = String(b).split('.').map(Number)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] || 0
    const y = pb[i] || 0
    if (x !== y) return x > y
  }
  return false
}

if (VERSION_URL) {
  httpGet(VERSION_URL, {}).then(cfg => {
    if (!cfg || !isNewer(cfg.version, currentScriptInfo.version)) return
    const payload = { log: cfg.log || `发现新版本 ${cfg.version}` }
    if (cfg.updateUrl) payload.updateUrl = cfg.updateUrl
    send(EVENT_NAMES.updateAlert, payload)
  }).catch(err => {
    console.log('[my-lx] 检查更新失败:', err)
  })
}
