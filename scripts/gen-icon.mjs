#!/usr/bin/env node
/**
 * 生成应用图标与托盘图标（不依赖任何图形库，纯 Node 画 PNG）。
 *
 * 设计要点
 * - 尺寸遵守 macOS 图标网格：1024 画布里放 824×824 的圆角方块（圆角 185），
 *   四周留出投影，所以在 Dock / 启动台里视觉重量和其它 App 一致。
 * - 主图形是麦克风胶囊，配 U 形托架 + 立杆 + 底座；胶囊占的比例比常见图标更大，
 *   保证 16px（菜单栏、Finder 列表）仍然认得出是麦克风。
 * - 配色沿用页面变量：深色底 + --accent #5EEAD4；胶囊用竖向渐变带一点体积感，
 *   辅图形压暗一级形成层次。
 *
 * 输出：
 *   assets/icon.png              1024×1024 应用图标（build/icon.icns 由它生成）
 *   assets/trayTemplate.png      18×18  macOS 托盘模板图（黑 + alpha）
 *   assets/trayTemplate@2x.png   36×36
 *   public/apple-touch-icon.png  180×180 添加到主屏用（满幅不透明，iOS 自己加圆角）
 *   public/favicon-32.png        32×32  浏览器标签页
 *
 * 网页图标必须是满幅不透明方图：应用图标四角透明，iOS 会把整张图当作满幅底
 * 再套圆角遮罩，直接降采样会得到一圈黑角。所以网页图标用同一套几何重新采样
 * 一版无圆角、无投影的底。
 *
 * 用法：
 *   npm run icons                只生成上面这些文件
 *   npm run icons -- --preview   额外输出多尺寸预览到 /tmp/phonemic-icon-preview
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'assets');
fs.mkdirSync(OUT, { recursive: true });
const PREVIEW = process.argv.includes('--preview');
const PREVIEW_DIR = '/tmp/phonemic-icon-preview';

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

  // 全不透明的图去掉 alpha 通道存成 RGB。iOS 主屏图标对带 alpha 的文件会
  // 先铺黑底再套圆角，即便 alpha 全是 255 也可能出黑边，所以干脆不带 alpha。
  let opaque = true;
  for (let i = 3; i < rgba.length; i += 4) {
    if (rgba[i] !== 255) {
      opaque = false;
      break;
    }
  }
  const channels = opaque ? 3 : 4;

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = opaque ? 2 : 6; // RGB / RGBA
  const stride = width * channels;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter: none
    if (opaque) {
      const dst = y * (stride + 1) + 1;
      for (let x = 0; x < width; x++) {
        const s = (y * width + x) * 4;
        raw[dst + x * 3] = rgba[s];
        raw[dst + x * 3 + 1] = rgba[s + 1];
        raw[dst + x * 3 + 2] = rgba[s + 2];
      }
    } else {
      rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
    }
  }
  return Buffer.concat([
    signature,
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/* ---------- 颜色与数值工具 ---------- */

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const mix = (a, b, t) => a + (b - a) * t;
const hex = (h) => [
  parseInt(h.slice(1, 3), 16) / 255,
  parseInt(h.slice(3, 5), 16) / 255,
  parseInt(h.slice(5, 7), 16) / 255,
];

const ACCENT_TOP = hex('#8af7e7');
const ACCENT_BOTTOM = hex('#35c6b3');
const TILE_TOP = hex('#16232a');
const TILE_BOTTOM = hex('#090c0e');
const BG = hex('#0e1013');
const ACCENT = hex('#5eead4');

/* ---------- 有向距离场 ---------- */

/** 圆角矩形：中心 (cx,cy)，半宽 hw、半高 hh，圆角 r */
function sdRoundRect(x, y, cx, cy, hw, hh, r) {
  const qx = Math.abs(x - cx) - (hw - r);
  const qy = Math.abs(y - cy) - (hh - r);
  return (
    Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r
  );
}

/** 下半圆环（U 形弧，两端圆头）：中心 (cx,cy)，中线半径 R，线宽 w */
function sdBracket(x, y, cx, cy, R, w) {
  const d =
    y >= cy
      ? Math.abs(Math.hypot(x - cx, y - cy) - R)
      : Math.min(Math.hypot(x - cx - R, y - cy), Math.hypot(x - cx + R, y - cy));
  return d - w / 2;
}

/* ---------- 图标几何（1024 画布，坐标单位＝像素） ---------- */

const SIZE = 1024;
// macOS 图标网格：1024 画布内 824×824 的圆角方块，圆角 ≈ 0.225 × 边长
const TILE_HALF = 412;
const TILE_R = 185;
const TILE_CX = 512;
const TILE_CY = 512;

// 图形本体用「以底板中心为原点」的局部坐标，方便整体上下微调
const GLYPH = {
  capsule: { cx: 0, cy: -105, hw: 100, hh: 176, r: 100 }, // 麦克风胶囊
  bracket: { cy: -21, R: 184, w: 40 }, // U 形托架（下半圆弧，两端圆头）
  stem: { cx: 0, cy: 200, hw: 20, hh: 30, r: 20 }, // 立杆
  base: { cx: 0, cy: 250, hw: 126, hh: 20, r: 20 }, // 底座
};
const GLYPH_TOP = GLYPH.capsule.cy - GLYPH.capsule.hh; // -260
const GLYPH_BOTTOM = GLYPH.base.cy + GLYPH.base.hh; // 261
// 图形整体在底板里居中，再下移 6px 让视觉重心落在几何中心
const GLYPH_DY = TILE_CY - (GLYPH_TOP + GLYPH_BOTTOM) / 2 + 6;

/** 图形本体：局部坐标，返回 [主图形, 辅图形] 的覆盖开关 */
function glyphCoverage(gx, gy) {
  const c = GLYPH.capsule;
  const inCapsule = sdRoundRect(gx, gy, c.cx, c.cy, c.hw, c.hh, c.r) <= 0 ? 1 : 0;

  const b = GLYPH.bracket;
  const inBracket = sdBracket(gx, gy, 0, b.cy, b.R, b.w) <= 0 ? 1 : 0;

  const s = GLYPH.stem;
  const inStem = sdRoundRect(gx, gy, s.cx, s.cy, s.hw, s.hh, s.r) <= 0 ? 1 : 0;

  const t = GLYPH.base;
  const inBase = sdRoundRect(gx, gy, t.cx, t.cy, t.hw, t.hh, t.r) <= 0 ? 1 : 0;

  return [inCapsule, Math.max(inBracket, inStem, inBase)];
}

/** 图形竖向渐变：顶部偏亮，底部收深，模拟受光 */
function glyphColor(py) {
  const t = clamp((py - (GLYPH_DY + GLYPH_TOP)) / (GLYPH_BOTTOM - GLYPH_TOP), 0, 1);
  return [
    mix(ACCENT_TOP[0], ACCENT_BOTTOM[0], t),
    mix(ACCENT_TOP[1], ACCENT_BOTTOM[1], t),
    mix(ACCENT_TOP[2], ACCENT_BOTTOM[2], t),
  ];
}

/* ---------- 采样：叠加顺序 投影 → 底板 → 图形 ---------- */

function sampleIcon(px, py) {
  const x = px * SIZE;
  const y = py * SIZE;

  let preR = 0;
  let preG = 0;
  let preB = 0;
  let preA = 0;
  const over = (col, a) => {
    if (a <= 0) return;
    preR = col[0] * a + preR * (1 - a);
    preG = col[1] * a + preG * (1 - a);
    preB = col[2] * a + preB * (1 - a);
    preA = a + preA * (1 - a);
  };

  // 1) 底板投影：向下偏移 14px，高斯衰减
  const sdShadow = sdRoundRect(x, y - 14, TILE_CX, TILE_CY, TILE_HALF, TILE_HALF, TILE_R);
  if (sdShadow < 90) {
    const a = sdShadow <= 0 ? 0.34 : 0.34 * Math.exp(-((sdShadow / 30) ** 2));
    over([0, 0, 0], a);
  }

  // 2) 底板
  const sdTile = sdRoundRect(x, y, TILE_CX, TILE_CY, TILE_HALF, TILE_HALF, TILE_R);
  if (sdTile < 1.2) {
    const t = clamp(
      ((x - (TILE_CX - TILE_HALF)) * 0.3 + (y - (TILE_CY - TILE_HALF)) * 0.7) / (TILE_HALF * 2),
      0,
      1,
    );
    let col = [
      mix(TILE_TOP[0], TILE_BOTTOM[0], t),
      mix(TILE_TOP[1], TILE_BOTTOM[1], t),
      mix(TILE_TOP[2], TILE_BOTTOM[2], t),
    ];

    // 图形背后的微弱强调光，避免整块死黑
    const gd = Math.hypot(x - TILE_CX, y - (TILE_CY + 120)) / 380;
    const glow = 0.1 * Math.exp(-(gd * gd));
    col = [
      clamp(col[0] + ACCENT[0] * glow, 0, 1),
      clamp(col[1] + ACCENT[1] * glow, 0, 1),
      clamp(col[2] + ACCENT[2] * glow, 0, 1),
    ];

    // 内描边：上亮下暗，像被光打在边缘上
    const rim = 1.6;
    if (sdTile > -rim) {
      const lit = clamp((TILE_CY - y) / TILE_HALF, -1, 1); // 上 +1，下 −1
      const a = 0.04 + 0.09 * ((lit + 1) / 2);
      col = [mix(col[0], 1, a), mix(col[1], 1, a), mix(col[2], 1, a)];
    }

    over(col, sdTile <= 0 ? 1 : 1 - sdTile / 1.2);
  }

  // 3) 图形：辅图形先压暗一层，胶囊保持纯色
  const [wMain, wSub] = glyphCoverage(x - TILE_CX, y - GLYPH_DY);
  if (wSub) {
    const g = glyphColor(y);
    over([mix(g[0], BG[0], 0.24), mix(g[1], BG[1], 0.24), mix(g[2], BG[2], 0.24)], 1);
  }
  if (wMain) over(glyphColor(y), 1);

  return [preR, preG, preB, preA];
}

/* ---------- 网页图标：满幅不透明 ---------- */

/**
 * 满幅底 + 同一套图形。图形按 WEB_GLYPH_SCALE 放大：
 * 满幅底（1024）比应用图标的圆角方块（824）大，不放大图形会显得偏小。
 */
const WEB_GLYPH_SCALE = 1.24;

function sampleWebIcon(px, py) {
  const x = px * SIZE;
  const y = py * SIZE;

  // 底：整张画布铺斜向渐变，不留透明
  const t = clamp(((x / SIZE) * 0.3 + (y / SIZE) * 0.7), 0, 1);
  let col = [
    mix(TILE_TOP[0], TILE_BOTTOM[0], t),
    mix(TILE_TOP[1], TILE_BOTTOM[1], t),
    mix(TILE_TOP[2], TILE_BOTTOM[2], t),
  ];

  // 图形背后的微弱强调光，与应用图标一致
  const gd = Math.hypot(x - TILE_CX, y - (TILE_CY + 120)) / 380;
  const glow = 0.1 * Math.exp(-(gd * gd));
  col = [
    clamp(col[0] + ACCENT[0] * glow, 0, 1),
    clamp(col[1] + ACCENT[1] * glow, 0, 1),
    clamp(col[2] + ACCENT[2] * glow, 0, 1),
  ];

  // 图形：局部坐标按比例缩小后复用同一套几何
  const gx = (x - TILE_CX) / WEB_GLYPH_SCALE;
  const gy = (y - GLYPH_DY) / WEB_GLYPH_SCALE;
  const [wMain, wSub] = glyphCoverage(gx, gy);
  const glyphY = gy * WEB_GLYPH_SCALE + GLYPH_DY;
  if (wSub) {
    const g = glyphColor(glyphY);
    col = [mix(g[0], BG[0], 0.24), mix(g[1], BG[1], 0.24), mix(g[2], BG[2], 0.24)];
  }
  if (wMain) col = glyphColor(glyphY);

  return [col[0], col[1], col[2], 1];
}

/** 托盘模板图：纯黑 + alpha；图形（500×521）缩放后居中占满 18×18 */
const TRAY_SCALE = 16.5 / (GLYPH_BOTTOM - GLYPH_TOP);

function sampleTray(px, py) {
  const gx = (px * 18 - 9) / TRAY_SCALE;
  const gy = (py * 18 - 9) / TRAY_SCALE + (GLYPH_TOP + GLYPH_BOTTOM) / 2;
  const [wMain, wSub] = glyphCoverage(gx, gy);
  return wMain || wSub ? [0, 0, 0, 1] : [0, 0, 0, 0];
}

/* ---------- 渲染 ---------- */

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
        rgba[i] = Math.round(clamp(r / a, 0, 1) * 255);
        rgba[i + 1] = Math.round(clamp(g / a, 0, 1) * 255);
        rgba[i + 2] = Math.round(clamp(b / a, 0, 1) * 255);
        rgba[i + 3] = Math.round(clamp(alpha, 0, 1) * 255);
      }
    }
  }
  return rgba;
}

const PUBLIC = path.join(ROOT, 'public');
fs.mkdirSync(PUBLIC, { recursive: true });

const files = [
  // [输出目录, 文件名, 尺寸, 采样器, 超采样倍数]
  [OUT, 'icon.png', SIZE, sampleIcon, 3],
  [OUT, 'trayTemplate.png', 18, sampleTray, 8],
  [OUT, 'trayTemplate@2x.png', 36, sampleTray, 8],
  [PUBLIC, 'apple-touch-icon.png', 180, sampleWebIcon, 4],
  [PUBLIC, 'favicon-32.png', 32, sampleWebIcon, 4],
];

for (const [dir, name, size, sampler, ss] of files) {
  const file = path.join(dir, name);
  const png = encodePng(size, size, render(size, sampler, { ss }));
  fs.writeFileSync(file, png);
  console.log(`生成 ${path.relative(ROOT, file)}（${size}×${size}，${png.length} 字节）`);
}

if (PREVIEW) {
  fs.mkdirSync(PREVIEW_DIR, { recursive: true });
  for (const size of [16, 32, 48, 64, 128, 256]) {
    const png = encodePng(size, size, render(size, sampleIcon, { ss: 5 }));
    fs.writeFileSync(path.join(PREVIEW_DIR, `icon-${size}.png`), png);
  }
  console.log(`预览已输出到 ${PREVIEW_DIR}`);
}
