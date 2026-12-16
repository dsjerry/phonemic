#!/usr/bin/env node
/**
 * 把 assets/icon.png 转成 macOS 所需的 build/icon.icns。
 *
 * 换图标只需覆盖 assets/icon.png（建议 1024×1024 正方形 PNG），然后：
 *   npm run icon:icns     只生成 icns
 *   npm run dist          生成 icns 并打 dmg
 *
 * 依赖 macOS 自带的 sips 与 iconutil。
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = process.argv[2] ? path.resolve(process.argv[2]) : path.join(ROOT, 'assets/icon.png');
const OUT_DIR = path.join(ROOT, 'build');
const ICONSET = path.join(OUT_DIR, 'icon.iconset');
const ICNS = path.join(OUT_DIR, 'icon.icns');

if (!fs.existsSync(SRC)) {
  console.error(`找不到图标源文件：${SRC}`);
  process.exit(1);
}

let info;
try {
  info = execFileSync('sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', SRC], { encoding: 'utf8' });
} catch (err) {
  console.error('调用 sips 失败，请确认在 macOS 上运行：', err.message);
  process.exit(1);
}
const width = Number(/pixelWidth:\s*(\d+)/.exec(info)?.[1] ?? 0);
const height = Number(/pixelHeight:\s*(\d+)/.exec(info)?.[1] ?? 0);

if (!width || !height) {
  console.error('无法读取图标尺寸，确认源文件是 PNG 图片。');
  process.exit(1);
}
if (width !== height) {
  console.error(`图标必须是正方形，当前 ${width}×${height}。`);
  process.exit(1);
}
if (width < 1024) {
  console.warn(`提示：当前图标 ${width}×${height}，建议 1024×1024，否则 Dock 里可能发虚。`);
}

fs.rmSync(ICONSET, { recursive: true, force: true });
fs.mkdirSync(ICONSET, { recursive: true });

/** iconutil 要求的 iconset 清单：尺寸 → 文件名 */
const slices = [
  [16, 'icon_16x16.png'],
  [32, 'icon_16x16@2x.png'],
  [32, 'icon_32x32.png'],
  [64, 'icon_32x32@2x.png'],
  [128, 'icon_128x128.png'],
  [256, 'icon_128x128@2x.png'],
  [256, 'icon_256x256.png'],
  [512, 'icon_256x256@2x.png'],
  [512, 'icon_512x512.png'],
  [1024, 'icon_512x512@2x.png'],
];

try {
  for (const [px, name] of slices) {
    execFileSync('sips', ['-z', String(px), String(px), SRC, '--out', path.join(ICONSET, name)], {
      stdio: 'pipe',
    });
  }
  execFileSync('iconutil', ['-c', 'icns', ICONSET, '-o', ICNS], { stdio: 'pipe' });
} catch (err) {
  console.error('生成 icns 失败：', err.message);
  process.exit(1);
} finally {
  fs.rmSync(ICONSET, { recursive: true, force: true });
}

const stat = fs.statSync(ICNS);
console.log(`已生成 build/icon.icns（源：${path.relative(ROOT, SRC)}，${width}×${height}，${stat.size} 字节）`);