# 闪传 LinkDesk

面向办公场景的局域网高速互传工具：电脑与手机在同一 Wi-Fi / 内网下互传**图片、文件与简短消息**。无需公网服务器、无需第三方网盘，支持网页版（H5）、Windows 轻量托盘桌面版（EXE）与 Android 原生轻量客户端（APK）。

## 三种使用形态

| 形态 | 适用对象 | 特点 |
|---|---|---|
| **网页版 H5（Node 服务）** | 所有电脑与手机浏览器（含 iPhone、鸿蒙） | 零安装、扫码或输地址即用，企业内网断外网也可用 |
| **Windows 桌面版（EXE）** | Windows 主力办公电脑 | 原生托盘常驻、关窗最小化、复制文件到剪贴板（微信/QQ/桌面 Ctrl+V）、原生另存为 |
| **Android 客户端（APK）** | Android 手机（适配小米/红米等） | 安装包不足 100 KB，局域网自动发现免扫码、连接记忆、系统「分享到闪传」、存相册/分享 |

## 核心特性

- **便捷连接与记忆免扫**：
  - 内置局域网自动发现（mDNS `_linkdesk._tcp.local.` 广播 + UDP `45678` 端口广播探测应答）；
  - 首次连接后客户端持久记住主机（本地地址 + 服务端持久 `hostId`），后续打开自动直连；
  - 支持多设备同时连接（多台手机/电脑连同一台主机，全员实时同步，互不顶号）；
  - 电脑局域网 IP 变化时自动广播更新二维码，客户端可按 `hostId` 自动找回换 IP 的主机。
- **上传与下载**：
  - 多文件上传、拖拽上传、粘贴截图秒传（`Ctrl+V`）；
  - 实时进度条、传输速度（MB/s）、取消与失败重试，同一批文件保持选择顺序；
  - 文件自动落盘到电脑本地指定目录；支持单文件下载与批量 ZIP 打包下载。
- **消息与文件预览**：
  - 消息时间线、日期分组、分类筛选（文本/图片/文档/音视频/压缩包）、关键词搜索、批量选择；
  - 内置 200+ 扩展名与 MIME 类型识别（含 WPS、OFD、CAD、PSD 等格式标识）；
  - 支持图片灯箱（缩放/旋转/平移）、文本与代码预览（自动识别 UTF-8 / UTF-16 / GB18030 编码）、Markdown 渲染、PDF 内嵌预览、音视频在线播放（支持 HTTP Range）。
- **状态反馈与安全保护**：
  - WebSocket 实时同步，断线自动重连并自动补拉断线期间的消息；
  - 在线设备列表、在线人数角标、新设备接入提示、设备备注改名（全局同步且持久记忆）；
  - 远程设备删除记录默认只移出列表并保留电脑原文件；修改保存目录、清空全部仅限电脑本机操作；
  - 深色/浅色办公主题、桌面端侧栏一键收缩（`Ctrl+B`）。

## 下载现成成品（免编译，推荐）

仓库 Releases 页面提供打包好的成品：<https://github.com/ssn-0/LinkDesk/releases>

- **`LinkDesk-Windows-Portable.zip`**：Windows 轻量桌面便携包，完整解压到非系统目录（如 `D:\LinkDesk`）后双击 `LinkDesk.exe` 即用。
- **`LinkDesk-Android.apk`**：Android 安装包，传到手机点击安装即可（APK 与电脑网页共享界面，电脑端程序升级界面后手机无需重装 APK）。

## 架构说明（小而轻量的「壳」设计）

| 形态 | 构成 | 是否自带服务端 |
|---|---|---|
| 网页版 H5 | 纯原生 HTML/CSS/JS（零外部 CDN 依赖）+ 外部 `node` 服务 | 服务由本机 Node 运行 |
| Windows EXE | C# WinForms 外壳（约 50KB）+ 系统自带 WebView2 窗口 + 内嵌独立 Node 运行时与服务端 | **自带**（双击拉起内嵌 Node，若 8080 已有闪传服务则自动复用） |
| Android APK | 纯 Java WebView 壳（无重型跨平台框架、无第三方运行时库）+ 原生发现/上传下载/分享桥 | **不带**（纯客户端，自动发现并连接电脑主机） |

两端界面共用 `public/` 下的同一套代码。APK 连接电脑后从电脑实时加载界面，因此**只改动前端界面或后端接口时，已安装的 APK 只需重开 APP 拉取新页面即可，无需重装**；只有修改了 Android 原生 Java 代码（权限、系统分享、自动发现协议、原生桥接口等）才需要重新安装 APK。

## 快速开始

### 方式一：网页版（电脑 Node 运行）

环境要求：Node.js 18 及以上（推荐 22+）。

```bash
npm install
npm start
# 或指定端口
npm start -- --port=8080
```

- Windows 用户也可直接双击 `start.bat`（自动检测重复运行）。
- 启动后浏览器访问 `http://localhost:8080`，手机连同一 Wi-Fi 扫码左侧二维码即可。

### 方式二：Windows 轻量桌面版（便携 EXE）

1. 下载或自行打包 `LinkDesk-Windows-Portable.zip`，完整解压到固定目录（如 `D:\LinkDesk`）。
2. 双击 `LinkDesk.exe`：内嵌独立 Node 后端与系统 WebView2 窗口，无需安装 Node。
3. 点窗口「×」最小化到系统托盘继续后台互传；点托盘图标恢复窗口；右键托盘菜单可设置开机自启、打开保存目录或彻底退出。
4. 把文件发到微信/QQ：点文件卡片的「复制」，到微信/QQ 或桌面按 `Ctrl+V` 粘贴文件本体；或在预览栏点「另存为…」保存到桌面/指定目录。

### 方式三：Android 客户端（APK）

1. 将 `LinkDesk-Android.apk` 传到手机（如小米手机）点击安装，允许「未知来源应用」安装。
2. 首次打开保持与电脑同一 Wi-Fi，APP 自动搜索电脑连接；若自动发现受限，在引导页输入电脑端显示的地址。
3. 后续打开 APP 自动直连已记住的电脑。
4. **系统「分享到闪传」**：在微信/相册/浏览器里点「分享 → 闪传」，文字链接或文件会直接发送到这台电脑（首次分享若尚未连接会自动先连电脑再发）。
5. 在 APP 内预览文件时可一键「保存到相册」「保存到手机」「用应用打开」「分享」。

## 项目目录结构

```
LinkDesk/
├─ server/                  # Node.js 后端（Express + WebSocket + Multer + Archiver + Bonjour）
│  ├─ index.js              # 入口与 API 路由、WS 广播、自动发现与网络变化检测
│  ├─ discovery.js          # mDNS 广播与 UDP 广播探测/应答
│  ├─ store.js              # 元数据与设置持久化、设备备注名记忆
│  ├─ fileTypes.js          # 文件类型与预览方式识别
│  └─ utils.js              # 中文文件名修正、编码识别、网卡 IP 探测
├─ public/                  # 纯原生前端 H5（零外部 CDN 依赖）
│  ├─ index.html
│  ├─ css/style.css
│  └─ js/{icons,api,preview,app}.js
├─ desktop/                 # Windows 轻量桌面外壳（C# WinForms + WebView2）
│  ├─ Program.cs            # 托盘、关窗最小化、单实例、剪贴板复制文件与另存为桥
│  ├─ app.ico
│  └─ README.txt            # 桌面便携包内置说明模板
├─ android/                 # Android 客户端工程（纯 Java WebView 壳，零第三方运行时库）
│  └─ app/src/main/         # MainActivity / NativeBridge / DiscoveryHelper / Uploader
├─ scripts/                 # 一键构建脚本（PowerShell）
│  ├─ build-desktop.ps1     # 编译桌面外壳并输出便携 zip 到 dist/
│  └─ build-android.ps1     # 构建签名 APK 并复制到 dist/
├─ tests/                   # 自动化测试（接口、UI 端到端、多设备同连）
├─ start.bat / start.sh     # 网页版一键启动脚本
└─ package.json
```

## 开发与自行打包

### 构建 Windows 桌面便携包

需要 Windows 系统自带的 .NET Framework 4.8 C# 编译器（`csc.exe`）以及 WebView2 SDK DLL。准备好工具链后运行：

```powershell
powershell -ExecutionPolicy Bypass -File scripts/build-desktop.ps1 -ToolchainDir <工具链目录>
```

工具链目录结构约定为 `webview2/`（存放 WebView2 NuGet 包中的托管 DLL 与 `WebView2Loader.dll`）。产物输出到 `dist/LinkDesk-Windows-Portable.zip`。

### 构建 Android APK

需要 JDK 17、Android SDK 34（platform + build-tools 34.0.0）与 Gradle 8.7。

1. 签名配置：默认本地签名文件不进入版本库。将 `android/keystore.properties.example` 复制为 `android/keystore.properties` 并填入你的 keystore 路径与密码（或将签名文件放在 `android/keystore/` 下）。未配置密码时构建会使用默认 debug 签名。
2. 运行构建脚本：

```powershell
powershell -ExecutionPolicy Bypass -File scripts/build-android.ps1 -ToolchainDir <工具链目录>
```

工具链目录结构约定：`jdk/jdk-17.0.2`、`android-sdk`、`gradle-8.7`。产物输出到 `dist/LinkDesk-Android.apk`。

> **注意**：请妥善保管自己的 keystore 文件与密码，不要提交到公开仓库（仓库 `.gitignore` 已默认排除 `*.keystore` 与 `keystore.properties`）。后续升级覆盖安装需使用同一签名证书。

## 自动化测试

```bash
npm test                 # 后端接口与 WebSocket 测试
npm run test:ui          # Playwright 桌面与移动端 UI 测试（需本机 Edge 或 Chrome）
npm run test:multi       # 多设备同连专项测试（1 电脑 + 多台手机并发）
```

## 常见问题（FAQ）

- **首次连接到底要不要扫码？有记忆吗？**
  同一 Wi-Fi 下，APK 优先通过局域网自动发现（UDP 广播 + mDNS）直接连上电脑，通常不用扫码；只有网络隔离广播时才需首次扫码或手动输入一次 IP。首次连上后会持久记住主机地址，后续打开 APP 自动直连，无需再扫。
- **电脑换 Wi-Fi 导致局域网 IP 变了怎么办？**
  电脑本机访问 `http://localhost:8080` 不受影响，页面二维码会自动刷新为新 IP；APK 会自动重新搜索并连回这台电脑（多台候选主机时引导选择以免连错电脑）。手机浏览器若收藏了旧 IP 地址，重扫新二维码即可。
- **想换端口怎么操作？**
  - 源码/网页版：`npm start -- --port=9000` 或设置环境变量 `LINKDESK_PORT=9000`（端口被占也会自动顺延到空闲端口）。
  - 桌面 EXE：默认 8080 被占自动顺延；指定首选端口可设环境变量 `LINKDESK_PREFERRED_PORT=9000` 后运行 `LinkDesk.exe`。
  - 换端口后手机扫新二维码或输入新 `IP:端口` 连接即可。
- **手机想换一台电脑连接 / 手动指定地址？**
  打开「连接中心」（顶栏带人数角标的二维码按钮）：在「附近可连接的电脑主机」点「连接此主机」，或在下方「手动换主机」输入框输入 IP（不写端口默认 `8080`）或 `IP:端口` 点连接。APK 内切换成功会更新记忆的主机地址；普通网页端则直接跳转访问新主机页面。
- **手机浏览器地址栏直接输 IP 却跳到百度搜索？**
  部分手机浏览器会把纯数字 IP 当搜索词。请在前面补全 `http://` 再输（例如 `http://192.168.1.50:8080`）即可直接打开。
- **手机搜不到或打不开**：确认手机与电脑在同一 Wi-Fi；关闭访客网络 AP 隔离；Windows 防火墙允许 Node.js 或 LinkDesk.exe 通过「专用网络」；关闭电脑全局 VPN/TUN 代理。
- **手机端安全性**：远程设备删除记录默认只移出互传列表、保留电脑磁盘原文件；修改电脑保存目录与清空全部记录仅限电脑本机操作。

## License

MIT
