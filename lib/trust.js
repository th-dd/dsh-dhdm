/**
 * 请求信任判断（纯函数，便于单测）。
 *
 * 真正的防线是**自定义头** `x-dhdm: 1`：跨源网页想带它必须先过 CORS preflight，
 * 而本插件不答 preflight —— 浏览器根本不会把真请求发出去。
 *
 * 所以这里**不强求 Origin**：桌面壳的 `dsh-app://` 页面连 POST 都不带 Origin、
 * 也不带 `Sec-Fetch-Site`，强求只会把自家按钮全挡成 403（上游实测）。
 * 剩下两条只是加固。
 */

export const HEADER_MARK = 'x-dhdm';

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '0.0.0.0', '::1', '[::1]']);

/**
 * 这个请求能不能当成本界面发来的？
 * @param {import('node:http').IncomingMessage} req
 * @param {string} serverOrigin 服务端自报的 origin（拿不到时传 ''）
 * @returns {{ ok: boolean, reason: string }}
 */
export function trustCheck(req, serverOrigin) {
  const headers = req && req.headers ? req.headers : {};
  if (headers[HEADER_MARK] !== '1') return { ok: false, reason: 'missing-mark' };

  const site = headers['sec-fetch-site'];
  if (typeof site === 'string' && site === 'cross-site') return { ok: false, reason: 'site:cross-site' };

  const origin = headers.origin;
  const hasOrigin = typeof origin === 'string' && origin !== '';
  if (!hasOrigin) return { ok: true, reason: 'no-origin' };

  let asked;
  try {
    asked = new URL(origin);
  } catch {
    return { ok: false, reason: 'bad-origin' };
  }

  // 桌面壳的页面协议。外部网页伪造不出来。
  if (asked.protocol === 'dsh-app:') return { ok: true };

  if (!serverOrigin) return { ok: false, reason: 'no-server-origin' };
  let base;
  try {
    base = new URL(serverOrigin);
  } catch {
    return { ok: false, reason: 'bad-server-origin' };
  }
  if (asked.protocol !== base.protocol) return { ok: false, reason: 'proto-mismatch' };
  if (asked.port !== base.port) return { ok: false, reason: 'port-mismatch' };
  if (asked.hostname === base.hostname) return { ok: true };
  // 监听在 0.0.0.0 时页面实际拿的是 127.0.0.1 或 localhost：同机同端口算同源。
  if (LOOPBACK.has(asked.hostname) && LOOPBACK.has(base.hostname)) return { ok: true };
  return { ok: false, reason: 'host-mismatch' };
}

/**
 * @param {import('node:http').IncomingMessage} req
 * @param {string} serverOrigin
 * @returns {boolean}
 */
export function isTrusted(req, serverOrigin) {
  return trustCheck(req, serverOrigin).ok;
}
