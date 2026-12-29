# DHDM · DSH 桌面端管理

中文 | [English](README.en.md)

改完东西之后要做的那些事，收进窗口角落一个面板：

- **重启宿主** —— 立即 / 30 秒 / 60 秒 / 2 分钟，倒计时里可以撤回；另有 dry-run，只回报会停哪些 pid、用哪条命令行拉起。
- **刷新当前页** —— 先问宿主"bundle 现在是好的吗"，是才刷（刚改完 client.js 的那几秒会挡住，避免刷成起不来的样子）。
- **DevTools** —— 能开就开；开不了会告诉你怎么开（见下面的限制）。
- **体积 / 清理** —— `cache`、`attachments`、`sessions` 三项分列体积与最后修改时间；先出预览清单，确认后**进回收站**。
- **重启日志 / 诊断** —— 面板里读 `last.json` 与 `helper.log` 尾部，一键复制诊断快照。

面板可拖、松手贴边、可收起成圆点；位置记的是「贴哪条边 + 离边多远」，窗口缩放/全屏都跟着走。

## 基于什么改的

重构自 [dsh-restart-dock](https://github.com/7gzgn/dsh-restart-dock) 0.1.5（MIT）：`lib/relaunch.ps1` 的进程树清理与两段式交接、倒计时/确认的形态、安全头校验的思路都来自它，LICENSE 里保留原作者署名。面板 UI、命令注册、DevTools、体积与清理、日志页是新写的。

## 装

DSH 里 **插件 → 添加插件**，填本目录的绝对路径；或让 agent 用 `plugin_manager install_bundle target=<本目录>`。

装完**重启一次 DSH**（宿主半必须重启才生效；只刷新不够）。

## 要求

- Windows 10/11，DSH 桌面版（宿主半必须重启才生效）
- DSH >=0.3.0-rc.4 <0.5.0-0（0.3.0-rc.4 实测；0.4.0-rc.2 适配）
- 执行体优先 PowerShell 7（`pwsh`），找不到/跑不起来才回退 Windows PowerShell 5.1；当前用哪个壳见「关于」页与 `dhdm_status`
- 面板与命令只在 Windows 上启用（patch 里按平台禁用）

## 键位

走内建快捷键服务，会出现在 `Mod+/` 速查里，可改键、冲突由内建检测、卸载即摘除：

| 命令 id | 默认 |
| --- | --- |
| `dhdm:restart` | `Ctrl+Alt+R` |
| `dhdm:devtools` | `Ctrl+Alt+D` |
| `dhdm:panel` | `Ctrl+Alt+K` |

面板开着时另外接两个「刷新」键，走面板按钮那条路（先取 `bundle-ready`，没就绪不刷）：

| 键 | 范围 |
| --- | --- |
| `F5` | 面板开着就接管 |
| `Ctrl+R` | 只在焦点落在面板里时接管，别处的 `Ctrl+R` 还给产品自己的 `page.refresh` |

桌面壳里键位优先级高于输入框（这是产品规则，不是本插件加的）。

## 限制（实测，别指望）

- **DevTools 只有降级路径。** 0.3.0-rc.4 的官方桌面壳没有 DevTools 桥：`dshDesktop` 上没有对应 API，主进程只把 `F12` 装成一条**不可见原生菜单加速键**（合成 KeyboardEvent 触发不了）。所以按钮按 `dshDesktop.devtools` → `desktopNext.command` → 「按 F12」逐级降级。**你自己按 F12 一定能开。**
- 只支持 Windows（重启执行体是 PowerShell）。
- 宿主半改完必须重启，客户端半只需刷新；面板不判断这个，靠你自己分。
- `.dsh` 整棵树在移除守卫名单里，所以清理走回收站 API，不走 `Remove-Item`。
- 回收站路径上限约 260 字符，超长项不删，只报出来。


## 给 agent 的工具

除面板外，宿主半注册了四个工具（只在有 agent 的步骤出现）：

| 工具 | 作用 |
| --- | --- |
| `dhdm_status` | 版本闸、上次重启报告、状态目录 |
| `dhdm_sizes` | 三项体积，只读 |
| `dhdm_restart_dry_run` | 只探测，不动进程 |
| `dhdm_restart` | 排程重启，默认延迟 10 秒 |

重启会杀掉调用它的那一轮，所以默认留 10 秒延迟，事后用 `dhdm_status` 的 `last` 核对。


## 执行体

优先 **PowerShell 7（`pwsh`）**，找不到或跑不起来才回退 Windows PowerShell 5.1；候选路径会**实测 `exit 0`** 才算数（Store 版 `WindowsApps\\pwsh.exe` 是执行别名，`existsSync` 为 false 但能跑）。要指定具体解释器，给本插件的行配置 `shellPath`。

两种壳都带 `-WindowStyle Hidden` + `windowsHide`，并且**不再套 `cmd /c start /b`**——helper 自己会用 WMI 把自己交接出进程树，所以直接起 shell 即可，少一层 cmd 也就少一次控制台窗口。当前用哪个壳在「关于」页和 `dhdm_status` 里都能看到。

## 访问控制

路由是两层闸，顺序固定：

1. **宿主准入**：先问 composition 的 `connection.requestRejection(req)`，它按 Host/Origin 栅栏和浏览器凭据回 401 或 403，这里原样转发。取服务用 `ctx.get('connection')`（不清空注入表）；老宿主没这个服务就跳过这一层，只走第 2 层，所以 `engines.dsh` 没抬。
2. **自有头闸**：仍要 `x-dhdm: 1`，且 Origin 若存在必须同源（回环地址之间放行）。防的是跨站请求和无凭据的裸调用。

两层都过才执行。命中与否逐条写进 `~/.dsh/dhdm/admit.log`（每次启动清空），排障先看它，不用开 CDP。agent 走的是进程内工具，不经过路由，不受影响；页面跑到一半凭据过期会拿到 401，刷新一次即恢复。

## 路径

| 项 | 位置 |
| --- | --- |
| 状态目录 | `~/.dsh/dhdm/`（`last.json`、`pending.json`、`helper.log`、`admit.log`） |
| 路由 | `/dhdm/*`（先过宿主 `connection` 的 Host/Origin 栅栏与浏览器凭据，再过自有头 `x-dhdm: 1`） |
| 命令 id | `dhdm:restart` / `dhdm:devtools` / `dhdm:panel` |

## 卸载

设置里点卸载（解绑命令、删状态目录），然后去插件页移除本包，再重启一次。

## 测试

`node --test test/*.test.mjs` —— 信任判断、清理计划、版本比较、体积统计。UI 手工验收。
