# MyDouyin · Everything 媒体库插件

把任意 **Everything HTTP Server**（本机、局域网 Windows、NAS、甚至公网带密码的实例）接进 MyDouyin（支持桌面端、Web、无头伴侣与 Android TV）：搜索全媒体文件、浏览媒体目录与相册目录、左右翻阅同目录图集、Range 直链播放视频与音乐。

## 能力

| 能力 | 说明 |
|---|---|
| 多源 / 多账号 | 支持任意数量 Everything 源，每个源独立地址 + Basic 账号或匿名直连；凭据存在独立域 Cookie 存储，不会随请求泄露给其他源 |
| 全媒体检索与筛选 | 桌面端 `catalogFilters` + Web/TV `channels` 双端对齐；支持「全部媒体 / 视频 / 音乐 / 图片 / 媒体目录 / 相册目录」、排序（最近修改 / 文件大小 / 自然序文件名）与格式筛选 |
| 视频 / 音乐播放 | 直链 Range 206 分段播放；音频精确映射 `url_kind`（`mp3`/`flac`/`m4a`/`aac`/`ogg`/`audio`）与 `content_kind: "audio"`；同目录可播文件自动列为 `variants` 便于切换 |
| 图片 & 相册目录 | 单图走 `content_kind: "gallery"` 且自动加载同目录全部图片（点击图排第 1 张，支持 `←` / `→` 翻页）；「相册目录」直接列出含图片的文件夹并整夹浏览 |
| 媒体目录选集 | 仅列出包含可播视频/音乐的目录（自动排除 `AppData`/`$Recycle.Bin`/`C:\Windows`/`node_modules`/`.git`）；点开后自然序分页列出目录内全部可播文件 |
| 跨端兼容 | ID 采用 `evf::` / `evd::` / `eva::` 格式（不含 `|`），彻底避免与 MyDouyin Core 的 `token|epID` 分隔符冲突，同时向后兼容旧版 `src|path` 历史记录 |

## 安装

```sh
# 方式 1：从 GitHub 子目录安装
mydouyin plugin install https://github.com/mcxen/mydouyin-plugins/tree/main/everything

# 方式 2：在 MyDouyin「设置 → 插件市场 → 直链拉取与市场源」订阅仓库索引
# https://raw.githubusercontent.com/mcxen/mydouyin-plugins/main/index.json

# 校验
mydouyin plugin verify everything --probe
```

## 配置账号

在 MyDouyin 插件页右上角「会话 / 额度」或「设置 → 插件 → Everything → 导入 Cookie」粘贴以下任一格式：

```text
# 1) 每行一个源（或单行用分号 ; 分隔）：名称|地址|用户名|密码（用户名/密码可留空 = 匿名）
Windows|http://10.0.0.2:4321|user|pass
NAS|http://10.0.0.124:4321

# 2) 单行匿名地址
http://10.0.0.2:4321

# 3) 单行 用户名:密码（地址默认用 manifest 的 network.baseUrl）
user:pass

# 4) JSON 数组（桌面端）或 key=value Cookie（Web/Companion）
[{"name":"Windows","url":"http://10.0.0.2:4321","user":"user","pass":"pass"}]
```

- 地址可省略 `http://`；`manifest.network.allowedHosts` 为 `["*"]`，任意局域网/公网主机均放行
- 默认 `proxyPolicy: "direct"`（局域网直连不走代理；若需走系统代理可改为 `"system"`）
- 图片加载由宿主直接发起 GET 请求，因此插件会将 Basic 凭据编码进图片 URL 的 userinfo 中（Go `net/http` 自动转为 `Authorization` 头）
- 若全部源认证失败或不可达，会在界面弹出错误提示与重试按钮；多源场景下部分源离线仍返回健康源数据

## 目录结构

```text
everything/
├── manifest.json   # 清单：capabilities / channels / routes / catalogFilters / network
├── market.json     # 插件市场卡片元信息（中英双语描述与标签）
├── plugin.ts       # moejs 入口脚本（channels / homeFeed / browseCatalog / suggest / detail / episodes / allEpisodes / resolveEpisode / resolvePlayable / importCookie / logout / authStatus）
├── icon.svg / icon.png
└── test/harness.ts # 离线完整契约测试（内置模拟 Everything 服务）+ 可选真机冒烟测试
```

## 本地验证

```sh
# 离线完整契约测试（无需真实服务，也不含任何明文密码）
node --experimental-strip-types everything/test/harness.ts

# 附带真实 Everything HTTP Server 冒烟测试
EV_TEST_CONFIG="Windows|http://10.0.0.2:4321|user|pass" node --experimental-strip-types everything/test/harness.ts
```
