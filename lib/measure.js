/**
 * 体积统计（只读）。
 *
 * 只统计、不改任何东西；目录不存在返回零而不是报错。
 * 单个项有 40 万个条目上限，防止异常目录把这一次请求拖死。
 */

import { readdir, lstat } from 'node:fs/promises';
import { join } from 'node:path';

export const MAX_ENTRIES = 400_000;

/**
 * @typedef {{ bytes: number, files: number, dirs: number, mtimeMs: number, truncated: boolean }} Measure
 */

/**
 * 递归统计一个目录。
 * @param {string} root
 * @param {{ maxEntries?: number }} [options]
 * @returns {Promise<Measure & { exists: boolean }>}
 */
export async function measureDir(root, options = {}) {
  const maxEntries = Number.isFinite(options.maxEntries) ? Number(options.maxEntries) : MAX_ENTRIES;
  const result = { exists: false, bytes: 0, files: 0, dirs: 0, mtimeMs: 0, truncated: false };
  let seen = 0;
  /** @type {string[]} */
  let queue = [root];

  while (queue.length > 0) {
    const next = queue.pop();
    /** @type {import('node:fs').Dirent[]} */
    let entries;
    try {
      entries = await readdir(next, { withFileTypes: true });
      result.exists = true;
    } catch {
      continue;
    }
    for (const entry of entries) {
      seen += 1;
      if (seen > maxEntries) {
        result.truncated = true;
        return result;
      }
      const full = join(next, entry.name);
      if (entry.isDirectory()) {
        result.dirs += 1;
        queue.push(full);
        continue;
      }
      try {
        const info = await lstat(full);
        result.files += 1;
        result.bytes += info.size;
        if (info.mtimeMs > result.mtimeMs) result.mtimeMs = info.mtimeMs;
      } catch {
        /* 统计期间被删的条目，忽略 */
      }
    }
  }
  return result;
}

/**
 * 人类可读体积。客户端也有同名实现（两半各自独立，不做共享构建）。
 * @param {number} bytes
 * @returns {string}
 */
export function formatBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return value + ' B';
  const units = ['KB', 'MB', 'GB', 'TB'];
  let size = value / 1024;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return (size >= 100 ? size.toFixed(0) : size >= 10 ? size.toFixed(1) : size.toFixed(2)) + ' ' + units[unit];
}
