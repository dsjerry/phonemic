/**
 * Phonemic 的 Electron 主进程（CommonJS，因为 package.json 是 "type":"module"）
 *
 * 职责很少：
 *   1. 在进程内启动 HTTPS + WebSocket 信令服务（dist/server）
 *   2. 打开一个窗口加载 https://localhost:<port>/mac
 *   3. 放行麦克风 / 扬声器选择权限，让设备名称可见、setSinkId 可用
 *   4. 关闭窗口时缩到托盘，托盘菜单里退出
 *
 * 调试：
 *   npm run app                  正常启动
 *   npm run app -- --smoke       自检模式：隐藏窗口、打印 SMOKE_OK 后退出
 */
const { app, BrowserWindow, Tray, Menu, nativeImage, session, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');
const SMOKE = process.argv.includes('--smoke');
const BASE_PORT = Number(process.env.PHONEMIC_PORT || 8443);

// 统一应用名，保证 userData 目录固定为 ~/Library/Application Support/Phonemic
app.setName('Phonemic');

// 从 Finder / Launchpad 启动时 PATH 只有 /usr/bin:/bin:/usr/sbin:/sbin，
// 补上 Homebrew 目录，证书逻辑才能找到用户安装的 mkcert（否则永远退回 openssl 自签）
for (const dir of ['/opt/homebrew/bin', '/usr/local/bin']) {
  if (fs.existsSync(dir) && !(process.env.PATH || '').split(':').includes(dir)) {
    process.env.PATH = `${dir}:${process.env.PATH || ''}`;
  }
}

let win = null;
let tray = null;
let serverHandle = null;
let quitting = false;

/** 打包后 .app 目录只读，证书放到用户目录；开发运行时留在项目的 certs/ */
function certsDirectory() {
  return app.isPackaged ? path.join(app.getPath('userData'), 'certs') : path.join(ROOT, 'certs');
}

/* ---------- 内嵌服务 ---------- */

async function startEmbeddedServer() {
  const serverEntry = path.join(ROOT, 'dist/server/server.js');
  const certEntry = path.join(ROOT, 'dist/server/cert.js');
  if (!fs.existsSync(serverEntry) || !fs.existsSync(certEntry)) {
    throw new Error('找不到 dist/server，请先执行 npm run build');
  }

  const serverMod = await import(pathToFileURL(serverEntry).href);
  const certMod = await import(pathToFileURL(certEntry).href);

  const cert = certMod.ensureCertificate({ certsDir: certsDirectory() });

  let lastErr = null;
  for (let offset = 0; offset < 12; offset++) {
    try {
      return await serverMod.startServer({
        port: BASE_PORT + offset,
        certPath: cert.certPath,
        keyPath: cert.keyPath,
        publicDir: path.join(ROOT, 'public'),
        quiet: !process.env.PHONEMIC_DEBUG,
      });
    } catch (err) {
      lastErr = err;
      if (err && err.code === 'EADDRINUSE') continue;
      throw err;
    }
  }
  throw lastErr || new Error('找不到可用端口');
}

/* ---------- 权限 ---------- */

function setupPermissions() {
  const ses = session.defaultSession;
  const allowed = new Set(['media', 'audioCapture', 'speaker-selection']);

  ses.setPermissionRequestHandler((_wc, permission, callback) => {
    callback(allowed.has(permission));
  });
  ses.setPermissionCheckHandler((_wc, permission) => allowed.has(permission));
}

/* ---------- 窗口 ---------- */

async function createWindow(url) {
  win = new BrowserWindow({
    width: 920,
    height: 620,
    minWidth: 760,
    minHeight: 520,
    show: !SMOKE,
    title: 'Phonemic',
    backgroundColor: '#0e1013',
    icon: path.join(ROOT, 'assets/icon.png'),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  win.on('close', (e) => {
    if (quitting) return;
    e.preventDefault();
    win.hide();
  });

  win.webContents.on('did-fail-load', (_e, code, desc) => {
    console.error(`[phonemic] 页面加载失败 ${code} ${desc}`);
  });

  // 安装引导里的「打开 GitHub 下载页」等外部链接交给系统浏览器，不在应用内开新窗口
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      shell.openExternal(url).catch((err) => console.error('[phonemic] 打开外部链接失败：', err));
    }
    return { action: 'deny' };
  });

  await win.loadURL(url);
  return win;
}

/* ---------- 托盘 ---------- */

function createTray() {
  const iconPath = path.join(ROOT, 'assets/trayTemplate.png');
  const icon = nativeImage.createFromPath(iconPath);
  if (icon.isEmpty()) {
    console.error('[phonemic] 托盘图标缺失，请运行 npm run icons');
    return;
  }
  icon.setTemplateImage(true);

  tray = new Tray(icon);
  tray.setToolTip('Phonemic · 手机麦克风');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      {
        label: '打开配对窗口',
        click: () => {
          win?.show();
          win?.focus();
        },
      },
      { type: 'separator' },
      {
        label: '退出 Phonemic',
        click: () => {
          quitting = true;
          app.quit();
        },
      },
    ]),
  );
  tray.on('click', () => {
    win?.show();
    win?.focus();
  });
}

/* ---------- 自检（--smoke） ---------- */

async function runSmoke() {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let code = '';
  for (let i = 0; i < 40; i++) {
    code = await win.webContents
      .executeJavaScript("(window.__phonemic && window.__phonemic.code) || ''")
      .catch(() => '');
    if (code) break;
    await sleep(250);
  }

  const raw = await win.webContents.executeJavaScript(`(async () => {
    const devices = await navigator.mediaDevices.enumerateDevices().catch((e) => ({ error: String(e) }));
    const list = Array.isArray(devices) ? devices : [];
    return JSON.stringify({
      code: window.__phonemic && window.__phonemic.code,
      status: document.querySelector('#status-text')?.textContent,
      pill: document.querySelector('#status-pill')?.dataset.state,
      outputs: list.filter((d) => d.kind === 'audiooutput').map((d) => d.label || '(空标签)'),
      audioInputs: list.filter((d) => d.kind === 'audioinput').length,
      secure: window.isSecureContext,
      hasSetSinkId: typeof HTMLMediaElement.prototype.setSinkId === 'function',
      hasBlackHole: window.__phonemic && window.__phonemic.hasBlackHole,
      setupVisible: !document.querySelector('#setup-modal')?.hidden,
      missingNotice: !document.querySelector('#blackhole-missing')?.hidden,
    });
  })()`);

  if (code) {
    console.log('SMOKE_OK ' + raw);
    console.log(
      'SMOKE_ENV ' +
        JSON.stringify({
          packaged: app.isPackaged,
          certsDir: certsDirectory(),
          resourcesPath: process.resourcesPath,
        }),
    );
    quitting = true;
    app.exit(0);
  } else {
    console.error('SMOKE_FAIL 页面没有拿到配对码');
    console.error('SMOKE_FAIL ' + raw);
    app.exit(1);
  }
}

/* ---------- 启动 ---------- */

if (!SMOKE && !app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) {
      win.show();
      win.focus();
    }
  });

  // 只信任本机自签证书（https://localhost:<port>）
  app.on('certificate-error', (event, _wc, url, _error, _certificate, callback) => {
    try {
      const host = new URL(url).hostname;
      if (host === 'localhost' || host === '127.0.0.1') {
        event.preventDefault();
        callback(true);
        return;
      }
    } catch {
      /* fallthrough */
    }
    callback(false);
  });

  app.whenReady().then(async () => {
    try {
      setupPermissions();
      if (app.dock) {
        const icon = path.join(ROOT, 'assets/icon.png');
        if (fs.existsSync(icon)) app.dock.setIcon(icon);
      }

      serverHandle = await startEmbeddedServer();
      const url = `https://localhost:${serverHandle.port}/mac`;
      await createWindow(url);

      if (SMOKE) {
        await runSmoke();
      } else {
        createTray();
      }
    } catch (err) {
      console.error('[phonemic] 启动失败：', err);
      app.exit(1);
    }
  });

  app.on('before-quit', () => {
    quitting = true;
    try {
      serverHandle?.close();
    } catch {
      /* ignore */
    }
  });

  app.on('window-all-closed', () => {
    // 窗口只是隐藏；真正退出走托盘菜单
  });
}