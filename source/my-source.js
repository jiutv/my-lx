/**
 * @name 我的音乐源
 * @description 自建中转版 LX Music 自定义源
 * @version 1.5.0
 * @author jiutv
 * @homepage https://github.com/jiutv/my-lx
 */

// ======================= 配置 =======================
// 你的 Worker 地址（末尾不要带 /），部署 worker/ 后替换
const API_BASE = 'https://your-worker.workers.dev'
// 版本检查地址，留空字符串可关闭；默认走 jsDelivr 镜像
const VERSION_URL = 'https://cdn.jsdelivr.net/gh/jiutv/my-lx@main/version.json'

// 本脚本声明支持的源与音质，必须与 worker 端能力一致
// kw酷我免登录稳定；kg酷狗v5签名(免费曲)；mg咪咕PC接口(免费曲)；qs汽水官方seo_track(128k/320k明文AAC)；wy/tx需Worker配置cookie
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

const HEADERS = {
  'User-Agent': `lx-music/${env}`,
  ver: version,
  'source-ver': currentScriptInfo.version,
}

// 各平台 musicInfo → 接口需要的歌曲 ID
// 咪咕取链需要 contentId + copyrightId，LX 里 contentId 在 songmid、copyrightId 在 copyrightId 字段
// 汽水取链用 songmid（带或不带 qs_ 前缀，即抖音 track_id）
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
const httpGet = (url, headers) => new Promise((resolve, reject) => {
  request(url, { method: 'GET', headers }, (err, resp, body) => {
    if (err) return reject(err)
    const status = resp?.statusCode ?? resp?.status
    let data = body ?? resp?.body
    if (typeof data === 'string') {
      try {
        data = JSON.parse(data)
      } catch (e) {}
    }
    if (status && status !== 200) return reject(new Error(data?.msg || `HTTP ${status}`))
    resolve(data)
  })
})

// 响应主程序的取链请求：必须返回 Promise，resolve 的结果是可直接播放的 URL 字符串
on(EVENT_NAMES.request, ({ source, action, info }) => {
  if (action !== 'musicUrl') return Promise.reject(new Error('只支持 musicUrl'))
  if (!SOURCES[source]) return Promise.reject(new Error('不支持的源: ' + source))

  let id
  try {
    id = getSongId(source, info.musicInfo)
  } catch (err) {
    return Promise.reject(err)
  }
  if (id == null || id === '') return Promise.reject(new Error(`缺少歌曲 ID（source=${source}）`))

  const url = `${API_BASE}/url/${source}/${encodeURIComponent(id)}/${encodeURIComponent(info.type)}`
  return httpGet(url, HEADERS).then(data => {
    if (!data || data.code !== 0) throw new Error(data?.msg || '取链失败')
    const playUrl = data.data?.url ?? data.data
    if (!playUrl) throw new Error('接口未返回 url')
    return playUrl
  })
})

// 初始化：告知主程序本脚本支持哪些源
// inited 发出前任何异常都会判定为初始化失败，所以整体用 try 包裹
try {
  const sources = {}
  for (const [key, cfg] of Object.entries(SOURCES)) {
    sources[key] = {
      name: cfg.name,
      type: 'music',
      actions: ['musicUrl'],
      qualitys: cfg.qualitys,
    }
  }
  // 开发期可把 openDevTools 改为 true，在桌面端直接打开 DevTools 调试
  send(EVENT_NAMES.inited, { sources, openDevTools: false })
} catch (err) {
  console.log('[my-lx] inited 失败:', err)
}

// 可选：有新版本时弹更新提示（每次运行只能调用一次 updateAlert）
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
