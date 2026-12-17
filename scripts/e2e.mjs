#!/usr/bin/env node
/**
 * 端到端验证：用两个 headless Chrome 模拟「Mac 窗口」和「手机浏览器」
 *
 *   Mac   https://localhost:<port>/mac      （本地 Chrome + fake 麦克风）
 *   手机  https://localhost:<port>/j/<code> （另一个 Chrome 实例，fake 麦克风）
 *
 * 断言：拿到配对码 → 手机点击开始 → WebRTC connected → Mac 端收到字节（bytesReceived > 0）
 * 产出：docs/images/mac.png、docs/images/phone.png
 *
 * 用法：npm run e2e
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const OUT_IMAGES = path.join(ROOT, 'docs/images');

const { startServer } = await import('../dist/server/server.js');
const { ensureCertificate } = await import('../dist/server/cert.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function getText(url) {
  return fetch(url).then((r) => r.text());
}

async function waitFor(fn, { timeout = 20000, interval = 250, label = '条件' } = {}) {
  const end = Date.now() + timeout;
  let lastErr = null;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (err) {
      lastErr = err;
    }
    await sleep(interval);
  }
  throw new Error(`等待超时：${label}${lastErr ? `（${lastErr.message}）` : ''}`);
}

/* ---------- 极简 CDP 客户端 ---------- */

class Cdp {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.id = 0;
    this.pending = new Map();
  }

  async open() {
    this.ws = new WebSocket(this.wsUrl, { perMessageDeflate: false });
    await new Promise((resolve, reject) => {
      this.ws.once('open', resolve);
      this.ws.once('error', reject);
    });
    this.ws.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(String(raw));
      } catch {
        return;
      }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      }
    });
    this.ws.on('error', () => {});
    return this;
  }

  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) {
      throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text || '页面脚本异常');
    }
    return r.result.value;
  }

  async screenshot(file) {
    const { data } = await this.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    fs.writeFileSync(file, Buffer.from(data, 'base64'));
    return fs.statSync(file).size;
  }

  close() {
    try {
      this.ws.close();
    } catch {
      /* ignore */
    }
  }
}

function launchChrome({ debugPort, profileDir, url, windowSize }) {
  fs.rmSync(profileDir, { recursive: true, force: true });
  fs.mkdirSync(profileDir, { recursive: true });

  const args = [
    '--headless=new',
    `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=${profileDir}`,
    '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream',
    '--autoplay-policy=no-user-gesture-required',
    '--ignore-certificate-errors',
    '--disable-features=WebRtcHideLocalIpsWithMdns',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    '--hide-scrollbars',
    `--window-size=${windowSize}`,
    url,
  ];

  const child = spawn(CHROME, args, { stdio: ['ignore', 'ignore', 'pipe'] });
  child.stderr.on('data', () => {});
  return child;
}

async function attach(debugPort, urlPredicate, timeout = 15000) {
  return waitFor(
    async () => {
      const list = JSON.parse(await getText(`http://127.0.0.1:${debugPort}/json/list`));
      const target = list.find((t) => t.type === 'page' && urlPredicate(t.url));
      if (!target?.webSocketDebuggerUrl) return null;
      const cdp = await new Cdp(target.webSocketDebuggerUrl).open();
      await cdp.send('Runtime.enable');
      await cdp.send('Page.enable');
      return cdp;
    },
    { timeout, interval: 300, label: `Chrome 调试端口 ${debugPort}` },
  );
}

/* ---------- 主流程 ---------- */

const procs = [];
let serverHandle = null;
let mac = null;
let phone = null;

try {
  const cert = ensureCertificate({ certsDir: path.join(ROOT, 'certs') });
  serverHandle = await startServer({
    port: 0,
    certPath: cert.certPath,
    keyPath: cert.keyPath,
    publicDir: path.join(ROOT, 'public'),
    quiet: true,
  });
  const { port } = serverHandle;
  const macUrl = `https://localhost:${port}/mac`;
  console.log(`[e2e] 内嵌服务已启动，端口 ${port}`);

  // 1. Mac 窗口
  procs.push(launchChrome({ debugPort: 9333, profileDir: '/tmp/phonemic-e2e-mac', url: macUrl, windowSize: '960,780' }));
  mac = await attach(9333, (u) => u.includes('/mac'));
  console.log('[e2e] Mac 页面已加载，等待配对码…');

  const code = await waitFor(() => mac.eval('(window.__phonemic && window.__phonemic.code) || ""'), {
    label: 'Mac 页面生成配对码',
  });
  console.log(`[e2e] 配对码 ${code}`);

  // 1.1 首次启动的 BlackHole 安装引导（测试环境没有 BlackHole 时会自动出现）
  const guideVisible = await mac.eval(
    `(() => { const m = document.querySelector('#setup-modal'); return !!m && !m.hidden; })()`,
  );
  if (guideVisible) {
    await sleep(350);
    fs.mkdirSync(OUT_IMAGES, { recursive: true });
    const setupBytes = await mac.screenshot(path.join(OUT_IMAGES, 'setup.png'));
    console.log(`[e2e] 已保存 docs/images/setup.png（${setupBytes} 字节）`);

    const guideState = await mac.eval(`JSON.stringify({
      missingNotice: !document.querySelector('#blackhole-missing').hidden,
      hasBlackHole: window.__phonemic.hasBlackHole,
    })`);
    console.log('[e2e] 安装引导', guideState);

    // 重新检测：没有安装时应给出明确的失败反馈
    await mac.eval('document.querySelector("#setup-recheck").click(), true');
    await waitFor(
      () =>
        mac.eval(
          `document.querySelector('#setup-recheck').textContent === '已安装，重新检测' && document.querySelector('#setup-status').textContent.length > 0`,
        ),
      { timeout: 6000, label: '重新检测反馈' },
    );
    console.log('[e2e] 重新检测反馈：', await mac.eval(`document.querySelector('#setup-status').textContent`));

    // 稍后再说 → 关闭弹窗，内联提示仍保留
    await mac.eval('document.querySelector("#setup-later").click(), true');
    await waitFor(() => mac.eval(`document.querySelector('#setup-modal').hidden === true`), {
      timeout: 3000,
      label: '关闭安装引导',
    });

    // 点内联的「安装引导」可再次打开，关闭按钮也能关
    await mac.eval('document.querySelector("#open-blackhole-guide").click(), true');
    await waitFor(() => mac.eval(`document.querySelector('#setup-modal').hidden === false`), {
      timeout: 3000,
      label: '重新打开安装引导',
    });
    await mac.eval('document.querySelector("#setup-close").click(), true');
    await waitFor(() => mac.eval(`document.querySelector('#setup-modal').hidden === true`), {
      timeout: 3000,
      label: '关闭按钮',
    });
  } else {
    console.log('[e2e] 未触发 BlackHole 安装引导（可能已安装 BlackHole 或设备名称不可见）');
  }

  // 2. 手机浏览器：使用 Mac 页面当前有效的二维码地址（含一次性配对令牌），只把主机名换成 localhost
  const pairUrl = await mac.eval('window.__phonemic.pairUrl || ""');
  if (!/\?t=/.test(pairUrl)) {
    throw new Error(`Mac 页面没有拿到带令牌的配对地址：${pairUrl}`);
  }
  const phoneTarget = new URL(pairUrl);
  phoneTarget.hostname = 'localhost';
  const phoneUrl = phoneTarget.toString();
  procs.push(launchChrome({ debugPort: 9334, profileDir: '/tmp/phonemic-e2e-phone', url: phoneUrl, windowSize: '390,844' }));
  phone = await attach(9334, (u) => u.includes(`/j/${code}`));
  await waitFor(() => phone.eval('document.readyState === "complete" && !!document.querySelector("#start-btn")'), {
    label: '手机页面加载',
  });

  // 3. 点击「开始传输」（在页面里 click，等于用户手势，能拿到麦克风权限）
  await phone.eval('document.querySelector("#start-btn").click(), true');

  await waitFor(() => phone.eval('window.__phonemic.pcState === "connected"'), {
    timeout: 15000,
    label: '手机端 WebRTC 连接',
  });
  console.log('[e2e] 手机端 connected');

  await waitFor(
    () => mac.eval('window.__phonemic.pcState === "connected" && !!window.__phonemic.stats && window.__phonemic.stats.bytesReceived > 0'),
    { timeout: 15000, label: 'Mac 端收到音频字节' },
  );

  const macStats = await mac.eval(`JSON.stringify({
    status: document.querySelector('#status-text').textContent,
    stats: window.__phonemic.stats,
    kbps: Math.round(window.__phonemic.kbps),
    level: Math.round(window.__phonemic.level),
    log: document.querySelector('#log').textContent,
    devices: document.querySelector('#device').options.length,
    sinkHint: document.querySelector('#device-hint').textContent,
  })`);
  console.log('[e2e] Mac 状态', macStats);

  const phoneState = await phone.eval(`JSON.stringify({
    status: document.querySelector('#status-text').textContent,
    stage: document.querySelector('#stage-status').textContent,
    pcState: window.__phonemic.pcState,
    level: Math.round(window.__phonemic.level),
  })`);
  console.log('[e2e] 手机状态', phoneState);

  // 4. 截图（给文档用）
  fs.mkdirSync(OUT_IMAGES, { recursive: true });
  await sleep(600); // 让电平表有一点高度
  const macBytes = await mac.screenshot(path.join(OUT_IMAGES, 'mac.png'));
  console.log(`[e2e] 已保存 docs/images/mac.png（${macBytes} 字节）`);

  await phone.send('Emulation.setDeviceMetricsOverride', {
    width: 390,
    height: 844,
    deviceScaleFactor: 2,
    mobile: true,
  });
  await sleep(500);
  const phoneBytes = await phone.screenshot(path.join(OUT_IMAGES, 'phone.png'));
  console.log(`[e2e] 已保存 docs/images/phone.png（${phoneBytes} 字节）`);

  console.log('E2E_OK');
} catch (err) {
  console.error('[e2e] 失败：', err.message);
  try {
    if (mac) {
      console.error('[e2e] Mac 页面日志：', await mac.eval('document.querySelector("#log")?.textContent || ""'));
    }
    if (phone) {
      console.error('[e2e] 手机页面状态：', await phone.eval('document.querySelector("#stage-status")?.textContent || ""'));
    }
  } catch {
    /* ignore */
  }
  process.exitCode = 1;
} finally {
  mac?.close();
  phone?.close();
  for (const p of procs) {
    try {
      p.kill('SIGTERM');
    } catch {
      /* ignore */
    }
  }
  await sleep(400);
  for (const p of procs) {
    try {
      if (p.exitCode === null) p.kill('SIGKILL');
    } catch {
      /* ignore */
    }
  }
  try {
    await serverHandle?.close();
  } catch {
    /* ignore */
  }
}