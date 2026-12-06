# dsh-screenshot-macos

[![license](https://img.shields.io/badge/license-MIT-4D6BFE)](LICENSE)
[![dsh](https://img.shields.io/badge/dsh-0.2.2--rc.3%2B-4D6BFE)](https://github.com/deepseek-ai/deepseek-harness)

> 还没发布到 npm：请用 Git 地址（`github:zhaoyanbo1/dsh-screenshot-macos`）安装，或在 **插件 → 发现** 里添加本仓库的插件索引。只填包名会 404。

[English](README.md) | 中文

在 macOS 上给 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 的对话框加一个截图按钮：框选屏幕任意区域，图片立刻作为附件进入草稿，补一句话就能发。

![工具行里的截图按钮](docs/preview.png)

## 为什么

给 Agent 截图问问题（界面、报错、图表）本来就该是顺手的事，但通常要：切到别的截图工具 → 存成文件 → 再到文件选择器里翻出来。这个插件把系统级框选直接搬进输入框：

- **两种模式**——「隐藏窗口」模式下画面里不出现 DSH 自己；「保留窗口」模式可以把它一起截进去。
- **键盘优先**——窗口内任意位置按 `⌃⌥⌘1` / `⌃⌥⌘2` 直接开截。
- **不依赖外置 app**——首次使用时编译一个小的 ScreenCaptureKit 框选器，之后直接从插件缓存目录运行。
- **和粘贴同一条通路**——PNG 会变成真正的输入框附件，缩略图、预览、发送行为与粘贴图片完全一致。
- **只在本机**——没有联网请求，没有遥测，没有上传服务。

## 安装

要求：**macOS 14 或更新版本**、**DeepSeek Harness 0.2.2-rc.3 或更新版本且带图形客户端**（按钮长在输入框工具行里，TUI 没有地方放），以及 **Xcode 命令行工具**（或完整 Xcode），用于首次编译框选器：

```sh
xcode-select --install
```

### 先选对 profile

`dsh plugin --profile <名字>` 只是把包装进某个 DSH profile 目录。这个插件**还没发布到 npm**，下面每条命令都从 Git 仓库安装。按你实际在用的客户端选一行：

| 你在用 | profile | 安装命令 |
| --- | --- | --- |
| **DSH 桌面版**（macOS 应用） | `desktop` | `dsh plugin --profile desktop add github:zhaoyanbo1/dsh-screenshot-macos` |
| **dsh web**（浏览器） | `web` | `dsh plugin --profile web add github:zhaoyanbo1/dsh-screenshot-macos` |
| **TUI**（终端里的 `dsh`） | — | 不支持：没有输入框工具行，按钮无处可放。 |

插件市场页面只会印一个默认 profile——dsh.so 给的是 web 命令，dshsea 默认给的是 TUI 片段。两者都不是另一个插件，只是 profile 目录不同；TUI 没有输入框工具行，装上也出不来按钮。忽略 TUI 那段，按你实际在用的客户端选上表里那一行（macOS 桌面应用是 `desktop`）。

### 从「插件」页面安装

1. 打开侧边栏的 **插件**。
2. 选择 **添加插件** → **安装第三方插件**。
3. 输入 `github:zhaoyanbo1/dsh-screenshot-macos`，点 **安装**。
4. 如果页面提示需要重启，重启 DeepSeek Harness。
5. 第一次截图时，按 macOS 提示给 DeepSeek Harness 授予 **屏幕录制** 权限。

安装后组合包默认已启用。按钮没出现时，先确认 **插件 → 已安装** 里它处于开启状态，再重启一次。

### 从插件市场安装

本仓库自带一个 format-1 索引：`https://raw.githubusercontent.com/zhaoyanbo1/dsh-screenshot-macos/main/market/index.json`。在 **插件 → 发现 → 添加索引源** 里填入它，之后在 Discover 里一键安装和更新。每个版本都从本仓库的固定提交安装，不需要 npm 账号。

### 从本地克隆安装

在 **添加插件 → 安装第三方插件** 里填克隆目录的绝对路径即可；改完重启就生效，开发时最快。

### 为什么 dsh.so 显示「L4 沙箱失败」

`package.json` 里声明了 `dsh.bundle.platforms: ["darwin"]`，所以 DSH 在非 macOS 主机上会直接以 `unsupported-platform` 拒绝安装。dsh.so 的 L4 检查是在 Windows 沙箱里跑安装，于是这个插件每次都被记成安装失败；它的 L1–L3 归档检查是通过的，在 Mac 上安装也完全正常。如果去掉这条声明，L4 会变绿，但代价是 Windows 和 Linux 主机能装上一个在那里根本跑不起来的包，所以这条声明保留。

## 使用

按钮在输入框左下角的工具行里，位于 **+** 右边。点主按钮按当前模式直接截；点右侧小箭头或右键主按钮可以切换模式。

| 模式 | 截到的画面 | 快捷键 |
| --- | --- | --- |
| **隐藏窗口后截图**（默认） | DSH 窗口之下的屏幕内容，画面里没有 DSH | `⌃⌥⌘1` |
| **保留窗口截图** | 当前屏幕原样，包含 DSH 窗口 | `⌃⌥⌘2` |

点按钮后整屏冻结并压暗，拖动框选，按 `Return` 确认；`Esc`、右键或 5 分钟超时会取消。小于 8×8 点的拖动视为误触。图片只插入草稿，不会自动发送。

## 工作原理

| 路径 | 作用 |
| --- | --- |
| `index.js` | 宿主半边：提供 `/dsh-screenshot-macos` 下的同源路由，编译并运行原生框选器，保留最近 20 张截图。 |
| `native/dsh-snip.swift` | 框选器：ScreenCaptureKit 冻结画面，每个显示器一个无边框面板，负责压暗、选框、尺寸角标和 PNG 导出。 |
| `client.js` | 前端半边：把按钮注册到 `conversation.input.left`，用 Portal 挂菜单与提示，最后把 PNG 变成输入框附件。 |
| `cordis.patch.yml` | 插入插件行的组合包补丁。 |

框选器首次使用时编译到 `~/Library/Caches/dsh-screenshot-macos/dsh-snip`（`xcrun swiftc -O -parse-as-library`），`native/dsh-snip.swift` 改动后会自动重编。「隐藏窗口」并不是真的把窗口藏起来，而是用 `CGWindowListCreateImage(.optionOnScreenBelowWindow)` 抓宿主窗口之下的画面——没有隐藏动画要等，也不会把窗口留在隐藏状态。

完整设计、路由和实现细节见 [docs/DETAIL.zh.md](docs/DETAIL.zh.md)。

## 常见问题

| 现象 | 处理 |
| --- | --- |
| 找不到按钮 | 到 **插件 → 已安装** 启用这个组合包，然后重启 DSH。 |
| 提示需要「屏幕录制」权限 | 系统设置 → 隐私与安全性 → 屏幕录制 → 勾选 **DeepSeek Harness**，然后重启应用。 |
| 提示截图组件不可用 | 安装命令行工具：`xcode-select --install`。首次截图需要 10–30 秒编译框选器。 |
| 第一次截图很慢 | 正常，首次要编译；之后每次启动通常在 1 秒以内。 |
| 某块区域是全黑 | 部分 DRM 视频和受保护窗口不允许 ScreenCaptureKit 抓取。 |
| 想清掉旧图或日志 | 删除 `~/Library/Caches/dsh-screenshot-macos/`，下次截图会重新生成。 |

前端诊断写入 `~/Library/Caches/dsh-screenshot-macos/diag.log`；宿主也会在 `GET /dsh-screenshot-macos/status` 报告框选器状态。

卸载：在 **插件** 页面卸载，再按需删除上面的缓存目录。

## 隐私

截图写入 `~/Library/Caches/dsh-screenshot-macos/captures/`，只通过同源的 localhost 路由提供给 DSH 前端。插件不发起任何外部网络请求，也不收集遥测。发送消息后，图片按 DSH 的普通附件流程处理。

## 开发

```sh
git clone https://github.com/zhaoyanbo1/dsh-screenshot-macos.git
cd dsh-screenshot-macos

node --check index.js
node --check client.js
node scripts/check.mjs          # 清单、locale、文档、插件索引
node scripts/market-index.mjs   # 发版时重新生成 market/index.json
```

手动编译框选器：

```sh
xcrun swiftc -O -parse-as-library -o /tmp/dsh-snip native/dsh-snip.swift \
  -framework AppKit -framework ScreenCaptureKit -framework CoreGraphics \
  -framework ImageIO -framework UniformTypeIdentifiers -framework CoreText
```

两个需要显式开启的调试入口：

- 用 `DSH_SCREENSHOT_DEBUG=1` 启动 DSH 后，`POST /dsh-screenshot-macos/capture` 才接受 `debugRect`（`{x, y, width, height}`），跳过交互式框选。
- 打开 Web 控制台后，`window.__dshScreenshot.run('hide' | 'keep')` 可以复跑一次截图，`.report()` 会把前端诊断写到宿主日志。

## 插件市场

本仓库发布一个 format-1 的 DSH 插件索引：

```
https://raw.githubusercontent.com/zhaoyanbo1/dsh-screenshot-macos/main/market/index.json
```

在 **插件 → 发现 → 添加索引源** 里填入该地址，就能从 Discover 安装和更新。每个版本都从本仓库的固定提交安装（`git+https://github.com/zhaoyanbo1/dsh-screenshot-macos.git#<sha>`），所以「发布」就是把代码推到 GitHub——不需要 npm 账号，也不需要 GitHub Pages。推完要作为版本 pin 的代码后运行 `node scripts/market-index.mjs`，并提交 `market/index.json`。

插件也已按社区 [awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin) 目录的要求整理好，等待收录。

## 许可证

[MIT](LICENSE)
