# 排障

先看现象定位，再跳到对应小节。页面上的「日志」一行（Mac 窗口右下角、`#log`）通常已经写明失败原因。

| 现象 | 先去 |
| --- | --- |
| 手机打不开页面 / 证书报警 / 浏览器不给麦克风 | [证书与 HTTPS](#证书与-https) |
| 设备下拉框没有 BlackHole，或只显示「音频输出设备 N」 | [看不到 BlackHole 或设备名](#看不到-blackhole-或设备名) |
| 状态是「已连接」，会议软件里还是没有声音 | [显示已连接但会议软件没有声音](#显示已连接但会议软件没有声音) |
| 手机锁屏或切到别的 App 后断流 | [手机锁屏、切后台后断流](#手机锁屏切后台后断流) |
| 启动时报 `EADDRINUSE` | [端口被占用](#端口被占用) |
| 手机一直连不上 Mac | [手机连不上 Mac](#手机连不上-mac) |
| 声音明显延迟、断断续续 | [延迟高或声音卡顿](#延迟高或声音卡顿) |
| 打包版打不开、提示「已损坏」或「无法验证开发者」 | [打包版打不开](#打包版打不开) |

## 证书与 HTTPS

浏览器只有在安全上下文里才允许 `getUserMedia`，所以手机必须用 `https://<局域网 IP>:8443/j/<配对码>` 打开页面，不能用 `http://`。

**Chrome（Mac 本机，手动执行 `npm start` 时）**：首次打开 `https://localhost:8443/mac` 会显示「您的连接不是私密连接」，点「高级 → 继续前往 localhost（不安全）」。Electron 窗口不会出现这个提示，主进程只放行 `localhost` 的自签证书。

**打包版（dmg）**：证书自动生成在 `~/Library/Application Support/Phonemic/certs`，不依赖源码目录。装了 mkcert 的应用会自动优先使用它（启动时会补上 `/opt/homebrew/bin`、`/usr/local/bin` 到 PATH）；想强制重新生成，退出应用、删除这个 `certs` 目录再启动即可。

**iPhone（自签名证书）**：Safari 提示「此连接非私人连接」，点「显示详细信息 → 访问此网站」。如果之后 Safari 仍然拒绝授权麦克风、或者扫描后页面一直转圈，改用 mkcert：

```bash
brew install mkcert
mkcert -install
npm run cert -- --force
```

然后让 iPhone 信任 mkcert 根证书：

1. `mkcert -CAROOT` 查看根证书目录，里面有 `rootCA.pem`；
2. 隔空投送 `rootCA.pem` 到 iPhone；
3. iPhone：设置 → 已下载描述文件 → 安装（需要输入锁屏密码）；
4. 设置 → 通用 → 关于本机 → 证书信任设置 → 打开对 mkcert 根证书的完全信任。

**Android**：自签名证书在 Chrome 里同样点「高级 → 继续前往」。要用 mkcert，把 `rootCA.pem` 传到手机后，在 设置 → 安全 → 加密与凭据 → 安装证书 → **CA 证书** 中选择该文件（个别品牌路径不同，可在设置里搜「CA 证书」）。Chrome 信任用户安装的 CA，装好后刷新页面，不再提示证书错误。浏览器请用 Chrome 或 Edge；微信、夸克等内置浏览器可能拦截 `getUserMedia`，在微信里打开时点右上角「在浏览器打开」。

**换了 Wi-Fi / IP 变了**：服务启动时会比对证书覆盖的地址，缺少当前 IP 就自动重新生成（mkcert 根证书不变，手机无需重新安装）。也可以手动：

```bash
npm run cert -- --force
```

`npm run cert` 的输出里会列出「覆盖的地址」，确认其中包含二维码里的那个局域网 IP。

**根证书装好了还是报错**：检查手机连接的是否为同一个 Wi-Fi、是否开了私人中继 / 全局 VPN（会改变出口、也可能让局域网地址不可达）。

## 看不到 BlackHole 或设备名

应用启动时会自动检测并用弹窗给出安装引导：复制 `brew install blackhole-2ch`、打开 GitHub 下载安装包、装完后点「已安装，重新检测」，也可以勾选「不再提示」。关闭弹窗后，输出设备下方的「安装引导」按钮仍可随时打开。

手动确认 BlackHole 是否已安装并出现在系统里：

```bash
brew install blackhole-2ch
system_profiler SPAudioDataType | grep -i blackhole
```

安装后如果「音频 MIDI 设置」里仍看不到，重启 Core Audio：

```bash
sudo killall coreaudiod
```

**下拉框里只有「音频输出设备 1、2、3」而没有名字**：浏览器没有麦克风权限时会隐藏设备标签。用 Electron 窗口（`npm run app`）打开时标签直接可见；在 Chrome 里，允许麦克风权限后点右上角的 ↻ 刷新。页面会自动选中名称匹配 `blackhole` 的设备，选中后无需再手动切换。设备名不可见时不会误弹安装引导。

**确实只有「系统默认输出」和「Mac mini 扬声器」**：说明 BlackHole 没有装好，或者装完没有重启音频服务。输出设备下方会显示「未检测到 BlackHole 2ch」的提示，点「安装引导」按步骤操作即可；在引导里点「已安装，重新检测」后会重新枚举设备。

**不要**把 macOS 系统设置里的「声音输出」改成 BlackHole，否则本机扬声器会静音。BlackHole 只需要作为会议软件的**输入设备**。

## 显示已连接但会议软件没有声音

按顺序检查：

1. Mac 窗口「输出到」是否选中了 **BlackHole 2ch**（不是「系统默认输出」）。日志会显示「输出已切换到：BlackHole 2ch」。
2. 发送一段测试语音，看「接收」电平条是否跳动。不跳：问题在手机或网络，跳到第 5 步。
3. 打开的会议软件（飞书 / Zoom / 腾讯会议）里，把**麦克风**设备选成 **BlackHole 2ch**；扬声器保持原样。
4. 会议软件里是否有静音、以及输入音量是否被拉到 0。
5. 电平条不跳：手机端是否显示「正在把麦克风送到 Mac」、手机上的圆球是否随说话变化（变化说明手机采集到了）。
6. 仍不跳：在 Mac 窗口里确认 `#stats-text` 是否显示 `Opus … kbps`，码率为 0 或显示「等待音频」说明 RTP 没有到达，回到 [手机连不上 Mac](#手机连不上-mac)。

在 Chrome 里手动打开 Mac 页面时，如果显示「已连接」但电平一直是 `−∞ dB`，点一下窗口里的「点击启用声音」按钮（浏览器自动播放限制）。

验证 BlackHole 本身是否在出声：打开「音频 MIDI 设置 → 配置扬声器」，给 BlackHole 2ch 勾选「通过」并拖动滑块，能听到声音说明虚拟声卡正常；确认后取消勾选。

## 手机锁屏、切后台后断流

手机浏览器不允许网页在后台持续采集麦克风（iOS Safari 与 Android Chrome 都是如此）。锁屏、切到其他 App、来电，都会让音轨停止，页面状态变为「连接断了，点击重新连接」。

- 传输期间保持页面在前台、屏幕常亮。页面已申请 Screen Wake Lock（iOS 16.4+ 与 Android Chrome 均支持）；
- 可以在「设置 → 显示与亮度 → 自动锁定」里临时改成「永不」；
- 中断后回到浏览器，点「重新连接」即可，不需要重新扫码；
- Mac 端会显示「手机已断开，等待重新扫码」，重新连接成功后自动恢复，无需刷新 Mac 页面。

## 端口被占用

启动日志会提示 `端口 8443 已被占用`。找到占用进程或换端口：

```bash
lsof -i :8443                      # 看是谁占着
npm start -- --port 8444           # 手动启动服务时换端口
```

`npm run app` 遇到 8443 被占用会自动顺延尝试 8444、8445……直到找到可用端口，二维码里的端口随之变化，无需手动处理。

## 手机连不上 Mac

| 检查项 | 说明 |
| --- | --- |
| 是否同一 Wi-Fi | 二维码地址是局域网 IP，手机用蜂窝网络或另一个 Wi-Fi 都打不开 |
| 路由器是否开了 AP 隔离 / 访客网络 | 很多路由器的「访客 Wi-Fi」禁止设备互访；换到主 Wi-Fi 或关闭 AP 隔离 |
| macOS 防火墙 | 系统设置 → 网络 → 防火墙：允许 `node` 或 `Electron` 接受传入连接；或者临时关闭防火墙验证 |
| IP 是否变了 | Mac 换了 Wi-Fi 后 IP 会变，重启 `npm run app` 会自动用新 IP 生成新二维码；旧二维码失效，重新扫码 |
| 代理 / VPN | Mac 或手机上开了全局代理、VPN 时，局域网流量可能被劫持或绕过 TUN，暂时关闭后再试 |
| 配对码过期 | 房间 30 分钟无活动会被清理，Mac 页面关闭超过 2 分钟也会失效；刷新 Mac 页面生成新码 |

## 延迟高或声音卡顿

- 手机与 Mac 尽量连 5 GHz Wi-Fi，避免隔墙和 2.4 GHz 拥挤信道；
- 让手机靠近路由器，避免省电模式（低电量模式下 Wi-Fi 会被降速）；
- 在「音频 MIDI 设置」里把 BlackHole 2ch 的采样率设为 48 kHz，与采集端一致，避免重采样；
- 关掉同网络里的大流量下载；
- 看 Mac 窗口右侧的 `Opus xx kbps · 丢包 n`：丢包持续增长通常是 Wi-Fi 质量问题，不是程序问题。

## Electron 窗口与托盘

- 关闭窗口只是隐藏，仍然在托盘运行；彻底退出请点菜单栏托盘图标 →「退出 Phonemic」。
- 窗口打开了但白屏：先执行 `npm run build` 生成 `dist/`，再 `npm run app`。
- 想一次性确认环境是否正常：

```bash
npm run build
npm run app -- --smoke
```

输出 `SMOKE_OK {...}` 表示内嵌服务、页面加载、设备枚举与 `setSinkId` 都正常，其中 `outputs` 数组会列出 Electron 看到的输出设备名；如果里面有 `BlackHole 2ch` 而页面里没有，点页面上的 ↻ 刷新。

## 打包版打不开

打包版没有 Apple Developer ID 签名与公证，macOS 的 Gatekeeper 会拦截一次：

1. 在「应用程序」里 **右键** `Phonemic.app` →「打开」→ 弹窗里再点「打开」。之后可以正常双击启动。
2. 如果提示「`Phonemic.app` 已损坏，无法打开。您应该将它移到废纸篓」，这是下载隔离标记造成的，不是文件真的坏了：

   ```bash
   xattr -dr com.apple.quarantine /Applications/Phonemic.app
   ```

3. 提示「需要 macOS 12 或更高版本」：升级系统；当前 dmg 只包含 Apple Silicon（arm64）版本，Intel Mac 需要按 README「打包」一节自行构建 x64。
4. 启动后没有窗口：看菜单栏有没有 Phonemic 图标，点它 →「打开配对窗口」；关闭窗口只是隐藏，不会退出进程。

## 收集更多信息

- 页面日志：Mac 窗口底部一行文字，以及窗口标题栏右侧状态胶囊；
- 连接统计：Mac 窗口「接收」区域的 `Opus xx kbps · 丢包 n`；
- Chrome / Electron 内部：在地址栏打开 `chrome://media-internals`，搜索 `phonemic` 或 `localhost`，可看到 `AudioOutputDevice`、`sink_id` 与解码信息；
- 服务端日志：`npm start` 会打印会话创建、host / phone 加入与断开；Electron 模式默认安静，需要时用 `PHONEMIC_DEBUG=1 npm run app` 启动并在终端查看同样内容。