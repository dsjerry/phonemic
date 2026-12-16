#!/usr/bin/env node
/**
 * 生成应用图标与托盘图标（不依赖任何图形库，纯 Node 画 PNG）。
 * 输出：
 *   assets/icon.png              1024×1024 应用图标（打包图标也由它生成）
 *   assets/trayTemplate.png      18×18  macOS 托盘模板图（黑 + alpha）
 *   assets/trayTemplate@2x.png   36×36
 *
 * 用法：npm run icons
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'assets');
fs.mkdirSync(OUT, { recursive: true });

/* ---------- 最小 PNG 编码器 ---------- */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function encodePng(width, height, rgba) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter: none
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  return Buffer.concat([
    signature,
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/* ---------- 形状（归一化坐标 0..1，中心为原点） ---------- */

function inRoundRect(px, py, x0, y0, x1, y1, r) {
  const cx = Math.max(x0 + r, Math.min(px, x1 - r));
  const cy = Math.max(y0 + r, Math.min(py, y1 - r));
  const dx = px - cx;
  const dy = py - cy;
  return dx * dx + dy * dy <= r * r;
}

/** 麦克风剪影：胶囊 + U 形托架 + 立杆 + 底座 */
function inMic(px, py) {
  // 胶囊
  if (inRoundRect(px, py, 0.385, 0.115, 0.615, 0.545, 0.115)) return true;
  // U 形托架（下半圆环）
  const dx = px - 0.5;
  const dy = py - 0.455;
  const dist = Math.hypot(dx, dy);
  if (dy > 0 && dist >= 0.225 && dist <= 0.283) return true;
  // 立杆
  if (px >= 0.472 && px <= 0.528 && py >= 0.7 && py <= 0.8) return true;
  // 底座
  if (inRoundRect(px, py, 0.305, 0.775, 0.695, 0.845, 0.035)) return true;
  return false;
}

function sampleIcon(px, py) {
  // 返回 [r,g,b,a] （a 为 0..1）
  const outer = inRoundRect(px, py, 0.02, 0.02, 0.98, 0.98, 0.225);
  if (!outer) return [0, 0, 0, 0];
  // 细微描边
  const inner = inRoundRect(px, py, 0.045, 0.045, 0.955, 0.955, 0.205);
  if (!inner) return [0x2c / 255, 0x36 / 255, 0x40 / 255, 1];
  // 背景微微上亮下暗
  const t = py;
  const r = Math.round(0x15 + 0.02 * 255 * (1 - t));
  const g = Math.round(0x19 + 0.02 * 255 * (1 - t));
  const b = Math.round(0x1d + 0.02 * 255 * (1 - t));
  if (inMic(px, py)) return [0x5e / 255, 0xea / 255, 0xd4 / 255, 1];
  return [r / 255, g / 255, b / 255, 1];
}

function sampleTray(px, py) {
  return inMic(px, py) ? [0, 0, 0, 1] : [0, 0, 0, 0];
}

function render(size, sampler, { ss = 4 } = {}) {
  const rgba = Buffer.alloc(size * size * 4);
  const n = ss * ss;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const px = (x + (sx + 0.5) / ss) / size;
          const py = (y + (sy + 0.5) / ss) / size;
          const c = sampler(px, py);
          const al = c[3];
          r += c[0] * al;
          g += c[1] * al;
          b += c[2] * al;
          a += al;
        }
      }
      const alpha = a / n;
      const i = (y * size + x) * 4;
      if (alpha > 0) {
        rgba[i] = Math.round((r / a) * 255);
        rgba[i + 1] = Math.round((g / a) * 255);
        rgba[i + 2] = Math.round((b / a) * 255);
        rgba[i + 3] = Math.round(alpha * 255);
      }
    }
  }
  return rgba;
}

const files = [
  ['icon.png', 1024, sampleIcon],
  ['trayTemplate.png', 18, sampleTray],
  ['trayTemplate@2x.png', 36, sampleTray],
];

for (const [name, size, sampler] of files) {
  const png = encodePng(size, size, render(size, sampler));
  fs.writeFileSync(path.join(OUT, name), png);
  console.log(`生成 ${name}（${size}×${size}，${png.length} 字节）`);
}