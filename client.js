/**
 * DHDM · DSH 桌面端管理 —— 客户端半（面板）。
 *
 * 面板挂在 `shell.overlay`（整框浮动层，不占布局）：可拖、贴边、收起成圆点。
 * 键位走内建 `ctx.shortcuts`，所以进 `Mod+/` 速查、能改键、冲突由内建检测。
 *
 * 五个动作：重启（倒计时 / 撤回 / dry-run）、刷新（先验 bundle 再刷）、
 * DevTools（分层降级）、体积与清理（先预览后进回收站）、日志与诊断。
 *
 * 兜底：外面包一层错误边界 —— 这个装饰性浮层自己炸了只让自己消失，不带崩界面。
 */

window.__ModuleLoader__.load({
  id: 'dsh-dhdm',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { Component, useCallback, useEffect, useRef, useState } = React;

    const NS = 'dhdm';
    const BASE = '/dhdm';
    const MARK = { 'x-dhdm': '1' };
    const STORE_COLLAPSED = 'dhdm:collapsed';
    const STORE_POS = 'dhdm:pos';

    const EDGE = 48;
    const EDGE_GAP = 8;
    const HOLD_MS = 320;

    const ZH = {
      title: 'DHDM',
      subtitle: '桌面端管理',
      restart: '重启',
      reload: '刷新 (F5)',
      devtools: 'DevTools',
      sizes: '体积',
      logs: '日志',
      diagnostics: '诊断',
      collapse: '收起',
      expand: '展开面板',
      back: '返回',
      ask: '什么时候重启？',
      now: '立即',
      countdown: (n) => n + ' 秒后重启',
      abort: '撤回',
      aborted: '已撤回，进程还在。',
      sending: '正在排程…',
      restarting: '正在重启，等它回来…',
      waiting: '宿主已停，等新的起来…',
      slow: '比预期久，可能没起来。起不来就看日志。',
      dryRun: 'dry-run',
      dryRunning: '只探测，不动作…',
      dryResult: '会停这些 pid，然后用这条命令行拉起：',
      lastOk: '上次：成功',
      lastFail: '上次：失败',
      lastAborted: '上次：已撤回',
      reloadBlocked: 'bundle 还在重建，等几秒再刷新（这次没刷）',
      reloading: '正在刷新…',
      devtoolsHint: '这个壳没有 DevTools 桥（F12 是原生加速键，合成事件触发不了）。按 F12 打开。',
      devtoolsOk: '已请求打开 DevTools。',
      versionWarn: (a, b) => '版本未验证：本机 ' + a + '，本包要求 ≥ ' + b,
      versionUnknown: '读不到 dsh 版本，未验证兼容性。',
      coexist: '检测到 dsh-restart-dock，装了这个就可以卸掉它。',
      sizesHint: 'attachments 默认不勾：会话里的图片指向这儿，删了旧会话会裂图。sessions 只统计。',
      preview: '预览',
      previewing: '正在算…',
      confirmClean: '确认清理',
      cleaned: '已进回收站。',
      cleanFailed: '有项没删成，看日志。',
      keep: '保留',
      total: '合计',
      empty: '这个目录不存在或为空。',
      noLogs: '还没有日志。',
      copied: '已复制到剪贴板。',
      about: '关于',
      version: '版本',
      uninstall: '卸载',
      uninstallHint: '卸载会清掉状态目录；随后去 设置 → 插件 移除本包并重启一次，键位会随包一起摘除。',
      uninstalled: '已清状态目录。',
      paths: '状态目录',
      commands: '命令',
    };

    const EN = {
      title: 'DHDM',
      subtitle: 'Desktop manager',
      restart: 'Restart',
      reload: 'Reload (F5)',
      devtools: 'DevTools',
      sizes: 'Sizes',
      logs: 'Logs',
      diagnostics: 'Diagnostics',
      collapse: 'Collapse',
      expand: 'Open panel',
      back: 'Back',
      ask: 'When to restart?',
      now: 'Now',
      countdown: (n) => 'Restarting in ' + n + 's',
      abort: 'Cancel',
      aborted: 'Cancelled — the process is still running.',
      sending: 'Scheduling…',
      restarting: 'Restarting, waiting for it…',
      waiting: 'Host is down, waiting for the new one…',
      slow: 'Taking longer than expected. Check the logs.',
      dryRun: 'Dry run',
      dryRunning: 'Probing only…',
      dryResult: 'Would stop these pids and relaunch with:',
      lastOk: 'Last: OK',
      lastFail: 'Last: failed',
      lastAborted: 'Last: cancelled',
      reloadBlocked: 'The bundle is still rebuilding — wait a moment and reload again (skipped this time)',
      reloading: 'Reloading…',
      devtoolsHint: 'This shell has no DevTools bridge (F12 is a native accelerator, synthetic events miss it). Press F12.',
      devtoolsOk: 'Asked the shell to open DevTools.',
      versionWarn: (a, b) => 'Unverified version: local ' + a + ', this package needs >= ' + b,
      versionUnknown: 'Cannot read the dsh version; compatibility unverified.',
      coexist: 'dsh-restart-dock is installed; this panel replaces it.',
      sizesHint: 'attachments starts unchecked: session images point there and old sessions break if deleted. sessions is measured only.',
      preview: 'Preview',
      previewing: 'Measuring…',
      confirmClean: 'Delete to trash',
      cleaned: 'Sent to the Recycle Bin.',
      cleanFailed: 'Some items failed — see the logs.',
      keep: 'keep',
      total: 'total',
      empty: 'Missing or empty.',
      noLogs: 'No logs yet.',
      copied: 'Copied to clipboard.',
      about: 'About',
      version: 'Version',
      uninstall: 'Uninstall',
      uninstallHint: 'Uninstall clears the state directory; then remove the package in Settings → Plugins and restart once. Bindings go away with the package.',
      uninstalled: 'State directory cleared.',
      paths: 'State directory',
      commands: 'Commands',
    };

    /** 浏览器半炸了要留得下人证：POST 给宿主 + 屏幕左上角红框 + console。 */
    function report(where, error) {
      const text = where + ' :: ' + String((error && error.stack) || error || 'unknown');
      try {
        console.error('[dsh-dhdm]', where, error);
      } catch { /* 忽略 */ }
      try {
        fetch('/dhdm/diag', {
          method: 'POST',
          headers: { 'x-dhdm': '1' },
          cache: 'no-store',
          body: JSON.stringify({ where, error: text }),
        }).catch(function () {});
      } catch { /* 忽略 */ }
      try {
        const pre = document.createElement('pre');
        pre.setAttribute('data-dhdm-error', '1');
        pre.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:99999;max-height:45vh;overflow:auto;'
          + 'margin:0;padding:8px;background:#3a0d0d;color:#ffd7d3;font:11px/1.5 Consolas,monospace;white-space:pre-wrap';
        pre.textContent = text;
        document.body.appendChild(pre);
      } catch { /* 忽略 */ }
    }

    function pickLang() {
      try {
        const raw = String((navigator && navigator.language) || 'zh');
        return raw.toLowerCase().indexOf('zh') === 0 ? ZH : EN;
      } catch {
        return ZH;
      }
    }

    function clamp(value, min, max) {
      return Math.min(Math.max(value, min), Math.max(min, max));
    }

    function readPos() {
      try {
        const raw = localStorage.getItem(STORE_POS);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (parsed && (parsed.side === 'left' || parsed.side === 'right')
          && (parsed.vSide === 'top' || parsed.vSide === 'bottom')
          && Number.isFinite(parsed.dx) && Number.isFinite(parsed.dy)) {
          return { side: parsed.side, dx: parsed.dx, vSide: parsed.vSide, dy: parsed.dy };
        }
      } catch { /* 读不到就用默认位置 */ }
      return null;
    }

    function writePos(pos) {
      try { localStorage.setItem(STORE_POS, JSON.stringify(pos)); } catch { /* 忽略 */ }
    }

    function defaultPos() {
      return { side: 'right', dx: 14, vSide: 'bottom', dy: 96 };
    }

    function toAnchor(left, top, width, height) {
      const W = window.innerWidth || 1280;
      const H = window.innerHeight || 800;
      const distLeft = Math.max(0, left);
      const distRight = Math.max(0, W - (left + width));
      const distTop = Math.max(0, top);
      const distBottom = Math.max(0, H - (top + height));
      let side = distRight <= distLeft ? 'right' : 'left';
      let dx = Math.round(Math.min(distLeft, distRight));
      if (Math.min(distLeft, distRight) < EDGE) dx = EDGE_GAP;
      let vSide = distBottom <= distTop ? 'bottom' : 'top';
      let dy = Math.round(Math.min(distTop, distBottom));
      if (Math.min(distTop, distBottom) < EDGE) dy = EDGE_GAP;
      return { side, dx: Math.max(EDGE_GAP, dx), vSide, dy: Math.max(EDGE_GAP, dy) };
    }

    /** 视图之间可以互相打开的动作总线：命令注册在组件外面，需要它能叫到面板。 */
    const bus = {
      open: () => {},
      toggle: () => {},
      restart: () => {},
      devtools: () => {},
    };

    const CSS = `
.dhdm-wrap { position: fixed; z-index: 60; font-size: 12px; line-height: 1.35;
  touch-action: none; user-select: none; -webkit-user-select: none; cursor: grab; }
.dhdm-wrap.dhdm-dragging { cursor: grabbing; }
.dhdm-card { width: 268px; padding: 8px; border-radius: 12px;
  border: 1px solid rgba(128,128,128,.32); background: rgba(24,24,26,.86);
  color: #e8e8ea; box-shadow: 0 8px 28px rgba(0,0,0,.34); backdrop-filter: blur(10px); }
.dhdm-head { display: flex; align-items: center; gap: 6px; margin-bottom: 6px; }
.dhdm-title { font-weight: 600; letter-spacing: .5px; }
.dhdm-sub { opacity: .55; font-size: 11px; flex: 1; }
.dhdm-btn { font: inherit; font-size: 11px; line-height: 1; padding: 6px 8px; border-radius: 7px;
  cursor: pointer; border: 1px solid rgba(128,128,128,.35);
  background: rgba(128,128,128,.12); color: inherit; white-space: nowrap; }
.dhdm-btn:hover { background: rgba(128,128,128,.24); }
.dhdm-btn:disabled { opacity: .45; cursor: default; }
.dhdm-btn.dhdm-primary { border-color: rgba(88,166,255,.65); background: rgba(88,166,255,.16); color: #8cc4ff; }
.dhdm-btn.dhdm-danger { border-color: rgba(248,81,73,.65); background: rgba(248,81,73,.16); color: #ff9d97; }
.dhdm-btn.dhdm-warn { border-color: rgba(210,153,34,.6); color: #e8bd65; }
.dhdm-row { display: flex; flex-wrap: wrap; gap: 5px; }
.dhdm-msg { font-size: 11px; opacity: .8; margin: 6px 0 0; white-space: pre-wrap; }
.dhdm-warnbox { margin: 0 0 6px; padding: 5px 6px; border-radius: 7px; font-size: 11px;
  background: rgba(210,153,34,.16); border: 1px solid rgba(210,153,34,.5); color: #f0cd7f; }
.dhdm-hint { font-size: 10.5px; opacity: .6; margin: 6px 0 0; }
.dhdm-list { margin: 6px 0 0; display: flex; flex-direction: column; gap: 4px; }
.dhdm-item { display: flex; align-items: center; gap: 6px; font-size: 11px;
  border: 1px solid rgba(128,128,128,.25); border-radius: 7px; padding: 4px 6px; }
.dhdm-item label { flex: 1; display: flex; align-items: center; gap: 6px; cursor: pointer; }
.dhdm-item input { margin: 0; }
.dhdm-size { opacity: .75; font-variant-numeric: tabular-nums; }
.dhdm-log { margin: 6px 0 0; max-height: 150px; overflow: auto; font-family: Consolas, monospace;
  font-size: 10px; line-height: 1.5; white-space: pre-wrap; word-break: break-all;
  background: rgba(0,0,0,.28); border-radius: 7px; padding: 6px; }
.dhdm-dot { width: 32px; height: 32px; padding: 0; border-radius: 999px;
  display: flex; align-items: center; justify-content: center; font-size: 13px; }
.dhdm-fx { position: fixed; inset: 0; width: 100vw; height: 100vh; pointer-events: none; z-index: 9999; }
`;

    /** 粒子扫一遍再刷新/重启，给用户一个"正在发生"的起手。 */
    function useFx() {
      const [on, setOn] = useState(false);
      const canvasRef = useRef(null);
      const doneRef = useRef(null);

      const play = useCallback((after) => {
        doneRef.current = typeof after === 'function' ? after : null;
        setOn(true);
      }, []);

      useEffect(() => {
        if (!on) return undefined;
        const canvas = canvasRef.current;
        if (!canvas) { setOn(false); return undefined; }
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const W = window.innerWidth;
        const H = window.innerHeight;
        canvas.width = Math.round(W * dpr);
        canvas.height = Math.round(H * dpr);
        const g = canvas.getContext('2d');
        if (!g) { setOn(false); return undefined; }
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        const DURATION = 1300;
        const TAU = Math.PI * 2;
        const diag = Math.hypot(W, H);
        const dirX = W / diag;
        const dirY = H / diag;
        const STEP = 26;
        const parts = [];
        for (let y = -STEP; y < H + STEP; y += STEP) {
          for (let x = -STEP; x < W + STEP; x += STEP) {
            if (Math.random() > 0.28) continue;
            parts.push({
              x: x + (Math.random() - 0.5) * STEP * 0.8,
              y: y + (Math.random() - 0.5) * STEP * 0.8,
              s: (x * dirX + y * dirY) / diag,
              hue: 196 + Math.random() * 40,
            });
          }
        }
        let raf = 0;
        let finished = false;
        const begin = performance.now();
        const frame = (now) => {
          if (finished) return;
          const t = Math.min(1, (now - begin) / DURATION);
          if (t >= 1) {
            finished = true;
            g.clearRect(0, 0, W, H);
            const cb = doneRef.current;
            doneRef.current = null;
            setOn(false);
            if (cb) cb();
            return;
          }
          g.clearRect(0, 0, W, H);
          g.globalCompositeOperation = 'lighter';
          const travel = t * 2.6;
          for (const q of parts) {
            const phase = q.s * TAU * 2.2 - travel * TAU * 0.55;
            const wave = Math.sin(phase) * 0.7 + Math.sin(phase * 1.9 + 1.7) * 0.3;
            if (wave <= 0) continue;
            const lum = Math.pow(wave, 1.8);
            if (lum <= 0.03) continue;
            const size = 1.1 + lum * 5.4;
            g.globalAlpha = Math.min(1, lum * 1.6);
            g.fillStyle = 'hsl(' + q.hue + ' 96% ' + (58 + lum * 34) + '%)';
            g.beginPath();
            g.arc(q.x, q.y, size, 0, TAU);
            g.fill();
          }
          g.globalAlpha = 1;
          g.globalCompositeOperation = 'source-over';
          raf = requestAnimationFrame(frame);
        };
        raf = requestAnimationFrame(frame);
        return () => { finished = true; cancelAnimationFrame(raf); };
      }, [on]);

      const canvas = on ? h('canvas', { className: 'dhdm-fx', ref: canvasRef }) : null;
      return { play, canvas };
    }

    function Panel(props) {
      const T = useRef(props.dict || pickLang()).current;
      const wrapRef = useRef(null);
      const [collapsed, setCollapsed] = useState(() => {
        try { return localStorage.getItem(STORE_COLLAPSED) === '1'; } catch { return false; }
      });
      const [pos, setPos] = useState(() => readPos() || defaultPos());
      const [view, setView] = useState('main');
      const [phase, setPhase] = useState('idle');
      const [status, setStatus] = useState(null);
      const [note, setNote] = useState('');
      const [asking, setAsking] = useState(false);
      const [countdown, setCountdown] = useState(null);
      const [dry, setDry] = useState(null);
      const [sizes, setSizes] = useState(null);
      const [checked, setChecked] = useState({});
      const [plan, setPlan] = useState(null);
      const [logs, setLogs] = useState(null);
      const fx = useFx();

      const alive = useRef(true);
      const countdownTimer = useRef(null);
      const pollTimer = useRef(null);
      const sawDown = useRef(false);
      const startedAt = useRef(0);
      const drag = useRef(null);
      const finishDragRef = useRef(null);
      const lastDragAt = useRef(0);
      const collapsedRef = useRef(collapsed);
      collapsedRef.current = collapsed;

      const refreshStatus = useCallback(async () => {
        try {
          const res = await fetch(BASE + '/status', { headers: MARK, cache: 'no-store' });
          if (!res.ok) return;
          const data = await res.json();
          if (alive.current) setStatus(data);
        } catch { /* 宿主刚起，忽略 */ }
      }, []);

      useEffect(() => {
        alive.current = true;
        refreshStatus();
        return () => {
          alive.current = false;
          if (countdownTimer.current) clearInterval(countdownTimer.current);
          if (pollTimer.current) clearTimeout(pollTimer.current);
        };
      }, [refreshStatus]);

      const setOpen = useCallback((open) => {
        setCollapsed(!open);
        try { localStorage.setItem(STORE_COLLAPSED, open ? '0' : '1'); } catch { /* 忽略 */ }
      }, []);

      /* ---------------- 拖动 ---------------- */

      const onPointerDown = useCallback((event) => {
        if (event.button !== 0) return;
        const el = wrapRef.current;
        if (!el) return;
        const rect = el.getBoundingClientRect();
        const box = {
          id: event.pointerId,
          sx: event.clientX, sy: event.clientY,
          bl: rect.left, bt: rect.top, w: rect.width, hh: rect.height,
          left: 0, top: 0, moved: false, holdReady: false, holdTimer: null,
        };
        box.holdTimer = setTimeout(() => {
          if (drag.current !== box) return;
          box.holdReady = true;
          const move = (ev) => {
            if (drag.current !== box) return;
            box.moved = true;
            box.left = clamp(box.bl + (ev.clientX - box.sx), 4, (window.innerWidth - box.w - 4));
            box.top = clamp(box.bt + (ev.clientY - box.sy), 4, (window.innerHeight - box.hh - 4));
            const node = wrapRef.current;
            if (node) { node.style.left = box.left + 'px'; node.style.top = box.top + 'px'; node.style.right = 'auto'; node.style.bottom = 'auto'; }
            ev.preventDefault();
          };
          const up = (ev) => {
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', up);
            window.removeEventListener('pointercancel', up);
            if (finishDragRef.current) finishDragRef.current(ev);
          };
          window.addEventListener('pointermove', move);
          window.addEventListener('pointerup', up);
          window.addEventListener('pointercancel', up);
        }, HOLD_MS);
        drag.current = box;
      }, []);

      const finishDrag = useCallback(() => {
        const box = drag.current;
        if (!box) return;
        if (box.holdTimer) clearTimeout(box.holdTimer);
        drag.current = null;
        if (!box.moved) return;
        lastDragAt.current = Date.now();
        const next = toAnchor(box.left, box.top, box.w, box.hh);
        writePos(next);
        setPos(next);
      }, []);

      finishDragRef.current = finishDrag;

      const onClick = useCallback((fn) => (event) => {
        if (Date.now() - lastDragAt.current < 180) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        fn();
      }, []);

      /* ---------------- 重启 ---------------- */

      const settle = useCallback((text, nextPhase) => {
        setNote(text);
        if (nextPhase) setPhase(nextPhase);
      }, []);

      const pollUntilBack = useCallback(() => {
        const tick = async () => {
          if (!alive.current) return;
          try {
            const res = await fetch(BASE + '/status', { headers: MARK, cache: 'no-store' });
            if (res.ok) {
              if (sawDown.current) {
                setNote(T.restarting);
                fx.play(() => { window.location.reload(); });
                return;
              }
            } else {
              sawDown.current = true;
            }
          } catch {
            sawDown.current = true;
          }
          if (sawDown.current) setNote(T.waiting);
          if (Date.now() - startedAt.current > 90_000) {
            setPhase('slow');
            setNote(T.slow);
            return;
          }
          pollTimer.current = setTimeout(tick, 900);
        };
        tick();
      }, [T, fx]);

      const doRestart = useCallback(async () => {
        if (phase === 'sending' || phase === 'restarting') return;
        setPhase('sending');
        setNote(T.sending);
        try {
          const res = await fetch(BASE + '/restart', {
            method: 'POST', headers: MARK, cache: 'no-store',
            body: JSON.stringify({ delaySeconds: 2 }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok || !data.ok) {
            setPhase('idle');
            if (res.status === 403) setNote('403：不是同一个界面发来的请求。');
            else if (res.status === 501) setNote('这个平台暂不支持一键重启，请用刷新。');
            else if (res.status === 409) setNote(data.detail || T.restarting);
            else setNote(T.lastFail + '：' + (data.detail || res.status));
            return;
          }
          startedAt.current = Date.now();
          sawDown.current = false;
          setPhase('restarting');
          setNote(T.restarting);
          fx.play();
          pollUntilBack();
        } catch {
          setPhase('idle');
          setNote(T.lastFail);
        }
      }, [phase, T, pollUntilBack, fx]);

      const fireRef = useRef(doRestart);
      fireRef.current = doRestart;

      const startCountdown = useCallback((seconds) => {
        setAsking(false);
        setDry(null);
        if (countdownTimer.current) clearInterval(countdownTimer.current);
        setCountdown(seconds);
        countdownTimer.current = setInterval(() => {
          setCountdown((cur) => {
            if (cur === null) return null;
            if (cur <= 1) {
              clearInterval(countdownTimer.current);
              countdownTimer.current = null;
              setNote('');
              if (fireRef.current) fireRef.current();
              return null;
            }
            return cur - 1;
          });
        }, 1000);
      }, []);

      const cancelCountdown = useCallback(() => {
        if (countdownTimer.current) clearInterval(countdownTimer.current);
        countdownTimer.current = null;
        setCountdown(null);
        setNote(T.aborted);
        fetch(BASE + '/abort', { method: 'POST', headers: MARK, cache: 'no-store' }).catch(() => {});
      }, [T]);

      const runDry = useCallback(async () => {
        if (phase === 'sending' || phase === 'restarting') return;
        setAsking(false);
        setNote(T.dryRunning);
        try {
          const res = await fetch(BASE + '/restart', {
            method: 'POST', headers: MARK, cache: 'no-store',
            body: JSON.stringify({ dryRun: true }),
          });
          const data = await res.json().catch(() => ({}));
          setDry(data.report || null);
          setNote(data.ok ? T.dryResult : (T.lastFail + '：' + (data.detail || res.status)));
        } catch {
          setNote(T.lastFail);
        }
      }, [phase, T]);

      /* ---------------- 刷新 ---------------- */

      const doReload = useCallback(async () => {
        if (phase === 'sending' || phase === 'restarting' || phase === 'reloading') return;
        setPhase('reloading');
        setNote(T.reloading);
        let ready = true;
        try {
          const res = await fetch(BASE + '/bundle-ready', { headers: MARK, cache: 'no-store' });
          if (res.ok) {
            const data = await res.json().catch(() => null);
            if (data && data.ready === false) ready = false;
          }
        } catch { ready = true; }
        if (!ready) {
          setPhase('idle');
          setNote(T.reloadBlocked);
          return;
        }
        fx.play(() => {
          try {
            const url = new URL(window.location.href);
            url.searchParams.set('_dhdm_r', String(Date.now()));
            window.location.replace(url.toString());
          } catch {
            try { window.location.reload(); } catch { setPhase('idle'); }
          }
        });
      }, [phase, T, fx]);

      /* 面板开着时接管 F5：走上面同一条「先验 bundle 再刷」的路；Ctrl+R 只在焦点落在面板里时接管。 */
      useEffect(() => {
        if (collapsed) return undefined;
        const onKey = (event) => {
          if (event.repeat) return;
          const ctrlR = (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey
            && event.key.toLowerCase() === 'r';
          const f5 = event.key === 'F5';
          const inPanel = !!(wrapRef.current && wrapRef.current.contains(event.target));
          if (!f5 && !(ctrlR && inPanel)) return;
          event.preventDefault();
          event.stopPropagation();
          doReload();
        };
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
      }, [collapsed, doReload]);

      /* ---------------- DevTools（分层降级） ---------------- */

      const openDevTools = useCallback(async () => {
        const bridge = typeof window !== 'undefined' && window.dshDesktop && window.dshDesktop.devtools;
        if (bridge) {
          try {
            const fn = bridge.open || bridge.openDevTools;
            if (typeof fn === 'function') {
              await fn.call(bridge);
              setNote(T.devtoolsOk);
              return;
            }
          } catch { /* 落到下一层 */ }
        }
        const next = typeof globalThis !== 'undefined' ? globalThis.desktopNext : null;
        if (next && typeof next.command === 'function') {
          try {
            next.command({ type: 'devtools' });
            setNote(T.devtoolsOk);
            return;
          } catch { /* 落到下一层 */ }
        }
        setNote(T.devtoolsHint);
      }, [T]);

      /* ---------------- 体积 / 日志 ---------------- */

      const loadSizes = useCallback(async () => {
        setView('sizes');
        setPlan(null);
        setNote('');
        try {
          const res = await fetch(BASE + '/sizes', { headers: MARK, cache: 'no-store' });
          const data = await res.json();
          if (!data.ok) throw new Error('sizes');
          setSizes(data.items || []);
          const next = {};
          for (const item of data.items || []) next[item.key] = item.key === 'cache';
          setChecked(next);
        } catch {
          setNote(T.lastFail);
        }
      }, [T]);

      const selectedKeys = useCallback((from) => Object.keys(from || checked).filter((key) => from ? from[key] : checked[key]), [checked]);

      const runPreview = useCallback(async () => {
        const items = selectedKeys();
        if (items.length === 0) return;
        setNote(T.previewing);
        try {
          const res = await fetch(BASE + '/clean', {
            method: 'POST', headers: MARK, cache: 'no-store',
            body: JSON.stringify({ items, dryRun: true }),
          });
          const data = await res.json();
          setPlan(data.plan || null);
          setNote('');
        } catch {
          setNote(T.lastFail);
        }
      }, [selectedKeys, T]);

      const runClean = useCallback(async () => {
        const items = selectedKeys();
        if (items.length === 0) return;
        try {
          const res = await fetch(BASE + '/clean', {
            method: 'POST', headers: MARK, cache: 'no-store',
            body: JSON.stringify({ items }),
          });
          const data = await res.json();
          setPlan(null);
          setNote(data.ok ? T.cleaned : T.cleanFailed);
          loadSizes();
        } catch {
          setNote(T.cleanFailed);
        }
      }, [selectedKeys, T, loadSizes]);

      const loadLogs = useCallback(async () => {
        setView('logs');
        setNote('');
        try {
          const res = await fetch(BASE + '/logs', { headers: MARK, cache: 'no-store' });
          setLogs(await res.json());
        } catch {
          setNote(T.lastFail);
        }
      }, [T]);

      const runUninstall = useCallback(async () => {
        try {
          const res = await fetch(BASE + '/uninstall', { method: 'POST', headers: MARK, cache: 'no-store' });
          const data = await res.json().catch(() => ({}));
          setNote(data.ok ? T.uninstalled : T.lastFail);
        } catch {
          setNote(T.lastFail);
        }
      }, [T]);

      const copyDiagnostics = useCallback(async () => {
        try {
          const res = await fetch(BASE + '/diagnostics', { headers: MARK, cache: 'no-store' });
          const data = await res.json();
          const text = JSON.stringify(data, null, 2);
          try { await navigator.clipboard.writeText(text); } catch { console.log(text); }
          setNote(T.copied);
        } catch {
          setNote(T.lastFail);
        }
      }, [T]);

      /* ---------------- 命令总线 ---------------- */

      useEffect(() => {
        bus.open = () => setOpen(true);
        bus.toggle = () => setOpen(collapsedRef.current);
        bus.restart = () => { setOpen(true); setAsking(true); };
        bus.devtools = () => { setOpen(true); openDevTools(); };
        return () => {
          bus.open = () => {};
          bus.toggle = () => {};
          bus.restart = () => {};
          bus.devtools = () => {};
        };
      }, [setOpen, openDevTools]);

      useEffect(() => {
        if (collapsed) return;
        refreshStatus();
      }, [collapsed, refreshStatus]);

      /* ---------------- 渲染 ---------------- */

      const busy = phase === 'sending' || phase === 'restarting' || phase === 'reloading';
      const gate = status && status.dhdm ? status.dhdm.versionGate : null;
      const last = status && status.restart ? status.restart.last : null;
      const lastText = last
        ? (last.state === 'relaunched' ? T.lastOk : last.state === 'failed' ? T.lastFail : last.state === 'aborted' ? T.lastAborted : '')
        : '';

      const style = collapsed
        ? (pos.side === 'right' ? { right: pos.dx + 'px' } : { left: pos.dx + 'px' })
        : (pos.side === 'right' ? { right: pos.dx + 'px' } : { left: pos.dx + 'px' });
      const vStyle = pos.vSide === 'bottom' ? { bottom: pos.dy + 'px' } : { top: pos.dy + 'px' };

      const wrapProps = {
        ref: wrapRef,
        className: 'dhdm-wrap',
        style: { ...style, ...vStyle },
        onPointerDown,
        onPointerUp: finishDrag,
        onPointerCancel: finishDrag,
      };

      if (collapsed) {
        return h('div', wrapProps,
          h('style', null, CSS),
          fx.canvas,
          h('button', {
            type: 'button', className: 'dhdm-btn dhdm-dot', title: lastText || T.expand,
            'aria-label': T.expand, onClick: onClick(() => setOpen(true)),
          }, '◍'),
        );
      }

      const head = h('div', { className: 'dhdm-head' },
        h('span', { className: 'dhdm-title' }, T.title),
        h('span', { className: 'dhdm-sub' }, view === 'main' ? T.subtitle : view === 'sizes' ? T.sizes : view === 'logs' ? T.logs : T.about),
        view !== 'main' ? h('button', { type: 'button', className: 'dhdm-btn', onClick: onClick(() => { setView('main'); setPlan(null); setNote(''); }) }, T.back) : null,
        h('button', { type: 'button', className: 'dhdm-btn', title: T.collapse, 'aria-label': T.collapse, onClick: onClick(() => setOpen(false)) }, '×'),
      );

      const banners = [];
      if (gate && gate.ok === false) banners.push(h('p', { key: 'v', className: 'dhdm-warnbox' }, T.versionWarn(gate.actual || '?', gate.minimum)));
      else if (gate && gate.ok === null) banners.push(h('p', { key: 'u', className: 'dhdm-warnbox' }, T.versionUnknown));
      if (status && status.dhdm && status.dhdm.coexist && status.dhdm.coexist.restartDock) {
        banners.push(h('p', { key: 'c', className: 'dhdm-warnbox' }, T.coexist));
      }

      if (view === 'sizes') {
        const items = sizes || [];
        return h('div', wrapProps,
          h('style', null, CSS), fx.canvas,
          h('div', { className: 'dhdm-card' },
            head,
            h('p', { className: 'dhdm-hint' }, T.sizesHint),
            h('div', { className: 'dhdm-list' }, items.map((item) => h('div', { key: item.key, className: 'dhdm-item' },
              h('label', null,
                h('input', {
                  type: 'checkbox',
                  disabled: !item.cleanable,
                  checked: item.cleanable ? Boolean(checked[item.key]) : false,
                  onChange: (event) => setChecked({ ...checked, [item.key]: event.target.checked }),
                }),
                h('span', null, item.label),
              ),
              h('span', { className: 'dhdm-size' }, item.exists ? item.human + ' / ' + item.files : T.empty),
            ))),
            note ? h('p', { className: 'dhdm-msg' }, note) : null,
            plan ? h('div', null,
              h('p', { className: 'dhdm-msg' }, T.total + '：' + plan.human + ' / ' + plan.files),
              h('div', { className: 'dhdm-row', style: { marginTop: '6px' } },
                h('button', { type: 'button', className: 'dhdm-btn dhdm-danger', onClick: onClick(runClean) }, T.confirmClean),
              ),
            ) : h('div', { className: 'dhdm-row', style: { marginTop: '6px' } },
              h('button', { type: 'button', className: 'dhdm-btn', onClick: onClick(loadSizes) }, T.reload),
              h('button', { type: 'button', className: 'dhdm-btn dhdm-primary', onClick: onClick(runPreview) }, T.preview),
            ),
          ),
        );
      }

      if (view === 'about') {
        const v = status && status.dhdm ? status.dhdm.versionGate : null;
        return h('div', wrapProps,
          h('style', null, CSS), fx.canvas,
          h('div', { className: 'dhdm-card' },
            head,
            h('p', { className: 'dhdm-msg' }, T.version + '：' + (v && v.actual ? v.actual : '?') + '（要求 ≥ ' + (v ? v.minimum : '?') + '）'),
            h('p', { className: 'dhdm-msg' }, T.paths + '：' + (status && status.dhdm ? status.dhdm.stateDir : '?')),
            h('p', { className: 'dhdm-hint' }, 'shell：' + (status && status.dhdm && status.dhdm.shell ? status.dhdm.shell.name + (status.dhdm.shell.pwsh7 ? '（pwsh 7）' : '（5.1 回退）') : '?')),
            h('p', { className: 'dhdm-hint' }, T.commands + '：dhdm:restart / dhdm:devtools / dhdm:panel'),
            h('p', { className: 'dhdm-hint' }, T.uninstallHint),
            h('div', { className: 'dhdm-row', style: { marginTop: '6px' } },
              h('button', { type: 'button', className: 'dhdm-btn dhdm-danger', onClick: onClick(runUninstall) }, T.uninstall),
              h('button', { type: 'button', className: 'dhdm-btn', onClick: onClick(copyDiagnostics) }, T.diagnostics),
            ),
            note ? h('p', { className: 'dhdm-msg' }, note) : null,
          ),
        );
      }

      if (view === 'logs') {
        const lastState = logs && logs.last ? String(logs.last.state || '') : '';
        const shown = lastState === 'relaunched' ? T.lastOk : lastState === 'failed' ? T.lastFail : lastState === 'aborted' ? T.lastAborted : (lastState || '—');
        return h('div', wrapProps,
          h('style', null, CSS), fx.canvas,
          h('div', { className: 'dhdm-card' },
            head,
            h('p', { className: 'dhdm-msg' }, shown),
            logs && logs.last && logs.last.detail ? h('p', { className: 'dhdm-hint' }, String(logs.last.detail)) : null,
            logs && logs.lines && logs.lines.length
              ? h('pre', { className: 'dhdm-log' }, logs.lines.join('\n'))
              : h('p', { className: 'dhdm-hint' }, T.noLogs),
            h('div', { className: 'dhdm-row', style: { marginTop: '6px' } },
              h('button', { type: 'button', className: 'dhdm-btn', onClick: onClick(loadLogs) }, T.reload),
              h('button', { type: 'button', className: 'dhdm-btn', onClick: onClick(copyDiagnostics) }, T.diagnostics),
            ),
            note ? h('p', { className: 'dhdm-msg' }, note) : null,
          ),
        );
      }

      return h('div', wrapProps,
        h('style', null, CSS), fx.canvas,
        h('div', { className: 'dhdm-card' },
          head,
          banners,
          lastText ? h('p', { className: 'dhdm-hint' }, lastText) : null,
          note ? h('p', { className: 'dhdm-msg' }, note) : null,
          dry && dry.targetPid
            ? h('pre', { className: 'dhdm-log' }, 'pid ' + dry.targetPid + '\n' + (dry.launchArgs || ''))
            : null,
          countdown !== null
            ? h('div', { className: 'dhdm-row', style: { marginTop: '6px' } },
              h('span', { className: 'dhdm-msg', style: { margin: 0, alignSelf: 'center' } }, T.countdown(countdown)),
              h('button', { type: 'button', className: 'dhdm-btn dhdm-danger', onClick: onClick(cancelCountdown) }, T.abort),
            )
            : asking
              ? h('div', { className: 'dhdm-row', style: { marginTop: '6px' } },
                h('button', { type: 'button', className: 'dhdm-btn dhdm-danger', onClick: onClick(doRestart) }, T.now),
                h('button', { type: 'button', className: 'dhdm-btn', onClick: onClick(() => startCountdown(30)) }, '30s'),
                h('button', { type: 'button', className: 'dhdm-btn', onClick: onClick(() => startCountdown(60)) }, '60s'),
                h('button', { type: 'button', className: 'dhdm-btn', onClick: onClick(() => startCountdown(120)) }, '2min'),
                h('button', { type: 'button', className: 'dhdm-btn', onClick: onClick(() => { setAsking(false); setNote(''); }) }, '×'),
              )
              : h('div', { className: 'dhdm-row', style: { marginTop: '6px' } },
                h('button', { type: 'button', className: 'dhdm-btn dhdm-warn', disabled: busy, onClick: onClick(() => setAsking(true)) }, T.restart),
                h('button', { type: 'button', className: 'dhdm-btn', disabled: busy, onClick: onClick(doReload) }, T.reload),
                h('button', { type: 'button', className: 'dhdm-btn', disabled: busy, onClick: onClick(openDevTools) }, T.devtools),
                h('button', { type: 'button', className: 'dhdm-btn', disabled: busy, onClick: onClick(loadSizes) }, T.sizes),
                h('button', { type: 'button', className: 'dhdm-btn', disabled: busy, onClick: onClick(loadLogs) }, T.logs),
                h('button', { type: 'button', className: 'dhdm-btn', disabled: busy, onClick: onClick(() => { setView('about'); setNote(''); }) }, T.about),
                h('button', { type: 'button', className: 'dhdm-btn', disabled: busy, onClick: onClick(runDry) }, T.dryRun),
              ),
        ),
      );
    }

    class Guard extends Component {
      constructor(props) {
        super(props);
        this.state = { failed: false };
      }
      static getDerivedStateFromError() {
        return { failed: true };
      }
      componentDidCatch(error) {
        report('render', error);
      }
      render() {
        return this.state.failed ? null : this.props.children;
      }
    }

    return {
      name: NS,
      inject: ['slots', 'locale', 'shortcuts'],
      apply(ctx) {
        try {
          applyInner(ctx);
        } catch (error) {
          report('apply', error);
          throw error;
        }
      },
    };

    function applyInner(ctx) {
      {
        const t = ctx.locale.bind(NS);
        let dict = pickLang();
        try { dict = pickLang(); } catch { /* 忽略 */ }

        ctx.effect(() => ctx.locale.register(NS, { zh: ZH, en: EN }), 'dhdm: locale');

        ctx.effect(() => ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay', id: 'dsh-dhdm', order: 900,
        }, function SafePanel() {
          return h(Guard, null, h(Panel, { dict }));
        })), 'dhdm: panel');

        ctx.effect(() => {
          const offs = [
            ctx.shortcuts.register({
              id: 'dhdm:restart',
              label: () => t('restart'),
              aliases: ['restart host', 'reload host'],
              defaults: {
                'desktop:windows': { code: 'KeyR', modifiers: ['control', 'alt'] },
                'desktop:macos': { code: 'KeyR', modifiers: ['control', 'alt'] },
              },
              regions: ['page'],
              modals: [],
              resolve: () => ({ status: 'handled', run: () => bus.restart() }),
            }),
            ctx.shortcuts.register({
              id: 'dhdm:devtools',
              label: () => t('devtools'),
              aliases: ['devtools', 'developer tools'],
              defaults: {
                'desktop:windows': { code: 'KeyD', modifiers: ['control', 'alt'] },
                'desktop:macos': { code: 'KeyD', modifiers: ['control', 'alt'] },
              },
              regions: ['page'],
              modals: [],
              resolve: () => ({ status: 'handled', run: () => bus.devtools() }),
            }),
            ctx.shortcuts.register({
              id: 'dhdm:panel',
              label: () => t('expand'),
              aliases: ['dhdm panel', 'desktop manager'],
              defaults: {
                'desktop:windows': { code: 'KeyK', modifiers: ['control', 'alt'] },
                'desktop:macos': { code: 'KeyK', modifiers: ['control', 'alt'] },
              },
              regions: ['page'],
              modals: [],
              resolve: () => ({ status: 'handled', run: () => bus.toggle() }),
            }),
          ];
          return () => { for (const off of offs) { try { off(); } catch { /* 忽略 */ } } };
        }, 'dhdm: commands');
      }
    }
  },
});
