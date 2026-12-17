# 架构

一句话：**Phone 采集，WebRTC 点对点传输，Mac 定向输出到 BlackHole。** 服务端只做两件事——托管静态页面、转发信令，不碰音频。

## 设计目标

| 目标 | 做法 |
| --- | --- |
| 音频不出内网 | `iceServers: []`，只收集 host candidate；音频走 DTLS-SRTP 点对点 |
| 不改系统音频驱动、不写原生代码 | Mac 端用 `<audio>` + `HTMLMediaElement.setSinkId()` 定向到 BlackHole |
| 链路不引入重采样 | 采集、编码、输出全程 48 kHz，单声道 |
| 一条命令启动 | HTTPS 服务直接运行在 Electron 主进程里，不需要额外进程 |
| 手机零安装 | 浏览器扫码打开即可（Safari / Android Chrome），二维码同屏显示 6 位配对码与一次性令牌 |

## 组件图

```mermaid
flowchart LR
  subgraph Phone["手机 · 浏览器"]
    MIC["getUserMedia<br/>48 kHz 单声道"]
    TX["WebRTC 发送端<br/>Opus 48k · DTLS-SRTP"]
    MIC --> TX
  end

  subgraph Mac["Mac · Electron"]
    subgraph MainProc["主进程"]
      HTTP["HTTPS 服务<br/>静态页面 / /api/session"]
      WSS["WebSocket 信令 /ws"]
      ROOM["RoomManager<br/>内存房间 · 配对码 · hostToken"]
      HTTP -.- WSS
      WSS --- ROOM
    end

    subgraph Renderer["渲染进程 · mac.html"]
      PC["RTCPeerConnection<br/>应答方 · iceServers: []"]
      AUDIO["audio 元素<br/>srcObject = 远端流"]
      SINK["setSinkId(deviceId)"]
      METER["AnalyserNode<br/>电平表"]
      STATS["RTCPeerConnection.getStats<br/>码率 / 丢包"]
      PC --> AUDIO --> SINK
      AUDIO --> METER
      PC --> STATS
    end
  end

  subgraph System["macOS 音频"]
    BH["BlackHole 2ch<br/>虚拟声卡"]
    MEET["飞书 / Zoom / 腾讯会议<br/>麦克风 = BlackHole 2ch"]
    BH --> MEET
  end

  TX -->|"信令 offer / answer / ICE"| WSS
  WSS -->|"peer-joined / signal"| PC
  TX ==>|"RTP 音频（点对点，不经过服务端）"| PC
  SINK --> BH
  HTTP -.->|"二维码内容 https://LAN-IP:port/j/code"| MIC
```

图里的两条虚线方向不同：控制面（SDP、ICE）走本机 WebSocket；数据面（RTP）只在手机和 Mac 的 `RTCPeerConnection` 之间流动，不经过 Node 服务。

## 一次完整配对

```mermaid
sequenceDiagram
  autonumber
  participant M as Mac 页面 mac.js
  participant S as 内嵌服务（HTTPS + WS）
  participant P as 手机页面 phone.js

  M->>S: POST /api/session（仅本机）
  S-->>M: code, hostToken, url(?t=令牌), qrSvg
  M->>M: 渲染二维码与配对码
  M->>S: WS join { role: "host", code, hostToken }
  S-->>M: joined
  S-->>M: session（当前二维码）

  Note over P: 用户扫描二维码，浏览器打开 /j/<code>?t=<令牌>
  P->>S: WS join { role: "phone", code, phoneToken }
  S-->>P: joined
  S-->>M: peer-joined
  S-->>M: session（新二维码，旧令牌已轮换）

  P->>P: getUserMedia → addTrack → createOffer
  P->>S: signal { kind: "offer", sdp }
  S->>M: signal { kind: "offer", sdp }
  M->>M: setRemoteDescription → createAnswer
  M->>S: signal { kind: "answer", sdp }
  S->>P: signal { kind: "answer", sdp }

  par ICE 双向交换
    P->>S: signal { kind: "ice", candidate }
    S->>M: signal { kind: "ice", candidate }
  and
    M->>S: signal { kind: "ice", candidate }
    S->>P: signal { kind: "ice", candidate }
  end

  Note over P,M: DTLS-SRTP 握手，Opus 48 kHz 单声道
  P--)M: RTP 音频
  M->>M: audio.srcObject = stream；setSinkId(BlackHole 2ch)
  M--)M: 会议软件从 BlackHole 取到麦克风
```

Mac 端收到 `answer` 之前到达的 ICE candidate 会暂存在 `pendingCandidates`，`setRemoteDescription` 之后补加。两端都使用 trickle ICE：`onicecandidate` 每次产生一个 candidate 就单独发送。

## 状态机

Mac 端（`window.__phonemic.pcState` 同步维护一份，供 e2e 断言）：

```mermaid
stateDiagram-v2
  [*] --> waiting: POST /api/session 成功
  waiting --> connecting: peer-joined，创建 RTCPeerConnection
  connecting --> connected: connectionState = connected
  connected --> waiting: peer-left，关闭旧连接
  connecting --> waiting: peer-left，取消协商
  connected --> connecting: 手机重新加载，peer-joined 再次到达
  waiting --> [*]: 30 分钟无活动，房间被清理
```

手机页面是同一组状态：点「开始传输」→ `connecting`（请求权限、发 offer）→ `connected` → 断流或 `peer-left` 时提示并显示「重新连接」。

## 关键设计决定

### 服务端为什么是 Node + TypeScript，并且跑在 Electron 主进程里

服务端不解码、不转发音频，只做三件事：提供几个静态文件、转发 JSON 格式的信令、管理内存里的房间表。瓶颈不在语言或并发模型，而在分发成本。放进 Electron 主进程后，一个 `npm run app` 就同时拥有 HTTPS 服务、WebRTC 页面和托盘图标，不必再让用户单独开一个 Go 或 Rust 进程。

只有一种情况会引入第二个进程：跨网络需要 TURN 中转，届时把 `coturn` 或自研 TURN 作为可选独立服务，而不是重写信令。

### 为什么不用 STUN / TURN

目标场景是同一 Wi-Fi 下的手机与 Mac。两端都在同一网段，host candidate 可以直接连通；加 STUN/TURN 只会增加连接时间、泄漏网络拓扑、引入外部依赖。`RTCPeerConnection` 的唯一配置是 `iceServers: []`，这是有意为之。

### 音频路径为什么没有重采样

| 环节 | 采样率 | 说明 |
| --- | --- | --- |
| `getUserMedia` | 48 kHz | iOS / macOS 默认采集率 |
| Opus 编码器 | 48 kHz | WebRTC 对 48k 输入不重采样 |
| WebRTC 抖动缓冲 | 48 kHz | 只缓存、不转码 |
| BlackHole 2ch | 48 kHz | 虚拟声卡默认 48k，可在「音频 MIDI 设置」确认 |

任何一环落到 44.1k 都会触发重采样、增加几毫秒延迟并引入轻微失真。排查延迟时可以在「音频 MIDI 设置」把 BlackHole 的采样率锁定为 48 kHz。

### Mac 端为什么不用原生音频代码

Electron 是 Chromium，`<audio>` 元素支持 `setSinkId(deviceId)`，每个 `<audio>` 可以独立指定系统输出设备。把远端流挂到一个 `<audio>`，再把它的输出设备设为 BlackHole，声音就进入了系统音频图，会议软件无需任何改动。没有 Native Module、没有 Swift，也没有 AVAudioEngine。

配套需要两处权限：

- `session.setPermissionRequestHandler` / `setPermissionCheckHandler` 放行 `media` 与 `speaker-selection`；
- 枚举输出设备需要设备标签：Electron 默认可见；Chrome 标签取决于麦克风权限，页面已用「音频输出设备 N」兜底。

### 配对码、一次性令牌与 hostToken

- 配对码是 6 位数字（100000–999999），用于在 Mac 页面上展示和定位房间，碰撞时自动重试。
- `phoneToken` 是 12 字节随机数（96 位，base64url 16 个字符），放在二维码 URL 的 `?t=` 里。手机 `join` 必须同时提供配对码和正确令牌，单靠枚举 6 位配对码进不来。
- 手机配对成功后令牌立刻轮换，手机断开时再轮换一次；Mac 页面通过 `session` 消息实时收到新二维码，旧二维码立即作废。
- 同一时间只允许一台手机连接；已有 phone 在线时，新 phone 即使持有当前令牌也会被 `in-use` 拒绝，不能顶掉当前会话。
- `hostToken` 是 16 字节随机数，只发给 Mac 页面；要成为 host 必须有 token，因此同一 Wi-Fi 下的其他人无法顶替 Mac 端。
- 房间只存在内存里，进程退出即全部消失，不写磁盘、不做统计。

## 延迟预算

e2e 在单机双 Chrome 下测得约 80–150 ms（不含人耳主观延迟）。主要组成部分：

| 环节 | 量级 | 备注 |
| --- | --- | --- |
| 手机采集缓冲 | 10–20 ms | `echoCancellation: false` 时更短 |
| Opus 帧 | 20 ms | WebRTC 默认 20 ms 帧长 |
| 网络 + 抖动缓冲 | 20–60 ms | 取决于 Wi-Fi，5 GHz 明显好于 2.4 GHz |
| Mac 输出缓冲 | 10–40 ms | 与 BlackHole 采样率和会议软件读取频率有关 |
| 会议软件内部管线 | 10–30 ms | 飞书 / Zoom 自身处理 |

## 安全与边界

| 问题 | 当前处理 |
| --- | --- |
| 局域网窃听 | DTLS-SRTP 加密，密钥通过 P2P 协商，服务端看不到 |
| 网页被篡改 | 页面由本机 HTTPS 服务提供，证书 SAN 包含局域网 IP；外部网络无法访问该端口。注意默认自签证书不防主动中间人，敏感场景用 mkcert 并信任根证书 |
| 配对码枚举 / 重放旧二维码 | 96 位一次性令牌 + 配对成功和断开时轮换；单 IP 60 秒内失败 10 次限流；已有手机在线时拒绝新手机（`in-use`） |
| 未授权占用麦克风 | 手机端必须由用户点击「开始传输」才调用 `getUserMedia`，浏览器同时显示录音指示 |
| 管理接口滥用 | `/api/session`、`/api/health`、`/mac`、`/mac.html`、`/mac.js`、`/mac.css` 仅允许 `127.0.0.1` / `::1` 访问 |
| WebSocket 滥用 | 单条消息上限 64 KB（超过按 1009 关闭）；单连接 10 秒内最多 120 条消息，超限返回 `rate-limited` 并断开 |
| 音频存证 | 不录音、不写文件、不上传 |
| 端口暴露面 | 8443 只监听 HTTPS 与 `/ws`，管理接口仅本机；需要在防火墙中允许 `node` / Electron 接受局域网入站连接 |

## 目录与职责映射

| 文件 | 职责 |
| --- | --- |
| `src/server/server.ts` | HTTPS 路由、`/api/session`、WebSocket 连接与转发、心跳 |
| `src/server/rooms.ts` | 纯逻辑的 `RoomManager`，单元测试直接覆盖 |
| `src/server/cert.ts` | `ensureCertificate`：优先 mkcert，退回 openssl 自签名 |
| `src/shared/protocol.ts` | 两端与 `rooms.ts` 共用的消息类型，改协议先改这里 |
| `public/mac.js` | 创建会话、展示二维码、应答 offer、`setSinkId`、电平、统计 |
| `public/phone.js` | `getUserMedia`、发起 offer、唤醒锁、电平球 |
| `electron/main.cjs` | 内嵌服务、窗口与托盘、权限、`--smoke` 自检；打包后证书目录改到 userData |
| `electron-builder.yml` | 打包配置：打进 `app.asar` 的文件清单、dmg 名称、arm64 目标 |
| `scripts/make-icns.mjs` | `assets/icon.png` → `build/icon.icns` |
| `test/signaling.test.mjs` | HTTP 路由与本机限制、信令转发、令牌轮换、限流、错误码 |
| `scripts/e2e.mjs` | 双 headless Chrome 全链路验证与文档截图 |