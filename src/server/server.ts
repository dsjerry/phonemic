import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import QRCode from 'qrcode';
import { WebSocket, WebSocketServer } from 'ws';
import { RoomManager, type Peer } from './rooms.js';
import { preferredLanAddress } from './net.js';
import type {
  ClientMessage,
  ServerErrorCode,
  ServerMessage,
} from '../shared/protocol.js';

export interface ServerOptions {
  port?: number;
  /** 监听地址，默认 0.0.0.0（同一 Wi-Fi 的手机要能访问） */
  bind?: string;
  certPath: string;
  keyPath: string;
  publicDir: string;
  /** 生成二维码地址用的局域网 IP，默认自动探测 */
  lanIp?: string;
  quiet?: boolean;
  /** 单个 IP 在 60 秒内允许的配对失败次数，默认 10（测试可调小） */
  joinFailureLimit?: number;
}

export interface ServerHandle {
  port: number;
  lanIp: string;
  baseUrl: string;
  close(): Promise<void>;
}

const WS_MAX_PAYLOAD = 64 * 1024;
const WS_MESSAGE_WINDOW_MS = 10_000;
const WS_MESSAGE_MAX = 120;
const JOIN_FAILURE_WINDOW_MS = 60_000;
const DEFAULT_JOIN_FAILURE_LIMIT = 10;

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

function sendJson(res: import('node:http').ServerResponse, status: number, body: unknown): void {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(data),
    'Cache-Control': 'no-store',
  });
  res.end(data);
}

function sendText(res: import('node:http').ServerResponse, status: number, text: string): void {
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(text);
}

export async function startServer(opts: ServerOptions): Promise<ServerHandle> {
  const rooms = new RoomManager();
  const lanIp = opts.lanIp ?? preferredLanAddress();
  const bind = opts.bind ?? '0.0.0.0';
  const quiet = opts.quiet ?? false;
  const joinFailureLimit = opts.joinFailureLimit ?? DEFAULT_JOIN_FAILURE_LIMIT;
  const log = (...args: unknown[]) => {
    if (!quiet) console.log(...args);
  };

  // 监听成功后才拿得到真实端口（支持 port: 0）
  let actualPort = opts.port ?? 8443;

  const publicDir = path.resolve(opts.publicDir);

  const makePairUrl = (code: string, phoneToken: string) =>
    `https://${lanIp}:${actualPort}/j/${code}?t=${encodeURIComponent(phoneToken)}`;

  function makeQr(pairUrl: string) {
    return QRCode.toString(pairUrl, {
      type: 'svg',
      margin: 1,
      width: 236,
      errorCorrectionLevel: 'M',
    });
  }

  /**
   * 把当前有效的配对地址和二维码推给 Mac 页面。
   * 令牌每次轮换后 qrVersion 会变化；异步生成二维码期间如果又轮换了，旧结果直接丢弃，
   * 由更新的那次推送负责，避免把已失效的二维码画到页面上。
   */
  async function sendCurrentSession(code: string, onlyHost?: Peer): Promise<void> {
    const room = rooms.get(code);
    if (!room) return;
    const initialTarget = onlyHost ?? room.host;
    if (!initialTarget) return;
    const version = room.qrVersion;
    const pairUrl = makePairUrl(room.code, room.phoneToken);
    try {
      const qrSvg = await makeQr(pairUrl);
      const current = rooms.get(code);
      if (!current || current.qrVersion !== version) return;
      const target = onlyHost ?? current.host;
      target?.send({ type: 'session', code: current.code, url: pairUrl, qrSvg });
    } catch (err) {
      console.error('[qr] 生成二维码失败', err);
    }
  }

  function isLoopback(req: import('node:http').IncomingMessage): boolean {
    const addr = req.socket.remoteAddress ?? '';
    return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
  }

  const joinFailures = new Map<string, { count: number; resetAt: number }>();
  function isJoinBlocked(ip: string): boolean {
    const rec = joinFailures.get(ip);
    if (!rec) return false;
    if (Date.now() > rec.resetAt) {
      joinFailures.delete(ip);
      return false;
    }
    return rec.count >= joinFailureLimit;
  }
  function recordJoinFailure(ip: string): number {
    const now = Date.now();
    const rec = joinFailures.get(ip);
    if (!rec || now > rec.resetAt) {
      const fresh = { count: 1, resetAt: now + JOIN_FAILURE_WINDOW_MS };
      joinFailures.set(ip, fresh);
      return fresh.count;
    }
    rec.count += 1;
    return rec.count;
  }

  function serveFile(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse, rel: string) {
    const filePath = path.resolve(publicDir, '.' + rel);
    if (filePath !== publicDir && !filePath.startsWith(publicDir + path.sep)) {
      sendText(res, 403, 'Forbidden');
      return;
    }
    fs.readFile(filePath, (err, buf) => {
      if (err) {
        sendText(res, 404, 'Not Found');
        return;
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME[ext] ?? 'application/octet-stream',
        'Content-Length': buf.length,
        'Cache-Control': 'no-cache',
      });
      res.end(buf);
    });
  }

  const httpsServer = https.createServer(
    {
      cert: fs.readFileSync(opts.certPath),
      key: fs.readFileSync(opts.keyPath),
    },
    (req, res) => {
      void (async () => {
        try {
          const url = new URL(req.url ?? '/', 'https://localhost');
          const pathname = decodeURIComponent(url.pathname);
          const loopback = isLoopback(req);

          if (req.method === 'POST' && pathname === '/api/session') {
            // 创建会话只允许本机 Mac 页面调用，局域网里的其他设备不能刷房间
            if (!loopback) {
              sendJson(res, 403, { error: 'forbidden' });
              return;
            }
            const { code, hostToken, phoneToken } = rooms.create();
            const pairUrl = makePairUrl(code, phoneToken);
            const qrSvg = await makeQr(pairUrl);
            // 日志里只记配对码，不落盘/打印一次性令牌
            log(`[session] 新会话 ${code} → https://${lanIp}:${actualPort}/j/${code}`);
            sendJson(res, 200, { code, hostToken, url: pairUrl, qrSvg, lanIp, port: actualPort });
            return;
          }

          if (req.method === 'GET' && pathname === '/api/health') {
            if (!loopback) {
              sendJson(res, 403, { error: 'forbidden' });
              return;
            }
            sendJson(res, 200, { ok: true, rooms: rooms.size });
            return;
          }

          if (req.method !== 'GET' && req.method !== 'HEAD') {
            sendText(res, 405, 'Method Not Allowed');
            return;
          }

          // Mac 端页面和它的脚本只允许本机访问；手机端只需要 /j/<code> 和静态资源
          if (
            !loopback &&
            (pathname === '/' ||
              pathname === '/mac' ||
              pathname === '/mac.html' ||
              pathname === '/mac.js' ||
              pathname === '/mac.css')
          ) {
            sendText(res, 404, 'Not Found');
            return;
          }
          if (pathname === '/') {
            res.writeHead(302, { Location: '/mac' });
            res.end();
            return;
          }
          if (pathname === '/mac') {
            serveFile(req, res, '/mac.html');
            return;
          }
          if (pathname === '/phone') {
            serveFile(req, res, '/phone.html');
            return;
          }
          const joinMatch = pathname.match(/^\/j\/(\d{6})$/);
          if (joinMatch) {
            // 手机扫码后的入口；配对码和一次性令牌都在 WS join 时校验
            serveFile(req, res, '/phone.html');
            return;
          }
          if (pathname === '/favicon.ico') {
            res.writeHead(204);
            res.end();
            return;
          }

          // 其余当静态资源处理（mac.js / phone.js / *.css / *.svg …）
          if (!path.extname(pathname)) {
            sendText(res, 404, 'Not Found');
            return;
          }
          serveFile(req, res, pathname);
        } catch (err) {
          console.error('[http] 处理请求出错', err);
          if (!res.headersSent) sendText(res, 500, 'Internal Server Error');
          else res.end();
        }
      })();
    },
  );

  const wss = new WebSocketServer({
    server: httpsServer,
    path: '/ws',
    maxPayload: WS_MAX_PAYLOAD,
  });
  // ws 会把底层 server 的 error 再 emit 到 WebSocketServer 上；没有监听器时，
  // 端口被占用会变成未捕获异常（Electron 主进程会因此弹错误框卡住）。
  // 这里吞掉，让下面的 listen Promise 正常 reject，调用方好换端口重试。
  wss.on('error', () => {});

  wss.on('connection', (ws: WebSocket, req: import('node:http').IncomingMessage) => {
    const remoteIp = req.socket.remoteAddress ?? 'unknown';
    let meta: { code: string; role: 'host' | 'phone' } | null = null;
    const sock = ws as WebSocket & { _phonemicAlive?: boolean };
    sock._phonemicAlive = true;
    ws.on('pong', () => {
      sock._phonemicAlive = true;
    });

    const peer: Peer = {
      send(msg: ServerMessage) {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
      },
      close() {
        try {
          ws.close();
        } catch {
          /* ignore */
        }
      },
    };

    const sendError = (code: ServerErrorCode, message: string) => {
      peer.send({ type: 'error', code, message });
    };

    let msgWindowStart = Date.now();
    let msgWindowCount = 0;
    ws.on('message', (raw) => {
      const now = Date.now();
      if (now - msgWindowStart >= WS_MESSAGE_WINDOW_MS) {
        msgWindowStart = now;
        msgWindowCount = 0;
      }
      msgWindowCount += 1;
      if (msgWindowCount > WS_MESSAGE_MAX) {
        sendError('rate-limited', '消息发送过于频繁');
        ws.close(1008, 'rate-limited');
        return;
      }
      let msg: ClientMessage;
      try {
        msg = JSON.parse(String(raw)) as ClientMessage;
      } catch {
        sendError('bad-json', '消息不是合法的 JSON');
        return;
      }
      if (!msg || typeof msg !== 'object' || typeof (msg as { type?: unknown }).type !== 'string') {
        sendError('bad-message', '缺少 type 字段');
        return;
      }

      if (msg.type === 'join') {
        if (meta) {
          sendError('bad-message', '这个连接已经加入过房间');
          return;
        }
        if (msg.role === 'host') {
          if (typeof msg.code !== 'string' || typeof msg.hostToken !== 'string') {
            sendError('bad-message', 'host 需要 code 与 hostToken');
            return;
          }
          const result = rooms.joinHost(msg.code, msg.hostToken, peer);
          if (!result.ok) {
            if (result.error === 'bad-token') sendError('bad-token', '配对令牌无效');
            else sendError('not-found', '会话不存在或已过期');
            return;
          }
          if (result.replaced) {
            result.replaced.close();
            // 被替换的旧 host 断开时，旧连接 close 回调里会通知 phone，这里不用重复
          }
          meta = { code: msg.code, role: 'host' };
          peer.send({ type: 'joined', role: 'host', code: msg.code });
          if (result.room.phone) peer.send({ type: 'peer-joined' });
          // host 连上后同步一次当前有效的二维码（手机已先连时令牌可能已轮换）
          void sendCurrentSession(msg.code, peer);
          log(`[room ${msg.code}] host 已连接`);
          return;
        }
        if (msg.role === 'phone') {
          if (typeof msg.code !== 'string' || typeof msg.phoneToken !== 'string') {
            sendError('bad-message', 'phone 需要 code 与 phoneToken');
            return;
          }
          if (isJoinBlocked(remoteIp)) {
            sendError('rate-limited', '配对尝试过于频繁，请稍后再试');
            ws.close(1008, 'rate-limited');
            return;
          }
          const result = rooms.joinPhone(msg.code, msg.phoneToken, peer);
          if (!result.ok) {
            if (result.error === 'in-use') {
              sendError('in-use', '已有另一台手机连接，请先断开当前手机');
              return;
            }
            const count = recordJoinFailure(remoteIp);
            if (result.error === 'bad-token') {
              sendError('bad-token', '二维码已失效，请重新扫描 Mac 上的二维码');
            } else {
              sendError('not-found', '配对码不存在或已过期，请重新扫描 Mac 上的二维码');
            }
            if (count >= joinFailureLimit) {
              sendError('rate-limited', '配对尝试过于频繁，请稍后再试');
              ws.close(1008, 'rate-limited');
            }
            return;
          }
          meta = { code: msg.code, role: 'phone' };
          peer.send({ type: 'joined', role: 'phone', code: msg.code });
          if (result.room.host) {
            result.room.host.send({ type: 'peer-joined' });
            // 配对成功后令牌已轮换，把新二维码推给 Mac 页面
            void sendCurrentSession(msg.code);
          }
          log(`[room ${msg.code}] phone 已加入`);
          return;
        }
        sendError('bad-message', 'role 只能是 host 或 phone');
        return;
      }

      if (msg.type === 'signal') {
        if (!meta) {
          sendError('bad-message', '还没有 join');
          return;
        }
        if (!msg.data || typeof msg.data !== 'object') {
          sendError('bad-message', 'signal 缺少 data');
          return;
        }
        rooms.relay(meta.code, meta.role, msg.data);
        return;
      }

      if (msg.type === 'leave') {
        ws.close();
      }
    });

    ws.on('close', () => {
      if (!meta) return;
      const other = rooms.other(meta.code, meta.role);
      const left = rooms.leave(meta.code, meta.role, peer);
      other?.send({ type: 'peer-left' });
      if (left.phoneLeft) void sendCurrentSession(meta.code);
      log(`[room ${meta.code}] ${meta.role} 已断开`);
    });

    ws.on('error', () => {
      /* close 会跟着触发 */
    });
  });

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      const sock = ws as WebSocket & { _phonemicAlive?: boolean };
      if (sock._phonemicAlive === false) {
        ws.terminate();
        continue;
      }
      sock._phonemicAlive = false;
      ws.ping();
    }
    rooms.sweep();
    const now = Date.now();
    for (const [ip, rec] of joinFailures) {
      if (rec.resetAt <= now) joinFailures.delete(ip);
    }
  }, 30_000);
  heartbeat.unref?.();

  await new Promise<void>((resolve, reject) => {
    httpsServer.once('error', reject);
    httpsServer.listen(opts.port ?? 8443, bind, () => {
      httpsServer.off('error', reject);
      resolve();
    });
  });
  actualPort = (httpsServer.address() as AddressInfo).port;

  const baseUrl = `https://${lanIp}:${actualPort}`;
  log(`[server] 监听 https://${bind}:${actualPort}（局域网地址 ${baseUrl}）`);

  return {
    port: actualPort,
    lanIp,
    baseUrl,
    async close() {
      clearInterval(heartbeat);
      for (const ws of wss.clients) ws.terminate();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => httpsServer.close(() => resolve()));
    },
  };
}