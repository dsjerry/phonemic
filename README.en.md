<p align="center">
  <img src="assets/icon.png" width="160" height="160" alt="Phonemic logo" />
</p>

# Phonemic

English | [简体中文](README.md)

[![CI](https://github.com/dsjerry/phonemic/actions/workflows/ci.yml/badge.svg)](https://github.com/dsjerry/phonemic/actions/workflows/ci.yml)
[![Release](https://github.com/dsjerry/phonemic/actions/workflows/release.yml/badge.svg)](https://github.com/dsjerry/phonemic/releases)

Turn your phone into a microphone for your Mac.

Mac mini has no built-in microphone, so video calls need an external headset. Phonemic captures audio in the phone's browser, streams it peer-to-peer over WebRTC on the same Wi-Fi, and routes it on the Mac through `setSinkId` into the BlackHole virtual audio device. Feishu, Zoom, and Tencent Meeting can then simply use BlackHole as their microphone.

**Positioning: a focused LAN microphone tool for phone → Mac — no app to install on the phone, a packaged Mac app with a BlackHole setup guide, and secure pairing enabled by default.**

- **No app on the phone**: the phone side is a web page (iPhone Safari / Android Chrome). Scan the QR code and go — no APK / IPA and no account.
- **Ready to go on the Mac**: a packaged dmg and menu-bar app; if BlackHole 2ch is missing on first launch, a setup guide opens automatically.
- **Secure pairing by default**: the QR URL carries a one-time token plus a 6-digit pairing code; the token rotates after pairing and disconnect, failed attempts are rate-limited per IP, and a second phone is rejected while one is active.
- **No cloud**: signaling runs over HTTPS / WebSocket on local port 8443; audio uses DTLS-SRTP on the LAN with no relay server.
- **No resampling**: phone captures 48 kHz → Opus 48 kHz → BlackHole 48 kHz.
- **Focused**: it only moves microphone audio from phone to Mac — no recording, no analytics, no account.

| Mac | Phone |
| --- | --- |
| ![Mac app](docs/images/mac.png) | ![Phone page](docs/images/phone.png) |

## Prerequisites

| Dependency | Notes |
| --- | --- |
| macOS | Release builds currently target Apple Silicon (arm64); running from source also works on Intel |
| Node.js ≥ 20 | Only needed when running from source or building |
| [BlackHole 2ch](https://github.com/ExistentialAudio/BlackHole) | Virtual audio device that meeting apps use as microphone input: `brew install blackhole-2ch` |
| Phone | iPhone (Safari) or Android (Chrome), on the same Wi-Fi as the Mac |

## Download & Install (dmg)

1. Download the latest `Phonemic-<version>-arm64.dmg` from [Releases](https://github.com/dsjerry/phonemic/releases).
2. Open the dmg and drag `Phonemic.app` into Applications.
3. On first launch macOS will block the unsigned app once. In Applications, right-click `Phonemic.app` → Open → Open again. If macOS says the app is damaged and can't be opened, run:

   ```bash
   xattr -dr com.apple.quarantine /Applications/Phonemic.app
   ```

4. After launch, a Phonemic icon appears in the menu bar and the pairing window opens. Certificates for the packaged app are generated at `~/Library/Application Support/Phonemic/certs`.
5. If [BlackHole 2ch](https://github.com/ExistentialAudio/BlackHole) is not installed, the app automatically shows a setup guide on startup. It can copy `brew install blackhole-2ch`, open the GitHub download page, and re-check after installation. Tick "don't show again" to suppress future automatic prompts; after closing the guide you can always reopen it from the "BlackHole 2ch not detected · Setup guide" entry below the output selector.

![BlackHole setup guide](docs/images/setup.png)

## Usage

1. The pairing window on the Mac shows a QR code and a 6-digit pairing code.
2. Scan the QR code on your phone (Safari on iPhone, Chrome on Android). It opens `https://<LAN-IP>:8443/j/<code>?t=<one-time-token>`; tap Start Transfer and allow microphone access. The old QR code becomes invalid as soon as pairing succeeds; to reconnect after disconnecting, scan the freshly rendered QR code on the Mac.
3. Once the Mac window shows Connected, select **BlackHole 2ch** under Output.
4. In Feishu / Zoom / Tencent Meeting, select **BlackHole 2ch** as the microphone.

Closing the window only hides it to the tray. To quit, click the menu bar icon → Quit Phonemic.

## Security Design

- **End-to-end audio encryption**: the phone and Mac exchange audio directly over WebRTC DTLS-SRTP; no audio passes through a server.
- **One-time pairing token**: the QR URL carries a 96-bit random token (`?t=...`). The token is rotated immediately after a successful pairing and again when the phone disconnects. Old QR codes and the 6-digit code alone cannot join; while a phone is connected, a second phone is rejected instead of replacing the active session.
- **Pairing rate limits**: after 10 failed pairing attempts from the same IP within 60 seconds, that IP is temporarily rate-limited and disconnected. WebSocket messages are limited to 64 KB each and 120 messages per 10 seconds.
- **Local-only management endpoints**: `/api/session`, `/api/health`, and `/mac` only accept requests from `127.0.0.1` / `::1`; LAN devices can only open the join page and static assets.
- **Nothing persisted**: rooms live in memory only; no recording, no analytics.
- **Certificate note**: the default self-signed certificate protects against passive eavesdropping, but browsers cannot verify the server's identity this way (active MITM risk). This is acceptable on a home / personal LAN. For networks where active MITM is a concern, use mkcert and make the phone trust the root CA as described below.

## Run from Source

```bash
npm install
npm run build        # compile src/server → dist/server
npm run app          # start Electron: embedded HTTPS server + tray
```

You can also start only the server and open `https://localhost:8443/mac` in Chrome:

```bash
npm start                  # same as node dist/server/index.js
npm start -- --port 8444   # use another port
```

## HTTPS & Phone Trust

`getUserMedia` and WebRTC require a secure context, so the phone must open the page over HTTPS. On first launch the app generates a certificate automatically: `certs/` for source runs (gitignored) and `~/Library/Application Support/Phonemic/certs` for packaged builds.

| Option | Setup | Experience |
| --- | --- | --- |
| Self-signed (default, openssl) | Nothing to do | The phone browser warns "Not Private"; tap Advanced / Show Details → Proceed. Microphone permission usually still works |
| mkcert (recommended) | `brew install mkcert && mkcert -install`, then `npm run cert -- --force` | After installing and trusting `rootCA.pem` on the phone, there are no warnings and microphone access is reliable |

Run `mkcert -CAROOT` to find the mkcert root directory, then transfer `rootCA.pem` to the phone and trust it:

- **iPhone**: AirDrop `rootCA.pem` → Settings → Profile Downloaded → Install; then go to **Settings → General → About → Certificate Trust Settings** and enable full trust for the mkcert root certificate.
- **Android**: Transfer `rootCA.pem` to the phone → Settings → Security → Encryption & credentials → Install a certificate → **CA certificate** → choose the file. On some OEM builds you can search for "CA certificate" directly in Settings. Chrome trusts user-installed CAs; refresh the page after installing.

If you switch Wi-Fi networks or the LAN IP changes, the server automatically regenerates the certificate when the current one does not cover the new address. You can also force it manually:

```bash
npm run cert -- --force
```

## Packaging

Run on macOS only. Output goes to `release/` (gitignored):

```bash
npm run pack     # build release/mac-arm64/Phonemic.app for quick verification
npm run dist     # build release/Phonemic-<version>-arm64.dmg
```

- `dist` converts `assets/icon.png` to `build/icon.icns`, then invokes electron-builder. The `version` field in `package.json` becomes the version in the dmg filename.
- Only `arm64` is built by default. For an Intel build, change `mac.target[].arch` in `electron-builder.yml` to `[arm64, x64]`.
- The first build downloads dmgbuild helper binaries. If GitHub downloads time out, use a mirror: `ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/ npm run dist`.
- The current configuration is unsigned and not notarized (`mac.identity: null`). Other users need to right-click → Open on first launch or remove the quarantine attribute as described in Download & Install.
- The packaged app bundles the Electron shell, server, and pages into `app.asar`; user machines do not need Node or the source tree. Certificates live in `~/Library/Application Support/Phonemic/certs`.

## CI & Releases (GitHub Actions)

- `.github/workflows/ci.yml`: on every push to `main`, pull requests, or manual triggers, `ubuntu-latest` runs `npm test` and `npm run e2e` (screenshots uploaded as artifacts), while `macos-latest` (Apple Silicon) runs `npm run pack` and `--smoke` on the packaged `.app`.
- `.github/workflows/release.yml`: when a `v*` tag is pushed (or an existing tag is specified manually in Actions), it checks that the tag matches `package.json`, runs unit tests, `npm run dist`, and `--smoke` on the packaged app, then uploads `Phonemic-<version>-arm64.dmg` and `.blockmap` to the GitHub Release.

Cutting a release (maintainers):

```bash
# 1. Update version in package.json (e.g. 0.1.1), commit, and push
git add package.json && git commit -m "chore: release v0.1.1" && git push
# 2. Tag and push to trigger the Release workflow
git tag v0.1.1 && git push origin v0.1.1
```

## Replacing the Icon

The design sources are three SVGs. After editing them, run `npm run icons` to regenerate all sizes:

| Source | Purpose | Output |
| --- | --- | --- |
| `assets/icon.svg` | App icon (1024 canvas, 824×824 rounded tile + shadow) | `assets/icon.png` 1024×1024 |
| `assets/icon-square.svg` | Full-bleed opaque square version (iOS fills transparent corners with black, so this is separate) | `public/apple-touch-icon.png`, `public/favicon-32.png` |
| `assets/tray.svg` | Menu bar template image (black + alpha, adapts to light/dark mode) | `assets/trayTemplate.png`, `assets/trayTemplate@2x.png` |

- Current design (early iOS skeuomorphic style): stitched leather tile + brushed aluminum phone and Home button + jade microphone in a black glass screen + gel-like sound waves + Aqua glass highlight.
- `npm run icons` uses a local Chrome / Chromium (headless rendering; override with `CHROME_PATH`) and macOS `sips` for small sizes.
- To replace only the final image, overwrite `assets/icon.png` (1024×1024 PNG; corners and shadow are baked in; content occupies about 824×824) and run `npm run icon:icns` (`npm run dist` runs it automatically).

## FAQ

| Symptom | Where to look |
| --- | --- |
| Phone can't open the page, certificate warning, browser denies microphone | [docs/troubleshooting.md](docs/troubleshooting.md) (Chinese) |
| BlackHole missing from output devices, or selector only shows "Audio output device N" | [docs/troubleshooting.md](docs/troubleshooting.md) |
| Connected but meeting app receives no audio | [docs/troubleshooting.md](docs/troubleshooting.md) |
| Stream stops after the phone locks or switches apps | [docs/troubleshooting.md](docs/troubleshooting.md) |
| Port 8443 is already in use | [docs/troubleshooting.md](docs/troubleshooting.md) |

## Documentation

| Document | Contents |
| --- | --- |
| [docs/architecture.md](docs/architecture.md) | Architecture, sequence diagrams, state machine, design decisions, latency budget |
| [docs/protocol.md](docs/protocol.md) | HTTP API, WebSocket messages, error codes, room lifecycle |
| [docs/troubleshooting.md](docs/troubleshooting.md) | Symptom-based troubleshooting: certificates, BlackHole, silence, disconnects, ports |
| [README.md](README.md) | 简体中文 README |
| [CONTRIBUTING.md](CONTRIBUTING.md) | How to contribute: setup, conventions, security invariants, PR workflow |

## Project Structure

```text
src/
  shared/protocol.ts    Message types shared by phone, Mac, and server
  server/
    server.ts           HTTPS static server + /api/session + WebSocket signaling
    rooms.ts            RoomManager: in-memory rooms, pairing codes, one-time tokens, hostToken, expiry
    cert.ts             Certificates: mkcert first, openssl self-signed fallback
    net.ts              LAN IP detection
    index.ts            CLI entry for npm start
    cert-cli.ts         npm run cert
public/
  mac.html / mac.css / mac.js        Mac page: QR code, device picker, level meter, stats
  phone.html / phone.css / phone.js  Phone page: capture, streaming, level orb, wake lock
  base.css                             Shared variables and components
electron/main.cjs      Electron main process: embedded server, window, permissions, tray, --smoke
electron-builder.yml   Packaging config: asar file list, dmg name, arm64 target
scripts/
  gen-icon.mjs         Render icons, web icons, and tray templates from assets/*.svg (headless Chrome)
  make-icns.mjs        assets/icon.png → build/icon.icns
  e2e.mjs              Two headless Chrome instances for full end-to-end flow and doc screenshots
test/signaling.test.mjs Unit tests for HTTP and signaling
.github/workflows/
  ci.yml               Unit tests + e2e + packaged smoke
  release.yml          Build dmg and publish GitHub Release on tags
docs/                  Architecture, protocol, troubleshooting
```

## Contributing

Issues, documentation improvements, and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for development setup, coding conventions, security invariants, and the pull request workflow.

## Verification

```bash
npm test                 # build + unit tests (6 tests, including port conflicts and security rate limits)
npm run e2e              # two headless Chromes: pairing → connection → Mac receives audio bytes
npm run app -- --smoke   # Electron self-check: embedded server, page load, device enumeration, setSinkId
npm run pack             # package .app, then optionally:
release/mac-arm64/Phonemic.app/Contents/MacOS/Phonemic --smoke
```

`npm run e2e` writes three UI screenshots (Mac, phone, BlackHole setup guide) to `docs/images/` and, in environments without BlackHole, verifies the setup guide's re-check, close, and reopen flows. All steps except `npm run app` also run in CI.

## Known Limitations

- LAN only: `iceServers: []`, no STUN / TURN; connections cannot cross networks.
- Mobile browsers do not allow long-running microphone capture in the background: locking the screen or switching apps pauses the stream, and the page asks you to reconnect. Keep the page in the foreground with the screen on while streaming (the page requests Screen Wake Lock).
- On Android, use Chrome (or Edge). In-app browsers such as WeChat or Quark have inconsistent `getUserMedia` support; if scanning does not work, choose "Open in browser" or scan with Chrome directly. The phone page has no iOS-specific code; Android Chrome was verified on a physical device on 2026-12-16.
- One phone at a time. While a phone is connected, a second phone is rejected; disconnect the current phone before scanning again.
- No local monitoring: the Mac routes audio into BlackHole, so the Mac speakers stay silent.
- macOS focused. For Windows / Linux, replace BlackHole with a platform virtual audio device (e.g. VB-CABLE); the pages and server are platform-independent.
- Release builds are arm64 only for now. Intel Mac users can switch the build configuration to x64 and build locally.

## Roadmap

- Phone-side PWA: add to home screen to reduce browser chrome
- Optional TURN (self-hosted coturn) for untrusted Wi-Fi networks
- Multiple phone switching and device memory
- Intel / Universal builds (CI currently builds arm64 only)
- Latency and jitter charts, Opus bitrate selection

## License

[MIT](LICENSE) © 2026 dsjerry
