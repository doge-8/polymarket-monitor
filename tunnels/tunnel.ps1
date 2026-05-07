# Polymarket VPS SSH 隧道（PowerShell 版，自动重连）
#
# 用法：
#   双击 tunnel.bat 启动
#   或 PowerShell 里:  .\tunnel.ps1
#
# 配置：
#   首次使用：copy tunnel.config.example tunnel.config，然后编辑
#   - HOST=user@ip
#   - PORTS=3456 3457 ...
#   - AUTH_METHOD=key 或 password
#   - PEM=路径（key 模式）
#   - PASSWORD=密码（password 模式）

$ErrorActionPreference = "Stop"
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$configFile = Join-Path $scriptDir "tunnel.config"

# ── 加载配置 ────────────────────────────────────────
if (-not (Test-Path $configFile)) {
    Write-Host "❌ 配置文件不存在: $configFile" -ForegroundColor Red
    Write-Host "   先复制模板:  copy tunnel.config.example tunnel.config"
    Write-Host "   然后编辑 tunnel.config 填入实际值"
    exit 1
}

# 解析 KEY=VALUE 格式（# 开头是注释；空行跳过）
$config = @{}
foreach ($line in Get-Content $configFile) {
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
    Write-Host "❌ tunnel.config 缺少 HOST 或 PORTS" -ForegroundColor Red
    exit 1
}

# 展开 PEM 路径里的 ~ 和 $env:USERPROFILE
if ($PEM) {
    $PEM = $PEM -replace "^~", $env:USERPROFILE
    $PEM = [Environment]::ExpandEnvironmentVariables($PEM)
}

# ── 校验依赖 ────────────────────────────────────────
if ($AUTH -eq "key") {
    if (-not (Test-Path $PEM)) {
        Write-Host "❌ 私钥文件不存在: $PEM" -ForegroundColor Red
        exit 1
    }
    # Windows OpenSSH 要求私钥权限严格（owner-only）
    # 自动尝试用 icacls 修复（失败则提示手动）
    try {
        $owner = (Get-Acl $PEM).Owner
        icacls $PEM /inheritance:r /grant:r "${owner}:F" 2>&1 | Out-Null
    } catch {
        Write-Host "⚠ 自动修正权限失败，如果 ssh 报 UNPROTECTED PRIVATE KEY FILE，请手动：" -ForegroundColor Yellow
        Write-Host "   右键私钥文件 → 属性 → 安全 → 高级 → 禁用继承 → 删除其他用户 → 只保留本账号"
    }
} elseif ($AUTH -eq "password") {
    # Windows 上没有 sshpass，用 plink（PuTTY 套件自带）
    $plink = Get-Command plink -ErrorAction SilentlyContinue
    if (-not $plink) {
        Write-Host "❌ 密码登录需要 plink（PuTTY 套件）" -ForegroundColor Red
        Write-Host "   下载: https://www.chiark.greenend.org.uk/~sgtatham/putty/latest.html"
        Write-Host "   或用密钥登录（推荐）：把 tunnel.config 改成 AUTH_METHOD=key"
        exit 1
    }
    if (-not $PWD_) {
        Write-Host "❌ AUTH_METHOD=password 但 tunnel.config 中 PASSWORD 为空" -ForegroundColor Red
        exit 1
    }
} else {
    Write-Host "❌ AUTH_METHOD 必须是 key 或 password（当前: $AUTH）" -ForegroundColor Red
    exit 1
}

# ── 拼参数 ──────────────────────────────────────────
$portArgs = @()
foreach ($p in $PORTS_) {
    $portArgs += "-L"
    $portArgs += "${p}:localhost:${p}"
}

Write-Host "✓ 启动隧道（前台模式，Ctrl+C 退出）"
Write-Host "  HOST: $HOST_"
Write-Host "  端口: $($PORTS_ -join ' ')"
Write-Host "  鉴权: $AUTH"
Write-Host ""

$attempt = 0
while ($true) {
    $attempt++
    Write-Host "[$([DateTime]::Now.ToString('HH:mm:ss'))] 尝试连接 (count $attempt)..." -ForegroundColor Cyan

    if ($AUTH -eq "key") {
        & ssh -N `
            -i $PEM `
            @portArgs `
            $HOST_ `
            -o "ServerAliveInterval=30" `
            -o "ServerAliveCountMax=3" `
            -o "ExitOnForwardFailure=yes" `
            -o "TCPKeepAlive=yes" `
            -o "StrictHostKeyChecking=no" `
            -o "UserKnownHostsFile=NUL"
    } else {
        # plink 用 -pw 密码 + -L 端口转发；-N 不申请 shell；-batch 非交互
        & plink -ssh -N -batch `
            -pw $PWD_ `
            @portArgs `
            $HOST_
    }

    $exitCode = $LASTEXITCODE
    Write-Host "[$([DateTime]::Now.ToString('HH:mm:ss'))] 隧道断开 (exit=$exitCode)，3 秒后重连..." -ForegroundColor Yellow
    Start-Sleep -Seconds 3
}
