#!/usr/bin/env node
/**
 * 从 SVG 源文件渲染应用图标、网页图标与托盘图标。
 *
 * 设计源文件（直接改这些 SVG 即可换图标）：
 *   assets/icon.svg          应用图标：1024 画布，824×824 超椭圆底板 + 投影（macOS Big Sur 图标网格）
 *   assets/icon-square.svg   满幅不透明方形版：iOS 主屏 / favicon 用，避免透明角被铺黑
 *   assets/tray.svg          菜单栏模板图（黑色 + 透明通道）
 *
 * 设计概念（拟物版）：缝线皮革底板 + 拉丝铝手机（听筒、Home 键）+ 屏内青玉麦克风 + 凝胶声波 + Aqua 弧形玻璃高光。
 *
 * 输出：
 *   assets/icon.png              1024×1024
 *   assets/trayTemplate.png      18×18   macOS 托盘模板图
 *   assets/trayTemplate@2x.png   36×36
 *   public/apple-touch-icon.png  180×180
 *   public/favicon-32.png        32×32
 *
 * 渲染依赖本机 Chrome / Chromium（无头截图，透明背景）；可用 CHROME_PATH 指定。
 * 只换成品图的话不需要跑这个脚本：直接覆盖 assets/icon.png 再 `npm run icon:icns`。
 *
 * 用法：npm run icons
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ASSETS = path.join(ROOT, 'assets');
const PUBLIC = path.join(ROOT, 'public');

function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);

  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  for (const name of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser']) {
    try {
      const found = execFileSync('which', [name], { stdio: ['ignore', 'pipe', 'ignore'] })
        .toString()
        .trim();
      if (found) return found;
    } catch {
      // try next
    }
  }
  return null;
}

const chrome = findChrome();
if (!chrome) {
  console.error('找不到 Chrome / Chromium，请设置 CHROME_PATH 后重试');
  process.exit(1);
}

function render(svgFile, outFile, size, transparent = true) {
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.rmSync(outFile, { force: true });
  const args = [
    '--headless=new',
    '--disable-gpu',
    '--hide-scrollbars',
    '--force-device-scale-factor=1',
    `--window-size=${size},${size}`,
  ];
  if (transparent) args.push('--default-background-color=00000000');
  args.push(`--screenshot=${outFile}`, pathToFileURL(svgFile).href);
  const r = spawnSync(chrome, args, { stdio: ['ignore', 'ignore', 'pipe'] });
  if (r.status !== 0 || !fs.existsSync(outFile) || fs.statSync(outFile).size === 0) {
    console.error(`渲染失败：${path.relative(ROOT, svgFile)} → ${path.relative(ROOT, outFile)}`);
    if (r.stderr) console.error(String(r.stderr));
    process.exit(1);
  }
  console.log(`${path.relative(ROOT, outFile)}  ${size}×${size}  ${fs.statSync(outFile).size} 字节`);
}

function resize(src, outFile, size) {
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  const r = spawnSync('sips', ['-z', String(size), String(size), src, '--out', outFile], {
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  if (r.status !== 0) {
    console.error(`缩放失败（需要 macOS 自带的 sips）：${outFile}`);
    process.exit(1);
  }
}

render(path.join(ASSETS, 'icon.svg'), path.join(ASSETS, 'icon.png'), 1024);
render(path.join(ASSETS, 'tray.svg'), path.join(ASSETS, 'trayTemplate@2x.png'), 36);
resize(path.join(ASSETS, 'trayTemplate@2x.png'), path.join(ASSETS, 'trayTemplate.png'), 18);

// 方形图标先按 1024 渲染成不透明 RGB，再用 sips 等比缩小：
// 直接小尺寸截图容易受窗口/缩放影响，而且 iOS 要求主屏图标不能带 alpha 通道
const squareTemp = path.join(os.tmpdir(), `phonemic-icon-square-${process.pid}.png`);
render(path.join(ASSETS, 'icon-square.svg'), squareTemp, 1024, false);
resize(squareTemp, path.join(PUBLIC, 'apple-touch-icon.png'), 180);
resize(squareTemp, path.join(PUBLIC, 'favicon-32.png'), 32);
fs.rmSync(squareTemp, { force: true });
