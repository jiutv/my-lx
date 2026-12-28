# my-lx

自建落雪（LX Music）自定义源骨架：一个源脚本 + 一个 Cloudflare Worker 中转，全部在自己仓库里维护。

> 仅用于学习 LX Music 自定义源协议，请勿用于绕过付费 / DRM。

## 目录结构

```
my-lx/
├── source/my-source.js            # 自定义源脚本（用户导入这个）
├── worker/index.js                # Worker：/url/:source/:id/:quality 取链接口
├── worker/wrangler.toml           # Worker 配置
├── version.json                   # 版本信息，脚本据此弹更新提示
└── .github/workflows/healthcheck.yml  # 每日语法检查 + Worker 探测
```

## 快速开始

### 1. 部署 Worker

```bash
cd worker
npx wrangler deploy
```

部署完记下地址（形如 `https://my-lx.<你的子域>.workers.dev`）。也可以不装 wrangler，直接在 Cloudflare 控制台新建 Worker，把 `worker/index.js` 粘进去。

想先跑通链路：在 `wrangler.toml` 里取消 `DEMO_URL` 的注释并填一个可播放的 mp3 地址，重新部署。

### 2. 改脚本配置

打开 `source/my-source.js`，把顶部的 `API_BASE` 换成你的 Worker 地址（末尾不带 `/`）。

### 3. 导入源

- 在线直链（另存为 `.js` 后导入）：
  - jsDelivr：`https://cdn.jsdelivr.net/gh/jiutv/my-lx@main/source/my-source.js`
  - GitHub Raw：`https://raw.githubusercontent.com/jiutv/my-lx/main/source/my-source.js`
- LX Music 桌面端：设置 → 自定义源 → 导入 → 选中 `my-source.js` → 启用

## 接口约定

| 路由 | 返回 |
|---|---|
| `GET /health` | `{ "ok": true, "time": "..." }` |
| `GET /url/:source/:id/:quality` | 成功：`{ "code": 0, "msg": "ok", "data": { "url": "https://..." } }`<br>失败：`{ "code": 1, "msg": "错误原因" }`（`msg` 会展示给用户） |

- `source`：`kw` / `wy` / `kg` / `tx` / `mg`
- `id`：各平台歌曲 ID，脚本里已按平台取好（`kw/wy/tx` 用 `songmid`，`kg` 用 `hash`，`mg` 用 `copyrightId`）
- `quality`：`128k` / `320k` / `flac` / `flac24bit`

## 你要实现的地方

只有一处：`worker/index.js` 里的 `resolveUrl({ source, id, quality, env })`，返回可直接播放的 http(s) 直链。

```js
async function resolveUrl({ source, id, quality, env }) {
  if (env?.DEMO_URL) return env.DEMO_URL // 冒烟测试用，上线前删掉
  if (source === 'kw') return resolveKw(id, quality, env)
  if (source === 'kg') return resolveKg(id, quality, env)
  // ...
}
```

Worker 里可以直接用全局 `fetch()` 请求上游，按平台补上签名/请求头即可。

脚本侧要改的只有两处：`SOURCES`（声明支持哪些源和音质，要和 Worker 能力一致）和 `API_BASE`。

## 发版 / 更新提示

1. 改 `source/my-source.js` 头部的 `@version`（如 `1.0.1`）
2. 同步改 `version.json` 的 `version`，顺便写 `log`
3. push 到 `main`

用户端脚本启动时会拉 `version.json`，发现版本更高就弹 `updateAlert`（`log` + `updateUrl`）。

## 调试

- 脚本里 `send(EVENT_NAMES.inited, { sources, openDevTools: true })` 可以在桌面端直接打开 DevTools 看日志。
- 本地起 Worker：`cd worker && npx wrangler dev`，然后把 `API_BASE` 临时改成 `http://127.0.0.1:8787`。
- 语法检查：`node --check source/my-source.js`。

## 每日健康检查

`.github/workflows/healthcheck.yml` 每天 09:00（北京时间）跑一次：

- `node --check` 检查源脚本语法
- 校验 `version.json`
- 若配置了仓库变量 `WORKER_URL`，探测 `/health`；再配置 `PROBE_PATH`（如 `/url/kw/000/128k`）可顺带探测取链

配置位置：仓库 Settings → Secrets and variables → Actions → Variables。
