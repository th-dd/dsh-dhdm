# DHDM · DSH Desktop manager

[中文](README.md) | English

The chores that follow a code change, in one corner panel:

- **Restart the host** — now / 30s / 60s / 2min with a cancellable countdown, plus a dry run that only reports which pids would be killed and with which command line.
- **Reload the page** — asks the host whether the bundle is healthy first, and refuses while it is rebuilding.
- **DevTools** — opens it when the shell has a bridge; otherwise it tells you how (see limits).
- **Sizes / cleanup** — `cache`, `attachments`, `sessions` with size and last-modified time; a preview list comes first, the confirmed delete goes to the Recycle Bin.
- **Restart log / diagnostics** — tail of `last.json` and `helper.log` in the panel, plus one-click diagnostics copy.

Draggable, snaps to the nearest edge, collapses to a dot. The stored position is "which edge + how far", so resizing or going full screen keeps it in place.

## Based on

A rework of [dsh-restart-dock](https://github.com/7gzgn/dsh-restart-dock) 0.1.5 (MIT): `lib/relaunch.ps1`'s process-tree handling and two-stage handoff, the countdown/confirm shape, and the trust-header approach come from it; the original notice stays in LICENSE. Panel UI, command registration, DevTools, sizes/cleanup and the log view are new.

## Install

**Plugins → Add plugin** and give the absolute path of this directory, or let an agent run `plugin_manager install_bundle target=<this dir>`.

Restart DSH once afterwards — the host half only loads on a new process; a page reload is not enough.

Requires DSH >=0.3.0-rc.4 <0.5.0-0 (verified on 0.3.0-rc.4; adapted for 0.4.0-rc.2).

## Shortcuts

Registered through the built-in shortcut service, so they appear in `Mod+/`, are rebindable, participate in conflict detection, and disappear on unload: `Ctrl+Alt+R` (restart), `Ctrl+Alt+D` (DevTools), `Ctrl+Alt+K` (panel). Desktop bindings outrank editors — a product rule, not this plugin's.

While the panel is open it also takes `F5` (and `Ctrl+R` when focus is inside the panel) and runs the same path as the Reload button: ask `bundle-ready` first, and skip the reload while the bundle is still rebuilding.

## Limits

- **DevTools is degraded only.** The 0.3.0-rc.4 shell has no DevTools bridge: nothing on `dshDesktop`, and the main process only wires `F12` as an invisible native menu accelerator (synthetic key events miss it). The button falls back `dshDesktop.devtools` → `desktopNext.command` → "press F12". Pressing F12 yourself always works.
- Windows only (the restart helper is PowerShell).
- Host-half changes need a restart, client-half changes only a reload.
- `.dsh` is on the removal-guard list, so cleanup uses the Recycle Bin API instead of `Remove-Item`.
- Recycle paths cap around 260 characters; longer items are reported, not deleted.

## Access control

Two gates, in this order. Every `/dhdm/*` route first asks the composition's `connection.requestRejection(req)` and forwards the 401 or 403 it returns (Host/Origin fence, browser credential). The service is read with `ctx.get('connection')`; on a host that predates it the layer is skipped and only the second gate runs, which is why `engines.dsh` stays put. It then still requires the plugin's own `x-dhdm: 1` header, and a present Origin must be same-origin (loopback pairs are allowed), which shuts out cross-site calls and bare unauthenticated ones.

Both must pass. Every verdict is appended to `~/.dsh/dhdm/admit.log` (cleared on each start) — look there first when something 401s, no CDP needed. Agent tools run in-process and bypass the routes; an expired credential mid-session just means one 401 and a refresh.

## Uninstall

Use the settings action (unbinds commands, removes the state directory), then remove the package in Plugins and restart once.
