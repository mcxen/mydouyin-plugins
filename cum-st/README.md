# MyDouyin · cum.st（OnlyHaven）插件

把 **cum.st（OnlyHaven）** 的公开 API 接入 MyDouyin（桌面端 / Web / 无头伴侣 / Android TV），完整支持**创作者**与**作品（视频 / 图集 / 音频）**浏览、搜索与播放，对齐 AcayFlower 里的 `cum-st` 创作者订阅能力。

## 能力

| 能力 | 说明 |
|---|---|
| 创作者目录 & 主页 | 按平台（OnlyFans / Fansly / Patreon）与排序（收藏 / 最近更新 / 作品数 / 最新收录 / 名称）浏览创作者；点击视频创作者进入连播选集并在 `variants` 展示相似创作者，点击纯图集创作者直接打开画廊 |
| 作品浏览 & 多清晰度 | 支持今日/本周/本月热门榜、视频作品、图集作品与最新作品；视频附件自动识别 `original` / `1080p` / `720p` / `240p` 多清晰度线路并支持 Range 206 流式播放；同时正确处理 `kind="gif"` 实际为 `.mp4` 的视频附件 |
| 高清图集画廊 | 图片作品走 `content_kind: "gallery"`，列表用 `img.cum.st` 缩略图、详情页加载 `cdn.cum.st` 原图并支持 `←` / `→` 翻页；通过 `manifest.network.imageReferer: "https://cum.st/"` 自动携带防盗链头 |
| 联合搜索 & 直链直达 | 搜索框支持关键词同时检索创作者与作品，也支持直接粘贴 `https://cum.st/creators/<service>/<id>[/post/<postId>]` 或 `patreon/6255090` 直达创作者/作品 |
| 订阅创作者置顶（可选） | 免登录即可使用；可选在右上角「会话 / 额度」或「导入 Cookie」粘贴一个或多个创作者地址，首页最上方会优先展示「我的订阅创作者」与「订阅创作者最新作品」 |

## 安装

```sh
# 方式 1：从 GitHub 子目录安装
mydouyin plugin install https://github.com/mcxen/mydouyin-plugins/tree/main/cum-st

# 方式 2：在 MyDouyin「设置 → 插件市场 → 直链拉取与市场源」订阅
# https://raw.githubusercontent.com/mcxen/mydouyin-plugins/main/index.json

# 校验
mydouyin plugin verify cum-st --probe
```

## 订阅创作者（可选）

免登录即可浏览全部公开创作者与作品。若希望在首页顶部置顶自己关注的创作者，可在「会话 / 额度」→「导入 Cookie」粘贴以下任一格式：

```text
# 每行一个创作者（支持完整链接、service/id 或 名称|地址）
https://cum.st/creators/patreon/6255090
onlyfans/30340311
Wargame Paper|patreon/6255090
```

## API 端点（基于官方 OpenAPI `/swagger/openapi.yaml`）

- 创作者目录：`GET /api/v1/creators?o=&n=&q=&service=&sort=&content=imported`
- 创作者详情 / 相似：`GET /api/v1/{service}/user/{id}/profile`、`GET /api/v1/{service}/user/{id}/similar`
- 创作者作品：`GET /api/v1/{service}/user/{id}/posts?o=&n=&type=&q=`
- 全站作品 / 热门榜：`GET /api/v1/posts?o=&n=&q=&service=&type=&sort=`、`GET /api/v1/posts/popular?period=&o=&n=&type=&service=`
- 单作品详情：`GET /api/v1/{service}/user/{id}/post/{postId}`
- 缩略图与媒体直链：`https://img.cum.st/thumbnail/{storageKey}/preview.webp`、`https://img.cum.st/creator/{service}/{id}/avatar.webp`、`https://cdn.cum.st/media/{storageKey}/{variant}`

## 本地验证

```sh
# 离线契约测试
node --experimental-strip-types cum-st/test/harness.ts

# 真实 cum.st 接口 + Range 206 冒烟测试
LIVE_CUM_TEST=1 node --experimental-strip-types cum-st/test/harness.ts
```
