<p align="center">
  <img src="assets/icon.png" width="160" height="160" alt="Phonemic logo" />
</p>

# Phonemic

[English](README.en.md) | 简体中文

[![CI](https://github.com/dsjerry/phonemic/actions/workflows/ci.yml/badge.svg)](https://github.com/dsjerry/phonemic/actions/workflows/ci.yml)
[![Release](https://github.com/dsjerry/phonemic/actions/workflows/release.yml/badge.svg)](https://github.com/dsjerry/phonemic/releases)

把手机变成 Mac 的麦克风。

macOS 上的 Mac mini 没有内置麦克风，视频会议只能外接耳麦。Phonemic 的做法是：手机浏览器采集麦克风，同一 Wi-Fi 下通过 WebRTC 点对点送到 Mac，再经 `setSinkId` 输出到 BlackHole 虚拟声卡——飞书、Zoom、腾讯会议直接把 BlackHole 当成麦克风即可。

**定位：一条专注于「手机 → Mac 麦克风」的局域网精简方案——手机免安装 App，Mac 侧打包即用并提供 BlackHole 安装引导，默认启用安全配对。**

- **手机免安装 App**：手机端是浏览器打开的网页（iPhone Safari / Android Chrome），扫码即用，不需要装 APK / IPA，也不需要注册账号。
- **Mac 侧开箱即用**：提供打包好的 dmg 与菜单栏应用；首次启动检测不到 BlackHole 2ch 时自动弹出安装引导，不用自己翻教程。
- **默认安全配对**：二维码链接带一次性令牌，配合 6 位配对码；配对成功或断开后自动轮换，单 IP 失败限流，已有手机在线时拒绝第二台手机顶替。
- **不经过云端**：信令走本机 8443 端口的 HTTPS / WebSocket，音频是局域网内的 DTLS-SRTP，没有任何服务器中转。
- **不重采样**：手机 48 kHz 采集 → Opus 48 kHz → BlackHole 48 kHz，链路固定 48k。
- **保持精简**：只做手机→Mac 的麦克风传输，不录音、不做统计、不需要账号。

| Mac 端 | 手机端 |
| --- | --- |
| ![Mac 端](docs/images/mac.png) | ![手机端](docs/images/phone.png) |

## 前置条件

| 依赖 | 说明 |
| --- | --- |
| macOS | 打包版目前只提供 Apple Silicon（arm64）；源码运行 Intel 也可以 |
| Node.js ≥ 20 | 仅在从源码运行或打包时需要 |
| [BlackHole 2ch](https://github.com/ExistentialAudio/BlackHole) | 虚拟声卡，会议软件从这里取声音：`brew install blackhole-2ch` |
| 手机 | iPhone（Safari）或 Android（Chrome），与 Mac 在同一个 Wi-Fi |

## 下载安装（dmg）

1. 在 [Releases](https://github.com/dsjerry/phonemic/releases) 下载最新的 `Phonemic-<版本>-arm64.dmg`。
2. 双击打开 dmg，把 `Phonemic.app` 拖进「应用程序」。
3. 首次启动：应用没有 Apple 公证签名，系统会拦截一次。在「应用程序」里右键 `Phonemic.app` →「打开」→ 再点「打开」；如果提示「已损坏，无法打开」，在终端执行一次：

   ```bash
   xattr -dr com.apple.quarantine /Applications/Phonemic.app
   ```

4. 启动后菜单栏出现 Phonemic 图标，同时弹出配对窗口。打包版的证书自动生成在 `~/Library/Application Support/Phonemic/certs`。
5. 如果还没装 [BlackHole 2ch](https://github.com/ExistentialAudio/BlackHole)，启动时会自动弹出安装引导：可以一键复制 `brew install blackhole-2ch`、打开 GitHub 下载安装包，装完后点「已安装，重新检测」；勾选「不再提示」后下次不再自动弹出。关闭引导后，输出设备下方的「未检测到 BlackHole 2ch · 安装引导」入口可以随时重新打开。

![BlackHole 安装引导](docs/images/setup.png)

## 使用步骤

1. Mac 上弹出配对窗口，显示二维码和 6 位配对码。
2. 手机扫码（iPhone 用 Safari，Android 用 Chrome），打开二维码里的 `https://<局域网 IP>:8443/j/<配对码>?t=<一次性令牌>`，点「开始传输」，允许麦克风权限。配对成功后旧二维码立即失效；断开后要重新连接，请扫 Mac 页面上刷新出的新二维码。
3. Mac 窗口右上角变成「已连接」，在「输出到」里选择 **BlackHole 2ch**。
4. 在飞书 / Zoom 的音频设置里，把**麦克风**选成 **BlackHole 2ch**。

关闭窗口只是隐藏到托盘，退出请点菜单栏图标 →「退出 Phonemic」。

## 安全设计

- **音频端到端加密**：手机与 Mac 之间走 WebRTC DTLS-SRTP 点对点传输，不经过任何服务器。
- **一次性配对令牌**：二维码地址带 96 位随机令牌 `?t=...`。手机配对成功和断开时都会立刻轮换令牌，旧二维码和只凭 6 位配对码都无法再加入；已有一台手机连接时，第二台手机会被直接拒绝，不能顶掉当前会话。
- **配对失败限流**：同一 IP 60 秒内配对失败 10 次会被暂时限流并断开；WebSocket 单条消息上限 64 KB，10 秒内超过 120 条会触发限流。
- **管理接口仅限本机**：`/api/session`、`/api/health`、`/mac` 只允许 `127.0.0.1` / `::1` 访问；局域网设备只能打开扫码入口和静态资源。
- **不落盘**：房间只存在内存，不录音、不统计。
- **证书说明**：默认自签证书能防被动窃听，但浏览器不会校验服务端身份（存在主动中间人风险）。家庭/个人局域网够用；对主动中间人敏感时，可按下一节用 mkcert 生成证书并让手机信任根证书。

## 从源码运行

```bash
npm install
npm run build        # 编译 src/server → dist/server
npm run app          # 启动 Electron：内嵌 HTTPS 服务 + 托盘常驻
```

不用 Electron 也可以只启动服务，再在 Chrome 打开 `https://localhost:8443/mac`：

```bash
npm start                  # 等价于 node dist/server/index.js
npm start -- --port 8444   # 换端口
```

## HTTPS 与手机信任

`getUserMedia` 和 WebRTC 都要求安全上下文，所以手机必须通过 HTTPS 打开页面。项目首次启动会自动生成证书：源码运行放在 `certs/`（已加入 `.gitignore`），打包版放在 `~/Library/Application Support/Phonemic/certs`。

| 方式 | 做法 | 体验 |
| --- | --- | --- |
| 自签名（默认，openssl） | 什么都不用做 | 手机浏览器提示「不是私密连接」，点「高级 / 显示详细信息 → 继续访问」；多数情况下仍可授权麦克风 |
| mkcert（推荐） | `brew install mkcert && mkcert -install`，然后 `npm run cert -- --force` | 手机安装并信任 `rootCA.pem` 后不再报警，麦克风权限稳定 |

mkcert 根证书路径用 `mkcert -CAROOT` 查看，把 `rootCA.pem` 传到手机后按系统安装：

- **iPhone**：隔空投送 `rootCA.pem` → 设置 → 已下载描述文件 → 安装；再到 **设置 → 通用 → 关于本机 → 证书信任设置**，打开对 mkcert 根证书的完全信任。
- **Android**：把 `rootCA.pem` 传到手机（数据线或网盘）→ 设置 → 安全 → 加密与凭据 → 安装证书 → **CA 证书** → 选择该文件。部分品牌在设置里直接搜「CA 证书」。Chrome 会信任用户安装的 CA，装完刷新页面即可。

换了 Wi-Fi 或局域网 IP 变化后，服务启动时发现证书没有覆盖新的地址会自动重新生成；也可以手动执行：

```bash
npm run cert -- --force
```

## 打包

只在 macOS 上执行，产物输出到 `release/`（已加入 `.gitignore`）：

```bash
npm run pack     # 只生成 release/mac-arm64/Phonemic.app，用来快速验证
npm run dist     # 生成 release/Phonemic-<版本>-arm64.dmg
```

- `dist` 会把 `assets/icon.png` 转成 `build/icon.icns`，再调用 electron-builder；`package.json` 的 `version` 就是 dmg 文件名里的版本号。
- 默认只打 `arm64`；需要 Intel 版时把 `electron-builder.yml` 里 `mac.target[].arch` 改成 `[arm64, x64]`。
- 首次打包会下载 dmgbuild 辅助包；GitHub 下载超时的话加镜像：`ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/ npm run dist`。
- 当前配置不签名、不公证（`mac.identity: null`），别人首次打开需要右键 →「打开」或去掉隔离标记，见「下载安装」。
- 打包版把 Electron 壳、服务端、页面一起放进 `app.asar`，用户机器不需要 Node 或源码目录；证书目录在 `~/Library/Application Support/Phonemic/certs`。

## 自动构建与发布（GitHub Actions）

- `.github/workflows/ci.yml`：每次 push 到 `main`、PR 或手动触发时，`ubuntu-latest` 跑 `npm test` 和 `npm run e2e`（截图作为 artifact 上传），`macos-latest`（Apple Silicon）跑 `npm run pack` 并对打包出的 `.app` 执行 `--smoke`。
- `.github/workflows/release.yml`：推送 `v*` 标签（或在 Actions 页面手动填已有 tag）时，校验 tag 与 `package.json` 版本一致，跑单测、`npm run dist`、打包版 `--smoke`，然后把 `Phonemic-<版本>-arm64.dmg` 和 `.blockmap` 上传到对应的 GitHub Release。

发布新版本：

```bash
# 1. 改 package.json 的 version（例如 0.1.1）并提交
git add package.json && git commit -m "chore: release v0.1.1" && git push
# 2. 打标签并推送，触发 Release 工作流
git tag v0.1.1 && git push origin v0.1.1
```

## 更换图标

图标的设计源文件是三个 SVG，改完执行 `npm run icons` 重新渲染全部尺寸：

| 源文件 | 用途 | 产物 |
| --- | --- | --- |
| `assets/icon.svg` | 应用图标（1024 画布，824×824 超椭圆底板 + 投影） | `assets/icon.png` 1024×1024 |
| `assets/icon-square.svg` | 满幅不透明方形版（iOS 会给透明角铺黑底，所以单独一版） | `public/apple-touch-icon.png`、`public/favicon-32.png` |
| `assets/tray.svg` | 菜单栏模板图（黑色 + 透明通道，深浅色自动适配） | `assets/trayTemplate.png`、`assets/trayTemplate@2x.png` |

- 当前设计（早期 iOS 拟物风）：缝线皮革底板 + 拉丝铝机身与 Home 键 + 黑玻璃屏内的青玉麦克风 + 凝胶质感声波 + Aqua 弧形玻璃高光。
- `npm run icons` 依赖本机 Chrome / Chromium（headless 截图渲染，可用 `CHROME_PATH` 指定）；需要 macOS 自带的 `sips` 缩小小尺寸。
- 只换成品图也可以：直接覆盖 `assets/icon.png`（1024×1024 PNG，圆角、阴影都画在图里，主体约占 824×824）再执行 `npm run icon:icns`（`npm run dist` 会自动执行）。

## 常见问题

| 现象 | 去看 |
| --- | --- |
| 手机打不开页面、证书报警、浏览器不给麦克风 | [docs/troubleshooting.md](docs/troubleshooting.md#证书与-https) |
| 输出设备里没有 BlackHole，或者下拉框只显示「音频输出设备 N」 | [docs/troubleshooting.md](docs/troubleshooting.md#看不到-blackhole-或设备名) |
| 显示已连接但会议软件没声音 | [docs/troubleshooting.md](docs/troubleshooting.md#显示已连接但会议软件没有声音) |
| 手机锁屏或切后台后断流 | [docs/troubleshooting.md](docs/troubleshooting.md#手机锁屏切后台后断流) |
| 端口 8443 被占用 | [docs/troubleshooting.md](docs/troubleshooting.md#端口被占用) |

## 文档

| 文档 | 内容 |
| --- | --- |
| [docs/architecture.md](docs/architecture.md) | 架构图、时序图、状态机、关键设计决定与延迟预算 |
| [docs/protocol.md](docs/protocol.md) | HTTP API、WebSocket 消息、错误码、房间生命周期 |
| [docs/troubleshooting.md](docs/troubleshooting.md) | 按现象排查：证书、BlackHole、无声、断流、端口 |
| [README.en.md](README.en.md) | English README |
| [CONTRIBUTING.md](CONTRIBUTING.md) | 贡献指南（开发环境、代码约定、提交 PR） |

## 项目结构

```
src/
  shared/protocol.ts    手机、Mac、服务端共用的消息类型
  server/
    server.ts           HTTPS 静态服务 + /api/session + WebSocket 信令
    rooms.ts            RoomManager：内存房间、配对码、一次性令牌、hostToken、过期清理
    cert.ts             证书：优先 mkcert，退回 openssl 自签名
    net.ts              局域网 IP 探测
    index.ts            npm start 的命令行入口
    cert-cli.ts         npm run cert
public/
  mac.html / mac.css / mac.js         Mac 端：二维码、设备选择、电平、统计
  phone.html / phone.css / phone.js   手机端：采集、发流、电平球、唤醒锁
  base.css                             两端共用的变量与通用组件
electron/main.cjs       Electron 主进程：内嵌服务、窗口、权限、托盘、--smoke 自检
electron-builder.yml    打包配置：asar 文件清单、dmg 名称、arm64 目标
scripts/
  gen-icon.mjs          从 assets/*.svg 渲染应用图标、网页图标与托盘模板图（headless Chrome）
  make-icns.mjs         assets/icon.png → build/icon.icns
  e2e.mjs               两个 headless Chrome 跑通全链路并产出文档截图
test/signaling.test.mjs HTTP 与信令的单元测试
.github/workflows/
  ci.yml                单测 + e2e + 打包 smoke
  release.yml           打 tag 自动出 dmg 并发布 GitHub Release
docs/                   架构、协议、排障
```

## 验证

```bash
npm test                 # 编译 + 单元测试（6 项，含端口占用与安全限流）
npm run e2e              # 双 headless Chrome：配对 → 连接 → Mac 收到音频字节
npm run app -- --smoke   # Electron 自检：内嵌服务、页面加载、设备枚举、setSinkId
npm run pack             # 打包 .app，可再跑：
release/mac-arm64/Phonemic.app/Contents/MacOS/Phonemic --smoke
```

`npm run e2e` 会把三张界面截图（Mac、手机、BlackHole 安装引导）写到 `docs/images/`，并在没有 BlackHole 的环境里自动校验安装引导的重新检测、关闭与再次打开。以上步骤（除 `npm run app` 外）也都在 CI 中自动执行。

## 已知限制

- 只服务局域网：`iceServers: []`，不配置 STUN / TURN，跨网络无法连接。
- 手机浏览器不允许网页在后台长期采集音频：锁屏或切到其他 App 后传输会暂停，页面会提示重新连接。传输期间请保持屏幕常亮（页面会申请 Screen Wake Lock）。
- Android 上请用 Chrome（或 Edge）打开；微信、夸克等内置浏览器对 `getUserMedia` 的支持不一致，扫码后若打不开，选「在浏览器打开」或直接用 Chrome 扫码。手机端页面没有 iOS 专属代码，Android Chrome 已于 2026-12-16 真机实测通过。
- 一次只支持一台手机；已有手机在线时，第二台手机会被拒绝，需要先断开当前手机再扫码。
- 不做监听与回听：Mac 端把声音输出到 BlackHole，本机扬声器不会播放。
- 面向 macOS。Windows / Linux 若要使用，需要把 BlackHole 换成各自的虚拟声卡（例如 VB-CABLE），页面与服务端本身不依赖 macOS。
- 打包版目前只构建了 arm64；Intel Mac 请按「打包」一节改成 x64 自行构建。

## 路线图

- 手机端 PWA：添加到主屏幕，减少浏览器地址栏占用
- 可选 TURN（自建 coturn），在不信任的 Wi-Fi 下也能连接
- 多手机切换与设备记忆
- Intel / Universal 版本（CI 目前只构建 arm64）
- 延迟与抖动曲线、Opus 码率选择

## 参与贡献

欢迎提交 Issue、文档改进和 Pull Request。开发环境、代码约定、安全约束与提交流程见 [CONTRIBUTING.md](CONTRIBUTING.md)。

## License

[MIT](LICENSE) © 2026 dsjerry