# mcxen · MyDouyin 插件

MyDouyin（基于纯 Go `moejs` 插件运行时）第三方插件仓库，同时支持**插件市场索引订阅**与**单插件子目录直装**。

| 插件 | 版本 | 说明 |
|---|---|---|
| [`everything/`](./everything) | `0.3.0` | 接入任意局域网 / 公网 **Everything HTTP Server**：多源聚合、视频/音乐 Range 直链播放、同目录图集相册、媒体目录选集 |
| [`smb/`](./smb) | `0.1.0` | 配套纯 Go SMB2/SMB3 轻量桥接，接入局域网 **NAS / Windows / macOS SMB 共享**：多共享聚合、Range 206 流式播放、媒体目录选集与相册图集 |
| [`cum-st/`](./cum-st) | `0.1.0` | 接入 **cum.st（OnlyHaven）** 公开 API：支持创作者目录/主页、多清晰度视频播放、高清图集画廊、直链搜索与自定义订阅创作者置顶 |

## 安装

### 1. 插件市场订阅（推荐，支持版本更新提醒与 SHA-256 校验）

在 MyDouyin 打开 **设置 → 插件市场 → 直链拉取与市场源**，粘贴索引地址并点击 **拉取安装**：

```text
https://raw.githubusercontent.com/mcxen/mydouyin-plugins/main/index.json
```

### 2. 命令行安装单个插件

```sh
# 从 GitHub 子目录安装
mydouyin plugin install https://github.com/mcxen/mydouyin-plugins/tree/main/everything

# 查看列表 / 校验
mydouyin plugin list
mydouyin plugin verify everything --probe

# 使用
mydouyin --mode everything 关键词
```

> `mydouyin plugin install` 同样接受本地目录、`.zip` / `.mdp` 归档及 `raw.githubusercontent` 清单地址。

## 账号与网络配置

- 认证与多源配置统一通过 MyDouyin 的 **导入 Cookie** 入口（`capabilities` 含 `cookie_auth`）保存在宿主会话存储中，重启不丢失，无需把账号密码写进仓库代码。
- 局域网服务建议在 `manifest.json` 中设置 `"proxyPolicy": "direct"`，避免系统代理拦截内网地址。

## 仓库结构与打包

```text
.
├── everything/           # 插件目录（manifest.json / market.json / plugin.ts / icon.* / test/）
├── types/                # MyDouyin 插件宿主与 Hook TypeScript 声明
├── scripts/              # 确定性 .mdp 打包与 index.json 生成脚本
├── dist/                 # 打包产物 <id>-<version>.mdp
└── index.json            # MyDouyin 插件市场索引
```

打包与校验：

```sh
# 运行离线契约测试
node --experimental-strip-types everything/test/harness.ts

# 重新打包 dist/*.mdp 并更新 index.json
python3 scripts/build-market.py
python3 scripts/build-market.py --check
```
