# SSH 隧道（远程 VPS 一键转发）

把远程 VPS 上跑的 Polymarket 机器人端口（如 3456-3458）转发到本地，让监控页可以直接访问 `localhost:3456` 等。autossh / ssh 自动断线重连。

## 快速开始

### 1. 复制配置模板

```bash
cd tunnels
cp tunnel.config.example tunnel.config
```

Windows：`copy tunnel.config.example tunnel.config`

### 2. 编辑 `tunnel.config`

```bash
HOST=ubuntu@1.2.3.4              # 你的 VPS
PORTS=3456 3457 3458             # 远端机器人监听的端口
AUTH_METHOD=key                  # key 或 password

# 如果用密钥（推荐）
PEM=~/Desktop/my-vps.pem

# 如果用密码
PASSWORD=your-ssh-password
```

### 3. 启动

#### macOS / Linux

```bash
chmod +x tunnel.sh           # 首次需要赋执行权限
./tunnel.sh                  # 前台启动（Ctrl+C 退出）
./tunnel.sh bg               # 后台启动
./tunnel.sh status           # 查状态 + 端口连通性
./tunnel.sh down             # 关闭后台隧道
./tunnel.sh logs             # 看后台日志
```

#### Windows

双击 `tunnel.bat`（前台运行；关窗口 = 关隧道）。

或在 PowerShell 里：
```powershell
.\tunnel.ps1
```

## 鉴权方式

### 密钥登录（推荐）

更安全。`AUTH_METHOD=key` + `PEM=私钥路径`。

- macOS/Linux：脚本会自动 `chmod 600 $PEM`
- Windows：脚本会用 `icacls` 自动修权限；如果失败按提示手动设

### 密码登录

`AUTH_METHOD=password` + `PASSWORD=密码`。

**额外依赖**：
- macOS：`brew install hudochenkov/sshpass/sshpass`
- Ubuntu/Debian：`sudo apt install sshpass`
- Windows：装 [PuTTY](https://www.chiark.greenend.org.uk/~sgtatham/putty/latest.html)（提供 plink.exe）

> 密码以**明文**存在 `tunnel.config`。建议：
> - 务必 `chmod 600 tunnel.config`（macOS/Linux）
> - 此文件已被 `.gitignore` 排除，但**不要分享或截图**

## 多 VPS

需要从多个 VPS 同时拉端口？复制整个 `tunnels/` 目录改名（如 `tunnels-vps1/` `tunnels-vps2/`），各自维护一套 config 和 .sh，分别启动。

## FAQ

**Q：autossh 没装**

```bash
# macOS
brew install autossh

# Ubuntu/Debian
sudo apt install autossh
```

**Q：端口已被占用？**

本地的某端口（如 3456）已被占——可能是上一个隧道没关干净。`./tunnel.sh down` 关掉，再启。

**Q：连上但访问不通**

`./tunnel.sh status` 会逐个测端口。隧道在但端口不通 = 远端机器人没启动。SSH 进 VPS 检查机器人 server 进程。

**Q：能不能多台 VPS 转发到不同本地端口？**

可以——但本地端口不能冲突。比如 VPS-A 的 3456 转 3456，VPS-B 的 3456 转 4456，两个 config 文件分别配。

## 安全建议

- 始终优先用密钥登录
- 私钥文件权限 0600（脚本自动修）
- 配置文件权限 0600：`chmod 600 tunnel.config`
- 不要把 `tunnel.config` 推上 GitHub（已 `.gitignore`）
- 远端 VPS 的机器人 server 只监听 `localhost`，不要监听 `0.0.0.0`
