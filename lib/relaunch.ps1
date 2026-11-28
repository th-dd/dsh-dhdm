# relaunch.ps1 — DHDM 的「停 + 拉」执行体（fork 自 dsh-restart-dock 0.1.5 的同名文件，MIT / 7gzgn）
#
# 由宿主半 spawn 出来（detached），必须活在宿主被停掉之后。
# 顺序刻意是「先确认目标 → 再等 → 再停 → 再拉」：
#   · 探测失败一律拒绝，绝不按名字猜一个进程去杀；
#   · 放下报告，让下一次启动的宿主（和界面）能说清上次到底发生了什么。
#
# 兼容 Windows PowerShell 5.1（不用 PS7 才行的高级语法）。

param(
    # 调用者（宿主）的 pid：从它往上认 DSH 应用。用 -TargetPid 时可省略。
    [int]$CallerPid = 0,
    [Parameter(Mandatory = $true)][string]$StateDir,
    # 显式指定要重启的进程（测试与排障用）；不填就按 CallerPid 祖先链探测。
    [int]$TargetPid = 0,
    # 交接时带过来，用于复核「还是同一个可执行文件」。
    [string]$TargetExe = '',
    [int]$DelaySeconds = 2,
    # >0 时给拉起命令追加 --remote-debugging-port（DevTools 的 CDP 兜底通道）。
    [int]$DebugPort = 0,
    # 只探测、只出报告，不碰任何进程。用于自测与排障。
    [switch]$DryRun,
    # 内部用：标记「我是已经从宿主进程树里交接出来的副本」。
    [switch]$Handoff
)

$ErrorActionPreference = 'Stop'

# 状态目录要先有：下面任何一条日志都往它里面写，第一阶段的失败也得留得下来。
if ([string]::IsNullOrWhiteSpace($StateDir)) {
    $StateDir = Join-Path $env:USERPROFILE '.dsh\dhdm'
}
if (-not (Test-Path -LiteralPath $StateDir)) {
    New-Item -ItemType Directory -Force -Path $StateDir | Out-Null
}

$logPath = Join-Path $StateDir 'helper.log'
$reportPath = Join-Path $StateDir 'last.json'

function Write-Log([string]$Message) {
    $line = '[{0}] {1}' -f (Get-Date).ToString('HH:mm:ss.fff'), $Message
    try { Add-Content -LiteralPath $logPath -Value $line -Encoding UTF8 } catch { }
}

function Write-Report($State, $Extra) {
    $payload = [ordered]@{
        ok         = ($State -eq 'relaunched')
        state      = [string]$State
        at         = (Get-Date).ToString('o')
        callerPid  = $CallerPid
        targetPid  = 0
        targetExe  = ''
        newPid     = 0
        detail     = ''
        durationMs = 0
    }
    if ($null -ne $Extra) {
        foreach ($key in $Extra.Keys) { $payload[$key] = $Extra[$key] }
    }
    try {
        $json = $payload | ConvertTo-Json -Depth 5
        # 5.1 的 Set-Content -Encoding UTF8 会加 BOM，调用方 JSON.parse 会炸 —— 明确写无 BOM。
        [System.IO.File]::WriteAllText($reportPath, $json, (New-Object System.Text.UTF8Encoding($false)))
    } catch { }
}

function Get-ProcInfo([int]$ProcId) {
    if ($ProcId -le 0) { return $null }
    try {
        $cim = Get-CimInstance Win32_Process -Filter "ProcessId=$ProcId" -ErrorAction Stop
        if ($null -ne $cim) { return $cim }
    } catch { }
    # CIM 在个别环境（WMI 建的 pwsh 副本）会返回空，退回 Get-Process —— 它走的是系统信息调用。
    try {
        $proc = Get-Process -Id $ProcId -ErrorAction Stop
        $exe = ''
        try { $exe = [string]$proc.Path } catch { }
        $parent = 0
        try { if ($null -ne $proc.Parent) { $parent = [int]$proc.Parent.Id } } catch { }
        return [pscustomobject]@{
            ProcessId       = [int]$proc.Id
            Name            = [string]($proc.ProcessName + '.exe')
            ExecutablePath  = $exe
            CommandLine     = ''
            ParentProcessId = $parent
        }
    } catch {
        return $null
    }
}

# 一个进程是不是「DSH 那一侧」的。
function Test-DshProcess($Proc) {
    if ($null -eq $Proc) { return $false }
    $cmd = ''
    try { $cmd = [string]$Proc.CommandLine } catch { }
    if ($cmd -like '*dsh-desktop-host*') { return $true }
    $exeName = ''
    try { $exeName = [System.IO.Path]::GetFileNameWithoutExtension([string]$Proc.ExecutablePath) } catch { }
    if ([string]::IsNullOrEmpty($exeName)) { return $false }
    if ($exeName -ieq 'dsh') { return $true }
    if ($exeName -ieq 'DeepSeek Harness') { return $true }
    return $false
}

# 进程父子表：用 Get-Process（走系统信息调用，不依赖 CIM）。
# WMI 建出来的 pwsh 副本里 CIM 不可靠，之前整棵树的逻辑都靠它，一抽风就全崩。
function Get-ParentMap() {
    $map = @{}
    $all = @(Get-Process -ErrorAction SilentlyContinue)
    foreach ($p in $all) {
        $pp = 0
        try { if ($null -ne $p.Parent) { $pp = [int]$p.Parent.Id } } catch { }
        if (-not $map.ContainsKey($pp)) { $map[$pp] = New-Object System.Collections.ArrayList }
        [void]$map[$pp].Add([int]$p.Id)
    }
    return $map
}

# 用父子表递归收集全部后代。
function Get-Descendants([int]$RootId) {
    $byParent = Get-ParentMap
    $out = New-Object System.Collections.ArrayList
    $stack = New-Object System.Collections.Stack
    $stack.Push($RootId)
    while ($stack.Count -gt 0) {
        $cur = [int]$stack.Pop()
        if (-not $byParent.ContainsKey($cur)) { continue }
        foreach ($child in @($byParent[$cur])) {
            [void]$out.Add($child)
            $stack.Push($child)
        }
    }
    return $out
}

function Stop-Tree([int]$RootId) {
    $desc = Get-Descendants $RootId
    $allIds = @($RootId) + @($desc)
    # 先叶子后根：倒着杀，避免父进程先死留下孤儿。
    for ($i = $desc.Count - 1; $i -ge 0; $i--) {
        try { Stop-Process -Id $desc[$i] -Force -ErrorAction SilentlyContinue } catch { }
    }
    try { Stop-Process -Id $RootId -Force -ErrorAction SilentlyContinue } catch { }

    # 复查 + 清孤儿。判据必须精确：只清「父进程 pid 在本次清理名单里」的进程 ——
    # 不能按「父进程已死」判断，正常桌面版主进程的父进程本来就退了。
    # 不清孤儿的话，残留 web 宿主占着端口，新实例会报
    # desktop welcome: Web authentication failed，起一次崩一次。
    Start-Sleep -Milliseconds 700
    $set = @{}
    foreach ($id in $allIds) { $set[[string]$id] = $true }
    $orphanKilled = 0
    try {
        $map = Get-ParentMap
        foreach ($root in $allIds) {
            if (-not $map.ContainsKey([int]$root)) { continue }
            foreach ($child in @($map[[int]$root])) {
                if ($allIds -contains $child) { continue }
                try { Stop-Process -Id $child -Force -ErrorAction SilentlyContinue; $orphanKilled += 1 } catch { }
            }
        }
    } catch { }
    if ($orphanKilled -gt 0) { Write-Log ("清了 {0} 个孤儿进程（父进程在本次清理名单里）" -f $orphanKilled) }
    # 名单里还剩活着的，再补一刀。
    $stillAlive = 0
    foreach ($id in $allIds) {
        if ($null -ne (Get-Process -Id $id -ErrorAction SilentlyContinue)) {
            $stillAlive += 1
            try { Stop-Process -Id $id -Force -ErrorAction SilentlyContinue } catch { }
        }
    }
    if ($stillAlive -gt 0) { Write-Log ("补刀：名单里还有 {0} 个没退，再强杀一遍" -f $stillAlive) }
}

function Wait-Gone([int]$ProcId, [int]$TimeoutMs) {
    $deadline = (Get-Date).AddMilliseconds($TimeoutMs)
    while ((Get-Date) -lt $deadline) {
        $p = Get-Process -Id $ProcId -ErrorAction SilentlyContinue
        if ($null -eq $p) { return $true }
        Start-Sleep -Milliseconds 150
    }
    return $false
}

$sw = [System.Diagnostics.Stopwatch]::StartNew()
$selfPath = ''
try { $selfPath = [string](Get-Process -Id $PID).Path } catch { }
Write-Log ("start: pid={0} exe={1} ps={2} handoff={3} caller={4}" -f $PID, $selfPath, $PSVersionTable.PSVersion.ToString(), $Handoff, $CallerPid)

try {
    if ($TargetPid -le 0 -and $CallerPid -le 0) {
        throw '既没给 -TargetPid 也没给 -CallerPid：拒绝按名字猜一个进程去杀。'
    }

    # ---------- 1) 锁定目标 ----------
    $target = $null
    $resolution = ''

    if ($TargetPid -gt 0) {
        $target = Get-ProcInfo $TargetPid
        if ($null -eq $target) { throw ("指定的目标 pid {0} 不在运行" -f $TargetPid) }
        $resolution = 'explicit-target'
    }
    else {
        $anchorId = $CallerPid
        $anchor = $null
        for ($i = 0; $i -lt 12; $i++) {
            $candidate = Get-ProcInfo $anchorId
            if ($i -lt 4) {
                $shown = '<null>'
                if ($null -ne $candidate) { $shown = [string]$candidate.Name }
                Write-Log ("ancestor[{0}] pid={1} name={2}" -f $i, $anchorId, $shown)
            }
            if ($null -eq $candidate) { break }
            if (Test-DshProcess $candidate) { $anchor = $candidate; break }
            $parentId = [int]$candidate.ParentProcessId
            if ($parentId -le 0) { break }
            $anchorId = $parentId
        }
        if ($null -eq $anchor) {
            throw ("找不到 DSH 进程（从 pid {0} 往上 12 层都没有 dsh-desktop-host / dsh 标记）" -f $CallerPid)
        }

        # 爬到「同一可执行文件的最顶层」= 用户会双击的那个应用
        $exe = [string]$anchor.ExecutablePath
        if ([string]::IsNullOrEmpty($exe)) { throw ("pid {0} 拿不到可执行文件路径，拒绝重启" -f $anchorId) }
        $top = $anchor
        for ($i = 0; $i -lt 16; $i++) {
            $parent = Get-ProcInfo ([int]$top.ParentProcessId)
            if ($null -eq $parent) { break }
            $parentExe = ''
            try { $parentExe = [string]$parent.ExecutablePath } catch { }
            if ([string]::IsNullOrEmpty($parentExe)) { break }
            if ($parentExe -ne $exe) { break }
            # Chromium 子进程有 --type=，向上不能穿到渲染/GPU 进程
            if ([string]$parent.CommandLine -like '*--type=*') { break }
            $top = $parent
        }
        $target = $top
        $resolution = 'ancestor-walk'
    }

    $targetPid = [int]$target.ProcessId
    $targetExe = [string]$target.ExecutablePath
    $targetName = [string]$target.Name
    $targetArgs = ''
    try { $targetArgs = [string]$target.CommandLine } catch { }
    if ([string]::IsNullOrEmpty($targetExe) -or -not (Test-Path -LiteralPath $targetExe)) {
        throw ("目标 {0} 的 exe 不存在：{1}" -f $targetPid, $targetExe)
    }
    if ($targetPid -eq $PID) { throw '目标是 helper 自己，拒绝执行' }
    # 交接过来的副本要复核：pid 可能在这一秒内被别的进程复用。
    if (-not [string]::IsNullOrEmpty($TargetExe) -and $targetExe -ne $TargetExe) {
        throw ("目标 exe 变了：期望 {0}，实际 {1}" -f $TargetExe, $targetExe)
    }

    Write-Log ("plan: targetPid={0} name={1} exe={2} via={3}" -f $targetPid, $targetName, $targetExe, $resolution)

    # 拉起参数：原样复用目标进程自己的命令行（去掉可执行文件本身那一段）。
    # 必须在交接**之前**算好并存盘：副本里拿不到 CommandLine（CIM 不可靠）。
    $launchArgs = ''
    if (-not [string]::IsNullOrEmpty($targetArgs)) {
        $trimmed = $targetArgs.Trim()
        if ($trimmed.StartsWith('"')) {
            $endQuote = $trimmed.IndexOf('"', 1)
            if ($endQuote -gt 0) { $launchArgs = $trimmed.Substring($endQuote + 1).Trim() }
        } else {
            $space = $trimmed.IndexOf(' ')
            if ($space -gt 0) { $launchArgs = $trimmed.Substring($space + 1).Trim() }
        }
    }
    if ($DebugPort -gt 0 -and $launchArgs -notlike '*remote-debugging-port*') {
        $launchArgs = ($launchArgs + ' --remote-debugging-port=' + [string]$DebugPort).Trim()
    }
    $argsFile = Join-Path $StateDir 'launch-args.txt'
    if ($Handoff -and $TargetPid -gt 0 -and (Test-Path -LiteralPath $argsFile)) {
        try { $launchArgs = [string](Get-Content -LiteralPath $argsFile -Raw) } catch { }
        $launchArgs = $launchArgs.TrimEnd()
    } else {
        try { Set-Content -LiteralPath $argsFile -Value $launchArgs -Encoding UTF8 } catch { }
    }

    # ── 两段式交接 ──────────────────────────────────────────────────────────
    # 目标已经锁定，才把自己交给一个脱离进程树的副本（WMI 建的进程父是 WmiPrvSE）。
    # 把 pid/exe 一起带过去，副本就不必再靠 CIM 解析祖先链 —— WMI 建的 pwsh 副本里
    # 那条查询并不可靠（实测拿到 <null>）。
    if (-not $Handoff -and -not $DryRun) {
        $PSCommandPathQ = '"' + $PSCommandPath + '"'
        $StateDirQ = '"' + $StateDir + '"'
        $targetExeQ = '"' + $targetExe + '"'
        $inner = @(
            '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
            '-File', $PSCommandPathQ,
            '-StateDir', $StateDirQ,
            '-DelaySeconds', [string]$DelaySeconds,
            '-CallerPid', [string]$CallerPid,
            '-TargetPid', [string]$targetPid,
            '-TargetExe', $targetExeQ,
            '-Handoff'
        ) -join ' '
        if ($DebugPort -gt 0) { $inner = $inner + ' -DebugPort ' + [string]$DebugPort }
        $selfExe = ''
        try { $selfExe = [string](Get-Process -Id $PID).Path } catch { }
        if ([string]::IsNullOrEmpty($selfExe)) { $selfExe = 'powershell.exe' }
        try {
            $r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = ('"' + $selfExe + '" ' + $inner) } -ErrorAction Stop
            if ($r.ReturnValue -eq 0) {
                Write-Log ("handoff: 已交给脱离进程树的副本 pid={0}" -f $r.ProcessId)
                exit 0
            }
            Write-Log ("handoff rc={0}，改为就地执行" -f $r.ReturnValue)
        } catch {
            Write-Log ("handoff 失败，改为就地执行：{0}" -f $_.Exception.Message)
        }
    }
    Write-Report 'armed' @{
        targetPid = $targetPid
        targetExe = $targetExe
        detail    = ('已锁定目标：{0}（{1}）' -f $targetName, $targetPid)
    }

    if ($DryRun) {
        $sw.Stop()
        Write-Log ("dry-run: would relaunch {0} with args [{1}]" -f $targetExe, $launchArgs)
        Write-Report 'dry-run' @{
            targetPid  = $targetPid
            targetExe  = $targetExe
            durationMs = [int]$sw.ElapsedMilliseconds
            detail     = ('dry run：会停掉 {0}（{1}）及其子树，再按原命令行拉起' -f $targetPid, $targetName)
            launchArgs = $launchArgs
        }
        exit 0
    }

    # ---------- 3) 等一会儿：让 HTTP 响应先回到界面 ----------
    if ($DelaySeconds -gt 0) { Start-Sleep -Seconds $DelaySeconds }

    # ---------- 4) 停 ----------
    Write-Log ("stopping tree of {0}" -f $targetPid)
    Stop-Tree $targetPid

    if (-not (Wait-Gone $targetPid 20000)) {
        Write-Log ("target {0} 20s 内没有退出，再强杀一轮" -f $targetPid)
        Stop-Tree $targetPid
        if (-not (Wait-Gone $targetPid 8000)) {
            throw ("进程 {0} 停不下来（可能被保护或被别的实例占着），已放弃拉起以免出现两个实例" -f $targetPid)
        }
    }
    # 给端口/锁文件留足释放时间（实测只等 600ms 会让 --remote-debugging-port 静默绑定失败）。
    Start-Sleep -Seconds 3

    # ---------- 5) 拉 ----------
    # 必须经 Explorer 打开 .lnk：helper 是 detach 起来的，直接 Process::Start 出来的
    # Electron 不在交互桌面会话里，实测报告是「新进程一起来就退了」。
    $workingDir = ''
    try { $workingDir = Split-Path -Parent $targetExe } catch { }
    $procName = ''
    try { $procName = [System.IO.Path]::GetFileNameWithoutExtension($targetExe) } catch { }
    Write-Log ("relaunching via explorer: {0} {1}" -f $targetExe, $launchArgs)

    $lnkPath = Join-Path $StateDir ('launch-' + (Get-Date).ToString('HHmmss') + '.lnk')
    $lnkReady = $false
    try {
        $wsh = New-Object -ComObject WScript.Shell
        $link = $wsh.CreateShortcut($lnkPath)
        $link.TargetPath = $targetExe
        $link.Arguments = $launchArgs
        if (-not [string]::IsNullOrEmpty($workingDir)) { $link.WorkingDirectory = $workingDir }
        $link.Save()
        $lnkReady = Test-Path -LiteralPath $lnkPath
    }
    catch {
        Write-Log ("创建 .lnk 失败：" + $_.Exception.Message)
    }

    $newPid = 0
    $launchVia = ''
    if ($lnkReady) {
        # 拉起前先记下已存在的同名进程 —— 它们可能是另一个实例（救援通道），不能当成新的。
        $beforeIds = @(Get-Process -Name $procName -ErrorAction SilentlyContinue | ForEach-Object { [int]$_.Id })
        try { Start-Process -FilePath 'explorer.exe' -ArgumentList $lnkPath } catch { Write-Log ("explorer 启动失败：" + $_.Exception.Message) }
        $deadline = (Get-Date).AddSeconds(40)
        while ((Get-Date) -lt $deadline) {
            Start-Sleep -Milliseconds 400
            if ([string]::IsNullOrEmpty($procName)) { break }
            $fresh = @(Get-Process -Name $procName -ErrorAction SilentlyContinue | Where-Object { $beforeIds -notcontains [int]$_.Id })
            if ($fresh.Count -gt 0) { $newPid = [int]$fresh[0].Id; break }
        }
        if ($newPid -gt 0) {
            $launchVia = 'explorer'
            Write-Log ("explorer 拉起成功：newPid={0}（拉起前已有 {1} 个同名进程，已排除）" -f $newPid, $beforeIds.Count)
        }
    }

    if ($newPid -le 0) {
        Write-Log 'explorer 没能拉起新进程，退回直接 Start-Process（可能起不来窗口）'
        $psi = New-Object System.Diagnostics.ProcessStartInfo
        $psi.FileName = $targetExe
        $psi.Arguments = $launchArgs
        if (-not [string]::IsNullOrEmpty($workingDir)) { $psi.WorkingDirectory = $workingDir }
        $psi.UseShellExecute = $true
        $started = [System.Diagnostics.Process]::Start($psi)
        Start-Sleep -Milliseconds 1500
        if ($null -ne $started) { try { $newPid = [int]$started.Id; $launchVia = 'direct' } catch { } }
    }

    if ($newPid -le 0) { throw '拉起失败：Explorer 与直接 Start 都没拿到新进程' }

    Start-Sleep -Milliseconds 1500
    $alive = Get-Process -Id $newPid -ErrorAction SilentlyContinue
    if ($null -eq $alive) { throw ("新进程 {0} 一起来就退了（看 exe / 参数的兼容性）" -f $newPid) }

    $sw.Stop()
    Write-Log ("done: newPid={0} in {1}ms" -f $newPid, $sw.ElapsedMilliseconds)
    Write-Report 'relaunched' @{
        targetPid  = $targetPid
        targetExe  = $targetExe
        newPid     = $newPid
        launchArgs = $launchArgs
        launchVia  = $launchVia
        durationMs = [int]$sw.ElapsedMilliseconds
        detail     = ('已停下 {0}，并重新拉起为 {1}（经 {2}）' -f $targetPid, $newPid, $launchVia)
    }
    exit 0
}
catch {
    $sw.Stop()
    $message = $_.Exception.Message
    Write-Log ("failed: " + $message)
    Write-Log ("at: " + $_.InvocationInfo.PositionMessage)
    Write-Report 'failed' @{
        targetPid  = $(if ($targetPid -gt 0) { $targetPid } else { 0 })
        targetExe  = $(if ([string]::IsNullOrEmpty($targetExe)) { '' } else { $targetExe })
        launchArgs = $(if ([string]::IsNullOrEmpty($launchArgs)) { '' } else { $launchArgs })
        detail     = $message
        durationMs = [int]$sw.ElapsedMilliseconds
    }
    exit 1
}
