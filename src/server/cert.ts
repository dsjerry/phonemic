import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { lanAddresses, preferredLanAddress } from './net.js';

export interface CertInfo {
  certPath: string;
  keyPath: string;
  /** 本次调用是否新生成 */
  created: boolean;
  /** true = openssl 自签名；false = mkcert 签发（iPhone 可信任 mkcert 根证书） */
  selfSigned: boolean;
  /** mkcert 的根证书目录（selfSigned=false 时提供） */
  caRoot?: string;
  sans: string[];
}

interface CertMeta {
  tool: 'mkcert' | 'openssl';
  selfSigned: boolean;
  sans: string[];
  createdAt: string;
}

function sansFor(lanIps: string[]): string[] {
  const host = os.hostname().replace(/\.local$/, '');
  const list = ['localhost', '127.0.0.1', '::1', `${host}.local`, host, ...lanIps];
  return [...new Set(list)];
}

function findMkcert(): string | null {
  try {
    execFileSync('mkcert', ['-version'], { stdio: 'pipe' });
    return 'mkcert';
  } catch {
    return null;
  }
}

function generateWithMkcert(certPath: string, keyPath: string, sans: string[]): string | undefined {
  execFileSync(
    'mkcert',
    ['-cert-file', certPath, '-key-file', keyPath, ...sans],
    { stdio: 'pipe' },
  );
  try {
    return execFileSync('mkcert', ['-CAROOT'], { stdio: 'pipe' }).toString().trim();
  } catch {
    return undefined;
  }
}

function generateSelfSigned(certPath: string, keyPath: string, sans: string[]): void {
  const dns = sans.filter((s) => !/^\d{1,3}(\.\d{1,3}){3}$/.test(s) && s !== '::1');
  const ips = sans.filter((s) => /^\d{1,3}(\.\d{1,3}){3}$/.test(s));
  const cnf = [
    '[req]',
    'distinguished_name = dn',
    'x509_extensions = v3',
    'prompt = no',
    '',
    '[dn]',
    'CN = Phonemic Local',
    '',
    '[v3]',
    'basicConstraints = CA:FALSE',
    'keyUsage = digitalSignature, keyEncipherment',
    'extendedKeyUsage = serverAuth',
    'subjectAltName = @alt',
    '',
    '[alt]',
    ...dns.map((d, i) => `DNS.${i + 1} = ${d}`),
    ...ips.map((ip, i) => `IP.${i + 1} = ${ip}`),
    '',
  ].join('\n');

  const cnfPath = `${certPath}.cnf`;
  fs.writeFileSync(cnfPath, cnf, 'utf8');
  try {
    execFileSync(
      'openssl',
      [
        'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
        '-keyout', keyPath,
        '-out', certPath,
        '-days', '3650',
        '-config', cnfPath,
      ],
      { stdio: 'pipe' },
    );
  } finally {
    fs.rmSync(cnfPath, { force: true });
  }
}

/**
 * 确保 certs 目录下有可用的证书。
 * 有 mkcert 就优先用它（iPhone 装一次根证书后不再报警），否则退回 openssl 自签名。
 */
export function ensureCertificate(opts: {
  certsDir: string;
  lanIps?: string[];
  force?: boolean;
}): CertInfo {
  const certsDir = opts.certsDir;
  const certPath = path.join(certsDir, 'cert.pem');
  const keyPath = path.join(certsDir, 'key.pem');
  const metaPath = path.join(certsDir, 'meta.json');

  const sans = sansFor(opts.lanIps ?? lanAddresses());

  // 已有证书必须覆盖当前要用的全部地址；换了 Wi-Fi / IP 变化后自动重新生成，
  // 否则手机扫码后浏览器会因为证书名字不匹配而拒绝加载
  if (!opts.force && fs.existsSync(certPath) && fs.existsSync(keyPath)) {
    let meta: CertMeta | null = null;
    try {
      meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as CertMeta;
    } catch {
      // 没有 meta 的老证书：无法确认覆盖范围，直接重新生成
    }
    const missing = meta ? sans.filter((s) => !meta!.sans.includes(s)) : sans;
    if (meta && missing.length === 0) {
      const selfSigned = meta.selfSigned;
      let caRoot: string | undefined;
      if (!selfSigned && findMkcert()) {
        try {
          caRoot = execFileSync('mkcert', ['-CAROOT'], { stdio: 'pipe' }).toString().trim();
        } catch {
          caRoot = undefined;
        }
      }
      return { certPath, keyPath, created: false, selfSigned, caRoot, sans: meta.sans };
    }
  }

  fs.mkdirSync(certsDir, { recursive: true });
  fs.rmSync(certPath, { force: true });
  fs.rmSync(keyPath, { force: true });

  const mkcert = findMkcert();
  let selfSigned = true;
  let caRoot: string | undefined;

  if (mkcert) {
    try {
      caRoot = generateWithMkcert(certPath, keyPath, sans);
      selfSigned = false;
    } catch {
      selfSigned = true;
    }
  }
  if (selfSigned) {
    generateSelfSigned(certPath, keyPath, sans);
  }

  const meta: CertMeta = {
    tool: selfSigned ? 'openssl' : 'mkcert',
    selfSigned,
    sans,
    createdAt: new Date().toISOString(),
  };
  fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2));

  return { certPath, keyPath, created: true, selfSigned, caRoot, sans };
}

/** 打印给用户看的证书说明（命令行与 Electron 共用） */
export function describeCertificate(info: CertInfo): string {
  const lines: string[] = [];
  if (info.selfSigned) {
    lines.push('证书：openssl 自签名（certs/cert.pem）');
    lines.push('  · Electron 会自动放行；Chrome 打开 https://localhost 时点「高级 → 继续前往」');
    lines.push('  · iPhone 直接打开会提示「不是私密连接」：点「显示详细信息 → 访问此网站」');
    lines.push('    如果 Safari 仍拒绝使用麦克风，安装 mkcert 后重新生成，并让 iPhone 信任根证书：');
    lines.push('      brew install mkcert && npm run cert -- --force');
    lines.push('    rootCA.pem 的位置用 `mkcert -CAROOT` 查看，AirDrop 到 iPhone 后安装描述文件，');
    lines.push('    再到 设置 → 通用 → 关于本机 → 证书信任设置 里开启完全信任');
  } else {
    lines.push('证书：mkcert 签发（certs/cert.pem）');
    lines.push(`  · 根证书目录：${info.caRoot ?? '未知（运行 mkcert -CAROOT 查看）'}`);
    lines.push('  · iPhone 需安装 rootCA.pem 并在「证书信任设置」里开启完全信任');
  }
  lines.push(`  覆盖的地址：${info.sans.join(', ')}`);
  lines.push('  换 Wi-Fi / 换 IP 后再次启动会自动重新生成；也可以手动执行 npm run cert -- --force');
  return lines.join('\n');
}

export { preferredLanAddress };