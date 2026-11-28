/**
 * 选执行体：优先 PowerShell 7（`pwsh`），找不到或跑不起来才回退 Windows PowerShell 5.1。
 *
 * 为什么还要"跑一下"：Store 版的 `WindowsApps\\pwsh.exe` 是执行别名（reparse point），
 * `existsSync` 会是 false，但 CreateProcess 能起。所以候选要**实测 exit 0** 才算数。
 * 解析顺序：显式配置 → PATH 里的 pwsh → 常见安装位置 → `powershell.exe`。
 */

import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, delimiter } from 'node:path';

const CACHE = { resolved: null };

/** 把 MSYS 风格路径（`/c/...`）换成 Windows 形式，node 才 stat 得到。 */
function toWindowsPath(value) {
  const text = String(value || '');
  const drive = /^\/([a-z])\//iu.exec(text);
  const fixed = drive ? drive[1].toUpperCase() + ':\\' + text.slice(3) : text;
  return fixed.replace(/\//gu, '\\');
}

/** @returns {string[]} */
function pwshCandidates() {
  const out = [];
  const pathVar = String(process.env.PATH || '');
  for (const dir of pathVar.split(delimiter)) {
    if (!dir) continue;
    out.push(join(toWindowsPath(dir), 'pwsh.exe'));
  }
  const local = process.env.LOCALAPPDATA || '';
  const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
  if (local) out.push(join(local, 'Microsoft', 'WindowsApps', 'pwsh.exe'));
  out.push(join(programFiles, 'PowerShell', '7', 'pwsh.exe'), join(programFiles, 'PowerShell', '7-preview', 'pwsh.exe'));
  return out;
}

/**
 * 这个路径真能跑吗？别名要跑一次才知道。
 * @param {string} file
 * @returns {boolean}
 */
function runnable(file) {
  try {
    const probe = spawnSync(file, ['-NoProfile', '-NonInteractive', '-Command', 'exit 0'], {
      timeout: 8000,
      windowsHide: true,
      stdio: 'ignore',
    });
    return probe.status === 0;
  } catch {
    return false;
  }
}

/**
 * 让 shell 自报真实可执行文件（别名会指向 WindowsApps 包目录）。
 * @param {string} file
 * @returns {string | null}
 */
function realExePath(file) {
  try {
    const probe = spawnSync(file, ['-NoProfile', '-NonInteractive', '-Command', '(Get-Process -Id $PID).Path'], {
      timeout: 8000,
      windowsHide: true,
      encoding: 'utf8',
    });
    const lines = String(probe.stdout || '').split(/\r?\n/u).filter(Boolean);
    const line = lines.length > 0 ? lines[lines.length - 1].trim() : '';
    return line && existsSync(line) ? line : null;
  } catch {
    return null;
  }
}

/**
 * @returns {string | null}
 */
export function findPwsh() {
  for (const candidate of pwshCandidates()) {
    try {
      if (!existsSync(candidate) && !/windowsapps/iu.test(candidate)) continue;
      if (runnable(candidate)) return candidate;
    } catch { /* 忽略 */ }
  }
  return null;
}

/**
 * @param {string} [override] 显式指定（插件配置 shellPath）
 * @returns {{ path: string, pwsh7: boolean, source: 'config' | 'pwsh7' | 'fallback' }}
 */
export function resolveShell(override) {
  if (CACHE.resolved && !override) return CACHE.resolved;
  let result;
  if (typeof override === 'string' && override !== '' && runnable(override)) {
    result = { path: override, pwsh7: isPwsh(override), source: 'config' };
  } else {
    const found = findPwsh();
    if (found) {
      // WindowsApps 下是执行别名：WMI Create 对它返回 rc=8，而且它会拉起 Windows Terminal。
      const real = /[\\/]WindowsApps[\\/]/iu.test(found) ? realExePath(found) : null;
      result = real ? { path: real, pwsh7: true, source: 'pwsh7-real' } : { path: found, pwsh7: true, source: 'pwsh7' };
    } else {
      result = { path: 'powershell.exe', pwsh7: false, source: 'fallback' };
    }
  }
  CACHE.resolved = result;
  return result;
}

/**
 * @param {string} file
 * @returns {boolean}
 */
export function isPwsh(file) {
  // 路径分隔符两种都认：CI 在 Linux 上跑，Windows 路径的 basename 不会被切开。
  const base = String(file).split(/[\\/]/u).pop() || '';
  return /^pwsh(\.exe)?$/iu.test(base);
}

/** 两种壳都认的隐藏参数：别弹控制台窗口。 */
export const HIDDEN_ARGS = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden'];
