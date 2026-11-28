/**
 * 版本比较 + 本机 dsh 版本探测（best-effort）。
 *
 * 版本对不上只在面板顶栏挂一条黄色提示，**不阻止加载** —— 拒绝加载比带病运行更难查。
 */

/**
 * 解析 `1.2.3-rc.4` 这种形状；解析不出来返回 null。
 * @param {string} text
 * @returns {{ major: number, minor: number, patch: number, pre: string[] } | null}
 */
export function parseVersion(text) {
  if (typeof text !== 'string') return null;
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/u.exec(text.trim());
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    pre: match[4] ? match[4].split('.') : [],
  };
}

/**
 * 语义化比较，只看是否满足 `>=` 下限这种简单形态。
 * @param {string} actual
 * @param {string} range
 * @returns {boolean | null} null = 有一边解析不出来，无法判断
 */
export function satisfiesAtLeast(actual, range) {
  const left = parseVersion(actual);
  const right = parseVersion(String(range || '').replace(/^[\^~>=]+/u, ''));
  if (!left || !right) return null;
  if (left.major !== right.major) return left.major > right.major;
  if (left.minor !== right.minor) return left.minor > right.minor;
  if (left.patch !== right.patch) return left.patch > right.patch;
  // 同号：带 pre 的比不带的小；两边都带就逐段比。
  if (left.pre.length === 0) return true;
  if (right.pre.length === 0) return false;
  for (let i = 0; i < Math.max(left.pre.length, right.pre.length); i += 1) {
    const a = left.pre[i];
    const b = right.pre[i];
    if (a === b) continue;
    if (a === undefined) return false;
    if (b === undefined) return true;
    const an = Number(a);
    const bn = Number(b);
    if (Number.isFinite(an) && Number.isFinite(bn)) return an > bn;
    if (Number.isFinite(an)) return false;
    if (Number.isFinite(bn)) return true;
    return a > b;
  }
  return true;
}

import * as nodeFs from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

/**
 * Electron 的 `node:fs` 把 `.asar` 当成目录，`openSync` 会失败。
 * 读原始字节必须走 `original-fs`；纯 node 下没有这个模块，退回 `node:fs`。
 */
function rawFs() {
  try {
    return createRequire(import.meta.url)('original-fs');
  } catch {
    return nodeFs;
  }
}

/**
 * 从 `<exe 目录>/resources/app.asar` 里读应用自己 package.json 的 version。
 *
 * asar 是 pickle 头（16 字节，长度在 12..16）+ JSON 目录 + 对齐后的内容区，
 * 内容的真实偏移 = 对齐后的 `16 + headerLen` **再加上**条目自己的 offset。
 * 读 `/package.json` 这一片就够，不整包解。
 * @returns {string | null}
 */
export function asarCandidates(execPath = process.execPath, argv = process.argv) {
  const out = [];
  const push = (value) => { if (typeof value === 'string' && value !== '') out.push(value); };
  try { push(process.resourcesPath ? join(process.resourcesPath, 'app.asar') : undefined); } catch { /* 忽略 */ }
  // 宿主入口本身就在 <resources>/app.asar/... 里面，从这里切最稳（execPath 未必是应用的 exe）。
  for (const arg of [argv && argv[1], argv && argv[0]]) {
    if (typeof arg !== 'string') continue;
    const hit = /^(.*[\\/]resources)[\\/]app\.asar[\\/]/u.exec(arg);
    if (hit) push(join(hit[1], 'app.asar'));
  }
  if (typeof execPath === 'string' && execPath !== '') push(join(dirname(execPath), 'resources', 'app.asar'));
  return out;
}

export function readAsarVersion(execPath = process.execPath) {
  try {
    const raw = rawFs();
    const candidates = asarCandidates(execPath);
    const asar = candidates.find((file) => raw.existsSync(file) && raw.statSync(file).size > 32);
    if (asar === undefined) return null;
    const fd = raw.openSync(asar, 'r');
    const { readSync, closeSync } = raw;
    try {
      const head = Buffer.alloc(16);
      readSync(fd, head, 0, 16, 0);
      const headerLen = head.readUInt32LE(12);
      if (!headerLen || headerLen > 64 * 1024 * 1024) return null;
      const headerBuf = Buffer.alloc(headerLen);
      readSync(fd, headerBuf, 0, headerLen, 16);
      const root = JSON.parse(headerBuf.toString('utf8'));
      const entry = root && root.files ? root.files['package.json'] : undefined;
      if (!entry || typeof entry.size !== 'number' || entry.size > 1024 * 1024) return null;
      const base = 16 + headerLen + ((4 - (headerLen % 4)) % 4);
      const body = Buffer.alloc(entry.size);
      readSync(fd, body, 0, entry.size, base + Number(entry.offset || 0));
      const manifest = JSON.parse(body.toString('utf8'));
      const version = manifest && manifest.version;
      return typeof version === 'string' && parseVersion(version) ? version : null;
    } finally {
      closeSync(fd);
    }
  } catch {
    return null;
  }
}

/** 探测用的路径事实，进诊断页好对账。 */
export function versionProbeFacts() {
  try {
    return { execPath: process.execPath, argv1: process.argv && process.argv[1], candidates: asarCandidates() };
  } catch {
    return {};
  }
}

/**
 * 探测本机 dsh 版本。探不到就返回 null，由调用方当作"未验证"处理。
 * @returns {string | null}
 */
export function detectDshVersion() {
  for (const key of ['DSH_VERSION', 'DSH_BUILD_VERSION', 'DSH_APP_VERSION']) {
    const value = process.env[key];
    if (typeof value === 'string' && parseVersion(value)) return value.trim();
  }
  return readAsarVersion();
}
