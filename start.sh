#!/bin/bash
# 启动 Polymarket 多账号监控页
# 默认端口 8080，编辑 MONITOR_PORT 环境变量可改
cd "$(dirname "$0")"
exec npx tsx ./monitor-server.ts
