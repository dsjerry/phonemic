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
}

export interface ServerHandle {
  port: number;
  lanIp: string;
  baseUrl: string;
  close(): Promise<void>;
}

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
  const log = (...args: unknown[]) => {
    if (!quiet) console.log(...args);
  };

  // 监听成功后才拿得到真实端口（支持 port: 0）
  let actualPort = opts.port ?? 8443;

  const publicDir = path.resolve(opts.publicDir);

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

          if (req.method === 'POST' && pathname === '/api/session') {
            const { code, hostToken } = rooms.create();
            const pairUrl = `https://${lanIp}:${actualPort}/j/${code}`;
            const qrSvg = await QRCode.toString(pairUrl, {
              type: 'svg',
              margin: 1,
              width: 236,
              errorCorrectionLevel: 'M',
            });
            log(`[session] 新会话 ${code} → ${pairUrl}`);
            sendJson(res, 200, { code, hostToken, url: pairUrl, qrSvg, lanIp, port: actualPort });
            return;
          }

          if (req.method === 'GET' && pathname === '/api/health') {
            sendJson(res, 200, { ok: true, rooms: rooms.size });
            return;
          }

          if (req.method !== 'GET' && req.method !== 'HEAD') {
            sendText(res, 405, 'Method Not Allowed');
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
            // 手机扫码后的入口；配对码是否存在由 WS join 时再校验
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

  const wss = new WebSocketServer({ server: httpsServer, path: '/ws' });
  // ws 会把底层 server 的 error 再 emit 到 WebSocketServer 上；没有监听器时，
  // 端口被占用会变成未捕获异常（Electron 主进程会因此弹错误框卡住）。
  // 这里吞掉，让下面的 listen Promise 正常 reject，调用方好换端口重试。
  wss.on('error', () => {});

  wss.on('connection', (ws: WebSocket) => {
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

    ws.on('message', (raw) => {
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
          log(`[room ${msg.code}] host 已连接`);
          return;
        }
        if (msg.role === 'phone') {
          if (typeof msg.code !== 'string') {
            sendError('bad-message', 'phone 需要 code');
            return;
          }
          const result = rooms.joinPhone(msg.code, peer);
          if (!result.ok) {
            sendError('not-found', '配对码不存在，请重新扫描 Mac 上的二维码');
            return;
          }
          if (result.replaced) result.replaced.close();
          meta = { code: msg.code, role: 'phone' };
          peer.send({ type: 'joined', role: 'phone', code: msg.code });
          result.room.host?.send({ type: 'peer-joined' });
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
      rooms.leave(meta.code, meta.role, peer);
      other?.send({ type: 'peer-left' });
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