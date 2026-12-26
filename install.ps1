[CmdletBinding()]
param(
    [string]$InstallDir = (Join-Path $env:LOCALAPPDATA 'Programs\视频号下载器'),
    [string]$ShortcutDir = '',
    [switch]$NoShortcut
)

$ErrorActionPreference = 'Stop'

function Stop-Install {
    param([string]$Message)
    Write-Host ''
    Write-Host "[错误] $Message" -ForegroundColor Red
    exit 1
}

if ($env:OS -ne 'Windows_NT') {
    Stop-Install '此安装脚本仅支持 Windows 10/11。'
}

$sourceDir = $PSScriptRoot
$required = @(
    'app\server.mjs',
    '视频号下载器.vbs',
    'icon.ico',
    '使用说明.txt',
    'app\lib\config.mjs',
    'app\lib\cdp.mjs',
    'app\lib\download.mjs',
    'app\lib\feed.mjs',
    'app\lib\isaac64.mjs',
    'app\lib\util.mjs',
    'app\lib\yuanbao.mjs',
    'app\public\index.html',
    'app\public\app.js',
    'app\public\style.css',
    'app\public\favicon.ico'
)

foreach ($rel in $required) {
    if (-not (Test-Path -LiteralPath (Join-Path $sourceDir $rel) -PathType Leaf)) {
        Stop-Install "安装包不完整，缺少：$rel。请重新下载完整仓库或重新克隆。"
    }
}

# Node.js 22+ is required for the built-in fetch and WebSocket APIs.
$nodeCandidates = @()
if ($env:ProgramFiles) {
    $nodeCandidates += (Join-Path $env:ProgramFiles 'nodejs\node.exe')
}
$nodeCommand = Get-Command node.exe -ErrorAction SilentlyContinue
if ($nodeCommand -and $nodeCommand.Source) {
    $nodeCandidates += $nodeCommand.Source
}
$nodeExe = $nodeCandidates | Where-Object { $_ -and (Test-Path -LiteralPath $_ -PathType Leaf) } | Select-Object -First 1

if (-not $nodeExe) {
    Stop-Install '没有找到 Node.js。请先从 https://nodejs.org/ 安装 Node.js 22 或更高版本，然后重新打开安装程序。'
}

$versionOutput = (& $nodeExe --version 2>$null | Out-String).Trim()
if ($LASTEXITCODE -ne 0 -or $versionOutput -notmatch '^v?(\d+)\.') {
    Stop-Install "无法读取 Node.js 版本：$nodeExe"
}
$nodeMajor = [int]$Matches[1]
if ($nodeMajor -lt 22) {
    Stop-Install "需要 Node.js 22 或更高版本，当前为 $versionOutput。请升级后重试。"
}

$installFull = [System.IO.Path]::GetFullPath($InstallDir)
if ($installFull.TrimEnd('\') -ieq ([System.IO.Path]::GetFullPath($sourceDir)).TrimEnd('\')) {
    Stop-Install '安装目录不能是仓库本身。请在解压后的仓库中运行安装脚本。'
}

Write-Host '========================================'
Write-Host '  视频号下载器 - 安装程序'
Write-Host '========================================'
Write-Host "Node.js: $versionOutput"
Write-Host "安装位置: $installFull"
Write-Host ''

try {
    foreach ($sub in @('app', 'app\lib', 'app\public')) {
        $dir = Join-Path $installFull $sub
        if (-not (Test-Path -LiteralPath $dir)) {
            New-Item -ItemType Directory -Path $dir -Force | Out-Null
        }
    }

    # Copy only program files. Existing app\data (login state, history and
    # browser profile) is deliberately left untouched so reinstalling is safe.
    $topLevel = @('视频号下载器.vbs', 'icon.ico', '使用说明.txt', 'app\server.mjs')
    foreach ($rel in $topLevel) {
        Copy-Item -LiteralPath (Join-Path $sourceDir $rel) -Destination (Join-Path $installFull $rel) -Force
    }
    foreach ($sub in @('lib', 'public')) {
        $srcSub = Join-Path $sourceDir "app\$sub"
        $dstSub = Join-Path $installFull "app\$sub"
        Get-ChildItem -LiteralPath $srcSub -File | ForEach-Object {
            Copy-Item -LiteralPath $_.FullName -Destination (Join-Path $dstSub $_.Name) -Force
        }
    }
} catch {
    Stop-Install "复制程序文件失败：$($_.Exception.Message)"
}

$shortcutPath = $null
if (-not $NoShortcut) {
    try {
        if ([string]::IsNullOrWhiteSpace($ShortcutDir)) {
            $desktop = [Environment]::GetFolderPath('Desktop')
        } else {
            $desktop = $ShortcutDir
        }
        if (-not $desktop -or -not (Test-Path -LiteralPath $desktop)) {
            throw '无法定位当前用户的桌面目录。'
        }
        $shortcutPath = Join-Path $desktop '视频号下载器.lnk'
        $wsh = New-Object -ComObject WScript.Shell
        $lnk = $wsh.CreateShortcut($shortcutPath)
        $lnk.TargetPath = Join-Path $env:SystemRoot 'System32\wscript.exe'
        $lnk.Arguments = '"' + (Join-Path $installFull '视频号下载器.vbs') + '"'
        $lnk.WorkingDirectory = $installFull
        $lnk.Description = '视频号视频下载器'
        $lnk.IconLocation = (Join-Path $installFull 'icon.ico') + ',0'
        $lnk.Save()
    } catch {
        Stop-Install "程序文件已复制，但创建桌面快捷方式失败：$($_.Exception.Message)"
    }
}

Write-Host ''
Write-Host '[完成] 视频号下载器已安装。' -ForegroundColor Green
if ($shortcutPath) {
    Write-Host "桌面快捷方式：$shortcutPath"
    Write-Host '双击桌面上的「视频号下载器」即可启动。'
} else {
    Write-Host "启动命令：node `"$installFull\app\server.mjs`""
}
Write-Host '首次使用请在界面右上角点击“登录”，用手机微信扫码。'
Write-Host '登录状态只保存在本机，不会上传到 GitHub。'
exit 0
