/**
 * Mac 端页面：创建会话 → 显示二维码 → 等手机加入 → 接收音频 → 定向到所选输出设备
 *
 * 这个页面由 Electron 壳（或手动用 Chrome 打开 https://localhost:8443/mac）加载。
 * 没有用任何框架，整个文件就是一条清晰的链路，方便对照 docs/architecture.md 阅读。
 */

const $ = (sel) => document.querySelector(sel);

const els = {
  pill: $('#status-pill'),
  statusText: $('#status-text'),
  qr: $('#qr'),
  code: $('#code'),
  pairUrl: $('#pair-url'),
  device: $('#device'),
  deviceHint: $('#device-hint'),
  refresh: $('#refresh-devices'),
  meterFill: $('#meter-fill'),
  levelText: $('#level-text'),
  statsText: $('#stats-text'),
  enableBtn: $('#enable-btn'),
  log: $('#log'),
  lanUrl: $('#lan-url'),
  sink: $('#sink'),
  missingNotice: $('#blackhole-missing'),
  openGuide: $('#open-blackhole-guide'),
  setupModal: $('#setup-modal'),
  setupClose: $('#setup-close'),
  setupLater: $('#setup-later'),
  setupRecheck: $('#setup-recheck'),
  setupNever: $('#setup-never'),
  setupStatus: $('#setup-status'),
  copyBrew: $('#copy-brew'),
};

/** 调试/自动化测试会读这个对象（见 scripts/e2e.mjs） */
const state = {
  code: null,
  hostToken: null,
  pairUrl: '',
  ws: null,
  pc: null,
  pcState: 'new',
  stats: null,
  kbps: 0,
  level: 0,
  deviceId: '',
  pendingCandidates: [],
  signalChain: Promise.resolve(),
  audioCtx: null,
  analyser: null,
  timeBuf: null,
  lastBytes: 0,
  lastStatsAt: 0,
  reloading: false,
  hasBlackHole: null,
  guidePrompted: false,
  guideDismissed: false,
};
window.__phonemic = state;

const BLACKHOLE_GUIDE_KEY = 'phonemic.blackholeGuideDismissed';
const BREW_COMMAND = 'brew install blackhole-2ch';

/* ---------- 小工具 ---------- */

function setStatus(kind, text) {
  els.pill.dataset.state = kind;
  els.statusText.textContent = text;
}

function log(text) {
  els.log.textContent = text;
}

function send(obj) {
  if (state.ws && state.ws.readyState === WebSocket.OPEN) {
    state.ws.send(JSON.stringify(obj));
  }
}

function sendSignal(data) {
  send({ type: 'signal', data });
}

/* ---------- 1. 创建会话 ---------- */

function applySession(data) {
  if (!data || typeof data.url !== 'string' || typeof data.qrSvg !== 'string') return;
  if (typeof data.code === 'string') {
    state.code = data.code;
    els.code.textContent = `${data.code.slice(0, 3)} ${data.code.slice(3)}`;
  }
  state.pairUrl = data.url;
  els.qr.innerHTML = data.qrSvg;
  els.pairUrl.textContent = data.url.replace(/^https:\/\//, '');
  // 页脚只显示路径，不把一次性令牌挤进底部状态栏
  els.lanUrl.textContent = data.url.replace(/^https:\/\/[^/]+/, '').replace(/\?.*$/, '');
}

async function initSession() {
  try {
    const res = await fetch('/api/session', { method: 'POST' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();

    state.hostToken = data.hostToken;
    applySession(data);

    setStatus('waiting', '等待手机扫码');
    connectWs();
  } catch (err) {
    setStatus('error', '创建会话失败');
    log(`创建会话失败：${err.message}`);
  }
}

/* ---------- 2. 信令连接 ---------- */

function connectWs() {
  const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(`${scheme}//${location.host}/ws`);
  state.ws = ws;

  ws.onopen = () => {
    send({ type: 'join', role: 'host', code: state.code, hostToken: state.hostToken });
  };

  ws.onmessage = (ev) => {
    let msg;
    try {
      msg = JSON.parse(ev.data);
    } catch {
      return;
    }
    handleMessage(msg);
  };

  ws.onclose = () => {
    if (state.reloading) return;
    // 服务端在同一个进程里；连接断了意味着会话已经没了，重新加载页面重新建会话
    state.reloading = true;
    setStatus('error', '连接已断开，正在重连…');
    setTimeout(() => location.reload(), 1500);
  };

  ws.onerror = () => {};
}

function handleMessage(msg) {
  switch (msg.type) {
    case 'joined':
      setStatus('waiting', '等待手机扫码');
      log('等待手机连接…');
      break;
    case 'session':
      // 配对令牌轮换后，服务端会推来新的二维码地址（旧二维码立即失效）
      applySession(msg);
      break;
    case 'peer-joined':
      log('手机已接入，正在协商音频通道…');
      setStatus('connecting', '正在建立音频通道…');
      setupPeer();
      break;
    case 'peer-left':
      closePeer();
      setStatus('waiting', '手机已断开，等待重新扫码');
      log('手机端已断开，重新扫码即可再次连接');
      break;
    case 'signal':
      state.signalChain = state.signalChain
        .then(() => handleSignal(msg.data))
        .catch((err) => log(`信令处理失败：${err.message}`));
      break;
    case 'error':
      setStatus('error', msg.message);
      log(msg.message);
      break;
    default:
      break;
  }
}

/* ---------- 3. WebRTC（Mac 是应答方，只收不发） ---------- */

function setupPeer() {
  closePeer();

  const pc = new RTCPeerConnection({ iceServers: [] });
  state.pc = pc;
  state.pcState = 'new';
  state.pendingCandidates = [];

  pc.onicecandidate = (e) => {
    if (e.candidate) {
      sendSignal({ kind: 'ice', candidate: e.candidate.toJSON() });
    }
  };

  pc.onconnectionstatechange = () => {
    if (state.pc !== pc) return;
    state.pcState = pc.connectionState;
    if (pc.connectionState === 'connected') {
      setStatus('connected', '已连接');
      log('音频通道已建立，开始接收');
    } else if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') {
      setStatus('waiting', '连接断开，等待手机重连');
      log('连接断开，请在手机上点「重新连接」或重新扫码');
    }
  };

  pc.ontrack = (e) => {
    if (state.pc !== pc) return;
    const stream = e.streams[0] ?? new MediaStream([e.track]);
    attachStream(stream);
  };
}

function closePeer() {
  if (state.pc) {
    try {
      state.pc.ontrack = null;
      state.pc.onicecandidate = null;
      state.pc.onconnectionstatechange = null;
      state.pc.close();
    } catch {
      /* ignore */
    }
    state.pc = null;
  }
  state.pcState = 'closed';
  state.analyser = null;
  state.stats = null;
  state.pendingCandidates = [];
  els.sink.srcObject = null;
  els.meterFill.style.width = '0%';
  els.levelText.textContent = '−∞ dB';
  els.statsText.textContent = '等待音频';
}

async function handleSignal(data) {
  const pc = state.pc;
  if (!pc) return;

  if (data.kind === 'offer') {
    await pc.setRemoteDescription({ type: 'offer', sdp: data.sdp });
    for (const c of state.pendingCandidates.splice(0)) {
      await pc.addIceCandidate(c).catch(() => {});
    }
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    sendSignal({ kind: 'answer', sdp: pc.localDescription.sdp });
  } else if (data.kind === 'ice') {
    if (pc.remoteDescription) {
      await pc.addIceCandidate(data.candidate).catch(() => {});
    } else {
      state.pendingCandidates.push(data.candidate);
    }
  }
}

/* ---------- 4. 收到音频：播放 + 定向输出 + 电平 ---------- */

function attachStream(stream) {
  const audio = els.sink;
  audio.srcObject = stream;

  // 浏览器自动播放策略：Electron 里通常直接成功；Chrome 里若被拦，会显示「点击启用声音」
  audio.play().then(
    () => {
      els.enableBtn.hidden = true;
      state.audioCtx?.resume().catch(() => {});
    },
    () => {
      els.enableBtn.hidden = false;
    },
  );

  applySink();
  setupAnalyser(stream);
}

function setupAnalyser(stream) {
  try {
    if (!state.audioCtx) state.audioCtx = new AudioContext();
    const ctx = state.audioCtx;
    ctx.resume().catch(() => {});

    const source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    analyser.smoothingTimeConstant = 0.3;
    source.connect(analyser);

    state.analyser = analyser;
    state.timeBuf = new Float32Array(analyser.fftSize);
  } catch (err) {
    log(`电平表初始化失败：${err.message}`);
  }
}

function meterLoop() {
  const analyser = state.analyser;
  if (analyser && state.timeBuf) {
    analyser.getFloatTimeDomainData(state.timeBuf);
    let sum = 0;
    for (let i = 0; i < state.timeBuf.length; i++) sum += state.timeBuf[i] * state.timeBuf[i];
    const rms = Math.sqrt(sum / state.timeBuf.length);
    const db = rms > 0 ? 20 * Math.log10(rms) : -100;
    const pct = Math.max(0, Math.min(100, ((db + 60) / 60) * 100));

    // 上升快、回落慢，接近真实电平表的观感
    state.level = Math.max(pct, state.level * 0.9);
    state.db = db;
    els.meterFill.style.width = `${state.level.toFixed(1)}%`;
    els.levelText.textContent = rms > 0.0003 ? `${db.toFixed(0)} dB` : '−∞ dB';
  }
  requestAnimationFrame(meterLoop);
}
requestAnimationFrame(meterLoop);

/* ---------- 5. 输出设备（BlackHole） ---------- */

function looksLikeBlackHole(label) {
  return /blackhole/i.test(label || '');
}

async function refreshDevices() {
  if (!navigator.mediaDevices?.enumerateDevices) {
    els.deviceHint.textContent = '当前环境不支持枚举音频设备。';
    return;
  }

  let devices = [];
  try {
    devices = await navigator.mediaDevices.enumerateDevices();
  } catch (err) {
    els.deviceHint.textContent = `枚举设备失败：${err.message}`;
    return;
  }

  const outputs = devices.filter(
    (d) => d.kind === 'audiooutput' && d.deviceId !== 'default' && d.deviceId !== 'communications',
  );
  const saved = localStorage.getItem('phonemic.sink') ?? '';

  els.device.innerHTML = '';
  const addOption = (value, label) => {
    const opt = document.createElement('option');
    opt.value = value;
    opt.textContent = label;
    els.device.appendChild(opt);
  };
  addOption('', '系统默认输出');

  const hasLabels = outputs.some((d) => d.label);
  const hasBlackHole = outputs.some((d) => looksLikeBlackHole(d.label));
  state.hasBlackHole = hasLabels ? hasBlackHole : null;
  els.missingNotice.hidden = !(hasLabels && !hasBlackHole);
  outputs.forEach((d, i) => {
    addOption(d.deviceId, d.label || `音频输出设备 ${i + 1}`);
  });

  // 选择优先级：上次选的 → 名字像 BlackHole 的 → 默认
  let chosen = '';
  if (saved && [...els.device.options].some((o) => o.value === saved)) {
    chosen = saved;
  } else {
    const bh = outputs.find((d) => looksLikeBlackHole(d.label));
    if (bh) chosen = bh.deviceId;
  }
  els.device.value = chosen;
  state.deviceId = chosen;

  if (hasLabels) {
    if (hasBlackHole) {
      els.deviceHint.textContent = '已找到 BlackHole。会议软件里把输入设备选成它即可。';
    } else {
      els.deviceHint.textContent = '选择 BlackHole 2ch，会议软件里就能把它当麦克风。';
      maybeAutoOpenGuide();
    }
  } else if (outputs.length) {
    els.deviceHint.textContent =
      '设备名称被浏览器隐藏了（只显示「音频输出设备 N」）。用 Electron 应用打开会自动显示；Chrome 里可在站点权限中允许麦克风后点 ↻。';
  } else {
    els.deviceHint.textContent = '没有可用的音频输出设备。';
  }

  await applySink();
}

/* ---------- 5.1 BlackHole 安装引导 ---------- */

function maybeAutoOpenGuide() {
  if (state.guidePrompted || state.guideDismissed) return;
  try {
    if (localStorage.getItem(BLACKHOLE_GUIDE_KEY) === '1') {
      state.guideDismissed = true;
      return;
    }
  } catch {
    /* localStorage 不可用时按未读过处理 */
  }
  state.guidePrompted = true;
  showSetupGuide();
}

function showSetupGuide() {
  state.guidePrompted = true;
  els.setupNever.checked = false;
  els.setupStatus.textContent = '';
  els.setupStatus.classList.remove('ok');
  els.copyBrew.textContent = '复制命令';
  els.setupRecheck.disabled = false;
  els.setupRecheck.textContent = '已安装，重新检测';
  els.setupModal.hidden = false;
  requestAnimationFrame(() => els.copyBrew.focus());
}

function closeSetupGuide({ installed = false } = {}) {
  if (els.setupModal.hidden) return;
  els.setupModal.hidden = true;
  state.guideDismissed = true;
  if (els.setupNever.checked) {
    try {
      localStorage.setItem(BLACKHOLE_GUIDE_KEY, '1');
    } catch {
      /* ignore */
    }
  }
  if (installed) log('已找到 BlackHole 2ch，输出设备已就绪。');
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    /* 回退到 execCommand */
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  ta.remove();
  return ok;
}

async function applySink() {
  const audio = els.sink;
  const id = els.device.value;

  if (typeof audio.setSinkId !== 'function') {
    els.deviceHint.textContent = '当前浏览器不支持 setSinkId，只能在系统默认输出设备上播放。';
    return;
  }

  try {
    await audio.setSinkId(id || '');
    state.deviceId = id;
    localStorage.setItem('phonemic.sink', id);
    if (id) {
      const label = els.device.selectedOptions[0]?.textContent ?? '';
      log(`输出已切换到：${label}`);
    }
  } catch (err) {
    // Chrome 里可能因为缺少 speaker-selection 权限而失败；提示用户点击页面后再试
    log(`切换输出设备失败：${err.name}。点击页面任意位置后重试，或在弹窗里允许「扬声器选择」。`);
  }
}

/* ---------- 6. 统计 ---------- */

async function pollStats() {
  const pc = state.pc;
  if (!pc || pc.connectionState !== 'connected') return;

  let report;
  try {
    report = await pc.getStats();
  } catch {
    return;
  }

  report.forEach((r) => {
    if (r.type === 'inbound-rtp' && (r.kind === 'audio' || r.mediaType === 'audio')) {
      const now = performance.now();
      if (state.lastStatsAt && r.bytesReceived >= state.lastBytes) {
        state.kbps = ((r.bytesReceived - state.lastBytes) * 8) / (now - state.lastStatsAt);
      }
      state.lastStatsAt = now;
      state.lastBytes = r.bytesReceived;
      state.stats = {
        bytesReceived: r.bytesReceived,
        packetsLost: r.packetsLost ?? 0,
        jitter: r.jitter ?? 0,
        audioLevel: r.audioLevel ?? 0,
      };

      const kbps = state.kbps < 1 ? 0 : Math.round(state.kbps);
      els.statsText.textContent = `Opus ${kbps} kbps · 丢包 ${r.packetsLost ?? 0}`;
    }
  });
}
setInterval(pollStats, 1500);

/* ---------- 7. 事件绑定 ---------- */

els.refresh.addEventListener('click', () => {
  void refreshDevices();
});

els.device.addEventListener('change', () => {
  void applySink();
});

els.enableBtn.addEventListener('click', () => {
  els.sink.play().then(
    () => {
      els.enableBtn.hidden = true;
      state.audioCtx?.resume().catch(() => {});
    },
    (err) => log(`播放失败：${err.message}`),
  );
});

// 任意点击都尝试恢复 AudioContext / 播放（浏览器自动播放限制的兜底）
document.addEventListener('click', () => {
  state.audioCtx?.resume().catch(() => {});
  if (els.sink.srcObject && els.sink.paused) {
    els.sink.play().then(() => { els.enableBtn.hidden = true; }).catch(() => {});
  }
});

els.openGuide.addEventListener('click', () => {
  showSetupGuide();
});

els.setupClose.addEventListener('click', () => closeSetupGuide());
els.setupLater.addEventListener('click', () => closeSetupGuide());

els.setupModal.addEventListener('click', (ev) => {
  if (ev.target === els.setupModal) closeSetupGuide();
});

document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape' && !els.setupModal.hidden) {
    ev.preventDefault();
    closeSetupGuide();
  }
});

els.copyBrew.addEventListener('click', async () => {
  const ok = await copyText(BREW_COMMAND);
  els.copyBrew.textContent = ok ? '已复制' : '复制失败';
  els.setupStatus.classList.toggle('ok', ok);
  els.setupStatus.textContent = ok
    ? '已复制命令，到终端粘贴运行即可。'
    : '复制失败，请手动选中上方命令复制。';
  setTimeout(() => {
    els.copyBrew.textContent = '复制命令';
  }, 1800);
});

els.setupRecheck.addEventListener('click', async () => {
  els.setupRecheck.disabled = true;
  els.setupRecheck.textContent = '正在检测…';
  els.setupStatus.textContent = '';
  els.setupStatus.classList.remove('ok');

  await refreshDevices();

  if (state.hasBlackHole === true) {
    els.setupRecheck.disabled = false;
    els.setupRecheck.textContent = '已安装，重新检测';
    closeSetupGuide({ installed: true });
    return;
  }

  els.setupRecheck.disabled = false;
  els.setupRecheck.textContent = '已安装，重新检测';
  els.setupStatus.textContent =
    state.hasBlackHole === null
      ? '当前环境读不到音频设备名称，请在 Phonemic 桌面应用里再试。'
      : '还没检测到 BlackHole 2ch。刚安装完请执行 sudo killall coreaudiod 或重启 Mac 后再试。';
});

if (navigator.mediaDevices?.addEventListener) {
  navigator.mediaDevices.addEventListener('devicechange', async () => {
    await refreshDevices();
    if (state.hasBlackHole === true && !els.setupModal.hidden) {
      closeSetupGuide({ installed: true });
    }
  });
}

/* ---------- 启动 ---------- */

void refreshDevices();
void initSession();