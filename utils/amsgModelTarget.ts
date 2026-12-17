type Target = 'public' | 'loopback' | 'private' | 'invalid';

function ipv4Target(a: number, b: number): Target {
  if (a === 127) return 'loopback';
  if (a === 0 || a === 10 || a >= 224
    || (a === 100 && b >= 64 && b <= 127)
    || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    || (a === 198 && (b === 18 || b === 19))) return 'private';
  return 'public';
}

// 只按 URL 字面判断，不查询 DNS。URL 会把缩写 IPv4 和映射 IPv6 规范化。
function target(url: string): Target {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return 'invalid';
  }
  if (!/^https?:$/.test(parsed.protocol)) return 'invalid';
  const host = parsed.hostname.replace(/\.+$/, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host === '[::1]') return 'loopback';
  if (host.startsWith('[')) {
    const mapped = /^\[::ffff:([\da-f]+):[\da-f]+\]$/.exec(host);
    if (mapped) {
      const high = parseInt(mapped[1], 16);
      return ipv4Target(high >> 8, high & 255);
    }
    // 未指定地址、旧式 IPv4 兼容地址、唯一本地、链路本地、站点本地和组播。
    if (/^\[::(?:[\da-f]+(?::[\da-f]+)?)?\]$/.test(host)) return 'private';
    const first = parseInt(host.slice(1), 16);
    return (first >= 0xfc00 && first <= 0xfdff) || first >= 0xfe80 ? 'private' : 'public';
  }
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    const [a, b] = host.split('.').map(Number);
    return ipv4Target(a, b);
  }
  if (!host.includes('.') || /(^|\.)(local|lan|internal|intranet|localdomain|corp|home|home\.arpa)$/.test(host)) return 'private';
  return 'public';
}

export const isWorkerReachableUrl = (url: string): boolean => target(url) === 'public';

/** 本机联调时，回环 Worker 可以直接调用本机假模型。 */
export function canSendModelToWorker(modelBaseUrl: string, workerUrl: string): boolean {
  const model = target(modelBaseUrl);
  return model === 'public' || (model === 'loopback' && target(workerUrl) === 'loopback');
}
