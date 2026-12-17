# Contributing to Phonemic

Thanks for your interest in improving Phonemic! Bug reports, documentation fixes, translations, and code contributions are all welcome.

## Ways to Contribute

- **Report bugs**: open a GitHub Issue with your macOS version, phone OS/browser, steps to reproduce, expected vs. actual behavior, and relevant logs. Remove pairing codes, tokens, IP addresses, and other personal information before posting.
- **Suggest features**: open an Issue describing the use case and why it belongs in a small, local-first microphone tool.
- **Improve docs**: fixes to `README.md`, `README.en.md`, `docs/`, or troubleshooting steps are valuable. Please keep Chinese and English READMEs in sync when behavior changes.
- **Submit code**: bug fixes, tests, UI polish, and platform improvements are welcome.

Please search existing issues before opening a new one. For larger changes, open an issue first so we can agree on the approach before you invest time.

## Security

If you find a security vulnerability, **do not open a public issue**. Use GitHub's private vulnerability reporting (Security → Report a vulnerability) and include reproduction details.

When changing anything around pairing, signaling, or Electron permissions, preserve these invariants:

- The phone must join with both the 6-digit room code and the high-entropy one-time `phoneToken` from the QR URL.
- `phoneToken` rotates after a successful pairing and again when the phone disconnects; the Mac page receives the new QR code via a `session` message.
- While a phone is connected, a second phone must be rejected (`in-use`) rather than replacing the active phone.
- `/api/session`, `/api/health`, `/mac`, `/mac.html`, `/mac.js`, and `/mac.css` remain loopback-only.
- Pairing failures are rate-limited per IP; WebSocket payloads are limited to 64 KB and message frequency is limited per connection.
- Tokens and pairing secrets are never written to logs, disk, or external services.
- Audio stays peer-to-peer on the LAN (`iceServers: []`); do not add cloud relays, analytics, or recording without prior discussion.

## Development Setup

Requirements:

- macOS (primary target; server code and tests can also run on Linux)
- Node.js ≥ 20
- Google Chrome / Chromium for e2e tests and icon rendering (set `CHROME_PATH` if it is not auto-detected)

```bash
git clone https://github.com/dsjerry/phonemic.git
cd phonemic
npm install          # also installs the Electron binary via postinstall
npm run build        # compile TypeScript server → dist/server
npm run app          # start Electron with the embedded HTTPS server and tray
```

To run only the server while developing the pages:

```bash
npm run build
npm start            # serves https://localhost:8443/mac
```

## Checks to Run

Run the relevant checks before opening a pull request:

```bash
npm test             # TypeScript build + unit tests (test/signaling.test.mjs)
npm run e2e          # two headless Chromes: pairing → WebRTC → Mac receives audio
npm run app -- --smoke
npm run pack         # for Electron or packaging changes
release/mac-arm64/Phonemic.app/Contents/MacOS/Phonemic --smoke
```

Notes:

- `npm test` rebuilds `dist/` first.
- `npm run e2e` regenerates `docs/images/mac.png`, `phone.png`, and (when BlackHole is missing) `setup.png`. Only commit those image changes if they are intentional.
- `npm run e2e` and `npm run app -- --smoke` start local servers on ephemeral or fixed ports; stop other running Phonemic instances if a port conflicts.
- The CI workflow runs unit tests and e2e on `ubuntu-latest` and packaging plus `--smoke` on `macos-latest`.

## Coding Conventions

- **Language**: server and shared code are TypeScript with `strict: true` (`src/`). Browser pages in `public/` are plain HTML/CSS/JS without a framework or bundler. Keep code readable; comments may be Chinese or English.
- **Protocol changes**: update `src/shared/protocol.ts` first, then `src/server/server.ts`, `public/mac.js`, `public/phone.js`, `docs/protocol.md`, and `test/signaling.test.mjs` together. Adding a message type should stay backward compatible; changing existing `join` / `signal` fields or error semantics is a breaking change.
- **Server tests**: add or update assertions in `test/signaling.test.mjs` for routing, auth, token rotation, rate limits, or protocol changes.
- **UI changes**: test on a narrow phone viewport and a desktop window; update screenshots via `npm run e2e` only when the visual change is intentional. Keep the Mac and phone pages usable without external assets or network access.
- **Electron changes**: verify `--smoke` on both `npm run app -- --smoke` and the packaged app. Keep the `--smoke` JSON fields used by CI and tests intact or update them together with tests/docs.
- **Dependencies**: keep the dependency tree small. Prefer web-platform APIs and Node built-ins over new packages, and explain why a new dependency is needed in the PR.
- **Documentation**: update `README.md` / `README.en.md`, `docs/architecture.md`, `docs/protocol.md`, or `docs/troubleshooting.md` when user-visible behavior changes.
- **Generated files**: do not commit `node_modules/`, `dist/`, `build/`, `release/`, `certs/`, `.DS_Store`, or log files.

## Branches, Commits, and Pull Requests

1. Fork the repository and create a branch from `main`, e.g. `feat/pwa-install` or `fix/token-rotation`.
2. Keep each pull request focused on one change; split unrelated refactors into separate PRs.
3. Use clear commit messages, preferably in Conventional Commits style (`feat:`, `fix:`, `docs:`, `test:`, `chore:`).
4. Do not bump the version in `package.json`, create tags, or publish releases in a pull request — maintainers handle versioning and releases separately.
5. Run the checks listed above and mention what you ran in the PR description.
6. For UI changes, include a before/after screenshot or short description; for behavior changes, explain the user-facing impact.

## License

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE).
