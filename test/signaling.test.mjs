import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { startServer } = await import('../dist/server/server.js');
const { ensureCertificate } = await import('../dist/server/cert.js');

let handle;
let cert;

function httpJson(port, method, urlPath, body, host = '127.0.0.1') {
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        host,
        port,
        path: urlPath,
        method,
        rejectUnauthorized: false,
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
      },
      (res) => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (data += c));
        res.on('end', () => {
          let json = null;
          try {
            json = JSON.parse(data);
          } catch {
            /* 非 JSON */
          }
          resolve({ status: res.statusCode, headers: res.headers, body: data, json });
        });
      },
    );
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

function openWs(port, host = '127.0.0.1') {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`wss://${host}:${port}/ws`, { rejectUnauthorized: false });
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
}

/**
 * 等待满足条件的一条消息；不满足的会暂存到队列里
 * （同一连接上可能先后收到 joined / session / peer-joined 等，避免丢消息）
 */
function waiter(ws) {
  const queue = [];
  const waiters = [];
  ws.on('message', (raw) => {
    const msg = JSON.parse(String(raw));
    const idx = waiters.findIndex((w) => w.pred(msg));
    if (idx >= 0) {
      const [w] = waiters.splice(idx, 1);
      clearTimeout(w.timer);
      w.resolve(msg);
    } else {
      queue.push(msg);
    }
  });
  return (pred, timeout = 2000) =>
    new Promise((resolve, reject) => {
      const idx = queue.findIndex(pred);
      if (idx >= 0) {
        resolve(queue.splice(idx, 1)[0]);
        return;
      }
      const w = {
        pred,
        resolve,
        timer: setTimeout(() => {
          const i = waiters.indexOf(w);
          if (i >= 0) waiters.splice(i, 1);
          reject(new Error(`等待消息超时，已收到：${JSON.stringify(queue)}`));
        }, timeout),
      };
      waiters.push(w);
    });
}

function phoneToken(session) {
  return new URL(session.url).searchParams.get('t');
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function createRoom(host = '127.0.0.1') {
  const res = await httpJson(handle.port, 'POST', '/api/session', null, host);
  assert.equal(res.status, 200);
  return res.json;
}

async function joinHost(port, session) {
  const host = await openWs(port);
  const hostNext = waiter(host);
  host.send(JSON.stringify({ type: 'join', role: 'host', code: session.code, hostToken: session.hostToken }));
  await hostNext((m) => m.type === 'joined');
  return { host, hostNext };
}

async function joinPhone(port, code, token) {
  const phone = await openWs(port);
  const phoneNext = waiter(phone);
  phone.send(JSON.stringify({ type: 'join', role: 'phone', code, phoneToken: token }));
  await phoneNext((m) => m.type === 'joined');
  return { phone, phoneNext };
}

before(async () => {
  cert = ensureCertificate({ certsDir: path.join(ROOT, 'certs') });
  handle = await startServer({
    port: 0,
    certPath: cert.certPath,
    keyPath: cert.keyPath,
    publicDir: path.join(ROOT, 'public'),
    quiet: true,
  });
});

after(async () => {
  await handle?.close();
});

test('HTTP：健康检查、创建会话、页面路由，Mac 管理接口仅限本机', async () => {
  const health = await httpJson(handle.port, 'GET', '/api/health');
  assert.deepEqual(health.json, { ok: true, rooms: 0 });

  const session = await createRoom();
  assert.match(session.code, /^\d{6}$/);
  assert.ok(session.hostToken.length >= 16);
  const token = phoneToken(session);
  assert.match(token, /^[A-Za-z0-9_-]{16}$/);
  assert.equal(session.url, `https://${handle.lanIp}:${handle.port}/j/${session.code}?t=${token}`);
  assert.match(session.qrSvg, /^<svg/);

  const mac = await httpJson(handle.port, 'GET', '/mac');
  assert.equal(mac.status, 200);
  assert.match(mac.body, /Phonemic/);

  const join = await httpJson(handle.port, 'GET', `/j/${session.code}?t=${token}`);
  assert.equal(join.status, 200);
  assert.match(join.headers['content-type'], /text\/html/);

  const js = await httpJson(handle.port, 'GET', '/mac.js');
  assert.equal(js.status, 200);
  assert.match(js.headers['content-type'], /javascript/);

  const missing = await httpJson(handle.port, 'GET', '/nope.js');
  assert.equal(missing.status, 404);

  // 非本机地址（走局域网 IP）不能创建房间、看健康检查或打开 Mac 页面
  if (!['127.0.0.1', '::1', ''].includes(handle.lanIp)) {
    const lanCreate = await httpJson(handle.port, 'POST', '/api/session', null, handle.lanIp);
    assert.equal(lanCreate.status, 403);
    const lanHealth = await httpJson(handle.port, 'GET', '/api/health', null, handle.lanIp);
    assert.equal(lanHealth.status, 403);
    const lanMac = await httpJson(handle.port, 'GET', '/mac', null, handle.lanIp);
    assert.equal(lanMac.status, 404);
    const lanMacHtml = await httpJson(handle.port, 'GET', '/mac.html', null, handle.lanIp);
    assert.equal(lanMacHtml.status, 404);
    const lanMacJs = await httpJson(handle.port, 'GET', '/mac.js', null, handle.lanIp);
    assert.equal(lanMacJs.status, 404);
    const lanRoot = await httpJson(handle.port, 'GET', '/', null, handle.lanIp);
    assert.equal(lanRoot.status, 404);
    const lanJoin = await httpJson(handle.port, 'GET', `/j/${session.code}?t=${token}`, null, handle.lanIp);
    assert.equal(lanJoin.status, 200);
  }
});

test('信令：host 与 phone 凭一次性令牌配对，过程中转发 offer / answer / ice', async () => {
  const session = await createRoom();
  const token0 = phoneToken(session);
  const { host, hostNext } = await joinHost(handle.port, session);
  const initialSession = await hostNext((m) => m.type === 'session');
  assert.equal(new URL(initialSession.url).searchParams.get('t'), token0);

  const phone = await openWs(handle.port);
  const phoneNext = waiter(phone);
  phone.send(JSON.stringify({ type: 'join', role: 'phone', code: session.code, phoneToken: token0 }));
  const phoneJoined = await phoneNext((m) => m.type === 'joined');
  assert.equal(phoneJoined.role, 'phone');

  // host 收到「手机加入」
  assert.equal((await hostNext((m) => m.type === 'peer-joined')).type, 'peer-joined');

  // 配对成功后服务端轮换令牌，并把新二维码推给 Mac
  const updated = await hostNext((m) => m.type === 'session');
  assert.equal(updated.code, session.code);
  assert.match(updated.qrSvg, /^<svg/);
  const token1 = new URL(updated.url).searchParams.get('t');
  assert.notEqual(token1, token0);

  // phone → host：offer
  const offer = { kind: 'offer', sdp: 'v=0 fake-offer' };
  phone.send(JSON.stringify({ type: 'signal', data: offer }));
  assert.deepEqual(await hostNext((m) => m.type === 'signal'), { type: 'signal', data: offer });

  // host → phone：answer
  const answer = { kind: 'answer', sdp: 'v=0 fake-answer' };
  host.send(JSON.stringify({ type: 'signal', data: answer }));
  assert.deepEqual(await phoneNext((m) => m.type === 'signal'), { type: 'signal', data: answer });

  // phone → host：ice
  const ice = { kind: 'ice', candidate: { candidate: 'candidate:1 1 udp 1 192.168.3.12 50000 typ host', sdpMid: '0' } };
  phone.send(JSON.stringify({ type: 'signal', data: ice }));
  assert.deepEqual(await hostNext((m) => m.type === 'signal'), { type: 'signal', data: ice });

  // 已连接时：旧令牌直接失效；新令牌也不能顶掉当前手机
  const oldPhone = await openWs(handle.port);
  const oldNext = waiter(oldPhone);
  oldPhone.send(JSON.stringify({ type: 'join', role: 'phone', code: session.code, phoneToken: token0 }));
  assert.equal((await oldNext((m) => m.type === 'error')).code, 'bad-token');
  oldPhone.close();

  const secondPhone = await openWs(handle.port);
  const secondNext = waiter(secondPhone);
  secondPhone.send(JSON.stringify({ type: 'join', role: 'phone', code: session.code, phoneToken: token1 }));
  assert.equal((await secondNext((m) => m.type === 'error')).code, 'in-use');
  secondPhone.close();

  // 原手机仍然在线，信令照常转发
  phone.send(JSON.stringify({ type: 'signal', data: sendCheck() }));
  assert.deepEqual(await hostNext((m) => m.type === 'signal'), { type: 'signal', data: sendCheck() });

  // phone 断开 → host 收到 peer-left，并且令牌再次轮换
  phone.close();
  assert.equal((await hostNext((m) => m.type === 'peer-left')).type, 'peer-left');
  const rotated = await hostNext((m) => m.type === 'session');
  const token2 = new URL(rotated.url).searchParams.get('t');
  assert.notEqual(token2, token1);

  // 用新令牌可以重新配对；旧令牌不行
  const rePhone = await openWs(handle.port);
  const reNext = waiter(rePhone);
  rePhone.send(JSON.stringify({ type: 'join', role: 'phone', code: session.code, phoneToken: token1 }));
  assert.equal((await reNext((m) => m.type === 'error')).code, 'bad-token');
  rePhone.close();

  const phone2 = await joinPhone(handle.port, session.code, token2);
  assert.equal((await hostNext((m) => m.type === 'peer-joined')).type, 'peer-joined');
  phone2.phone.close();
  assert.equal((await hostNext((m) => m.type === 'peer-left')).type, 'peer-left');
  host.close();
});

function sendCheck() {
  return { kind: 'offer', sdp: 'v=0 still-connected' };
}

test('信令：错误 hostToken、错误配对码、非法消息', async () => {
  const session = await createRoom();
  const token = phoneToken(session);

  const badHost = await openWs(handle.port);
  const badHostNext = waiter(badHost);
  badHost.send(JSON.stringify({ type: 'join', role: 'host', code: session.code, hostToken: 'wrong-token' }));
  assert.equal((await badHostNext((m) => m.type === 'error')).code, 'bad-token');
  badHost.close();

  const badPhone = await openWs(handle.port);
  const badPhoneNext = waiter(badPhone);
  badPhone.send(JSON.stringify({ type: 'join', role: 'phone', code: '000000', phoneToken: token }));
  assert.equal((await badPhoneNext((m) => m.type === 'error')).code, 'not-found');

  badPhone.send('not json');
  assert.equal((await badPhoneNext((m) => m.type === 'error')).code, 'bad-json');

  badPhone.send(JSON.stringify({ type: 'signal', data: { kind: 'offer', sdp: '' } }));
  assert.equal((await badPhoneNext((m) => m.type === 'error')).code, 'bad-message');
  badPhone.close();

  // 缺少 token 的旧格式 join 被拒绝
  const legacy = await openWs(handle.port);
  const legacyNext = waiter(legacy);
  legacy.send(JSON.stringify({ type: 'join', role: 'phone', code: session.code }));
  assert.equal((await legacyNext((m) => m.type === 'error')).code, 'bad-message');
  legacy.close();

  // 错误令牌
  const wrongToken = await openWs(handle.port);
  const wrongNext = waiter(wrongToken);
  wrongToken.send(JSON.stringify({ type: 'join', role: 'phone', code: session.code, phoneToken: 'x'.repeat(16) }));
  assert.equal((await wrongNext((m) => m.type === 'error')).code, 'bad-token');
  wrongToken.close();
});

test('安全：配对失败限流、超大消息与高频消息被拒绝', async () => {
  const limited = await startServer({
    port: 0,
    certPath: cert.certPath,
    keyPath: cert.keyPath,
    publicDir: path.join(ROOT, 'public'),
    quiet: true,
    joinFailureLimit: 2,
  });
  try {
    // 同一 IP 两次失败后连接被关闭，再来直接被限流
    const a = await openWs(limited.port);
    a.on('error', () => {});
    const aNext = waiter(a);
    a.send(JSON.stringify({ type: 'join', role: 'phone', code: '000000', phoneToken: 'x'.repeat(16) }));
    assert.equal((await aNext((m) => m.type === 'error')).code, 'not-found');
    a.send(JSON.stringify({ type: 'join', role: 'phone', code: '000000', phoneToken: 'x'.repeat(16) }));
    assert.equal((await aNext((m) => m.type === 'error')).code, 'not-found');
    assert.equal((await aNext((m) => m.type === 'error')).code, 'rate-limited');
    await new Promise((resolve) => {
      if (a.readyState === WebSocket.CLOSED) resolve();
      else a.once('close', resolve);
    });

    const b = await openWs(limited.port);
    b.on('error', () => {});
    const bNext = waiter(b);
    b.send(JSON.stringify({ type: 'join', role: 'phone', code: '000000', phoneToken: 'x'.repeat(16) }));
    assert.equal((await bNext((m) => m.type === 'error')).code, 'rate-limited');
    b.close();

    // 超过 64KB 的消息由 ws 直接按 1009 关闭
    const oversized = await openWs(limited.port);
    oversized.on('error', () => {});
    const closedCode = new Promise((resolve) => oversized.once('close', (code) => resolve(code)));
    oversized.send('x'.repeat(70 * 1024));
    assert.equal(await closedCode, 1009);

    // 高频消息：10 秒内超过 120 条触发限流
    const flood = await openWs(limited.port);
    flood.on('error', () => {});
    const floodNext = waiter(flood);
    for (let i = 0; i < 125; i++) flood.send(JSON.stringify({ type: 'noop' }));
    assert.equal((await floodNext((m) => m.type === 'error' && m.code === 'rate-limited')).code, 'rate-limited');
    await sleep(50);
    flood.close();
  } finally {
    await limited.close();
  }
});

test('房间：同一房间的新 host 顶替旧 host', async () => {
  const session = await createRoom();
  const token = phoneToken(session);

  const hostA = await openWs(handle.port);
  const nextA = waiter(hostA);
  hostA.send(JSON.stringify({ type: 'join', role: 'host', code: session.code, hostToken: session.hostToken }));
  await nextA((m) => m.type === 'joined');

  const hostB = await openWs(handle.port);
  const nextB = waiter(hostB);
  hostB.send(JSON.stringify({ type: 'join', role: 'host', code: session.code, hostToken: session.hostToken }));
  await nextB((m) => m.type === 'joined');

  // 旧 host 被服务端关闭
  await new Promise((resolve) => hostA.once('close', resolve));

  // host 正常时仍能用初始令牌配对
  const phone = await joinPhone(handle.port, session.code, token);
  phone.phone.close();
  hostB.close();
});

test('端口占用：startServer 以 EADDRINUSE 拒绝，不产生未捕获异常', async () => {
  const first = await startServer({
    port: 0,
    certPath: cert.certPath,
    keyPath: cert.keyPath,
    publicDir: path.join(ROOT, 'public'),
    quiet: true,
  });

  await assert.rejects(
    startServer({
      port: first.port,
      certPath: cert.certPath,
      keyPath: cert.keyPath,
      publicDir: path.join(ROOT, 'public'),
      quiet: true,
    }),
    (err) => err && err.code === 'EADDRINUSE',
  );

  await first.close();
});
