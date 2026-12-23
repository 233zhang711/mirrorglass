# MirrorGlass

极简 Mac 风格、超低延迟的 **Android → Windows** 手机画面映射与反向控制桌面工具。

无需在手机安装任何 App，无需 Root，解压即用（发布包已内置 `adb.exe` 与官方 `scrcpy-server v5.2`）。

---

## 核心特性

- **纯屏无框 Mac 质感**：无标题栏、无常驻工具栏，Windows 11 原生大圆角 + 柔和立体阴影，平时只呈现干净的手机屏幕。
- **悬浮触发式毛玻璃胶囊**：鼠标移入画面顶部/底部时柔滑浮现半透明毛玻璃控制条（置顶、熄屏省电、一键切无线、截图、设置、返回/桌面/多任务/音量/通知栏/旋转），移开自动隐藏。
- **超低延迟硬件链路**：手机端 `MediaCodec` 实时低延迟编码 → 本地零拷贝二进制通道 → 桌面端 `WebCodecs` 显卡硬解 + 单槽零缓冲送显，原生支持 60Hz / 120Hz 高刷。
- **无闪烁等比例缩放 + 横竖屏自动旋转**：底层拦截 Win32 `WM_SIZING` 消息实现零抖动锁定宽高比；手机切换横屏玩游戏/看视频时桌面窗口自动平滑跟随。
- **即插即用 + 一键有线转无线**：USB 插入自动检测秒连；点击顶部 Wi-Fi 图标即可自动配置 `adb tcpip 5555` 并无缝切换为无线投屏，拔掉数据线继续用。
- **隐形效率交互**：
  - 双向剪贴板自动同步
  - 电脑直接打中文（原生 Windows 输入法选词上屏，无需手机装第三方键盘）
  - 文件拖入窗口自动传至手机 `/sdcard/Download/`，拖入 `.apk` 自动安装
  - 一键熄屏投屏省电（手机黑屏，电脑画面和操作不受影响）

---

## 快速使用（Windows）

1. 前往本仓库的 **[Releases](../../releases)** 页面下载最新版：
   - **便携版（免安装）**：`MirrorGlass-v0.1.0-windows-x64-portable.zip` → 解压后双击 `MirrorGlass.exe`
   - **安装版**：`MirrorGlass_0.1.0_x64-setup.exe` → 双击安装
2. 在 Android 手机上开启 **开发者选项 → USB 调试**（小米/OPPO 机型建议同时打开「USB 调试（安全设置）」以允许电脑触控）。
3. 插上 USB 数据线并在手机弹窗点击「允许 USB 调试」，MirrorGlass 会自动弹出纯屏手机窗口。

---

## 常用快捷操作

| 操作 / 快捷键 | 功能 |
| :--- | :--- |
| **鼠标左键点击 / 拖动** | 手机触控 / 滑动 |
| **鼠标滚轮** | 上下 / 左右滚动 |
| **鼠标右键** | 返回（熄屏时同时唤醒） |
| **鼠标中键** | 回到手机主屏幕 (Home) |
| **`Alt + 鼠标左键拖动`** | 在纯屏任意位置直接拖动窗口 |
| **`Alt + T`** | 切换窗口置顶（固定在最前端） |
| **`Alt + O`** | 切换手机熄屏省电 / 亮屏 |
| **`Alt + W`** | USB 一键切换为 Wi-Fi 无线投屏 |
| **`Alt + S`** | 瞬间截图（复制剪贴板 + 保存至 `图片/MirrorGlass`） |
| **`Alt + H / B / R`** | 桌面 / 返回 / 最近任务 |
| **拖入文件 / `.apk`** | 普通文件自动传到 `Download`，APK 自动安装 |

---

## 本地从源码构建（Windows）

环境要求：Node.js 20+、Rust stable (MSVC)、WebView2 Runtime（Win10/11 已内置）。

```powershell
# 1. 自动下载并校验官方 scrcpy v5.2 运行时 (adb.exe + scrcpy-server)
./scripts/fetch-runtime.ps1

# 2. 安装前端依赖
npm install

# 3. 本地开发运行
npm run tauri dev

# 4. 打包 Windows 安装包
npm run tauri build
```

## 开源致谢

- 底层 Android 采集与控制协议基于 [Genymobile/scrcpy](https://github.com/Genymobile/scrcpy)（Apache-2.0）
- 桌面框架基于 [Tauri v2](https://v2.tauri.app/)
