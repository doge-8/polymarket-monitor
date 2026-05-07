# SSH 隧道（远程 VPS 一键转发）

把远程 VPS 上跑的 Polymarket 机器人端口（如 3456-3458）转发到本地，让监控页可以直接访问 `localhost:3456` 等。autossh / ssh 自动断线重连。

支持**多 VPS** —— 每台 VPS 一份独立配置文件，互不影响，可独立启停或一键全启。

## 单 VPS 用法

### 1. 复制配置

```bash
cd tunnels
cp tunnel.config.example tunnel.config
```

Windows：`copy tunnel.config.example tunnel.config`

### 2. 编辑 `tunnel.config`

```bash
HOST=ubuntu@1.2.3.4              # 你的 VPS
PORTS=3456 3457 3458             # 远端机器人监听端口
AUTH_METHOD=key                  # key 或 password
PEM=~/Desktop/my-vps.pem         # 私钥路径
# PASSWORD=your-ssh-password     # 密码登录时用
```

### 3. 启动

#### macOS / Linux

```bash
chmod +x tunnel.sh
./tunnel.sh                # 前台启动（Ctrl+C 退出）
./tunnel.sh bg             # 后台启动
./tunnel.sh status         # 状态 + 端口连通性
./tunnel.sh down           # 关闭
./tunnel.sh logs           # 看后台日志
```

#### Windows

双击 `tunnel.bat`，或在 PowerShell 里：
```powershell
.\tunnel.ps1
```

## 多 VPS 用法

每台 VPS 一份配置文件，名字格式 `tunnel.config.<别名>`：

```
tunnels/
├── tunnel.config.vps1         # 第一台
├── tunnel.config.vps2         # 第二台
└── tunnel.config.vps3         # 第三台
```

每个文件独立配 HOST/PORTS/AUTH/PEM/PASSWORD —— **每台 VPS 可用不同鉴权**（一台密钥、一台密码 OK）。

### macOS / Linux

```bash
./tunnel.sh up vps1            # 前台启动 vps1
./tunnel.sh bg vps1            # 后台启动 vps1
./tunnel.sh up all             # 后台启动所有 tunnel.config*
./tunnel.sh down all           # 关闭所有
./tunnel.sh status all         # 看所有状态
./tunnel.sh logs vps1          # tail vps1 的日志
./tunnel.sh list               # 列出当前所有 config 文件
```

### Windows

```powershell
.\tunnel.ps1 -Name vps1        # 前台启动 vps1
.\tunnel.ps1 -Name all         # 同时启动所有，每个开一个新 PowerShell 窗口
```

或双击 `tunnel.bat`（默认）/ 命令行 `tunnel.bat vps1` / `tunnel.bat all`。

## 鉴权方式

### 密钥登录（推荐）

更安全。`AUTH_METHOD=key` + `PEM=私钥路径`。

- macOS/Linux：脚本自动 `chmod 600 $PEM`
- Windows：脚本会用 `icacls` 自动修权限；如果失败按提示手动设

**Windows 下 PEM 路径写法（任选其一）**：
```
PEM=%USERPROFILE%\Desktop\my-vps.pem
PEM=C:\Users\YourName\Desktop\my-vps.pem
PEM=~/Desktop/my-vps.pem        (脚本会自动展开 ~)
```

### 密码登录

`AUTH_METHOD=password` + `PASSWORD=密码`。

**额外依赖**：
- macOS：`brew install hudochenkov/sshpass/sshpass`
- Ubuntu/Debian：`sudo apt install sshpass`
- Windows：装 [PuTTY](https://www.chiark.greenend.org.uk/~sgtatham/putty/latest.html)（提供 plink.exe）

> 密码以**明文**存在 `tunnel.config`。建议：
> - macOS/Linux 务必 `chmod 600 tunnel.config*`
> - 此文件已被 `.gitignore` 排除，但**不要分享或截图**

## FAQ

**Q：autossh 没装？**

```bash
# macOS
brew install autossh

# Ubuntu/Debian
sudo apt install autossh
```

**Q：本地端口已被占用？**

`./tunnel.sh down` 关掉旧隧道再启。或检查别的程序占了端口。

**Q：连上但 status 显示端口不通？**

隧道在但端口不通 = 远端机器人没启动。SSH 进 VPS 检查 server 进程。

**Q：多 VPS 端口冲突怎么办？**

每台 VPS 转发到不同的本地端口即可。例如：
- VPS-A: `PORTS=3456 3457`
- VPS-B: `PORTS=4456 4457`

但 SSH `-L` 默认是"远端端口 → 本地同名端口"。如果两台 VPS 都监听 3456，就要用 SSH 标准语法 `-L 4456:localhost:3456` 把远端 3456 转发到本地 4456——目前脚本不支持这种重映射，**最简单的办法是在远端就监听不同端口**（修改机器人 server 的 PORT 配置）。

**Q：私钥/密码相同的多台机器，配置文件里能复用？**

可以——所有 config 文件 PEM 字段都填同一路径就行。脚本会逐个读取。

## 安全建议

- 优先用密钥登录
- 私钥文件权限 0600（脚本自动修）
- 配置文件权限 0600：`chmod 600 tunnel.config*`
- 不要把 `tunnel.config` 推上 GitHub（已 `.gitignore`）
- 远端 VPS 的机器人 server 只监听 `localhost`，不要 `0.0.0.0`
