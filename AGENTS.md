# AGENTS.md · dsh-dhdm

给在本仓库里干活的 agent。**只写本仓库特有的事**，通用的 Windows/npm/gh 规则在全局 AGENTS.md 里。

## 这是什么

DSH 桌面端管理插件：窗口角落一个面板 + 三个键位命令 + 四个 agent 工具，做重启宿主、DevTools 入口、体积与回收站清理、重启日志与诊断。Windows only。设计背景与里程碑在 `SPEC.md`。

## 结构

```
index.js            # 宿主半：8 条 /dhdm/* 路由 + 4 个工具 + 排程
client.js           # 客户端半：面板（shell.overlay）、命令注册、自报错误
lib/relaunch.ps1    # 「停 + 拉」执行体（fork 自 dsh-restart-dock）
lib/recycle.ps1     # 送回收站
lib/{trust,plan,measure,version,shell}.js   # 纯逻辑，单测覆盖
test/*.test.mjs     # node --test
```

两半分工是硬边界：**宿主半改动必须重启 DSH**，客户端半改完刷新页面即可。改动落在哪一半要先想清楚。

## 改代码前

- `node --test test/*.test.mjs` 必须全绿；新逻辑进 `lib/` 才有测试，别把判断写进 handler。
- 纯函数优先。路由里只做「信任闸 → 解析 → 调 lib → 回 JSON」。
- `.ps1` 改完必须补 UTF-8 **BOM** 并 `[scriptblock]::Create((Get-Content -Raw …))` 验解析；`edit` 每次都会吃掉 BOM。
- 两个壳都要能跑：执行体优先 `pwsh`，回退 5.1；判断 shell 只能走 `lib/shell.js`，别在脚本里写死解释器。
- 子进程失败先看 stderr，`stdio` 别设 `'ignore'`。

## 不可破坏的约束

- 安全：所有 `/dhdm/*` 必须先过 `trustCheck`（`x-dhdm: 1` + 拒绝 cross-site + 同源核对）。响应里不放凭据。
- 重启：目标进程**显式探测**，失败即拒，绝不按进程名猜；先锁目标再 WMI 交接，带 `-TargetPid`/`-TargetExe` 复核。
- 清理：`.dsh` 整棵树在移除守卫名单里，只能走回收站 API；先出预览清单，`attachments` 默认不勾，`sessions` 只统计；路径超 240 字符不删只报。
- 工具：只暴露幂等/可回滚的（status/sizes/dry-run/restart），重启默认延后。**不做 MCP**。
- 二改：LICENSE 里保留 `dsh-restart-dock` / 7gzgn 的署名，README 写明基于它改。

## 装到本机（开发时）

```sh
dest=~/.dsh/profiles/desktop/node_modules/dsh-dhdm
rm -rf "$dest" && cp -r . "$dest" && rm -rf "$dest/.tmp" "$dest/.git" "$dest/SPEC.md" "$dest/test"
```

profile 的 `cordis.patch.yml` 顶部的两行、`package.json` 的 `bundles`/`dependencies` 只需首次配好。改完重启：面板「重启」> 等恢复。

## 发版

1. 改 `package.json` 版本 → commit → push
2. `git tag -a v<版本> -m 'dsh-dhdm <版本>'` → push tag
3. `publish.yml` 校验 tag 与版本一致后 `npm publish --provenance`

不本地手发。改 `.github/workflows/*` 需要 `workflow` 作用域的 PAT（OAuth token 会 403）。包内不放 `.tmp` / `SPEC.md` / `test`，发前 `npm pack --dry-run` 核条目。

## 发布到市场

条目内容留在仓库根的 `market-entry.yml`，提 PR 时拷进 [awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin) 的 `data/plugins/th-dd__dsh-dhdm.yml`，跑 `node scripts/generate-readme.mjs` 验过后只提那一个文件。描述必须与代码一致；仓库需满 24 小时才可提。
