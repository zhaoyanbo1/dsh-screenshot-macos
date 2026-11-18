# 对话框截图

把系统级框选截图搬进 DSH 对话框：截图按钮就长在输入框左下角的工具行里（在「+」和权限选择器右边），框完区域图片立刻作为附件进入草稿，可以继续补文字再发送。

![工具行里的截图按钮](preview.png)

## 两种模式

| 模式 | 冻结画面 | 快捷键 |
| --- | --- | --- |
| 隐藏当前窗口（默认） | 不含 DSH 窗口本身，露出窗口下面的内容 | `⌃⌥⌘1` |
| 保持窗口可见 | 原样截取整屏，包含 DSH 窗口 | `⌃⌥⌘2` |

- 点主按钮 = 用当前模式直接截。
- 点右侧小箭头（或右键主按钮）= 展开模式菜单，可以顺手切换模式；选择会记住（localStorage）。
- 两种模式都能用全局快捷键触发（窗口聚焦时生效）。

## 交互

- 点按钮后整屏变暗并显示冻结画面 → 拖动框选 → `回车` 确认，`ESC` / 右键 / 超时取消。
- 框选时实时显示像素尺寸；小于 8×8 点的拖动视为误触。
- 完成后图片以附件形式插入输入框，与手动粘贴/拖入图片走同一条通路（同一套缩略图、预览、上传）。
- 鼠标按下时不会抢走编辑器焦点，截完可以直接继续打字；截图进程结束时还会把焦点还给 DSH。
- 出错（没给屏幕录制权限、编译器缺失、超时等）会在按钮上方弹出提示条。

## 实现

三个部分，全部放在这个包内，不依赖外置 app：

1. **宿主半边 `index.js`**（跑在 DSH 里）：提供同源路由 `/dsh-screenshot-macos`：
   - `POST /capture` 跑一次框选（`{ mode: 'hide' | 'keep' }`）；
   - `GET /captures/<id>.png` 取回图片，`GET /status` 看状态；
   - `POST /diag` 记录前端诊断，`GET /diag?lines=N` 读日志；
   - `POST /warmup` 预热编译。
2. **框选器 `native/dsh-snip.swift`**：首次使用时用 `xcrun swiftc -O -parse-as-library` 编译到 `~/Library/Caches/dsh-screenshot-macos/dsh-snip`，源码改了会自动重编。
   - 用 ScreenCaptureKit 冻结整屏，每个显示器一个无边框置顶面板（`.nonactivatingPanel` + `screenSaverWindow` 层级）负责画冻结图、压暗、选框和尺寸角标。
   - 「隐藏当前窗口」不是真的把窗口藏起来，而是通过 `CGWindowListCreateImage(.optionOnScreenBelowWindow)` 抓宿主窗口之下的画面（该 API 在新 SDK 里只是编译期废弃，运行期仍可用 `dlsym` 取到）。所以没有隐藏动画等待、不会把窗口留在隐藏状态、也不会有「截到自己」的问题。
   - 按像素坐标裁剪（points × backingScaleFactor），`CGImageDestination` 写 PNG。
3. **前端半边 `client.js`**：把按钮注册到 `conversation.input.left` 槽位，菜单与提示条用 `createPortal` 挂到 `document.body`；拿到 PNG 后 `new File(...)` → `conversation.createDrafts(sessionId, [file], true)` → `inputActions.addAttachments(ids)`，失败时回退成 `@<缓存路径>` 文本。

## 权限

首次截图需要给「DeepSeek Harness」授予 **屏幕录制**（系统设置 → 隐私与安全性 → 屏幕录制）。没授权时截图会失败并提示。

不需要辅助功能（Accessibility）权限。
