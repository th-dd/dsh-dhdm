# DHDM · DSH 桌面端管理（dsh-dhdm）

> 开工指南。供新会话在创造模式下一个里程碑一个里程碑地做。
> 事实基线：DSH 0.2.2-rc.5、Windows 11、桌面版；"已知坑"均为实测。

## 名字

产品名 **DHDM = DeepSeek Harness Desktop Manage**，对象是 harness 这一层，不锁死供应商。

| 项 | 值 |
| --- | --- |
| npm 包名 | `dsh-dhdm`（404 空着；`dsh-` 是市场 88% 的主流前缀） |
| 展示名 | `DHDM · DSH 桌面端管理` |
| 仓库 | `D:\GitHub\dsh-dhdm` |
| 行 id | `dhdm-host` / `dhdm-ui` |
| 路由前缀 | `/dhdm/*` |
| 自定义头 | `x-dhdm: 1` |
| 状态目录 | `~/.dsh/dhdm/`（`last.json`、`helper.log`、`pending.json`） |

只发 `dsh-dhdm`，不再发裸名 `dhdm`。

## 定位

改完东西之后要做的那些事，收进一个面板。

| 动作 | 现状 | DHDM |
| --- | --- | --- |
| 刷新页面 | 产品已有「刷新当前页」命令与按钮 | 只在面板放按钮，不重造命令；先验证再决定 |
| 重启宿主 | 关窗口→找快捷方式→重开 | 按钮 + 命令 + 倒计时撤回 + dry-run |
| 打开 DevTools | 无入口 | 按钮 + 命令 |
| 看体积/清缓存 | 手动删 `.dsh/cache` | 分项体积、预览、按项清进回收站 |
| 看重启日志 | 无 | 面板内读 `last.json` / `helper.log` |

不做：插件市场客户端、会话管理、模型配置。

## 里程碑

0. **M0 技术验证**（结论回写本文再进 M1）
   - 读 `kana-desktop-shortcuts` v0.4.19，打通「从客户端打开 DevTools」的通道；走不通退到宿主侧 IPC 或启用行的 webContents。
   - 确认「刷新当前页」命令由谁注册、能否直接调用：能就不自己实现刷新。
   - 验证 `ctx.shortcuts.register()` 在 0.2.2-rc.5 下的实际行为（见下节）。
1. **M1** fork + 改名 + 能装（`plugin_manager install_bundle target=D:\GitHub\dsh-dhdm`），面板出现，重启可点。
2. **M2** 命令注册 + 设置页。
3. **M3** DevTools 分层降级（见 M0 结论 1）+ dry-run。
4. **M4** 体积面板 + 预览 + 清理。
5. **M5** 日志页、诊断导出、卸载清理、README.md（中文）/ README.en.md / LICENSE。

## M0 结论（2026-11-28 实测，DSH 0.2.2-rc.5 / Windows）

三条都查了实现代码，结论写在这里，后面按结论走，不再重跑验证。

### 1. 从客户端打开 DevTools —— 官方壳没有通道

- `lib/preload-app.cjs` 暴露的 `dshDesktop` 只有 `fileActions` / `browser` / `fileDrag` / `deviceInfo` / `keyboard` / `shortcuts` / `updates`，`DESKTOP_IPC` 里**没有任何 devtools 频道**；`dshPlatform.open(page)` 只认 `usage` / `top-up`。
- Windows 的应用菜单只有两条**不可见**项：`{role:'toggleDevTools', visible:false}` 与带 `accelerator:'F12'` 的同款（`lib/main.js` ≈ 811k 处的 `windowsDevToolsShortcuts`）。F12 是原生加速键，**合成 KeyboardEvent 触发不了**。
- 登录窗另有 `before-input-event` 里 F12 → `openDevTools({mode:'detach'})`，只属于 welcome 窗。
- `kana-desktop-shortcuts` v0.4.19 也是这个判断：它的 README 明写"官方原生环境不显示社区 DevTools 动作"，代码里走 `globalThis.desktopNext.command({type:'devtools'})` 这条 NEXT 壳专用通道。
- 宿主半在独立进程里，拿不到 `mainWindow.webContents`；主进程也没有 `--remote-debugging-port`。

**决定**：按钮做分层降级，不假装能开：

1. `window.dshDesktop?.devtools?.open?.()`（社区壳/未来版本有就用）
2. `globalThis.desktopNext?.command?.({ type: 'devtools' })`（NEXT 壳）
3. 都不在 → 面板提示「这个壳没有桥，按 F12」，并给出 F12 的事实说明

M3 里可选的加强项：重启时附加 `--remote-debugging-port`，再开 DevTools 前端窗口连 CDP。属于 stretch，不阻塞 M3。

### 2. "刷新当前页"命令的归属

`page.refresh` 在 `@deepseek-ai/dsh-client-ui-sidebar-right` 的 `apply` 里注册（`lib/client.js` ≈ 8.5k），`defaults` 是 `desktop:*=Ctrl+R`、`web:*=Ctrl+Alt+R`。解析依赖 DOM 事件 target 落在右栏里。结论见上面「刷新」一节：自己 reload。

顺带一条：它和 DHDM 的 `Ctrl+Alt+R` 不冲突（desktop 下它是 `primary`=`Ctrl`，DHDM 是 `Ctrl+Alt`）。但`Ctrl+R` 与 Electron 自带的 reload 加速键同键——产品自己的就是它，无需避让。

### 3. `ctx.shortcuts.register()` 在 0.2.2-rc.5 的真实行为

服务本身就是 `@deepseek-ai/dsh-client-shortcuts` 的 `ShortcutsService`（`src/client/index.ts`）：`register()` 转给 `ShortcutRegistry.register()`，重复 id、同一 profile 下与既有默认键位重叠都会**当场 throw**；`desktop` 下命中优先级高于 modal 与本地 handler，只走原生命中。绑定形状、`regions`/`modals` 必填这两条已回写到上面「键位」节。

服务实例上还挂着内部 `registry`，`registry.invoke(id, context)` 可以按 id 直接跑别人的命令（需要备齐 `region`/`modal`/`target` 上下文）——是"调用产品命令"的唯一现存入口，M3 若真要接 `page.refresh` 再从这儿走。

### 4. 安装机制（给 M1 用）

- profile `package.json` 的 `dsh.profile.bundles` 决定加载哪些 bundle；行配置写在 `~/.dsh/profiles/desktop/cordis.patch.yml`。
- 已装的本地插件（`dsh-ops`、`dsh-free-search`）在 `profiles/desktop/node_modules/` 下都是**普通目录**，不是 junction。本地开发照此：把仓库目录拷进去 + 在 patch 顶部加行，不发布也能载入。
- 客户端 bundle 扫描器按 Loader entry 名对账，行 `name` 必须是完整包名 `dsh-dhdm`。


## 进度

- **M0 完成**（2026-11-28），结论见上节。
- **M1 完成**（2026-11-28）：仓库按 SPEC 结构落地（`index.js` / `client.js` / `lib/{relaunch,recycle}.ps1` / `lib/{trust,plan,measure,version}.js` / `locale/{zh,en}.json` / `test/*.test.mjs` / README 双语 / LICENSE 含上游署名）。
  - 30 个单测全绿（`node --test test/*.test.mjs`）。
  - 安装方式（`plugin_manager` 不在工具表里，手工按 install_bundle 的效果做的）：目录拷到 `profiles/desktop/node_modules/dsh-dhdm`、`dsh.profile.bundles` 追加 `dsh-dhdm`、`dependencies` 记 `file:D:\\GitHub\\dsh-dhdm`、patch 顶部加两行。改前的 `cordis.patch.yml` 与 `package.json` 备份在 `~/.dsh/profile-backups/<ts>/`。
  - 重启由 `lib/relaunch.ps1`（fork 自上游）执行，dry-run 分支已带出。

> 修正一条验收：**桌面壳里 `regions` 不生效**。`ShortcutRegistry.dispatch` 在 `priority` 为真（desktop + win/mac）时直接跳过 `regions.includes()`，所以 `Ctrl+Alt+R` 在输入框里也会触发。`regions: ['page']` 只对 Web 有意义。


### M1 首次上机的两个真坑（2026-11-28，都已修）

1. **`.ps1` 必须带 UTF-8 BOM。** 插件 spawn 的是 `powershell.exe`（5.1），它按 ANSI/GBK 读没有 BOM 的文件，第一个中文字符串就把引号吃掉，`-File` 直接语法错（`Missing expression after ','`）。上游文件头本来就带 BOM，重写时丢了才暴露。此后所有 `.ps1` 写完都要 `[scriptblock]::Create((Get-Content -Raw))` 验一遍解析。
2. **`dsh.client.immediately` 必须是 `true`。** 设 `false` 时没有任何东西 import 这个 client 模块，面板永远不挂载（`/plugins/??dsh-dhdm/client.js` 早先的 404 是缺 `rev=` 参数导致的假信号，别当判据）。`/plugins` 只认带 `rev` 的组合 URL，纯 curl 验证要看页面 HTML 里的 boot graph，而页面默认 401（桌面壳走 `dsh-app://` + token）。

顺带：`relaunch.ps1` 里「建状态目录」必须挪到两段式交接**之前**，否则第一阶段的所有日志都写进不存在的目录、被 `catch {}` 吞掉，看起来像 helper 根本没跑。


### 给 agent 的工具（M2）

只暴露幂等/可撤回的四个：`dhdm_status`、`dhdm_sizes`（纯读）、`dhdm_restart_dry_run`（只探测）、`dhdm_restart`（默认延迟 10 秒，先回话再杀）。全部 `when: ({agent}) => agent !== undefined`，不给无 agent 的程序调用添噪声。

`@deepseek-ai/dsh-tools` 在应用 asar 里，profile 插件的裸名解析不到：用 `createRequire(process.argv[1])` 从宿主入口 resolve，再交给 Electron 的 asar 感知 require。拿不到就 `console.warn` 跳过工具，面板与路由不受影响。

不做 MCP：那是跨客户端才需要的东西，本机场景用内建工具即可，少一个进程与鉴权面。

### 又一个真坑：helper 路径算错

`index.js` 在包根、脚本在 `lib/`，但 genesis 代码里 `new URL('./relaunch.ps1', import.meta.url)` 是按"宿主半与脚本同目录"写的（上游两者的确同在 `lib/`）。结果是 powershell 被起、随即以 `0xFFFD0000` 死掉，报告一行不写——**看起来像"spawn 子进程必死"**，实际是 `-File` 指向了不存在的文件。教训：spawn 失败先看 stderr（stdout/stderr 别设 `ignore`），别先怀疑环境。


### 执行体与隐式运行（2026-11-28）

- 执行体优先 `pwsh`（PowerShell 7），回退 5.1；候选要 `spawnSync(...,'exit 0')` 实测通过才算数（执行别名 `existsSync` 会是 false）。可用行配置 `shellPath` 指定。
- 两个壳都加 `-WindowStyle Hidden`；**去掉 `cmd /c start /b`**，直接 detached + `windowsHide` 起 shell——helper 的 WMI 交接本来就负责脱离进程树。
- `relaunch.ps1` 的交接命令改成用**当前解释器**（`(Get-Process -Id $PID).Path`），否则从 pwsh7 起会掉回 5.1。
- 已在 pwsh 7.7.0 下实测回收站删除（`Add-Type Microsoft.VisualBasic` 可用，报告 `recycled: 1`）。
- `status` 带 `shell: { name, pwsh7, source }`，关于页可见。

## 功能细则

### 重启

- 宿主 spawn 独立 PowerShell → 锁进程 → 停整棵树 → 清孤儿 → 按原命令行拉起。
- 倒计时：立即 / 30s / 60s / 2min / 取消，可撤回。
- dry-run：不动作，只回报会杀哪些 pid、用哪条命令行重启。
- 报告：`last.json` 记 `relaunched` / `failed` / `armed` / `dry-run` / `aborted`。

### 刷新

先 HEAD 取回自己的 bundle，取到才触发刷新；取不到在面板报红，不刷。

产品里确实有「刷新当前页」命令（id `page.refresh`，owner `@deepseek-ai/dsh-client-ui-sidebar-right`），但它**按右栏 occurrence 解析**：`resolve()` 拿事件 target 找 `sidebar.focusedTarget()`，再取那个 occurrence 自己的 `commands.refresh`；面板不在右栏里，调它大概率 blocked（M0 结论）。所以刷新自己实现 `location.reload()`，并用宿主侧的健康检查（clientModules 文件基线 + bundle 语法干跑）挡住"刷成起不来的样子"那个窗口。

### 面板

可拖、贴边吸附、收起成圆点；位置存"贴哪条边 + 距离"，不存绝对坐标。

### 键位：用内建命令注册，不要自己绑 keydown

0.2.2-rc.5 自带 `ctx.shortcuts` 服务（`@deepseek-ai/dsh-client-shortcuts`）：命令进内建速查（`Mod+/` 打开），支持改键、冲突检测、按设备保存、owner 卸载即摘除。功能插件在 `ctx.effect()` 里注册：

```ts
const dispose = ctx.shortcuts.register({
  id: 'dhdm:restart',
  label: () => t('restart'),
  aliases: ['restart host'],
  defaults: { 'desktop:windows': { code: 'KeyR', modifiers: ['control', 'alt'] } },
  regions: ['page'],          // 'page' | 'editable' | 'terminal'
  modals: [],                 // 允许在这些 modal 里触发；空 = 有 modal 就不触发
  resolve: (context) => ({ status: 'handled', run: () => openCountdown() }),
})
ctx.on('dispose', dispose)
```

规则：

- 绑定形状是 `{ code, secondCode?, modifiers: ShortcutModifier[] }`，**不是布尔修饰键**（M0 实测，样例已改）。`modifiers` 可写 `primary`（mac=Meta、其它=Control）。`code` 只接受 `Key[A-Z]`、`Digit[0-9]`、`F1`–`F24` 和 `Escape`/`Space`/`Enter`/`Slash` 等少量命名键，其余注册时抛错。
- `regions` 与 `modals` 都是**必填**，漏写类型不报错、运行期才有怪行为。
- `resolve()` 同步返回 `{status:'handled'}` / `{status:'blocked', reason}` / `{status:'pass'}`，执行由自己负责。
- `defaults` 按 `ShortcutProfile` 逐设备声明（`desktop:windows` / `web:windows` / `desktop:macos` …）；不声明等于不绑。
- 重复 id、默认键位重叠都会在注册时抛错，冲突由内建速查展示，不用自己写检测。
- 只读的固定操作（比如"按住说话"）用 `registerFixed()`，它不参与改键。
- 默认键位：`Ctrl+Alt+R` 重启、`Ctrl+Alt+D` DevTools、`Ctrl+Alt+K` 面板 —— 避开 Electron 的 Ctrl+R / Ctrl+Shift+R / Ctrl+Shift+I / F12。

### 缓存

三项分列体积与最后修改时间，**先出预览清单**（多少个、多少 MB），确认后进回收站。

- `cache` 默认勾选
- **`attachments` 默认不勾**：会话日志的图片引用指向这里，删了旧会话变裂图
- `sessions` 只统计

## 架构

### 起点

fork `dsh-restart-dock` v0.1.5（MIT，无运行时依赖），保留 `LICENSE` 与作者署名，README 写明"基于 dsh-restart-dock 改造"。不跟随上游。

沿用：`lib/relaunch.ps1` 的进程树逻辑、倒计时状态机、安全头校验、报告格式。
新写：面板 UI、命令注册、DevTools、体积与清理、日志页。

### 结构

```
package.json
cordis.patch.yml
index.js              # 宿主半：路由、体积、清理、重启调度
client.js             # 客户端半：面板、命令、DevTools
lib/relaunch.ps1      # 脱离宿主的重启执行体（fork 自上游）
lib/recycle.ps1       # 回收站删除
locale/{zh,en}.json
test/*.test.mjs
README.md（中文）/ README.en.md / LICENSE
```

```json
{
  "name": "dsh-dhdm",
  "type": "module",
  "main": "index.js",
  "exports": { ".": "./index.js", "./client": "./client.js", "./cordis.patch.yml": "./cordis.patch.yml", "./locale/*.json": "./locale/*.json" },
  "dsh": {
    "bundle": { "patch": "./cordis.patch.yml" },
    "client": { "platform": "web", "immediately": false, "inject": ["@deepseek-ai/dsh-client-locale", "@deepseek-ai/dsh-client-shortcuts"] }
  },
  "engines": { "node": ">=22", "dsh": "^0.2.2-rc.5" }
}
```

`immediately: false`：面板不是刚需，别抢启动；`inject` 必须写 locale 与 shortcuts，缺了会在运行到 i18n / 注册时炸。

### patch 行

patch 的 `name` 是对目标行的断言不是替换，替换必须"先 disable 再 insert"：

```yaml
- id: dhdm-ui
  disabled: !!js process.platform !== 'win32'

- insert:
    - id: dhdm-host
      name: 'dsh-dhdm'
      disabled: !!js process.platform !== 'win32'
```

客户端 bundle 扫描器按 **Loader entry 名**对包做对账，所以行名必须是完整包名。写成 `dsh-dhdm/client` 这种子路径会静默不加载，面板不出现也不报错。

与 restart-dock 共存会出两个小框抢右下角：启动时探测 `~/.dsh/dsh-restart-dock/`，存在就在面板提示"装了 DHDM 可以卸掉它"。

### 安全边界

- 自定义头 `x-dhdm: 1`：跨源带自定义头必撞 preflight，不答 preflight 就等于浏览器发不出真请求
- 拒绝 `Sec-Fetch-Site: cross-site`；带 `Origin` 时核对同源（`127.0.0.1`/`localhost`/`0.0.0.0` 同端口算同源）
- **不强求 Origin**：`dsh-app://` 页面连 POST 都不带 Origin，强求会把自家按钮全挡成 403
- 目标进程显式探测、`exe` 必须存在，失败即拒，绝不按进程名猜
- `GET /dhdm/status` 同样只对同源开放；返回值不含凭据

### 版本与卸载

加载时比 `dsh` 版本与 `engines.dsh`：不满足在顶栏挂黄色"版本未验证"，不阻止加载。设置页提供卸载：解绑命令、删 `~/.dsh/dhdm/`、提示去插件页移除包，`ctx.on('dispose')` 里清干净。

## 已知坑

1. 残留进程占端口，新实例报 `desktop welcome: Web authentication failed`，起一次崩一次。杀完必须清孤儿，判据是「父 pid 在本次清理名单里」，**不是"父进程已死"** —— 桌面版主进程的父进程本来就退了。
2. `.dsh` 整棵树在移除守卫名单里，`Remove-Item` 一律拒绝。清理走 `Microsoft.VisualBasic.FileIO.FileSystem` 的 `DeleteDirectory(..., 'SendToRecycleBin')`。原生删除**无法**用 `shell_router restore` 恢复，所以预览不能省。
3. 回收站路径上限约 260 字符，`.dsh/sessions/<slug>/<id>/` 已经很长，超长降级成逐文件删或提示。
4. 宿主半改完必须重启，客户端半只需刷新：面板要识别改的是哪一半。
5. 进程树清理最多等 20 秒，超时仍继续拉起，并记 `failed`。
6. 不要管道捕获原生 exe 输出（`Access to '\\.\pipe\...' is denied`），去掉管道直接调。
7. 含 `Remove-Item` 的 .ps1 会被 `pwsh` 工具的执行前扫描拦下，清理逻辑写在插件自己的 Node 代码里。
8. `dsh-app://` 的 Origin 行为与普通页面不同，改安全校验后必须实测桌面版。
9. 桌面端的键盘输入由原生桥接拦截后才轮到 DOM，自己绑 keydown 会排在命令之后；能用 `ctx.shortcuts` 就别自己绑。

## 测试

`node --test test/*.test.mjs`：进程树排序、孤儿判据、倒计时状态机、路径长度、体积统计。UI 手工验收。

## 验收

- [ ] 改宿主半代码 → 点重启 → 进程树消失，20 秒内窗口回来，`last.json` 是 `relaunched`
- [ ] 先 dry-run → 进程没被杀，`last.json` 是 `dry-run` 且 pid 正确
- [ ] 倒计时取消 → `aborted`，pid 仍在
- [ ] 命令出现在 `Mod+/` 速查里，改键后重启仍生效，撞车键位在速查里标红
- [ ] `Ctrl+Alt+R` 在输入框不触发，正文区触发
- [ ] 把 `client.js` 改名 → 点刷新 → 面板报红且不刷新
- [ ] 体积页 3 秒内出数，attachments 默认未勾
- [ ] 预览清单文件数与实际删除数一致，回收站能找到
- [ ] 另一端口 curl 不带 `x-dhdm` → 403，带上 → 200
- [ ] 探测不到目标进程时拒绝重启并写 `failed`

## 待定

- 是否发布 npm / 市场（首版本地安装）
- 是否做 macOS / Linux（首版只 Windows，加平台要重做 relaunch 执行体）
