# recycle.ps1 — DHDM 的「进回收站」执行体
#
# 为什么不是 Remove-Item：
#   1. .dsh 整棵树在移除守卫名单里，Remove-Item 一律拒绝；
#   2. 原生删除无法用 restore 恢复，只有回收站能反悔。
# 所以走 Microsoft.VisualBasic.FileIO.FileSystem 的 SendToRecycleBin 重载。
#
# 输入输出都走文件，不靠管道（原生 exe 的输出管道在沙箱里会 access denied）。

param(
    [Parameter(Mandatory = $true)][string]$ListFile,
    [Parameter(Mandatory = $true)][string]$ReportFile
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName Microsoft.VisualBasic

function Write-Report($Payload) {
    try {
        $json = $Payload | ConvertTo-Json -Depth 5
        Set-Content -LiteralPath $ReportFile -Value $json -Encoding UTF8
    } catch { }
}

$result = [ordered]@{
    ok        = $true
    total     = 0
    recycled  = 0
    failed    = 0
    files     = 0
    errors    = @()
}

try {
    $raw = Get-Content -LiteralPath $ListFile -Raw -Encoding UTF8
    $targets = @($raw | ConvertFrom-Json)
} catch {
    $result.ok = $false
    $result.errors = @('list-unreadable')
    Write-Report $result
    exit 1
}

$result.total = $targets.Count

foreach ($target in $targets) {
    $path = [string]$target.path
    $recursive = -not ($target.deep -eq $false)
    if ([string]::IsNullOrWhiteSpace($path)) {
        $result.failed += 1
        $result.errors = @($result.errors) + 'empty-path'
        continue
    }
    if (-not (Test-Path -LiteralPath $path)) {
        # 已经不在了不算失败：判据是"现在没有"，不是"删成了"。
        $result.recycled += 1
        continue
    }

    try {
        if (Test-Path -LiteralPath $path -PathType Container) {
            if ($recursive) {
                [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory(
                    $path,
                    [Microsoft.VisualBasic.FileIO.UIOption]::OnlyErrorDialogs,
                    [Microsoft.VisualBasic.FileIO.RecycleOption]::SendToRecycleBin
                )
            } else {
                [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile(
                    $path,
                    [Microsoft.VisualBasic.FileIO.UIOption]::OnlyErrorDialogs,
                    [Microsoft.VisualBasic.FileIO.RecycleOption]::SendToRecycleBin
                )
            }
        } else {
            [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile(
                $path,
                [Microsoft.VisualBasic.FileIO.UIOption]::OnlyErrorDialogs,
                [Microsoft.VisualBasic.FileIO.RecycleOption]::SendToRecycleBin
            )
        }
        $result.recycled += 1
        $result.files += [int]($target.files)
    } catch {
        $result.failed += 1
        $result.ok = $false
        $result.errors = @($result.errors) + ($path + ' :: ' + $_.Exception.Message)
    }
}

Write-Report $result
if ($result.failed -gt 0) { exit 1 }
exit 0
