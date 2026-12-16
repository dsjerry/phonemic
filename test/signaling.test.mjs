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

function httpJson(port, method, urlPath, body) {
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        host: '127.0.0.1',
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

function openWs(port) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`wss://127.0.0.1:${port}/ws`, { rejectUnauthorized: false });
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
}

/**
 * 等待满足条件的一条消息；不满足的会暂存到队列里
 * （同一连接上可能先后收到 joined / peer-joined 等，避免丢消息）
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

async function createRoom() {
  const res = await httpJson(handle.port, 'POST', '/api/session');
  assert.equal(res.status, 200);
  return res.json;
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

test('HTTP：健康检查、创建会话、页面路由', async () => {
  const health = await httpJson(handle.port, 'GET', '/api/health');
  assert.deepEqual(health.json, { ok: true, rooms: 0 });

  const session = await createRoom();
  assert.match(session.code, /^\d{6}$/);
  assert.ok(session.hostToken.length >= 16);
  assert.equal(session.url, `https://${handle.lanIp}:${handle.port}/j/${session.code}`);
  assert.match(session.qrSvg, /^<svg/);

  const mac = await httpJson(handle.port, 'GET', '/mac');
  assert.equal(mac.status, 200);
  assert.match(mac.body, /Phonemic/);

  const join = await httpJson(handle.port, 'GET', `/j/${session.code}`);
  assert.equal(join.status, 200);
  assert.match(join.headers['content-type'], /text\/html/);

  const js = await httpJson(handle.port, 'GET', '/mac.js');
  assert.equal(js.status, 200);
  assert.match(js.headers['content-type'], /javascript/);

  const missing = await httpJson(handle.port, 'GET', '/nope.js');
  assert.equal(missing.status, 404);
});

test('信令：host 与 phone 配对，互相转发 offer / answer / ice', async () => {
  const session = await createRoom();
  const host = await openWs(handle.port);
  const hostNext = waiter(host);

  host.send(JSON.stringify({ type: 'join', role: 'host', code: session.code, hostToken: session.hostToken }));
  const joined = await hostNext((m) => m.type === 'joined');
  assert.equal(joined.role, 'host');
  assert.equal(joined.code, session.code);

  const phone = await openWs(handle.port);
  const phoneNext = waiter(phone);

  phone.send(JSON.stringify({ type: 'join', role: 'phone', code: session.code }));
  const phoneJoined = await phoneNext((m) => m.type === 'joined');
  assert.equal(phoneJoined.role, 'phone');

  // host 收到「手机加入」
  const peerJoined = await hostNext((m) => m.type === 'peer-joined');
  assert.equal(peerJoined.type, 'peer-joined');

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

  // phone 断开 → host 收到 peer-left
  phone.close();
  assert.equal((await hostNext((m) => m.type === 'peer-left')).type, 'peer-left');

  host.close();
});

test('信令：错误 token、错误配对码、非法消息', async () => {
  const session = await createRoom();

  const badHost = await openWs(handle.port);
  const badHostNext = waiter(badHost);
  badHost.send(JSON.stringify({ type: 'join', role: 'host', code: session.code, hostToken: 'wrong-token' }));
  const err1 = await badHostNext((m) => m.type === 'error');
  assert.equal(err1.code, 'bad-token');
  badHost.close();

  const badPhone = await openWs(handle.port);
  const badPhoneNext = waiter(badPhone);
  badPhone.send(JSON.stringify({ type: 'join', role: 'phone', code: '000000' }));
  const err2 = await badPhoneNext((m) => m.type === 'error');
  assert.equal(err2.code, 'not-found');

  badPhone.send('not json');
  const err3 = await badPhoneNext((m) => m.type === 'error');
  assert.equal(err3.code, 'bad-json');

  badPhone.send(JSON.stringify({ type: 'signal', data: { kind: 'offer', sdp: '' } }));
  const err4 = await badPhoneNext((m) => m.type === 'error');
  assert.equal(err4.code, 'bad-message'); // 没有加入成功，还没有 meta
  badPhone.close();
});

test('房间：同一房间的新 host 顶替旧 host', async () => {
  const session = await createRoom();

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