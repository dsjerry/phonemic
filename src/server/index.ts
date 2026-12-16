#!/usr/bin/env node
/**
 * 命令行入口：npm start
 * 只启动一个 HTTPS + WebSocket 服务，Mac 页面（/mac）负责创建会话、显示二维码。
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureCertificate, describeCertificate } from './cert.js';
import { startServer } from './server.js';
import { preferredLanAddress } from './net.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function argValue(name: string): string | undefined {
  const idx = process.argv.indexOf(`--${name}`);
  if (idx === -1) return undefined;
  return process.argv[idx + 1];
}

const port = Number(argValue('port') ?? process.env.PORT ?? 8443);
const bind = argValue('bind') ?? '0.0.0.0';
const lanIp = argValue('lan-ip') ?? preferredLanAddress();
const quiet = process.argv.includes('--quiet');
const certsDir = path.join(ROOT, 'certs');

if (Number.isNaN(port) || port < 0 || port > 65535) {
  console.error(`端口不合法：${port}`);
  process.exit(1);
}

let cert;
let handle;
try {
  cert = ensureCertificate({ certsDir, lanIps: [lanIp] });
  handle = await startServer({
    port,
    bind,
    certPath: cert.certPath,
    keyPath: cert.keyPath,
    publicDir: path.join(ROOT, 'public'),
    lanIp,
    quiet,
  });
} catch (err) {
  const e = err as NodeJS.ErrnoException;
  if (e.code === 'EADDRINUSE') {
    console.error(`端口 ${port} 已被占用。换一个端口：npm start -- --port 8444`);
  } else {
    console.error('启动失败：', err);
  }
  process.exit(1);
}

console.log('');
console.log('◆ Phonemic 已启动');
console.log('');
console.log(`  在这台 Mac 上打开   https://localhost:${handle.port}/mac`);
console.log(`  局域网地址          ${handle.baseUrl}  （手机扫码后会打开 /j/<配对码>）`);
console.log('');
console.log(describeCertificate(cert).split('\n').map((l) => '  ' + l).join('\n'));
console.log('');

const shutdown = async () => {
  await handle.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);