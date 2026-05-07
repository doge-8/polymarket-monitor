#!/bin/bash
# Polymarket VPS SSH 隧道管理（autossh 自动重连）
#
# 单 VPS 用法（默认 tunnel.config）：
#   ./tunnel.sh           前台启动
#   ./tunnel.sh bg        后台启动
#   ./tunnel.sh down      关闭
#   ./tunnel.sh status    状态
#   ./tunnel.sh logs      看日志
#
# 多 VPS 用法（tunnel.config.<name>）：
#   ./tunnel.sh up vps1   只起 vps1（读 tunnel.config.vps1）
#   ./tunnel.sh up all    起所有 tunnel.config.* 配置
#   ./tunnel.sh down all  全部关
#   ./tunnel.sh status all
#
# 配置：
#   首次：cp tunnel.config.example tunnel.config（或 .vps1 .t4 等多份）
#   字段：HOST=user@ip / PORTS=端口列表 / AUTH_METHOD=key|password / PEM= / PASSWORD=

set -e
cd "$(dirname "$0")"

CMD="${1:-up}"
NAME="${2:-}"

# ── 工具：列出所有可用配置文件名（不含路径前缀） ────────────────
list_configs() {
  # 匹配 tunnel.config 和 tunnel.config.* 但排除 .example
  for f in tunnel.config tunnel.config.*; do
    [ -f "$f" ] || continue
    [ "$f" = "tunnel.config.example" ] && continue
    echo "$f"
  done
}

# ── 工具：根据 NAME 解析配置文件名 ─────────────────────────────
resolve_config() {
  local name="$1"
  if [ -z "$name" ]; then
    echo "tunnel.config"
  else
    echo "tunnel.config.$name"
  fi
}

# ── 加载配置（HOST/PORTS/AUTH/PEM/PASSWORD/LOG/PEM_EXPANDED 等导出） ──
load_config() {
  local file="$1"
  if [ ! -f "$file" ]; then
    echo "❌ 配置文件不存在: $file"
    if [ "$file" = "tunnel.config" ]; then
      echo "   首次使用：cp tunnel.config.example tunnel.config"
    else
      local name="${file#tunnel.config.}"
      echo "   首次使用：cp tunnel.config.example tunnel.config.$name"
    fi
    exit 1
  fi
  # 清空旧值，避免上次 load 残留
  unset HOST PORTS AUTH_METHOD PEM PASSWORD
  # shellcheck source=/dev/null
  . "$file"
  if [ -z "$HOST" ] || [ -z "$PORTS" ]; then
    echo "❌ $file 缺少 HOST 或 PORTS"
    exit 1
  fi
  AUTH_METHOD="${AUTH_METHOD:-key}"
  PEM_EXPANDED="${PEM/#\~/$HOME}"
  LOG="/tmp/pmm-tunnel-${HOST//[@.]/_}.log"
  # 拼端口转发参数
  PORT_ARGS=""
  for p in $PORTS; do
    PORT_ARGS="$PORT_ARGS -L $p:localhost:$p"
  done
}

# ── 依赖检查 ─────────────────────────────────────────
check_prereq() {
  if ! command -v autossh >/dev/null 2>&1; then
    echo "❌ 未安装 autossh"
    if [[ "$OSTYPE" == "darwin"* ]]; then
      echo "   macOS:  brew install autossh"
    else
      echo "   Ubuntu/Debian:  sudo apt install autossh"
    fi
    exit 1
  fi
  if [ "$AUTH_METHOD" = "key" ]; then
    if [ ! -f "$PEM_EXPANDED" ]; then
      echo "❌ 私钥文件不存在: $PEM_EXPANDED"
      exit 1
    fi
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
      echo "❌ AUTH_METHOD=password 但 PASSWORD 为空"
      exit 1
    fi
  else
    echo "❌ AUTH_METHOD 必须是 key 或 password（当前: $AUTH_METHOD）"
    exit 1
  fi
}

# ── 启动隧道（前台） ─────────────────────────────────
run_autossh_fg() {
  if [ "$AUTH_METHOD" = "password" ]; then
    exec sshpass -p "$PASSWORD" autossh -M 0 -N \
      $PORT_ARGS \
      "$HOST" \
      -o "ServerAliveInterval=30" -o "ServerAliveCountMax=3" \
      -o "ExitOnForwardFailure=yes" -o "TCPKeepAlive=yes" \
      -o "StrictHostKeyChecking=no" -o "UserKnownHostsFile=/dev/null" \
      -o "PubkeyAuthentication=no" -o "PreferredAuthentications=password"
  else
    exec autossh -M 0 -N \
      -i "$PEM_EXPANDED" \
      $PORT_ARGS \
      "$HOST" \
      -o "ServerAliveInterval=30" -o "ServerAliveCountMax=3" \
      -o "ExitOnForwardFailure=yes" -o "TCPKeepAlive=yes" \
      -o "StrictHostKeyChecking=no" -o "UserKnownHostsFile=/dev/null"
  fi
}

# ── 启动隧道（后台） ─────────────────────────────────
run_autossh_bg() {
  if [ "$AUTH_METHOD" = "password" ]; then
    AUTOSSH_LOGFILE="$LOG" \
    sshpass -p "$PASSWORD" autossh -M 0 -f -N \
      $PORT_ARGS "$HOST" -E "$LOG" \
      -o "ServerAliveInterval=30" -o "ServerAliveCountMax=3" \
      -o "ExitOnForwardFailure=yes" -o "TCPKeepAlive=yes" \
      -o "StrictHostKeyChecking=no" -o "UserKnownHostsFile=/dev/null" \
      -o "PubkeyAuthentication=no" -o "PreferredAuthentications=password"
  else
    AUTOSSH_LOGFILE="$LOG" \
    autossh -M 0 -f -N \
      -i "$PEM_EXPANDED" \
      $PORT_ARGS "$HOST" -E "$LOG" \
      -o "ServerAliveInterval=30" -o "ServerAliveCountMax=3" \
      -o "ExitOnForwardFailure=yes" -o "TCPKeepAlive=yes" \
      -o "StrictHostKeyChecking=no" -o "UserKnownHostsFile=/dev/null"
  fi
}

# ── 单个 config 的 up/down/status/logs ─────────────────
do_up_fg() {
  load_config "$1"
  if pgrep -f "autossh.*$HOST" >/dev/null 2>&1; then
    echo "⚠ $HOST 已在运行 pid=$(pgrep -f "autossh.*$HOST" | head -1)"
    echo "  先 ./tunnel.sh down 再前台启动；或用 ./tunnel.sh logs 看日志"
    exit 1
  fi
  check_prereq
  echo "✓ 启动隧道（前台模式，Ctrl+C 退出）"
  echo "  配置: $1"
  echo "  HOST: $HOST"
  echo "  端口: $PORTS"
  echo "  鉴权: $AUTH_METHOD"
  echo ""
  run_autossh_fg
}

do_up_bg() {
  load_config "$1"
  if pgrep -f "autossh.*$HOST" >/dev/null 2>&1; then
    echo "✓ $HOST 已在运行（pid=$(pgrep -f "autossh.*$HOST" | tr '\n' ' '))"
    return 0
  fi
  check_prereq
  run_autossh_bg
  sleep 1
  pid=$(pgrep -f "autossh.*$HOST" | head -1)
  if [ -n "$pid" ]; then
    echo "✓ $HOST 隧道已启动（后台）pid=$pid 端口=$PORTS 日志=$LOG"
  else
    echo "⚠ $HOST 启动后未找到进程，看 $LOG"
  fi
}

do_down() {
  load_config "$1"
  if pgrep -f "autossh.*$HOST" >/dev/null 2>&1; then
    pkill -f "autossh.*$HOST"
    pkill -f "ssh.*$HOST" 2>/dev/null
    sleep 0.3
    echo "✓ $HOST 隧道已关闭"
  else
    echo "  $HOST 未在运行"
  fi
}

do_status() {
  load_config "$1"
  pid=$(pgrep -f "autossh.*$HOST" | head -1)
  if [ -n "$pid" ]; then
    echo "✓ $HOST (pid=$pid) [$1]"
    for p in $PORTS; do
      if curl -sf -m 2 "http://localhost:$p/api/state" >/dev/null 2>&1; then
        echo "    $p: ✓ 可访问"
      else
        echo "    $p: ✗ 不通（隧道在但远端 server 没起？）"
      fi
    done
  else
    echo "✗ $HOST 未运行 [$1]"
  fi
}

do_logs() {
  load_config "$1"
  if [ -f "$LOG" ]; then
    tail -f "$LOG"
  else
    echo "暂无日志（$HOST 隧道还没运行过）"
  fi
}

# ── 主分发 ───────────────────────────────────────────
case "$CMD" in
  up|fg)
    if [ "$NAME" = "all" ]; then
      configs=$(list_configs)
      if [ -z "$configs" ]; then
        echo "❌ 未找到任何 tunnel.config* 配置文件"
        exit 1
      fi
      echo "✓ 启动所有隧道（后台模式）"
      while IFS= read -r f; do
        do_up_bg "$f"
      done <<< "$configs"
    else
      do_up_fg "$(resolve_config "$NAME")"
    fi
    ;;

  bg)
    if [ "$NAME" = "all" ]; then
      configs=$(list_configs)
      if [ -z "$configs" ]; then
        echo "❌ 未找到任何 tunnel.config* 配置文件"
        exit 1
      fi
      while IFS= read -r f; do
        do_up_bg "$f"
      done <<< "$configs"
    else
      do_up_bg "$(resolve_config "$NAME")"
    fi
    ;;

  down)
    if [ "$NAME" = "all" ]; then
      configs=$(list_configs)
      while IFS= read -r f; do
        do_down "$f"
      done <<< "$configs"
    else
      do_down "$(resolve_config "$NAME")"
    fi
    ;;

  status)
    if [ "$NAME" = "all" ]; then
      configs=$(list_configs)
      if [ -z "$configs" ]; then
        echo "❌ 未找到任何 tunnel.config* 配置文件"
        exit 1
      fi
      while IFS= read -r f; do
        do_status "$f"
      done <<< "$configs"
    else
      do_status "$(resolve_config "$NAME")"
    fi
    ;;

  logs)
    if [ "$NAME" = "all" ]; then
      echo "❌ logs 不支持 all（一次只能 tail 一个文件）"
      echo "   用法: ./tunnel.sh logs [name]   不传 name 看默认 tunnel.config 的日志"
      exit 1
    fi
    do_logs "$(resolve_config "$NAME")"
    ;;

  list)
    echo "可用配置文件："
    list_configs | sed 's/^/  /'
    ;;

  *)
    cat <<EOF
用法: $0 <cmd> [name|all]

单 VPS:
  $0              前台启动 tunnel.config
  $0 up           同上
  $0 bg           后台启动 tunnel.config
  $0 down         关闭
  $0 status       看状态
  $0 logs         tail 后台日志

多 VPS:
  $0 up vps1      前台启动 tunnel.config.vps1
  $0 bg t4        后台启动 tunnel.config.t4
  $0 up all       后台启动所有 tunnel.config*
  $0 down all     关闭所有
  $0 status all   看所有状态
  $0 list         列出当前所有 config 文件
EOF
    exit 1
    ;;
esac
