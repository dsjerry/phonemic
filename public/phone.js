/**
 * 手机端页面：请求麦克风 → WebSocket 信令 → 创建 offer → 通过 WebRTC 把 Opus 音频发给 Mac
 * 手机不做任何转码：采集 48k → WebRTC 内部 48k → Mac 端 setSinkId → BlackHole
 */

const $ = (sel) => document.querySelector(sel);

const els = {
  pill: $('#status-pill'),
  statusText: $('#status-text'),
  stageStatus: $('#stage-status'),
  code: $('#code'),
  orb: $('#orb'),
  orbCore: document.querySelector('.orb-core'),
  orbRing: document.querySelector('.orb-ring'),
  startBtn: $('#start-btn'),
  stopBtn: $('#stop-btn'),
};

const state = {
  code: '',
  phoneToken: '',
  ws: null,
  pc: null,
  pcState: 'new',
  stream: null,
  running: false,
  pending: [],
  signalChain: Promise.resolve(),
  audioCtx: null,
  analyser: null,
  timeBuf: null,
  level: 0,
  wakeLock: null,
};
window.__phonemic = state;

/* ---------- 小工具 ---------- */

function setStatus(kind, text) {
  els.pill.dataset.state = kind;
  els.statusText.textContent = text;
}

function setStage(text) {
  els.stageStatus.textContent = text;
}

function send(obj) {
  if (state.ws && state.ws.readyState === WebSocket.OPEN) {
    state.ws.send(JSON.stringify(obj));
  }
}

function updateButtons() {
  els.startBtn.hidden = state.running;
  els.stopBtn.hidden = !state.running;
  document.body.dataset.live = String(state.running);
}

/* ---------- 入口 ---------- */

const params = new URLSearchParams(location.search);
const pathCode = location.pathname.match(/\/j\/(\d{6})/)?.[1];
const queryCode = params.get('code');
state.code = pathCode || queryCode || '';
state.phoneToken = params.get('t') || '';
els.code.textContent = state.code || '—';

if (!state.code || !state.phoneToken) {
  setStatus('error', '配对信息不完整');
  setStage('请重新扫描 Mac 上的二维码');
  els.startBtn.disabled = true;
} else if (!window.isSecureContext) {
  setStatus('error', '需要 HTTPS');
  setStage('当前页面不是安全上下文，浏览器不会给麦克风权限，请用二维码里的 https 地址打开');
  els.startBtn.disabled = true;
}

/* ---------- 开始 / 停止 ---------- */

async function start() {
  if (state.running || els.startBtn.disabled) return;
  state.running = true;
  updateButtons();
  setStatus('connecting', '请求麦克风权限…');
  setStage('正在请求麦克风权限…');

  try {
    state.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: false, // 回声消除交给会议软件；手机端只负责采集
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: 1,
      },
      video: false,
    });
  } catch (err) {
    state.running = false;
    updateButtons();
    setStatus('error', '无法访问麦克风');
    setStage(`无法访问麦克风：${err.name === 'NotAllowedError' ? '权限被拒绝，请在 Safari 设置里允许' : err.message}`);
    return;
  }

  setupMeter(state.stream);
  requestWakeLock();
  connectWs();
}

function stop() {
  teardown();
  setStatus('waiting', '未开始');
  setStage('点下方按钮，把手机的麦克风送到 Mac');
  els.startBtn.textContent = '开始传输';
}

function teardown() {
  state.running = false;

  if (state.ws) {
    const ws = state.ws;
    state.ws = null;
    try {
      ws.onclose = null;
      ws.close();
    } catch {
      /* ignore */
    }
  }

  if (state.pc) {
    const pc = state.pc;
    state.pc = null;
    try {
      pc.onconnectionstatechange = null;
      pc.onicecandidate = null;
      pc.close();
    } catch {
      /* ignore */
    }
  }

  if (state.stream) {
    for (const track of state.stream.getTracks()) track.stop();
    state.stream = null;
  }

  if (state.audioCtx) {
    state.audioCtx.close().catch(() => {});
    state.audioCtx = null;
  }

  state.analyser = null;
  state.pcState = 'closed';
  state.pending = [];
  state.level = 0;
  els.orbCore.style.transform = 'scale(0.86)';
  els.orbRing.style.transform = 'scale(1)';
  els.orbCore.style.boxShadow = '0 0 0 0 rgba(94, 234, 212, 0)';
  updateButtons();
}

function fail(text) {
  teardown();
  setStatus('error', text);
  setStage(text);
  els.startBtn.textContent = '重新连接';
}

/* ---------- 信令 ---------- */

function connectWs() {
  const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(`${scheme}//${location.host}/ws`);
  state.ws = ws;

  ws.onopen = () => {
    send({ type: 'join', role: 'phone', code: state.code, phoneToken: state.phoneToken });
    setStatus('connecting', '等待 Mac 响应…');
    setStage('正在连接 Mac…');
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
    if (state.ws !== ws) return;
    if (state.running) fail('连接已断开，点击「重新连接」');
  };

  ws.onerror = () => {};
}

function handleMessage(msg) {
  switch (msg.type) {
    case 'joined':
      void createOffer();
      break;
    case 'signal':
      state.signalChain = state.signalChain
        .then(() => handleSignal(msg.data))
        .catch(() => {});
      break;
    case 'peer-left':
      fail('Mac 已断开，请重新扫码');
      break;
    case 'error':
      fail(msg.message);
      break;
    default:
      break;
  }
}

/* ---------- WebRTC（手机是发起方，只发不收） ---------- */

async function createOffer() {
  const pc = new RTCPeerConnection({ iceServers: [] });
  state.pc = pc;
  state.pcState = 'new';
  state.pending = [];

  pc.onicecandidate = (e) => {
    if (e.candidate) {
      send({ type: 'signal', data: { kind: 'ice', candidate: e.candidate.toJSON() } });
    }
  };

  pc.onconnectionstatechange = () => {
    if (state.pc !== pc) return;
    state.pcState = pc.connectionState;
    if (pc.connectionState === 'connected') {
      setStatus('connected', '已连接');
      setStage('正在把麦克风送到 Mac');
      document.body.dataset.sending = 'true';
    } else if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') {
      document.body.dataset.sending = 'false';
      fail('连接断了，点击「重新连接」');
    }
  };

  const track = state.stream.getAudioTracks()[0];
  pc.addTrack(track, state.stream);

  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  send({ type: 'signal', data: { kind: 'offer', sdp: pc.localDescription.sdp } });
}

async function handleSignal(data) {
  const pc = state.pc;
  if (!pc) return;

  if (data.kind === 'answer') {
    await pc.setRemoteDescription({ type: 'answer', sdp: data.sdp });
    for (const c of state.pending.splice(0)) {
      await pc.addIceCandidate(c).catch(() => {});
    }
    setStage('正在建立音频通道…');
  } else if (data.kind === 'ice') {
    if (pc.remoteDescription) {
      await pc.addIceCandidate(data.candidate).catch(() => {});
    } else {
      state.pending.push(data.candidate);
    }
  }
}

/* ---------- 本地电平（给界面反馈，也证明麦克风在工作） ---------- */

function setupMeter(stream) {
  try {
    if (!state.audioCtx) state.audioCtx = new AudioContext();
    const ctx = state.audioCtx;
    ctx.resume().catch(() => {});

    const source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    analyser.smoothingTimeConstant = 0.4;
    source.connect(analyser);
    state.analyser = analyser;
    state.timeBuf = new Float32Array(analyser.fftSize);
    requestAnimationFrame(meterLoop);
  } catch {
    /* 电平只是装饰，失败不影响传输 */
  }
}

function meterLoop() {
  if (state.analyser && state.timeBuf) {
    state.analyser.getFloatTimeDomainData(state.timeBuf);
    let sum = 0;
    for (let i = 0; i < state.timeBuf.length; i++) sum += state.timeBuf[i] * state.timeBuf[i];
    const rms = Math.sqrt(sum / state.timeBuf.length);
    const db = rms > 0 ? 20 * Math.log10(rms) : -100;
    const pct = Math.max(0, Math.min(100, ((db + 55) / 55) * 100));
    state.level = Math.max(pct, state.level * 0.86);

    const t = state.level / 100;
    els.orbCore.style.transform = `scale(${(0.86 + t * 0.24).toFixed(3)})`;
    els.orbRing.style.transform = `scale(${(1 + t * 0.24).toFixed(3)})`;
    els.orbCore.style.boxShadow = `0 0 ${(t * 46).toFixed(0)}px rgba(94, 234, 212, ${(t * 0.5).toFixed(2)})`;
  }
  requestAnimationFrame(meterLoop);
}

/* ---------- 屏幕常亮（iOS Safari 支持 Screen Wake Lock） ---------- */

async function requestWakeLock() {
  try {
    if ('wakeLock' in navigator) {
      state.wakeLock = await navigator.wakeLock.request('screen');
      state.wakeLock.addEventListener('release', () => {
        state.wakeLock = null;
      });
    }
  } catch {
    /* 部分浏览器不支持或当前不可用，忽略 */
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && state.running && !state.wakeLock) {
    void requestWakeLock();
  }
});

/* ---------- 事件 ---------- */

els.startBtn.addEventListener('click', () => void start());
els.stopBtn.addEventListener('click', () => stop());

document.body.dataset.live = 'false';
document.body.dataset.sending = 'false';