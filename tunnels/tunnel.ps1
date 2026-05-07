# Polymarket VPS SSH 隧道（PowerShell 版，自动重连）
#
# 单 VPS:
#   .\tunnel.ps1                 前台启动 tunnel.config
#
# 多 VPS:
#   .\tunnel.ps1 -Name vps1      前台启动 tunnel.config.vps1
#   .\tunnel.ps1 -Name all       同时启动所有 tunnel.config* （每个一个新窗口）

param(
    [string]$Name = ""
)

$ErrorActionPreference = "Stop"
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $scriptDir

function Resolve-ConfigPath([string]$n) {
    if ([string]::IsNullOrEmpty($n)) { return Join-Path $scriptDir "tunnel.config" }
    return Join-Path $scriptDir "tunnel.config.$n"
}

function List-Configs {
    Get-ChildItem -Path $scriptDir -Filter "tunnel.config*" |
        Where-Object { $_.Name -ne "tunnel.config.example" } |
        ForEach-Object { $_.Name }
}

function Start-Tunnel([string]$ConfigFile) {
    if (-not (Test-Path $ConfigFile)) {
        Write-Host "❌ 配置文件不存在: $ConfigFile" -ForegroundColor Red
        $exampleHint = if ($ConfigFile -like "*.config") { "tunnel.config" } else { (Split-Path $ConfigFile -Leaf) }
        Write-Host "   首次使用：copy tunnel.config.example $exampleHint"
        return
    }

    # 解析 KEY=VALUE
    $config = @{}
    foreach ($line in Get-Content $ConfigFile) {
        $trim = $line.Trim()
        if ($trim -eq "" -or $trim.StartsWith("#")) { continue }
        if ($trim -match "^([^=]+)=(.*)$") {
            $config[$matches[1].Trim()] = $matches[2].Trim()
        }
    }

    $HOST_  = $config["HOST"]
    $PORTS_ = $config["PORTS"] -split '\s+' | Where-Object { $_ -ne "" }
    $AUTH   = if ($config["AUTH_METHOD"]) { $config["AUTH_METHOD"] } else { "key" }
    $PEM    = $config["PEM"]
    $PWD_   = $config["PASSWORD"]

    if (-not $HOST_ -or -not $PORTS_) {
        Write-Host "❌ $ConfigFile 缺少 HOST 或 PORTS" -ForegroundColor Red
        return
    }

    # 展开 PEM 路径
    if ($PEM) {
        $PEM = $PEM -replace "^~", $env:USERPROFILE
        $PEM = [Environment]::ExpandEnvironmentVariables($PEM)
    }

    # 校验依赖
    if ($AUTH -eq "key") {
        if (-not (Test-Path $PEM)) {
            Write-Host "❌ 私钥文件不存在: $PEM" -ForegroundColor Red
            return
        }
        try {
            $owner = (Get-Acl $PEM).Owner
            icacls $PEM /inheritance:r /grant:r "${owner}:F" 2>&1 | Out-Null
        } catch { }
    } elseif ($AUTH -eq "password") {
        if (-not (Get-Command plink -ErrorAction SilentlyContinue)) {
            Write-Host "❌ 密码登录需要 plink（PuTTY 套件）" -ForegroundColor Red
            Write-Host "   下载: https://www.chiark.greenend.org.uk/~sgtatham/putty/latest.html"
            return
        }
        if (-not $PWD_) {
            Write-Host "❌ AUTH_METHOD=password 但 PASSWORD 为空" -ForegroundColor Red
            return
        }
    } else {
        Write-Host "❌ AUTH_METHOD 必须是 key 或 password（当前: $AUTH）" -ForegroundColor Red
        return
    }

    $portArgs = @()
    foreach ($p in $PORTS_) {
        $portArgs += "-L"
        $portArgs += "${p}:localhost:${p}"
    }

    Write-Host "✓ 启动隧道（前台模式，Ctrl+C 退出）"
    Write-Host "  配置: $(Split-Path $ConfigFile -Leaf)"
    Write-Host "  HOST: $HOST_"
    Write-Host "  端口: $($PORTS_ -join ' ')"
    Write-Host "  鉴权: $AUTH"
    Write-Host ""

    $attempt = 0
    while ($true) {
        $attempt++
        Write-Host "[$([DateTime]::Now.ToString('HH:mm:ss'))] 尝试连接 (count $attempt)..." -ForegroundColor Cyan

        if ($AUTH -eq "key") {
            & ssh -N -i $PEM @portArgs $HOST_ `
                -o "ServerAliveInterval=30" -o "ServerAliveCountMax=3" `
                -o "ExitOnForwardFailure=yes" -o "TCPKeepAlive=yes" `
                -o "StrictHostKeyChecking=no" -o "UserKnownHostsFile=NUL"
        } else {
            & plink -ssh -N -batch -pw $PWD_ @portArgs $HOST_
        }

        $exitCode = $LASTEXITCODE
        Write-Host "[$([DateTime]::Now.ToString('HH:mm:ss'))] 隧道断开 (exit=$exitCode)，3 秒后重连..." -ForegroundColor Yellow
        Start-Sleep -Seconds 3
    }
}

# ── 主分发 ──
if ($Name -eq "all") {
    $configs = List-Configs
    if (-not $configs) {
        Write-Host "❌ 未找到任何 tunnel.config* 配置文件" -ForegroundColor Red
        exit 1
    }
    Write-Host "✓ 同时启动所有隧道（每个开一个新 PowerShell 窗口）" -ForegroundColor Green
    $scriptPath = $MyInvocation.MyCommand.Path
    foreach ($cfg in $configs) {
        # 从文件名解析 name：tunnel.config -> "" / tunnel.config.vps1 -> "vps1"
        $childName = if ($cfg -eq "tunnel.config") { "" } else { $cfg.Substring("tunnel.config.".Length) }
        $argList = @("-NoProfile", "-ExecutionPolicy", "Bypass", "-File", $scriptPath)
        if ($childName) { $argList += @("-Name", $childName) }
        Start-Process powershell.exe -ArgumentList $argList -WindowStyle Normal
        Start-Sleep -Milliseconds 200
    }
    Write-Host "  共启动 $($configs.Count) 个隧道窗口"
    return
}

Start-Tunnel (Resolve-ConfigPath $Name)
