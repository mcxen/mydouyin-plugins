# mcxen · MyDouyin 插件

MyDouyin 插件合集。一个仓库放多个插件，每个插件一个子目录；安装时给 GitHub 子目录 URL 即可。

| 插件 | 说明 |
|---|---|
| [`everything/`](./everything) | 把局域网 Windows 上的 **Everything HTTP Server** 接进来：搜索本机/NAS 媒体文件并直接播放（视频 / 音乐） |

## 安装

```sh
# 装单个插件（子目录 URL）
mydouyin plugin install https://github.com/mcxen/mydouyin-plugins/tree/main/everything

# 看列表 / 校验
mydouyin plugin list
mydouyin plugin verify everything --probe

# 使用
mydouyin --mode everything 关键词
```

> `mydouyin plugin install` 也接受本地目录、`.zip` / `.mdp` 归档、`raw.githubusercontent` 的 manifest 地址。
> 直接给仓库根 URL 不行（根目录没有 `manifest.json`），要带 `/tree/<branch>/<子目录>`。

## 配置方式

- 后端地址 / 域名白名单：各插件 `manifest.json` → `network.baseUrl`、`network.allowedHosts`
- 账号密码：各插件入口脚本顶部常量（如 `everything/plugin.ts` 的 `HTTP_USER` / `HTTP_PASS`）
- 局域网服务把 `network.proxyPolicy` 设成 `direct`，避免系统代理吃掉请求

## 目录约定

```
<plugin-id>/
├── manifest.json
├── plugin.ts        # 入口
├── icon.svg / icon.png
└── test/harness.ts  # 可选：Node 离线验证脚本
```
