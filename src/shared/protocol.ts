/**
 * 信令协议：HTTP 之外的 WebSocket 消息定义。
 * 手机端与 Mac 端共用这一份类型；服务端只做转发与房间管理，不碰音频。
 */

export type Role = 'host' | 'phone';

export interface IceCandidateInit {
  candidate?: string;
  sdpMid?: string | null;
  sdpMLineIndex?: number | null;
  usernameFragment?: string | null;
}

/** SDP / ICE 的载荷；服务端原样转发，不解析内容 */
export type SignalPayload =
  | { kind: 'offer'; sdp: string }
  | { kind: 'answer'; sdp: string }
  | { kind: 'ice'; candidate: IceCandidateInit };

export type ClientMessage =
  | { type: 'join'; role: 'host'; code: string; hostToken: string }
  | { type: 'join'; role: 'phone'; code: string; phoneToken: string }
  | { type: 'signal'; data: SignalPayload }
  | { type: 'leave' };

export type ServerErrorCode =
  | 'bad-json'
  | 'bad-message'
  | 'not-found'
  | 'bad-token'
  | 'in-use'
  | 'rate-limited';

export type ServerMessage =
  | { type: 'joined'; role: Role; code: string }
  | { type: 'peer-joined' }
  | { type: 'peer-left' }
  | { type: 'signal'; data: SignalPayload }
  | { type: 'session'; code: string; url: string; qrSvg: string }
  | { type: 'error'; code: ServerErrorCode; message: string };

/** POST /api/session 的响应 */
export interface SessionResponse {
  code: string;
  hostToken: string;
  /** 手机扫这个地址 → https://<lan-ip>:<port>/j/<code>?t=<一次性配对令牌> */
  url: string;
  qrSvg: string;
  lanIp: string;
  port: number;
}