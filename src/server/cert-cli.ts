/**
 * npm run cert —— 重新生成 HTTPS 证书。
 * 换 Wi-Fi / 换 IP 之后跑一次：npm run cert -- --force
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureCertificate, describeCertificate } from './cert.js';
import { preferredLanAddress, lanAddresses } from './net.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const force = process.argv.includes('--force') || process.argv.includes('-f');
const ips = [...new Set([preferredLanAddress(), ...lanAddresses()])].filter((ip) => ip !== '127.0.0.1');

const info = ensureCertificate({ certsDir: path.join(ROOT, 'certs'), lanIps: ips, force });
console.log(info.created ? '证书已重新生成：' : '证书已存在（加 --force 可强制重新生成）：');
console.log(`  ${info.certPath}`);
console.log(`  ${info.keyPath}`);
console.log('');
console.log(describeCertificate(info));