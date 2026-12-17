# 协议

Phonemic 的通信分两层：**HTTPS** 负责页面与配对会话，**WebSocket** 负责信令转发。协议没有版本字段，当前对应 v0.2（手机 join 需要一次性令牌）。

## HTTP

服务监听 `https://0.0.0.0:<port>`（默认 8443）。

| 方法与路径 | 返回 | 说明 |
| --- | --- | --- |
| `POST /api/session` | `200` JSON，见下表 | 仅本机：Mac 页面打开时调用，创建房间并生成二维码；非本机返回 `403` |
| `GET /api/health` | `{"ok":true,"rooms":1}` | 仅本机的存活检查，`rooms` 为当前内存中的房间数；非本机返回 `403` |
| `GET /` | `302 → /mac` | 仅本机；非本机返回 `404` |
| `GET /mac` | `text/html` | 仅本机：Mac 主机页面；非本机返回 `404` |
| `GET /mac.html` / `/mac.js` / `/mac.css` | 静态文件 | 仅本机；非本机返回 `404` |
| `GET /phone` | `text/html` | 手机页面（手动打开，不带配对码） |
| `GET /j/<6 位数字>?t=<令牌>` | `text/html` | 扫码入口；配对码与一次性令牌正确性由 WS `join` 校验 |
| `GET /favicon.ico` | `204` | 不提供图标 |
| `GET /<name>.<ext>` | 静态文件 | 仅限 `public/` 目录，按扩展名取 MIME |
| 其他路径 | `404 text/plain` | 没有扩展名的未知路径一律 404 |
| 其他方法 | `405 text/plain` | 除 `POST /api/session` 与 `GET` / `HEAD` 外 |

「本机」按 TCP 连接的远端地址判断，只接受 `127.0.0.1`、`::1`、`::ffff:127.0.0.1`。

API 响应带 `Cache-Control: no-store`；静态资源带 `Cache-Control: no-cache`。静态文件解析做了路径穿越检查，越界返回 `403`。

### `POST /api/session`

无请求体。响应字段：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `code` | `string` | 6 位数字配对码，首位不为 0，房间内唯一 |
| `hostToken` | `string` | 32 位十六进制（16 字节随机数），host 身份凭证 |
| `phoneToken` | `string`（不单独返回字段） | 一次性手机令牌，放在 `url` 的 `?t=` 里；配对成功和断开时轮换 |
| `url` | `string` | `https://<lan-ip>:<port>/j/<code>?t=<phoneToken>`，二维码编码的内容 |
| `qrSvg` | `string` | 二维码 SVG 字符串，直接写入页面 `innerHTML` |
| `lanIp` | `string` | 服务端探测到的局域网 IPv4 |
| `port` | `number` | 实际监听端口（请求 `port: 0` 时为系统分配值） |

MIME 表：

| 扩展名 | `Content-Type` |
| --- | --- |
| `.html` | `text/html; charset=utf-8` |
| `.js` / `.mjs` | `text/javascript; charset=utf-8` |
| `.css` | `text/css; charset=utf-8` |
| `.svg` | `image/svg+xml` |
| `.png` | `image/png` |
| `.json` / `.map` | `application/json; charset=utf-8` |
| `.ico` | `image/x-icon` |
| `.txt` | `text/plain; charset=utf-8` |

## WebSocket

`wss://<host>:<port>/ws`，文本帧，内容为 JSON 对象。所有消息都带 `type` 字段。

连接建立后，客户端的第一条消息必须是 `join`，否则后续 `signal` 会收到 `bad-message`。一个连接只能加入一次；重复 `join` 返回 `bad-message`，但不会断开。

### 客户端 → 服务端

| 消息 | 字段 | 说明 |
| --- | --- | --- |
| `join`（host） | `type:"join"`, `role:"host"`, `code`, `hostToken` | Mac 页面加入房间，必须带 `hostToken` |
| `join`（phone） | `type:"join"`, `role:"phone"`, `code`, `phoneToken` | 手机页面加入房间，需要配对码与二维码里的 `?t=` 一次性令牌 |
| `signal` | `type:"signal"`, `data: SignalPayload` | 转发给房间另一端，必须已经 `join` |
| `leave` | `type:"leave"` | 等价于客户端主动关闭连接 |

```json
{ "type": "join", "role": "host", "code": "123456", "hostToken": "5f3c…" }
{ "type": "join", "role": "phone", "code": "123456", "phoneToken": "AbCdEf1234567890" }
{ "type": "signal", "data": { "kind": "offer", "sdp": "v=0…" } }
```

### 服务端 → 客户端

| 消息 | 字段 | 触发时机 |
| --- | --- | --- |
| `joined` | `type:"joined"`, `role`, `code` | 本端加入成功 |
| `peer-joined` | `type:"peer-joined"` | 另一端加入（或重新加入）房间 |
| `peer-left` | `type:"peer-left"` | 另一端断开 |
| `session` | `type:"session"`, `code`, `url`, `qrSvg` | 仅发给 host：当前有效的二维码地址与 SVG。host 加入后同步一次；手机配对成功或断开后令牌轮换，也会推送新的 `session` |
| `signal` | `type:"signal"`, `data: SignalPayload` | 另一端发来的 SDP 或 ICE，原样转发 |
| `error` | `type:"error"`, `code`, `message` | 解析或校验失败，见错误码 |

host 加入时如果房间里的 phone 已经在线，服务端会立刻给 host 补发一条 `peer-joined`，对应「手机先扫码、Mac 后刷新页面」的情况。

### `SignalPayload`

| `kind` | 其他字段 | 来源 |
| --- | --- | --- |
| `offer` | `sdp: string` | 手机 `RTCPeerConnection.createOffer()` |
| `answer` | `sdp: string` | Mac `RTCPeerConnection.createAnswer()` |
| `ice` | `candidate: RTCIceCandidateInit` | 两端 `onicecandidate`，即 `candidate.toJSON()` |

服务端不校验 `kind` 与内容，只检查 `data` 是对象后转发；收到时另一端口不存在则丢弃（不报错）。

### 错误码

| `code` | 触发条件 | 客户端应对 |
| --- | --- | --- |
| `bad-json` | 消息不是合法 JSON | 开发期错误，修正发送逻辑 |
| `bad-message` | 缺 `type`；`role` 非法；字段类型不对；重复 `join`；未 `join` 就 `signal`/`leave`；`signal` 缺 `data` | 开发期错误 |
| `not-found` | phone `join` 时房间不存在或已过期 | 手机提示「配对码不存在或已过期，请重新扫描 Mac 上的二维码」；计入失败限流 |
| `bad-token` | host `join` 时 `hostToken` 不匹配，或 phone `join` 时 `phoneToken` 不匹配/已轮换 | Mac 页面重连后会重新创建会话；手机提示「二维码已失效」，计入失败限流 |
| `in-use` | phone `join` 时房间里已经有另一台手机在线 | 手机提示已有另一台手机连接；不会顶掉当前手机，也不计入失败限流 |
| `rate-limited` | 同一 IP 60 秒内配对失败达到 10 次，或单连接 10 秒内消息超过 120 条 | 服务端发送该错误后以 1008 关闭连接；等待约 1 分钟后重新扫码 |

`join` 失败后连接通常保持打开（除达到失败上限或限流外），但不会绑定房间；客户端应立即关闭或重新 `join`。WebSocket 单条消息上限 64 KB，超过时由 `ws` 按 1009 关闭连接。

### 心跳

服务端每 30 秒对全部连接发送 WebSocket `ping`。上一轮未回复 `pong` 的连接会被 `terminate()`；正常浏览器会自动回复 `pong`，无需页面代码配合。`ws` 库的客户端同样自动回复。

## 房间生命周期

```mermaid
stateDiagram-v2
  [*] --> empty: POST /api/session 创建（hostToken / phoneToken 下发）
  empty --> host: host join
  host --> paired: phone join（令牌校验通过后轮换，host 收到 peer-joined + 新 session）
  paired --> paired: phone 再次 join 被拒绝（in-use）
  paired --> paired: host 再次 join，旧 host 被顶替
  paired --> host: phone 断开（令牌轮换，host 收到 peer-left + 新 session）
  paired --> phone: host 断开（phone 收到 peer-left）
  host --> empty: host 断开
  phone --> empty: phone 断开
  empty --> [*]: 空闲超过 2 分钟
  host --> [*]: 30 分钟无任何活动
  phone --> [*]: 30 分钟无任何活动
  paired --> [*]: 30 分钟无任何活动
```

规则：

- 创建后即存在 `hostToken` 与 `phoneToken`：host 用 `hostToken` 加入；phone 必须同时提供正确的 6 位配对码和 `phoneToken`。
- 手机配对成功后 `phoneToken` 立即轮换，host 收到新的 `session` 消息并更新二维码；手机断开时再次轮换。
- phone 不顶替：房间里已有 phone 时，新的 phone `join` 返回 `in-use`。
- host 再次 `join` 会顶替旧 host：旧连接被服务端 `close()`；旧连接断开时不会误清新 host——`leave` 只清除「当前登记的那个 peer」。
- 任何一端断开，另一端立即收到 `peer-left`，但房间保留。手机断开后旧令牌已失效，需要扫 host 上刷新出的新二维码才能重新 `join`；Mac 收到 `peer-joined` 后重新协商。
- 清理器每 30 秒运行一次（与心跳同一计时器）：
  - 房间内没有任何活动超过 `30 分钟` → 删除；
  - 两端都已断开且超过 `2 分钟` → 删除。
- 房间全部保存在进程内存中，进程重启后全部失效；Mac 页面的 WebSocket 断开后会自动刷新并创建新会话。

## 一次典型会话的消息顺序

```
host  → WS: join(host, code, hostToken)      WS → host: joined
                                             WS → host: session(二维码)
phone → WS: join(phone, code, phoneToken)    WS → phone: joined
                                             WS → host: peer-joined
                                             WS → host: session(轮换后的新二维码)
phone → WS: signal(offer)                    WS → host: signal(offer)
host  → WS: signal(answer)                   WS → phone: signal(answer)
phone → WS: signal(ice)                      WS → host: signal(ice)
host  → WS: signal(ice)                      WS → phone: signal(ice)
phone 关闭连接                                WS → host: peer-left
                                             WS → host: session(再次轮换的新二维码)
```

## 兼容性约定

- 新增消息类型时保持旧字段不变，客户端对未知 `type` 静默忽略。
- 修改 `join` / `signal` 的字段或错误码含义属于破坏性变更，需要同步更新 `src/shared/protocol.ts`、`test/signaling.test.mjs` 与本文档。
- 若将来需要多版本共存（例如同时存在 TURN 模式），在 `join` 中追加可选的 `v` 字段，而不是改动已有字段。