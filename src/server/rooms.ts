import { randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import type { ServerMessage, SignalPayload } from '../shared/protocol.js';

export type Role = 'host' | 'phone';

export interface Peer {
  send(msg: ServerMessage): void;
  close(): void;
}

export interface Room {
  code: string;
  hostToken: string;
  /** 手机端配对令牌：放在二维码 URL 的 ?t= 里，不单独口头/手动输入 */
  phoneToken: string;
  /** 每次轮换令牌后递增，用来丢弃过期的异步二维码生成结果 */
  qrVersion: number;
  host: Peer | null;
  phone: Peer | null;
  createdAt: number;
  touchedAt: number;
}

export type JoinResult =
  | { ok: true; room: Room; replaced: Peer | null }
  | { ok: false; error: 'not-found' | 'bad-token' | 'in-use' };

function tokenEquals(expected: string, actual: string): boolean {
  const a = Buffer.from(expected);
  const b = Buffer.from(actual);
  return a.length === b.length && timingSafeEqual(a, b);
}

function newPhoneToken(): string {
  // 96 位随机数（16 个 base64url 字符），放进二维码 URL 后无法靠枚举 6 位配对码进入房间
  return randomBytes(12).toString('base64url');
}

/** 房间只在内存里：一次会话就是一个房间，对应一个 6 位配对码 */
export class RoomManager {
  private rooms = new Map<string, Room>();

  create(): { code: string; hostToken: string; phoneToken: string } {
    let code = '';
    do {
      code = String(randomInt(100000, 1000000));
    } while (this.rooms.has(code));
    const hostToken = randomBytes(16).toString('hex');
    const phoneToken = newPhoneToken();
    const now = Date.now();
    this.rooms.set(code, {
      code,
      hostToken,
      phoneToken,
      qrVersion: 1,
      host: null,
      phone: null,
      createdAt: now,
      touchedAt: now,
    });
    return { code, hostToken, phoneToken };
  }

  /** 轮换手机端配对令牌：旧二维码立即失效，qrVersion 变化会触发 Mac 端刷新二维码 */
  private rotatePhoneToken(room: Room): void {
    room.phoneToken = newPhoneToken();
    room.qrVersion += 1;
    room.touchedAt = Date.now();
  }

  get(code: string): Room | undefined {
    return this.rooms.get(code);
  }

  joinHost(code: string, hostToken: string, peer: Peer): JoinResult {
    const room = this.rooms.get(code);
    if (!room) return { ok: false, error: 'not-found' };
    if (!tokenEquals(room.hostToken, hostToken)) return { ok: false, error: 'bad-token' };
    const replaced = room.host;
    room.host = peer;
    room.touchedAt = Date.now();
    return { ok: true, room, replaced };
  }

  joinPhone(code: string, phoneToken: string, peer: Peer): JoinResult {
    const room = this.rooms.get(code);
    if (!room) return { ok: false, error: 'not-found' };
    if (!tokenEquals(room.phoneToken, phoneToken)) return { ok: false, error: 'bad-token' };
    // 一次只允许一台手机：已连接时绝不顶掉当前手机，避免拿到旧二维码的人打断会话
    if (room.phone) return { ok: false, error: 'in-use' };
    room.phone = peer;
    // 配对成功后立刻轮换令牌：刚才扫过的二维码和 6 位码组合立即失效
    this.rotatePhoneToken(room);
    return { ok: true, room, replaced: null };
  }

  /** 只清掉「当前登记的这个 peer」，避免被替换的旧连接断开时误清新连接 */
  leave(code: string, role: Role, peer: Peer): { phoneLeft: boolean } {
    const room = this.rooms.get(code);
    if (!room) return { phoneLeft: false };
    if (role === 'host' && room.host === peer) room.host = null;
    if (role === 'phone' && room.phone === peer) {
      room.phone = null;
      // 手机断开后同样轮换令牌，之前留在屏幕上的二维码也一起作废
      this.rotatePhoneToken(room);
      return { phoneLeft: true };
    }
    room.touchedAt = Date.now();
    return { phoneLeft: false };
  }

  other(code: string, role: Role): Peer | null {
    const room = this.rooms.get(code);
    if (!room) return null;
    return role === 'host' ? room.phone : room.host;
  }

  relay(code: string, from: Role, data: SignalPayload): boolean {
    const target = this.other(code, from);
    if (!target) return false;
    target.send({ type: 'signal', data });
    return true;
  }

  /** 清理过期房间：默认 30 分钟没有任何活动，或两端都断开超过 2 分钟 */
  sweep(now = Date.now(), idleMs = 30 * 60 * 1000): number {
    let removed = 0;
    for (const [code, room] of this.rooms) {
      const empty = !room.host && !room.phone;
      if (now - room.touchedAt > idleMs || (empty && now - room.touchedAt > 2 * 60 * 1000)) {
        this.rooms.delete(code);
        removed++;
      }
    }
    return removed;
  }

  get size(): number {
    return this.rooms.size;
  }
}