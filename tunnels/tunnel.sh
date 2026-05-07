#!/bin/bash
# Polymarket VPS SSH 隧道管理（autossh 自动重连）
#
# 用法：
#   ./tunnel.sh        前台启动（默认；Ctrl+C 退出 = 关隧道）
#   ./tunnel.sh bg     后台启动（关 terminal 隧道继续跑）
#   ./tunnel.sh down   关闭后台隧道
#   ./tunnel.sh status 查看状态 + 端口连通性
#   ./tunnel.sh logs   tail 后台日志
#
# 配置：
#   首次使用：cp tunnel.config.example tunnel.config，然后编辑 tunnel.config
#   - HOST=user@ip
#   - PORTS=3456 3457 ...
#   - AUTH_METHOD=key 或 password
#   - PEM=私钥路径（key 模式）
#   - PASSWORD=密码（password 模式，需要 sshpass）

set -e
cd "$(dirname "$0")"

# ── 加载配置 ─────────────────────────────────────────
CONFIG_FILE="$(dirname "$0")/tunnel.config"
if [ ! -f "$CONFIG_FILE" ]; then
  echo "❌ 配置文件不存在: $CONFIG_FILE"
  echo "   先复制模板: cp tunnel.config.example tunnel.config"
  echo "   然后编辑 tunnel.config 填入实际值"
  exit 1
fi
# shellcheck source=/dev/null
. "$CONFIG_FILE"

# ── 校验必填项 ───────────────────────────────────────
if [ -z "$HOST" ] || [ -z "$PORTS" ]; then
  echo "❌ tunnel.config 缺少 HOST 或 PORTS"
  exit 1
fi
AUTH_METHOD="${AUTH_METHOD:-key}"

# ── 内部 ─────────────────────────────────────────────
LOG="/tmp/pmm-tunnel-${HOST//[@.]/_}.log"
TAG="autossh-pmm-${HOST//[@.]/_}"

# 拼端口转发参数
PORT_ARGS=""
for p in $PORTS; do
  PORT_ARGS="$PORT_ARGS -L $p:localhost:$p"
done

# 展开 PEM 里的 ~
PEM_EXPANDED="${PEM/#\~/$HOME}"

cmd="${1:-up}"

# ── 依赖检查 ─────────────────────────────────────────
check_prereq() {
  if ! command -v autossh >/dev/null 2>&1; then
    echo "❌ 未安装 autossh"
    if [[ "$OSTYPE" == "darwin"* ]]; then
      echo "   macOS:  brew install autossh"
    else
      echo "   Ubuntu/Debian:  sudo apt install autossh"
      echo "   其他 Linux:    包管理器装 autossh"
    fi
    exit 1
  fi
  if [ "$AUTH_METHOD" = "key" ]; then
    if [ ! -f "$PEM_EXPANDED" ]; then
      echo "❌ 私钥文件不存在: $PEM_EXPANDED"
      echo "   tunnel.config 的 PEM= 路径是否正确？"
      exit 1
    fi
    # 私钥权限必须 0600，否则 ssh 会拒绝
    chmod 600 "$PEM_EXPANDED" 2>/dev/null || true
  elif [ "$AUTH_METHOD" = "password" ]; then
    if ! command -v sshpass >/dev/null 2>&1; then
      echo "❌ 未安装 sshpass（密码登录所需）"
      if [[ "$OSTYPE" == "darwin"* ]]; then
        echo "   macOS:  brew install hudochenkov/sshpass/sshpass"
      else
        echo "   Ubuntu/Debian:  sudo apt install sshpass"
      fi
      exit 1
    fi
    if [ -z "$PASSWORD" ]; then
      echo "❌ AUTH_METHOD=password 但 tunnel.config 中 PASSWORD 为空"
      exit 1
    fi
  else
    echo "❌ AUTH_METHOD 必须是 key 或 password（当前: $AUTH_METHOD）"
    exit 1
  fi
}

# ── 构造 ssh 命令前缀 ────────────────────────────────
# 输出：把"启动 ssh"的命令拼好，调用方在后面接 autossh -M 0 ... 即可
build_ssh_args() {
  if [ "$AUTH_METHOD" = "key" ]; then
    echo "-i $PEM_EXPANDED"
  fi
  # password 模式不传 -i，由 sshpass 包裹
}

run_autossh_fg() {
  local ssh_extra
  ssh_extra=$(build_ssh_args)
  if [ "$AUTH_METHOD" = "password" ]; then
    exec sshpass -p "$PASSWORD" autossh -M 0 -N \
      $PORT_ARGS \
      "$HOST" \
      -o "ServerAliveInterval=30" \
      -o "ServerAliveCountMax=3" \
      -o "ExitOnForwardFailure=yes" \
      -o "TCPKeepAlive=yes" \
      -o "StrictHostKeyChecking=no" \
      -o "UserKnownHostsFile=/dev/null" \
      -o "PubkeyAuthentication=no" \
      -o "PreferredAuthentications=password"
  else
    exec autossh -M 0 -N \
      $ssh_extra \
      $PORT_ARGS \
      "$HOST" \
      -o "ServerAliveInterval=30" \
      -o "ServerAliveCountMax=3" \
      -o "ExitOnForwardFailure=yes" \
      -o "TCPKeepAlive=yes" \
      -o "StrictHostKeyChecking=no" \
      -o "UserKnownHostsFile=/dev/null"
  fi
}

run_autossh_bg() {
  local ssh_extra
  ssh_extra=$(build_ssh_args)
  if [ "$AUTH_METHOD" = "password" ]; then
    AUTOSSH_LOGFILE="$LOG" \
    sshpass -p "$PASSWORD" autossh -M 0 -f -N \
      $PORT_ARGS \
      "$HOST" \
      -E "$LOG" \
      -o "ServerAliveInterval=30" \
      -o "ServerAliveCountMax=3" \
      -o "ExitOnForwardFailure=yes" \
      -o "TCPKeepAlive=yes" \
      -o "StrictHostKeyChecking=no" \
      -o "UserKnownHostsFile=/dev/null" \
      -o "PubkeyAuthentication=no" \
      -o "PreferredAuthentications=password"
  else
    AUTOSSH_LOGFILE="$LOG" \
    autossh -M 0 -f -N \
      $ssh_extra \
      $PORT_ARGS \
      "$HOST" \
      -E "$LOG" \
      -o "ServerAliveInterval=30" \
      -o "ServerAliveCountMax=3" \
      -o "ExitOnForwardFailure=yes" \
      -o "TCPKeepAlive=yes" \
      -o "StrictHostKeyChecking=no" \
      -o "UserKnownHostsFile=/dev/null"
  fi
}

case "$cmd" in
  up|fg)
    if pgrep -f "autossh.*$HOST" >/dev/null 2>&1; then
      echo "⚠ 已在后台运行 pid=$(pgrep -f "autossh.*$HOST" | head -1)"
      echo "  先 ./tunnel.sh down 再重新前台启动；或 ./tunnel.sh logs 看日志"
      exit 1
    fi
    check_prereq
    echo "✓ 启动隧道（前台模式，Ctrl+C 退出）"
    echo "  HOST: $HOST"
    echo "  端口: $PORTS"
    echo "  鉴权: $AUTH_METHOD"
    echo ""
    run_autossh_fg
    ;;

  bg)
    if pgrep -f "autossh.*$HOST" >/dev/null 2>&1; then
      echo "✓ 已在运行（pid=$(pgrep -f "autossh.*$HOST" | tr '\n' ' '))"
      exit 0
    fi
    check_prereq
    run_autossh_bg
    sleep 1
    pid=$(pgrep -f "autossh.*$HOST" | head -1)
    if [ -n "$pid" ]; then
      echo "✓ 隧道已启动（后台）pid=$pid"
      echo "  HOST: $HOST"
      echo "  端口: $PORTS"
      echo "  鉴权: $AUTH_METHOD"
      echo "  日志: $LOG（./tunnel.sh logs 查看）"
    else
      echo "⚠ autossh 启动后未找到进程，可能立即失败了，看 $LOG"
    fi
    ;;

  down)
    if pgrep -f "autossh.*$HOST" >/dev/null 2>&1; then
      pkill -f "autossh.*$HOST"
      pkill -f "ssh.*$HOST" 2>/dev/null
      sleep 0.3
      echo "✓ 隧道已关闭"
    else
      echo "未在运行"
    fi
    ;;

  status)
    pid=$(pgrep -f "autossh.*$HOST" | head -1)
    if [ -n "$pid" ]; then
      echo "✓ 运行中 pid=$pid"
      echo "  HOST: $HOST"
      echo "  端口: $PORTS"
      for p in $PORTS; do
        if curl -sf -m 2 "http://localhost:$p/api/state" >/dev/null 2>&1; then
          echo "    $p: ✓ 可访问"
        else
          echo "    $p: ✗ 不通（隧道在但远端 server 没起？）"
        fi
      done
    else
      echo "✗ 未运行"
    fi
    ;;

  logs)
    if [ -f "$LOG" ]; then
      tail -f "$LOG"
    else
      echo "暂无日志（隧道还没运行过）"
    fi
    ;;

  *)
    echo "用法: $0 {up|bg|down|status|logs}"
    echo "  up      前台启动（默认；Ctrl+C 退出 = 关隧道）"
    echo "  bg      后台启动（关 terminal 不影响）"
    echo "  down    关闭后台隧道"
    echo "  status  看运行状态 + 端口连通性"
    echo "  logs    tail 后台日志"
    exit 1
    ;;
esac
