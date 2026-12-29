/**
 * DHDM · DSH 桌面端管理 —— 宿主半。
 *
 * 一句话：给面板提供「重启宿主」「量体积 / 清缓存」「读上次重启日志」「诊断导出」这几个动作。
 *
 * 为什么要在插件里做重启：
 *   改插件、改 client.js、改 profile 配置之后，DSH 要重载才生效。以前只能关窗口再找快捷方式。
 *   这里把它变成一次点击 —— 但默认保守：目标进程显式探测，探测不到就拒绝，绝不按名字猜。
 *
 * 能力面（写清楚，很小）：
 *   GET  /dhdm/status        只读：宿主 pid / 平台 / 版本闸 / 上次重启报告
 *   GET  /dhdm/bundle-ready  只读：现在刷新安不安全（bundle 基线 + 语法干跑）
 *   POST /dhdm/restart       动作：dry-run 只回报；否则起脱离宿主的 helper 去「停 + 拉」
 *   POST /dhdm/abort         动作：撤回一次还没执行的排程，写 aborted 报告
 *   GET  /dhdm/sizes         只读：三项分列体积与最后修改时间（sessions 只统计）
 *   POST /dhdm/clean         动作：先出预览清单（dryRun），确认后进回收站
 *   GET  /dhdm/logs          只读：last.json 与 helper.log 尾部
 *   GET  /dhdm/diagnostics   只读：可导出的诊断快照（不含凭据）
 *
 * 红线：
 *   · 只接受同源请求，并且要求自定义头 x-dhdm: 1（跨源会先撞 preflight → 不答 → 打不进来）；
 *   · 响应里不放任何凭据；
 *   · 进程树清理、回收站删除都交给独立脚本，不让本进程死在中途。
 */

import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync, appendFileSync, readdirSync, openSync, closeSync } from 'node:fs';
import { rm } from 'node:fs/promises';

import { HEADER_MARK, trustCheck } from './lib/trust.js';
import { buildPlan, CLEANABLE, TRACKED, isCleanable } from './lib/plan.js';
import { measureDir, formatBytes } from './lib/measure.js';
import { detectDshVersion, satisfiesAtLeast, versionProbeFacts } from './lib/version.js';
import { resolveShell, HIDDEN_ARGS } from './lib/shell.js';

export const name = 'dsh-dhdm';
export const inject = [];

const PREFIX = '/dhdm';
const ROUTE_STATUS = PREFIX + '/status';
const ROUTE_BUNDLE = PREFIX + '/bundle-ready';
const ROUTE_RESTART = PREFIX + '/restart';
const ROUTE_ABORT = PREFIX + '/abort';
const ROUTE_SIZES = PREFIX + '/sizes';
const ROUTE_CLEAN = PREFIX + '/clean';
const ROUTE_LOGS = PREFIX + '/logs';
const ROUTE_DIAGNOSTICS = PREFIX + '/diagnostics';
const ROUTE_DIAG = PREFIX + '/diag';
const ROUTE_UNINSTALL = PREFIX + '/uninstall';

const MAX_BODY = 8 * 1024;
const HELPER_WAIT_MS = 20_000;

/** 状态目录：与其它自建插件同口径（~/.dsh/<pkg>/）。 */
function dshHome() {
  return process.env.DSH_HOME || join(homedir(), '.dsh');
}

function stateDir() {
  return join(dshHome(), 'dhdm');
}

function readJson(file) {
  try {
    if (!existsSync(file)) return undefined;
    // PowerShell 5.1 的 `-Encoding UTF8` 会写 BOM，JSON.parse 遇到它会直接抛。
    return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/u, ''));
  } catch {
    return undefined;
  }
}

function writeJson(file, value) {
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(value, null, 2), 'utf8');
    return true;
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------ 响应小工具 */

function json(res, code, payload) {
  const body = JSON.stringify(payload);
  res.statusCode = code;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.setHeader('x-content-type-options', 'nosniff');
  res.end(body);
}

function methodOf(req) {
  return String(req.method || 'GET').toUpperCase();
}

function serverOriginOf(webServer) {
  try {
    return webServer.getOrigin();
  } catch {
    return '';
  }
}

/**
 * 统一的信任闸：不过就 403，调用方直接返回。
 * @returns {boolean}
 */
function gate(req, res, webServer) {
  const trust = trustCheck(req, serverOriginOf(webServer));
  if (!trust.ok) {
    json(res, 403, { ok: false, error: 'forbidden', reason: trust.reason });
    return false;
  }
  return true;
}

/**
 * 取 composition 的 `connection` 服务：用 `get` 拿，不清空注入表，
 * 旧宿主没有这个服务时返回 undefined。
 */
function connectionOf(ctx) {
  try {
    if (typeof ctx.get === 'function') return ctx.get('connection');
    return ctx.connection;
  } catch {
    return undefined;
  }
}

/** 准入判决留痕（出问题只看一瓶日志，不用开 CDP）。 */
function logAdmit(req, rejection) {
  try {
    const line = [
      new Date().toISOString(),
      req.method,
      req.url,
      rejection === undefined ? 'pass' : String(rejection),
      'origin=' + (req.headers.origin || '-'),
      'mark=' + (req.headers[HEADER_MARK] || '-'),
      'cookie=' + (req.headers.cookie ? 'y' : 'n'),
    ].join(' ');
    appendFileSync(join(dshHome(), 'dhdm', 'admit.log'), line + '\n');
  } catch {
    /* 留痕失败不影响准入 */
  }
}

/**
 * 宿主准入闸：先问 composition 的 `connection` 服务（Host/Origin 栅栏 +
 * 浏览器凭据），过了再走自有的 `x-dhdm` 头闸。旧宿主还没有这个服务时
 * 只用自有闸——所以这里读不到 `connection` 不算错。
 * 0.4 起接口从 `requestRejection(req)` 换成 `admit(req)`（返回 peer 或
 * `{ rejection: 401|403|503 }`）；两者都试，兼容 0.3 与 0.4。
 * @returns {boolean} 放行 true；被拒时响应已写好
 */
function admit(ctx, req, res, webServer) {
  const connection = connectionOf(ctx);
  let rejection;
  if (connection && typeof connection.admit === 'function') {
    try {
      const admission = connection.admit(req);
      if (admission && typeof admission === 'object' && admission.rejection !== undefined) {
        rejection = admission.rejection;
      }
    } catch {
      rejection = undefined;
    }
  } else if (connection && typeof connection.requestRejection === 'function') {
    try {
      rejection = connection.requestRejection(req);
    } catch {
      rejection = undefined;
    }
  }
  logAdmit(req, rejection);
  if (rejection !== undefined) {
    json(res, rejection, { ok: false, error: 'forbidden', reason: 'connection' });
    return false;
  }
  return gate(req, res, webServer);
}

/** @returns {Promise<object>} */
async function readBody(req) {
  return await new Promise((resolve) => {
    let size = 0;
    /** @type {Buffer[]} */
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        chunks.length = 0;
        resolve({});
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        resolve(parsed && typeof parsed === 'object' ? parsed : {});
      } catch {
        resolve({});
      }
    });
    req.on('error', () => resolve({}));
  });
}

/* ------------------------------------------------------------ 版本闸 */

const MIN_DSH = '0.3.0-rc.4';

function versionFacts() {
  const actual = detectDshVersion();
  const ok = actual === null ? null : satisfiesAtLeast(actual, MIN_DSH);
  return { actual, minimum: MIN_DSH, ok };
}

/* ------------------------------------------------------------ 重启 */

function spawnHelper(info) {
  const script = fileURLToPath(new URL('./lib/relaunch.ps1', import.meta.url));
  try { mkdirSync(info.stateDir, { recursive: true }); } catch { /* 写报告时还会再试 */ }

  const shell = resolveShell(info.shellPath);
  const psArgs = [
    ...HIDDEN_ARGS,
    '-File', script,
    '-CallerPid', String(info.callerPid),
    '-StateDir', info.stateDir,
    '-DelaySeconds', String(info.delaySeconds),
  ];
  if (info.debugPort > 0) psArgs.push('-DebugPort', String(info.debugPort));
  if (info.dryRun) psArgs.push('-DryRun');

  // 不再套 cmd /c start /b：helper 自己会用 WMI 把自己交接出进程树，
  // 所以这里直接起 shell 就行 —— 少一层 cmd 也就少一次控制台窗口。
  // 第一阶段的 stdout/stderr 直接接到文件：进程 detach 之后父进程的管道会断，但继承的文件句柄不会。
  const spawnLog = join(info.stateDir, 'spawn.log');
  let fd;
  try {
    // 别让它无限长：超过 256 KB 就重开。
    if (existsSync(spawnLog) && statSync(spawnLog).size > 256 * 1024) writeFileSync(spawnLog, '', 'utf8');
    fd = openSync(spawnLog, 'a');
  } catch { fd = undefined; }
  // **不要 detached**：实测（pwsh 7.7）detached + windowsHide + 控制台程序会
  // 起得来（有 pid）、却一行都不执行。脱离进程树由 helper 自己的 WMI 交接负责。
  const child = spawn(shell.path, psArgs, {
    detached: false,
    stdio: fd === undefined ? 'ignore' : ['ignore', fd, fd],
    windowsHide: true,
    cwd: info.stateDir,
    env: { ...process.env, DSH_DHDM: String(info.id) },
  });
  child.unref();
  if (fd !== undefined) { try { closeSync(fd); } catch { /* 已继承，关掉本地句柄不影响子进程 */ } }
  return child.pid;
}

/**
 * 等一份"能作数"的报告。
 *
 * 两个坑都在这里收着：
 *   · PowerShell 的 `at` 是 7 位小数，`Date.parse` 判 NaN —— 所以用文件 mtime 判新鲜度；
 *   · helper 会先写一条 `armed` 再写结论，光看"文件变新"会拿到 armed —— 所以还要按 state 过滤。
 */
/**
 * dry-run 专用：不起 cmd 包装，直接跑 helper 并等它退出。
 * 反正 dry-run 不需要活过宿主，前台跑更确定（还能拿到退出码）。
 * @returns {Promise<{ code: number | null, error: string | null }>}
 */
function runDryRunHelper(info) {
  const script = fileURLToPath(new URL('./lib/relaunch.ps1', import.meta.url));
  try { mkdirSync(info.stateDir, { recursive: true }); } catch { /* 忽略 */ }
  return new Promise((resolve) => {
    let settled = false;
    const done = (value) => { if (!settled) { settled = true; resolve(value); } };
    let child;
    let out = '';
    let err = '';
    try {
      const shell = resolveShell(info.shellPath);
      child = spawn(shell.path, [...HIDDEN_ARGS,
        '-File', script, '-CallerPid', String(info.callerPid), '-StateDir', info.stateDir,
        '-DelaySeconds', '0', '-DryRun'], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, cwd: info.stateDir });
    } catch (error) {
      done({ code: null, error: String(error && error.message ? error.message : error), out, err });
      return;
    }
    child.stdout?.on('data', (chunk) => { out += chunk.toString(); });
    child.stderr?.on('data', (chunk) => { err += chunk.toString(); });
    child.on('error', (error) => done({ code: null, error: String(error && error.message ? error.message : error), out, err }));
    child.on('close', (code) => done({ code, error: null, out, err }));
    setTimeout(() => done({ code: null, error: 'timeout', out, err }), 20_000);
  });
}

async function waitForReport(file, sinceMs, timeoutMs, accept) {
  const ok = typeof accept === 'function' ? accept : () => true;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if (existsSync(file) && statSync(file).mtimeMs >= sinceMs) {
        const report = readJson(file);
        if (report && ok(report)) return report;
      }
    } catch { /* 读不到就再等 */ }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  return readJson(file);
}

/* ------------------------------------------------------------ bundle 健康 */

function bundleBaseline(getClientModules) {
  const cm = getClientModules();
  if (!cm || typeof cm.artifactBaseline !== 'function') return { known: false };
  try {
    const base = cm.artifactBaseline(name);
    if (!base || !base.path) return { known: false };
    const info = statSync(base.path);
    const changed = info.mtimeMs !== base.mtimeMs || info.ctimeMs !== base.ctimeMs || info.size !== base.size;
    return { known: true, changed, path: base.path };
  } catch {
    return { known: true, changed: true, path: null };
  }
}

async function bundleSyntax(getClientModules) {
  const cm = getClientModules();
  if (!cm || typeof cm.graph !== 'function' || typeof cm.fetchBundle !== 'function') return 'skipped';
  try {
    const graph = cm.graph();
    const entry = graph && Array.isArray(graph.entries) ? graph.entries.find((item) => item && item.id === name) : null;
    if (!entry || !entry.rev) return 'no-entry';
    const url = 'http://dsh-dhdm.local/plugins/??' + encodeURIComponent(name) + '/client.js&rev=' + entry.rev;
    const res = await cm.fetchBundle(new Request(url));
    if (!res || !res.ok) return 'fetch-failed';
    const text = await res.text();
    if (!text || text.length < 200) return 'too-short';
    try {
      new Function(text);
      return 'ok';
    } catch {
      return 'syntax-error';
    }
  } catch {
    return 'check-failed';
  }
}

/* ------------------------------------------------------------ 体积 */

const SIZE_LABEL = { cache: 'cache', attachments: 'attachments', sessions: 'sessions' };

function trackedPath(key) {
  const home = dshHome();
  if (key === 'cache') return join(home, 'cache');
  if (key === 'attachments') return join(home, 'attachments');
  if (key === 'sessions') return join(home, 'sessions');
  return join(home, key);
}

async function measureAll() {
  const items = [];
  for (const key of TRACKED) {
    const path = trackedPath(key);
    const measured = await measureDir(path, { maxEntries: 200_000 });
    items.push({
      key,
      label: SIZE_LABEL[key],
      path,
      exists: measured.exists,
      bytes: measured.bytes,
      human: formatBytes(measured.bytes),
      files: measured.files,
      mtime: measured.mtimeMs > 0 ? new Date(measured.mtimeMs).toISOString() : null,
      truncated: measured.truncated,
      cleanable: isCleanable(key),
    });
  }
  return items;
}

async function runRecycle(targets, dir) {
  const listFile = join(dir, 'recycle-list.json');
  const reportFile = join(dir, 'recycle-report.json');
  try { mkdirSync(dir, { recursive: true }); } catch { /* 下面写文件会报 */ }
  if (existsSync(reportFile)) { try { await rm(reportFile); } catch { /* 忽略 */ } }
  writeFileSync(listFile, JSON.stringify(targets, null, 2), 'utf8');

  const script = fileURLToPath(new URL('./lib/recycle.ps1', import.meta.url));
  const child = spawn('cmd.exe', ['/c', 'start', '', '/b', 'powershell.exe',
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', script, '-ListFile', listFile, '-ReportFile', reportFile,
  ], { detached: true, stdio: 'ignore', windowsHide: true, cwd: dir });

  const deadline = Date.now() + HELPER_WAIT_MS;
  while (Date.now() < deadline) {
    if (existsSync(reportFile)) {
      const report = readJson(reportFile);
      if (report) return report;
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  try { child.unref(); } catch { /* 忽略 */ }
  return { ok: false, error: 'timeout' };
}


/* ------------------------------------------------------------ 给 agent 的工具 */

/**
 * 从应用自己的安装目录取 `@deepseek-ai/dsh-tools`。
 *
 * 我们在 profile 里，裸名解析不到应用内的包；宿主入口就在 asar 里，
 * 拿它当基准 resolve，再交给 Electron 的 asar 感知 require。
 */
function loadToolsModule() {
  try {
    const base = (process.argv && process.argv[1]) || import.meta.url;
    const req = createRequire(base);
    return req('@deepseek-ai/dsh-tools');
  } catch (error) {
    return { error: String((error && error.message) || error) };
  }
}

/* ------------------------------------------------------------ 路由 */

export function apply(ctx, config = {}) {
  const dir = stateDir();
  try {
    writeFileSync(join(dir, 'admit.log'), '');
  } catch {
    /* 清不掉就追加，不影响准入 */
  }
  const shellPath = typeof config.shellPath === 'string' ? config.shellPath : undefined;
  /** 正在排程/等待的那次重启（防连点）。进程重启后自然清空。 */
  let inFlight = null;
  const startedAt = Date.now();

  const restartSupported = process.platform === 'win32';
  /** 浏览器半失败时自己 POST 回来的错误，供宿主侧读。 */
  let clientErrors = [];
  let debugFacts = null;

  function statusPayload() {
    const last = readJson(join(dir, 'last.json'));
    const pending = readJson(join(dir, 'pending.json'));
    return {
      ok: true,
      dhdm: {
        version: 1,
        pid: process.pid,
        platform: process.platform,
        uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
        stateDir: dir,
        dshHome: dshHome(),
        versionGate: versionFacts(),
        shell: (() => { const s = resolveShell(shellPath); return { name: s.path.split(/[\\/]/u).pop(), pwsh7: s.pwsh7, source: s.source }; })(),
        coexist: {
          restartDock: existsSync(join(dshHome(), 'dsh-restart-dock')),
        },
      },
      restart: {
        supported: restartSupported,
        inFlight: inFlight !== null,
        last: last ?? null,
        pending: pending ?? null,
      },
      sizes: { items: TRACKED.map((key) => ({ key, cleanable: isCleanable(key) })) },
    };
  }

  async function onStatus(req, res, webServer) {
    if (methodOf(req) !== 'GET') return json(res, 405, { ok: false, error: 'method-not-allowed' });
    if (!admit(ctx, req, res, webServer)) return undefined;
    return json(res, 200, statusPayload());
  }

  async function onBundleReady(req, res, webServer, getClientModules) {
    if (methodOf(req) !== 'GET') return json(res, 405, { ok: false, error: 'method-not-allowed' });
    if (!admit(ctx, req, res, webServer)) return undefined;
    const baseline = bundleBaseline(getClientModules);
    if (!baseline.known) return json(res, 200, { ok: true, ready: true, detail: 'no-baseline' });
    if (!baseline.changed) return json(res, 200, { ok: true, ready: true, detail: 'stable', syntax: 'skipped' });
    const syntax = await bundleSyntax(getClientModules);
    return json(res, 200, {
      ok: true,
      ready: syntax === 'ok' || syntax === 'skipped',
      detail: syntax === 'ok' ? 'rebuilt' : 'rebuilding',
      syntax,
    });
  }

  async function onRestart(req, res, webServer) {
    if (methodOf(req) !== 'POST') return json(res, 405, { ok: false, error: 'method-not-allowed' });
    if (!admit(ctx, req, res, webServer)) return undefined;
    if (!restartSupported) {
      return json(res, 501, { ok: false, error: 'unsupported-platform', detail: '首版只实现了 Windows 的重启；刷新在任何平台都能用。' });
    }

    const body = await readBody(req);
    const dryRun = body.dryRun === true;
    const delaySeconds = Number.isFinite(body.delaySeconds) ? Math.max(0, Math.min(600, Number(body.delaySeconds))) : 2;
    const debugPort = Number.isFinite(body.debugPort) ? Math.max(0, Math.min(65535, Number(body.debugPort))) : 0;

    // 防连点，但必须会过期：helper 可能卡在杀进程那一步，宿主还活着，标记不能永远卡着。
    const STALE_MS = (delaySeconds + 120) * 1000;
    if (inFlight && Date.now() - inFlight.startedAtMs < STALE_MS && body.force !== true) {
      return json(res, 409, {
        ok: false,
        error: 'already-scheduled',
        detail: '已经有一次重启在路上了，别连点。',
        inFlight: { id: inFlight.id, helperPid: inFlight.helperPid },
      });
    }
    inFlight = null;

    const id = 'dhdm-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
    const record = {
      id,
      at: new Date().toISOString(),
      callerPid: process.pid,
      hostPid: process.pid,
      delaySeconds,
      debugPort,
      dryRun,
      requestedBy: String(req.headers.origin || ''),
    };

    const since = Date.now() - 1;
    if (!dryRun) writeJson(join(dir, 'pending.json'), record);

    if (dryRun) {
      const outcome = await runDryRunHelper({ callerPid: process.pid, stateDir: dir, shellPath });
      const report = await waitForReport(join(dir, 'last.json'), since, 3_000,
        (row) => row.state === 'dry-run' || row.state === 'failed');
      if (report && report.state === 'dry-run') return json(res, 200, { ok: true, dryRun: true, report });
      return json(res, 200, {
        ok: true,
        dryRun: true,
        report: report ?? null,
        exitCode: outcome.code,
        spawnError: outcome.error,
        stdout: String(outcome.out || '').slice(-800),
        stderr: String(outcome.err || '').slice(-800),
        detail: 'dry-run 没有产出 dry-run 报告',
      });
    }

    let helperPid;
    try {
      helperPid = spawnHelper({ id, callerPid: process.pid, stateDir: dir, delaySeconds, debugPort, dryRun, shellPath });
    } catch (error) {
      const detail = String(error && error.message ? error.message : error);
      writeJson(join(dir, 'last.json'), { ok: false, state: 'failed', at: new Date().toISOString(), id, detail });
      return json(res, 500, { ok: false, error: 'spawn-failed', detail });
    }

    inFlight = { id, helperPid, at: record.at, startedAtMs: Date.now() };
    writeJson(join(dir, 'pending.json'), { ...record, helperPid });
    return json(res, 202, {
      ok: true,
      id,
      helperPid,
      delaySeconds,
      debugPort,
      detail: '已排程：约 2 秒后宿主会停下并重新拉起，界面会断开几秒。',
    });
  }

  async function onAbort(req, res, webServer) {
    if (methodOf(req) !== 'POST') return json(res, 405, { ok: false, error: 'method-not-allowed' });
    if (!admit(ctx, req, res, webServer)) return undefined;
    // 撤回发生在界面的倒计时里（还没 POST 过来）时也要留痕 —— 否则日志看不出这次被撤过。
    const pending = readJson(join(dir, 'pending.json'));
    const report = {
      ok: false,
      state: 'aborted',
      at: new Date().toISOString(),
      id: pending ? (pending.id ?? null) : null,
      targetPid: pending ? (Number(pending.hostPid) || 0) : 0,
      detail: pending ? '撤回了排程，进程没有被停。' : '撤回了倒计时，还没排程。',
    };
    writeJson(join(dir, 'last.json'), report);
    try { writeFileSync(join(dir, 'pending.json'), 'null', 'utf8'); } catch { /* 忽略 */ }
    inFlight = null;
    return json(res, 200, { ok: true, pending: pending !== undefined, report });
  }

  async function onSizes(req, res, webServer) {
    if (methodOf(req) !== 'GET') return json(res, 405, { ok: false, error: 'method-not-allowed' });
    if (!admit(ctx, req, res, webServer)) return undefined;
    const started = Date.now();
    const items = await measureAll();
    return json(res, 200, { ok: true, elapsedMs: Date.now() - started, items });
  }

  async function onClean(req, res, webServer) {
    if (methodOf(req) !== 'POST') return json(res, 405, { ok: false, error: 'method-not-allowed' });
    if (!admit(ctx, req, res, webServer)) return undefined;
    const body = await readBody(req);
    const selected = (Array.isArray(body.items) ? body.items : []).filter(isCleanable);
    if (selected.length === 0) return json(res, 400, { ok: false, error: 'nothing-selected' });

    const candidates = (await measureAll())
      .filter((item) => item.cleanable)
      .map((item) => ({ key: item.key, path: item.path, bytes: item.bytes, files: item.files }));
    const plan = buildPlan(candidates, selected);

    if (body.dryRun === true || body.preview === true) {
      return json(res, 200, {
        ok: true,
        preview: true,
        plan: {
          delete: plan.delete.map((item) => ({ key: item.key, human: formatBytes(item.bytes), files: item.files })),
          longPath: plan.longPath.map((item) => item.key),
          unknown: plan.unknown,
          bytes: plan.bytes,
          human: formatBytes(plan.bytes),
          files: plan.files,
        },
      });
    }

    const targets = plan.delete.map((item) => ({ path: item.path, files: item.files, key: item.key }));
    if (targets.length === 0) {
      return json(res, 200, { ok: true, preview: false, plan: { longPath: plan.longPath.map((item) => item.key), unknown: plan.unknown }, report: null, detail: '没有可删的项（可能路径过长）' });
    }

    // 启动快捷方式只留最近 5 个。
    try {
      const links = readdirSync(dir).filter((file) => file.endsWith('.lnk')).sort();
      for (const old of links.slice(0, Math.max(0, links.length - 5))) {
        try { await rm(join(dir, old)); } catch { /* 忽略 */ }
      }
    } catch { /* 忽略 */ }

    const report = await runRecycle(targets, dir);
    return json(res, 200, {
      ok: report && report.failed === 0,
      preview: false,
      plan: { longPath: plan.longPath.map((item) => item.key), unknown: plan.unknown },
      report,
    });
  }

  async function onLogs(req, res, webServer) {
    if (methodOf(req) !== 'GET') return json(res, 405, { ok: false, error: 'method-not-allowed' });
    if (!admit(ctx, req, res, webServer)) return undefined;
    const last = readJson(join(dir, 'last.json'));
    /** @type {string[]} */
    let lines = [];
    try {
      const text = readFileSync(join(dir, 'helper.log'), 'utf8').replace(/^\uFEFF/u, '');
      lines = text.split(/\r?\n/u).filter(Boolean).map((line) => line.replace(/^\uFEFF/u, '')).slice(-200);
    } catch {
      lines = [];
    }
    const launch = (() => {
      try {
        return readdirSync(dir).filter((file) => file.endsWith('.lnk')).slice(-5);
      } catch {
        return [];
      }
    })();
    return json(res, 200, { ok: true, last: last ?? null, lines, links: launch, stateDir: dir });
  }

  async function onDiag(req, res, webServer, getClientModules) {
    if (!admit(ctx, req, res, webServer)) return undefined;
    const method = methodOf(req);
    if (method === 'POST') {
      const body = await readBody(req);
      clientErrors = [...clientErrors.slice(-9), { at: new Date().toISOString(), where: String(body.where || ''), error: String(body.error || '') }];
      return json(res, 200, { ok: true });
    }
    if (method !== 'GET') return json(res, 405, { ok: false, error: 'method-not-allowed' });
    const cm = getClientModules();
    const facts = { graph: null, entry: null, baseline: null, bundle: null, moduleKeys: [] };
    try { facts.moduleKeys = Object.keys(cm || {}); } catch { /* 忽略 */ }
    try {
      const graph = cm && typeof cm.graph === 'function' ? cm.graph() : null;
      facts.graph = graph ? { entries: (graph.entries || []).map((row) => ({ id: row.id, rev: row.rev })) } : null;
      facts.entry = facts.graph ? facts.graph.entries.find((row) => row.id === name) || null : null;
    } catch (error) { facts.graphError = String(error); }
    try { facts.baseline = cm && typeof cm.artifactBaseline === 'function' ? cm.artifactBaseline(name) || null : null; } catch { /* 忽略 */ }
    if (facts.baseline && facts.baseline.path) {
      try { facts.baseline.path = facts.baseline.path.replace(/\\/gu, '/').split('/node_modules/').pop(); } catch { /* 忽略 */ }
    }
    facts.bundle = await bundleSyntax(getClientModules);
    facts.versionProbe = versionProbeFacts();
    return json(res, 200, { ok: true, clientErrors, debugFacts, facts });
  }

  async function onUninstall(req, res, webServer) {
    if (methodOf(req) !== 'POST') return json(res, 405, { ok: false, error: 'method-not-allowed' });
    if (!admit(ctx, req, res, webServer)) return undefined;
    // 命令随包卸载自动摘除（owner 卸载即摘除），这里只清自己留下的状态目录。
    writeJson(join(dir, 'last.json'), {
      ok: true,
      state: 'uninstalled',
      at: new Date().toISOString(),
      detail: '已请求卸载：清状态目录。',
    });
    const report = await runRecycle([{ path: dir, files: 0 }], join(dirname(dir), 'dhdm-uninstall'));
    return json(res, 200, {
      ok: true,
      stateDir: dir,
      report,
      hints: [
        '命令会在包卸载时自动摘除，不用手动删键位',
        '去 设置 → 插件 移除 dsh-dhdm，然后重启一次',
        '键位改过的记录留在 userData/keybindings.json，可在 Mod+/ 里 Restore All',
      ],
    });
  }

  async function onSpawnProbe(req, res, webServer) {
    if (!admit(ctx, req, res, webServer)) return undefined;
    const body = await readBody(req);
    const mode = body.stdio === 'ignore' ? 'ignore' : 'pipe';
    const result = await new Promise((resolve) => {
      let out = '';
      let err = '';
      let child;
      try {
        child = spawn('powershell.exe', ['-NoProfile', '-Command', 'Write-Output ok; [Console]::Error.WriteLine("e")'], {
          stdio: mode === 'ignore' ? 'ignore' : ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
          cwd: dir,
        });
      } catch (error) {
        resolve({ error: String(error && error.message ? error.message : error) });
        return;
      }
      child.stdout?.on('data', (chunk) => { out += chunk.toString(); });
      child.stderr?.on('data', (chunk) => { err += chunk.toString(); });
      child.on('error', (error) => resolve({ error: String(error && error.message ? error.message : error) }));
      child.on('close', (code) => resolve({ code, out: out.slice(-300), err: err.slice(-300) }));
      setTimeout(() => resolve({ error: 'timeout' }), 10_000);
    });
    return json(res, 200, {
      ok: true,
      result,
      facts: {
        execPath: process.execPath,
        cwd: process.cwd(),
        pathHead: String(process.env.PATH || '').slice(0, 160),
        hasSystem32: /system32/iu.test(String(process.env.PATH || '')),
      },
    });
  }

  async function onDiagnostics(req, res, webServer) {
    if (methodOf(req) !== 'GET') return json(res, 405, { ok: false, error: 'method-not-allowed' });
    if (!admit(ctx, req, res, webServer)) return undefined;
    const items = await measureAll();
    const diagnostics = {
      ok: true,
      at: new Date().toISOString(),
      dhdm: statusPayload().dhdm,
      restart: { supported: restartSupported, last: readJson(join(dir, 'last.json')) ?? null },
      sizes: items.map((item) => ({ key: item.key, exists: item.exists, bytes: item.bytes, files: item.files, cleanable: item.cleanable })),
      coexistHint: existsSync(join(dshHome(), 'dsh-restart-dock')),
    };
    return json(res, 200, diagnostics);
  }

  try {
    if (typeof ctx.inject === 'function') {
      ctx.inject(['webServer'], (host) => {
        const webServer = host.webServer;
        const getClientModules = () => {
          try {
            return typeof host.get === 'function' ? host.get('clientModules') : undefined;
          } catch {
            return undefined;
          }
        };
        const routes = [
          [ROUTE_STATUS, (req, res) => onStatus(req, res, webServer)],
          [ROUTE_BUNDLE, (req, res) => onBundleReady(req, res, webServer, getClientModules)],
          [ROUTE_RESTART, (req, res) => onRestart(req, res, webServer)],
          [ROUTE_ABORT, (req, res) => onAbort(req, res, webServer)],
          [ROUTE_SIZES, (req, res) => onSizes(req, res, webServer)],
          [ROUTE_CLEAN, (req, res) => onClean(req, res, webServer)],
          [ROUTE_LOGS, (req, res) => onLogs(req, res, webServer)],
          [ROUTE_DIAGNOSTICS, (req, res) => onDiagnostics(req, res, webServer)],
          [ROUTE_DIAG, (req, res) => onDiag(req, res, webServer, getClientModules)],
          [ROUTE_UNINSTALL, (req, res) => onUninstall(req, res, webServer)],
          [ROUTE_DIAG + '-spawn', (req, res) => onSpawnProbe(req, res, webServer)],
        ];
        for (const [path, handler] of routes) {
          host.effect(() => webServer.register({ kind: 'exact', path, handler }, 'dsh-dhdm: ' + path));
        }
      });
    }
  } catch {
    /* 没有 web server 的表面：面板不出现，其它一切不变 */
  }

  try {
    if (typeof ctx.inject === 'function') {
      ctx.inject(['tools'], (host) => {
        const mod = loadToolsModule();
        if (!mod || typeof mod.defineTool !== 'function') {
          try { console.warn('[dsh-dhdm] 拿不到 @deepseek-ai/dsh-tools，跳过工具注册：', mod && mod.error); } catch { /* 忽略 */ }
          return;
        }
        const defineTool = mod.defineTool;
        const textOutput = { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: String(value) }] };
        const onlyAgent = { when: ({ agent }) => agent !== undefined };

        const tools = [
          defineTool({
            name: 'dhdm_status',
            description: 'DHDM 面板状态：dsh 版本闸、重启平台支持、上次重启报告、状态目录。不改任何东西。',
            parameters: {},
            output: textOutput,
            execute: () => Promise.resolve(JSON.stringify({
              versionGate: versionFacts(),
              restartSupported,
              inFlight: inFlight !== null,
              last: readJson(join(dir, 'last.json')) ?? null,
              stateDir: dir,
              devtoolsNote: '官方壳没有 DevTools 桥，只能按 F12',
            }, null, 2)),
          }),
          defineTool({
            name: 'dhdm_sizes',
            description: 'dsh 状态目录三项（cache / attachments / sessions）的体积、文件数与最后修改时间。只读。',
            parameters: {},
            output: textOutput,
            async execute() {
              const items = await measureAll();
              return items.map((item) => item.key + ': ' + (item.exists ? item.human + ' / ' + item.files + ' 个文件' : '不存在')
                + (item.cleanable ? '' : '（只统计）') + (item.mtime ? ' 最后修改 ' + item.mtime : '')).join('\n');
            },
          }),
          defineTool({
            name: 'dhdm_restart_dry_run',
            description: '只探测重启：回报会停哪个 pid、用哪条命令行拉起，不动进程。',
            parameters: {},
            output: textOutput,
            async execute() {
              if (!restartSupported) return '这个平台不支持一键重启';
              const since = Date.now() - 1;
              const outcome = await runDryRunHelper({ callerPid: process.pid, stateDir: dir, shellPath });
              const report = await waitForReport(join(dir, 'last.json'), since, 3_000,
                (row) => row.state === 'dry-run' || row.state === 'failed');
              if (!report) return '没有产出报告；exit=' + String(outcome.code) + ' stderr=' + String(outcome.err).slice(0, 300);
              return 'state=' + report.state + ' targetPid=' + report.targetPid + ' launchArgs=' + (report.launchArgs || '(空)')
                + ' detail=' + (report.detail || '');
            },
          }),
          defineTool({
            name: 'dhdm_restart',
            description: '重启 dsh 宿主并让它按原命令行重新拉起。会断开几秒——先回话再动作时用延迟参数；本工具的调用结果可能因进程被杀而丢，事后用 dhdm_status 的 last 字段核对。',
            parameters: {
              delaySeconds: { type: 'number', description: '杀进程前等待的秒数，默认 10，0–600' },
              debugPort: { type: 'number', description: '顺带给拉起命令加 --remote-debugging-port（CDP 兜底）' },
            },
            output: textOutput,
            async execute(args) {
              if (!restartSupported) return '这个平台不支持一键重启';
              const delaySeconds = Number.isFinite(args.delaySeconds) ? Math.max(0, Math.min(600, args.delaySeconds)) : 10;
              const debugPort = Number.isFinite(args.debugPort) ? Math.max(0, Math.min(65535, args.debugPort)) : 0;
              const id = 'dhdm-' + Date.now().toString(36);
              writeJson(join(dir, 'pending.json'), { id, at: new Date().toISOString(), hostPid: process.pid, delaySeconds, debugPort, by: 'tool' });
              try {
                const helperPid = spawnHelper({ id, callerPid: process.pid, stateDir: dir, delaySeconds, debugPort });
                inFlight = { id, helperPid, at: new Date().toISOString(), startedAtMs: Date.now() };
                return '已排程：约 ' + delaySeconds + ' 秒后停下并重拉（helper pid ' + helperPid + '）。';
              } catch (error) {
                return '排程失败：' + String((error && error.message) || error);
              }
            },
          }),
        ];
        for (const tool of tools) host.effect(() => host.tools.register(tool, onlyAgent));
      });
    }
  } catch {
    /* 没有 web server 的表面：面板不出现，其它一切不变 */
  }
}
