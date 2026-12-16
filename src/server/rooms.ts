import { randomBytes, randomInt } from 'node:crypto';
import type { ServerMessage, SignalPayload } from '../shared/protocol.js';

export type Role = 'host' | 'phone';

export interface Peer {
  send(msg: ServerMessage): void;
  close(): void;
}

interface Room {
  code: string;
  hostToken: string;
  host: Peer | null;
  phone: Peer | null;
  createdAt: number;
  touchedAt: number;
}

export type JoinResult =
  | { ok: true; room: Room; replaced: Peer | null }
  | { ok: false; error: 'not-found' | 'bad-token' };

/** 房间只在内存里：一次会话就是一个房间，对应一个 6 位配对码 */
export class RoomManager {
  private rooms = new Map<string, Room>();

  create(): { code: string; hostToken: string } {
    let code = '';
    do {
      code = String(randomInt(100000, 1000000));
    } while (this.rooms.has(code));
    const hostToken = randomBytes(16).toString('hex');
    const now = Date.now();
    this.rooms.set(code, {
      code,
      hostToken,
      host: null,
      phone: null,
      createdAt: now,
      touchedAt: now,
    });
    return { code, hostToken };
  }

  get(code: string): Room | undefined {
    return this.rooms.get(code);
  }

  joinHost(code: string, hostToken: string, peer: Peer): JoinResult {
    const room = this.rooms.get(code);
    if (!room) return { ok: false, error: 'not-found' };
    if (room.hostToken !== hostToken) return { ok: false, error: 'bad-token' };
    const replaced = room.host;
    room.host = peer;
    room.touchedAt = Date.now();
    return { ok: true, room, replaced };
  }

  joinPhone(code: string, peer: Peer): JoinResult {
    const room = this.rooms.get(code);
    if (!room) return { ok: false, error: 'not-found' };
    const replaced = room.phone;
    room.phone = peer;
    room.touchedAt = Date.now();
    return { ok: true, room, replaced };
  }

  /** 只清掉「当前登记的这个 peer」，避免被替换的旧连接断开时误清新连接 */
  leave(code: string, role: Role, peer: Peer): void {
    const room = this.rooms.get(code);
    if (!room) return;
    if (role === 'host' && room.host === peer) room.host = null;
    if (role === 'phone' && room.phone === peer) room.phone = null;
    room.touchedAt = Date.now();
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