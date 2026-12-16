# MyDouyin · Everything 媒体库插件

把局域网 Windows 上的 **Everything HTTP Server** 接进 MyDouyin：搜索本机/NAS 上的媒体文件并直接播放。

- 搜索：Everything 的 JSON 接口（`/?search=…&json=1`，带 `ext:` 过滤视频/音乐）
- 播放：Everything 的文件直链（支持 HTTP Range，已验证 206 分段）
- 认证：Everything HTTP Server 的 Basic 认证，写在 `plugin.ts` 顶部的 `HTTP_USER` / `HTTP_PASS`

## 文件

| 文件 | 说明 |
|---|---|
| `manifest.json` | 插件清单：id `everything`，`network.baseUrl=http://10.0.0.2:4321`，`allowedHosts=["10.0.0.2"]`，`proxyPolicy=direct`（局域网不走代理） |
| `plugin.ts` | 导出 `channels / homeFeed / browseCatalog / suggest / detail / episodes / allEpisodes / resolveEpisode / resolvePlayable` |
| `icon.svg` / `icon.png` | 图标 |
| `test/harness.ts` | Node 验证脚本（真实打 Everything 服务，跑全部 hook） |

## 安装

```sh
# 从 GitHub 子目录安装
mydouyin plugin install https://github.com/mcxen/mydouyin-plugins/tree/main/everything

# 或从本地目录
mydouyin plugin install ~/Documents/OpenSpring/mydouyin-plugins/everything

mydouyin plugin list
mydouyin plugin verify everything --probe
mydouyin --mode everything 电影名
```

## 改配置

- 换 Everything 地址：改 `manifest.json` 的 `network.baseUrl` 和 `allowedHosts`（IP 或域名）
- 换账号密码：改 `plugin.ts` 顶部 `HTTP_USER` / `HTTP_PASS`（只支持 ASCII 密码）

## 设计说明

- `browseCatalog` 同时承担分类浏览和搜索：`q.query` 是关键词，`q.kind` / `filters.kind` 是频道（`videos` / `music`），`filters.sort` 支持 `date_modified` / `size` / `name`
- 文件路径作为 `id` / `episodeToken` 贯穿：`detail(path)` → `episodes(path)` → `resolveEpisode(path)` → `resolvePlayable(path)`，全程无状态，不需要会话
- 播放 URL 由 `Everything 基地址 + 百分号编码的路径` 组成，`Authorization: Basic …` 放在 `resolved.headers` 里交给播放器
- `url_kind`：视频统一 `mp4`（渐进式，`sniff_container_magic: true` 让宿主自己嗅探容器），音频用 `mp3`（命中 `IsAudioURLKind`）
- 图片只有 `content_kind: "gallery"` 的雏形；因为相册图片带 Basic 认证，宿主加载图片时未必带 `Authorization`，暂未做专门的图片频道

## 已验证

- `mydouyin plugin verify <dir> --probe`（v0.3.19 darwin-arm64）：manifest / channels / homeFeed（3 sections，120ms）/ browseCatalog（6 cards）全部 PASS
- Node harness：homeFeed 3 段、按大小排序 Top 文件、音乐频道、suggest、detail/episodes/resolvePlayable、Range 请求 206 返回 4096 字节
