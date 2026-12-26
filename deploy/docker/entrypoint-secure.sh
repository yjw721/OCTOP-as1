#!/usr/bin/env bash
# =============================================================================
# 涉密加固 entrypoint：先配置出站白名单，再交给官方 entrypoint
# 官方 entrypoint 路径：/usr/local/bin/docker-entrypoint.sh
# =============================================================================
set -euo pipefail

ORIGINAL="${OCTOP_ORIGINAL_ENTRYPOINT:-/usr/local/bin/docker-entrypoint.sh}"

# 配置出站防火墙（失败则中止启动，避免"以为隔离了其实没有"）
if [ -x /usr/local/bin/firewall-init.sh ]; then
    /usr/local/bin/firewall-init.sh
else
    echo "[entrypoint-secure] 错误：firewall-init.sh 缺失" >&2
    exit 1
fi

# 降级回官方用户执行（官方镜像 entrypoint 内可能切换用户）
exec "$ORIGINAL" "$@"
