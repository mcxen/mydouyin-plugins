# MyDouyin · SMB 共享插件

通过内置纯 Go **SMB2/SMB3 → HTTP Range 桥接**（`smb/bridge/`）把局域网 NAS、Windows 共享、macOS SMB 共享接入 MyDouyin（桌面端 / Web / 无头伴侣 / Android TV）。

> **为什么需要轻量桥接？**
> MyDouyin 插件运行在纯 Go `moejs` 沙箱中，插件侧仅开放 `fetch(http/https)`，播放器与图片加载器也仅接受 HTTP/HTTPS 流，无法直接发起 TCP 445 的二进制 SMB2/3 握手。因此本插件配套一个单文件零 CGO 的 Go 桥接服务，把 SMB2/3 共享映射为带索引缓存与 HTTP `206 Partial Content` 分段直链的本地/局域网接口。

## 能力

| 能力 | 说明 |
|---|---|
| 原生 SMB2 / SMB3 | 基于纯 Go `go-smb2` 直连 TCP 445（支持 NTLMv2 认证、域账号 `DOMAIN;user`、匿名访客、子目录挂载），同时也支持 `file://` 挂载已由系统挂载的 SMB 路径（如 macOS `/Volumes/NAS`） |
| Range 206 流式播放 | 基于 `smb2.File.Seek` + `http.ServeContent` 真正按需分段读取，拖动几十 GB 的 MKV / MP4 进度条秒开不整文件缓存 |
| 多共享聚合 | 支持在 MyDouyin 里同时配置多个 SMB 共享或远端桥接；桥接重启后插件自动无感重注册动态共享 |
| 全媒体与目录相册 | 支持「全部媒体 / 视频 / 音乐 / 图片 / 媒体目录 / 相册目录」，按最近修改 / 大小 / 自然序文件名排序与格式筛选；图片自动加载同目录整夹图集支持 `←` / `→` 翻页 |
| 安全隔离 | 凭据存在独立域 Cookie 中不泄露；SMB 密码不会出现在图片 URL 或播放历史里；非本机监听默认关闭动态注册并支持 `--token` 鉴权 |

## 快速开始

### 1. 启动 SMB 桥接（两种方式任选）

**方式 A：本机零配置模式（适合在当前电脑运行 MyDouyin 桌面端）**

```sh
cd smb/bridge
go run .
# 默认仅监听 127.0.0.1:4322，自动开启本地动态注册
```

**方式 B：预设共享 + Token 模式（适合部署在 NAS / 局域网服务器，供桌面端 / Web / Android TV 共享访问）**

```sh
cd smb/bridge
go build -o smb-bridge .
./smb-bridge \
  --listen 0.0.0.0:4322 \
  --token my-secret-token \
  --share "电影=smb://user:pass@192.168.1.10/Movies" \
  --share "音乐=smb://user:pass@192.168.1.10/Music"

# 若 macOS / Linux 已把 SMB 挂载到本机目录，也可直接用 file://
./smb-bridge --share "NAS=file:///Volumes/Media"
```

### 2. 安装插件到 MyDouyin

```sh
# 方式 1：从 GitHub 子目录安装
mydouyin plugin install https://github.com/mcxen/mydouyin-plugins/tree/main/smb

# 方式 2：在 MyDouyin「设置 → 插件市场 → 直链拉取与市场源」订阅
# https://raw.githubusercontent.com/mcxen/mydouyin-plugins/main/index.json

# 校验
mydouyin plugin verify smb --probe
```

### 3. 在 MyDouyin 中配置 SMB 共享

点击插件页右上角「会话 / 额度」或「设置 → 插件 → SMB 共享 → 导入 Cookie」，粘贴任一格式：

```text
# 方式 A：动态注册 SMB 共享（配合本机 127.0.0.1:4322 桥接）
NAS影音|http://127.0.0.1:4322|smb://user:pass@192.168.1.10/Movies
# 简写（自动使用默认桥接地址 http://127.0.0.1:4322）：
NAS影音|smb://user:pass@192.168.1.10/Movies
smb://WORKGROUP;user:pass@192.168.1.10/Media/SubDir

# 方式 B：连接已用 --share 预设共享的远端桥接（无需在插件里填 SMB 密码）
家庭NAS|http://192.168.1.10:4322|my-secret-token
# 无 Token 简写：
http://127.0.0.1:4322

# 方式 C：JSON 数组
[{"name":"NAS","bridge":"http://127.0.0.1:4322","smb":"smb://user:pass@192.168.1.10/Movies","token":""}]
```

## 目录结构

```text
smb/
├── manifest.json     # MyDouyin 插件清单（capabilities / channels / routes / catalogFilters）
├── market.json       # 插件市场卡片元信息
├── plugin.ts         # moejs 插件入口
├── icon.svg / icon.png
├── bridge/           # 纯 Go SMB2/SMB3 → HTTP Range 206 桥接服务（不打入 .mdp）
└── test/harness.ts   # 自动编译并拉起真实 Go smb-bridge 的全链路端到端测试
```

## 本地验证

```sh
# Go 桥接单元测试
cd smb/bridge && go test -v ./...

# 插件 + 真实 Go 桥接全链路端到端测试
node --experimental-strip-types smb/test/harness.ts
```
