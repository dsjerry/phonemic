# Phonemic

把手机变成 Mac 的麦克风。

macOS 上的 Mac mini 没有内置麦克风，视频会议只能外接耳麦。Phonemic 的做法是：手机浏览器采集麦克风，同一 Wi-Fi 下通过 WebRTC 点对点送到 Mac，再经 `setSinkId` 输出到 BlackHole 虚拟声卡——飞书、Zoom、腾讯会议直接把 BlackHole 当成麦克风即可。

- **不经过云端**：信令走本机 8443 端口的 HTTPS / WebSocket，音频是局域网内的 DTLS-SRTP，没有任何服务器中转。
- **不重采样**：手机 48 kHz 采集 → Opus 48 kHz → BlackHole 48 kHz，链路固定 48k。
- **不用装 App**：手机端是浏览器打开的网页（iPhone Safari / Android Chrome），扫码即用。

| Mac 端 | 手机端 |
| --- | --- |
| ![Mac 端](docs/images/mac.png) | ![手机端](docs/images/phone.png) |

## 前置条件

| 依赖 | 说明 |
| --- | --- |
| macOS | Apple Silicon 或 Intel 均可，作为 Mac 端宿主 |
| Node.js ≥ 20 | 运行服务端与 Electron 壳 |
| [BlackHole 2ch](https://github.com/ExistentialAudio/BlackHole) | 虚拟声卡，会议软件从这里取声音：`brew install blackhole-2ch` |
| 手机 | iPhone（Safari）或 Android（Chrome），与 Mac 在同一个 Wi-Fi |

## 快速开始

```bash
npm install
npm run build        # 编译 src/server → dist/server
npm run app          # 启动 Electron：内嵌 HTTPS 服务 + 托盘常驻
```

`npm run app` 之后：

1. Mac 上弹出配对窗口，显示二维码和 6 位配对码。
2. 手机扫码（iPhone 用 Safari，Android 用 Chrome），打开 `https://<局域网 IP>:8443/j/<配对码>`，点「开始传输」，允许麦克风权限。
3. Mac 窗口右上角变成「已连接」，在「输出到」里选择 **BlackHole 2ch**。
4. 在飞书 / Zoom 的音频设置里，把**麦克风**选成 **BlackHole 2ch**。

不用 Electron 也可以只启动服务，再在 Chrome 打开 `https://localhost:8443/mac`：

```bash
npm start                  # 等价于 node dist/server/index.js
npm start -- --port 8444   # 换端口
```

关闭窗口只是隐藏到托盘，退出请点菜单栏图标 →「退出 Phonemic」。

## HTTPS 与手机信任

`getUserMedia` 和 WebRTC 都要求安全上下文，所以手机必须通过 HTTPS 打开页面。项目首次启动会自动生成证书（`certs/` 目录，已加入 `.gitignore`）。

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

## 项目结构

```
src/
  shared/protocol.ts    手机、Mac、服务端共用的消息类型
  server/
    server.ts           HTTPS 静态服务 + /api/session + WebSocket 信令
    rooms.ts            RoomManager：内存房间、配对码、hostToken、过期清理
    cert.ts             证书：优先 mkcert，退回 openssl 自签名
    net.ts              局域网 IP 探测
    index.ts            npm start 的命令行入口
    cert-cli.ts         npm run cert
public/
  mac.html / mac.css / mac.js         Mac 端：二维码、设备选择、电平、统计
  phone.html / phone.css / phone.js   手机端：采集、发流、电平球、唤醒锁
  base.css                             两端共用的变量与通用组件
electron/main.cjs       Electron 主进程：内嵌服务、窗口、权限、托盘、--smoke 自检
scripts/
  gen-icon.mjs          纯 Node 生成应用图标与托盘模板图
  e2e.mjs               两个 headless Chrome 跑通全链路并产出文档截图
test/signaling.test.mjs HTTP 与信令的单元测试
docs/                   架构、协议、排障
```

## 验证

```bash
npm test                 # 编译 + 信令单元测试（4 项）
npm run e2e              # 双 headless Chrome：配对 → 连接 → Mac 收到音频字节
npm run app -- --smoke   # Electron 自检：内嵌服务、页面加载、设备枚举、setSinkId
```

`npm run e2e` 会把两张界面截图写到 `docs/images/`。

## 已知限制

- 只服务局域网：`iceServers: []`，不配置 STUN / TURN，跨网络无法连接。
- 手机浏览器不允许网页在后台长期采集音频：锁屏或切到其他 App 后传输会暂停，页面会提示重新连接。传输期间请保持屏幕常亮（页面会申请 Screen Wake Lock）。
- Android 上请用 Chrome（或 Edge）打开；微信、夸克等内置浏览器对 `getUserMedia` 的支持不一致，扫码后若打不开，选「在浏览器打开」或直接用 Chrome 扫码。手机端页面没有 iOS 专属代码，Android Chrome 已于 2026-12-16 真机实测通过。
- 一次只支持一台手机；同一房间再次扫码会顶替之前的连接。
- 不做监听与回听：Mac 端把声音输出到 BlackHole，本机扬声器不会播放。
- 面向 macOS。Windows / Linux 若要使用，需要把 BlackHole 换成各自的虚拟声卡（例如 VB-CABLE），页面与服务端本身不依赖 macOS。

## 路线图

- 手机端 PWA：添加到主屏幕，减少浏览器地址栏占用
- 可选 TURN（自建 coturn），在不信任的 Wi-Fi 下也能连接
- 多手机切换与设备记忆
- 打包为 `.dmg` / `.app`（electron-builder），免去 `npm run build`
- 延迟与抖动曲线、Opus 码率选择

## License

[MIT](LICENSE) © 2026 dsjerry