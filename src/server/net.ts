import os from 'node:os';

/** 所有非回环 IPv4 地址 */
export function lanAddresses(): string[] {
  const out: string[] = [];
  const ifaces = os.networkInterfaces();
  for (const name of Object.keys(ifaces)) {
    for (const addr of ifaces[name] ?? []) {
      if (addr.family === 'IPv4' && !addr.internal) out.push(addr.address);
    }
  }
  return out;
}

/** 挑一个最像「家里 Wi-Fi」的地址：优先 192.168.x，其次 10.x，再次其它 */
export function preferredLanAddress(): string {
  const all = lanAddresses();
  return (
    all.find((a) => a.startsWith('192.168.')) ??
    all.find((a) => a.startsWith('10.')) ??
    all[0] ??
    '127.0.0.1'
  );
}