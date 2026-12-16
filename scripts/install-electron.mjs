#!/usr/bin/env node
/**
 * Electron 44 起二进制不再随 npm install 自动下载，需要显式执行 `install-electron`。
 * 打包（electron-builder 的 electronDist 指向 node_modules/electron/dist）和
 * `npm run app` 都依赖这份二进制，所以挂在 postinstall 上。
 *
 * Linux 上跑单测 / e2e 不需要 Electron 二进制，设置 PHONEMIC_SKIP_ELECTRON=1 可跳过。
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.env.PHONEMIC_SKIP_ELECTRON === '1') {
  console.log('跳过 Electron 二进制下载（PHONEMIC_SKIP_ELECTRON=1）');
  process.exit(0);
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bin = path.join(root, 'node_modules', '.bin', process.platform === 'win32' ? 'install-electron.cmd' : 'install-electron');
const result = spawnSync(bin, [], {
  stdio: 'inherit',
  shell: process.platform === 'win32',
});
process.exit(result.status ?? 1);
