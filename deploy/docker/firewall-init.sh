#!/usr/bin/env bash
# =============================================================================
# Octop 出站白名单防火墙（涉密/本地模型加固）
#
# 策略：默认拒绝所有出站（OUTPUT DROP），仅放行：
#   1. loopback（容器内部通信）
#   2. DNS 解析（容器内置 DNS 127.0.0.11 + 宿主机 DNS）
#   3. 宿主机 Ollama（host.docker.internal 的 11434，本地模型推理）
#   4. 已建立/相关连接（ESTABLISHED,RELATED）
#   5. EXTRA_ALLOW_HOSTS 中的 host:port（全部 A 记录，并定时刷新）
#   6. 内置市场域名 + ONNX embedding 模型下载源（见 MARKET_/EMBED_ALLOW_HOSTS）
#   7. PyPI 更新源 + 工作台内置浏览器常用站点（见 PYPI_/BROWSER_ALLOW_HOSTS）
#
# 入站不限制（Web 控制台 8088 仍需访问）。
# 需要容器 capability: NET_ADMIN。
# 通过 ALLOW_EXTERNAL=1 可临时放行全部出站（调试用，生产勿开）。
# 通过 EXTRA_ALLOW_HOSTS="host1:port host2:port" 追加白名单。
# 通过 BROWSER_ALLOW_HOSTS="host1:port ..." 覆盖内置浏览器白名单。
#
# 注意：CDN / 云解析经常返回多个 IP 且会轮换（如 SkillHub 下载跳转到
# *.cos.accelerate.myqcloud.com，octop.cloud 的 EO 节点），因此这里解析
# 全部 A 记录并后台定期增量刷新，避免容器启动时的静态 IP 过期导致市场
# 专家/技能包下载报 "upstream request failed" / "Connection refused"。
# =============================================================================
set -euo pipefail

log() { echo "[firewall] $*"; }

if [ "${ALLOW_EXTERNAL:-0}" = "1" ]; then
    log "ALLOW_EXTERNAL=1，跳过出站限制（调试模式）"
    exit 0
fi

if ! command -v iptables >/dev/null 2>&1; then
    log "错误：iptables 未安装，无法启用防火墙" >&2
    exit 1
fi

# 解析 host.docker.internal → IP（Ollama 所在宿主机）
HOST_IP="$(getent hosts host.docker.internal 2>/dev/null | awk 'NR==1{print $1}' || true)"
if [ -z "$HOST_IP" ]; then
    HOST_IP="192.168.65.254"  # Docker Desktop 默认值兜底
fi
log "宿主机 IP: $HOST_IP"

# 幂等：清空自定义链（若已存在）
iptables -N OCTOP_FW 2>/dev/null || true
iptables -F OCTOP_FW
iptables -D OUTPUT -j OCTOP_FW 2>/dev/null || true

# 1. loopback 全放行
iptables -A OCTOP_FW -o lo -j ACCEPT

# 2. DNS：容器 DNS + 宿主机 DNS（UDP/TCP 53）
iptables -A OCTOP_FW -p udp --dport 53 -j ACCEPT
iptables -A OCTOP_FW -p tcp --dport 53 -j ACCEPT

# 3. 已建立连接（返回包）
iptables -A OCTOP_FW -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT

# 4. 宿主机 Ollama（本地模型推理 + embedding + rerank）
OLLAMA_PORT="${OLLAMA_PORT:-11434}"
iptables -A OCTOP_FW -d "$HOST_IP" -p tcp --dport "$OLLAMA_PORT" -j ACCEPT
log "放行宿主机 Ollama: $HOST_IP:$OLLAMA_PORT"

# 把 "host:port host2:port" 展开为去重后的 "ip:port" 列表（全部 A 记录）
resolve_allow_specs() {
    local specs="${1:-}"
    local spec host port ip
    for spec in ${specs}; do
        host="${spec%%:*}"
        port="${spec##*:}"
        if [ "$host" = "$port" ]; then
            port="443"
        fi
        if [[ "$host" =~ ^[0-9]+(\.[0-9]+){3}$ ]]; then
            echo "$host:$port"
            continue
        fi
        while read -r ip _; do
            case "$ip" in
                [0-9]*.[0-9]*.[0-9]*.[0-9]*) echo "$ip:$port" ;;
            esac
        done < <(getent ahostsv4 "$host" 2>/dev/null | awk '$2 == "STREAM" {print $1}' || true)
    done | sort -u
}

# 增量插入到链首，保证 ACCEPT 永远先于末尾的 REJECT
allow_now() {
    local pair ip port
    while read -r pair; do
        [ -n "$pair" ] || continue
        ip="${pair%%:*}"
        port="${pair##*:}"
        if ! iptables -C OCTOP_FW -d "$ip" -p tcp --dport "$port" -j ACCEPT >/dev/null 2>&1; then
            iptables -I OCTOP_FW 1 -d "$ip" -p tcp --dport "$port" -j ACCEPT
            log "放行白名单: $ip:$port"
        fi
    done
}

# 5. 额外白名单（可选，格式 "host:port host2:port"）
# 内置市场必需域名，避免旧容器未更新 EXTRA_ALLOW_HOSTS 时重启后 CDN 白名单退化。
MARKET_ALLOW_HOSTS="api.skillhub.cn:443 skillhub.cn:443 www.skillhub.cn:443 cos.accelerate.myqcloud.com:443 octop.cloud:443 download.octop.cloud:443"

# ONNX embedding 模型下载源。
# onnx_download.py 会**竞速** COS / huggingface.co / hf-mirror.com 三个源，任一成功即可。
# 三个源全被拦时，容器报 "All embedding download sources failed: cos: ... Connection
# refused; hf: ...; hf-mirror: ..."——该 Errno 111 由本脚本末尾的
# REJECT --reject-with icmp-port-unreachable 产生，**并非外网故障**，排查方向常被带偏。
# COS 桶域名固定、无 CDN 跳转，是最稳的主路径；HF 两源会把权重文件(.onnx)重定向到
# LFS CDN，因此对应 CDN 域名需一并放行，否则探测通过但下载中途失败。
EMBED_ALLOW_HOSTS="octop-1258344699.cos.ap-guangzhou.myqcloud.com:443 huggingface.co:443 hf-mirror.com:443 cdn-lfs.huggingface.co:443 cdn-lfs-us-1.hf.co:443 cas-bridge.xethub.hf.co:443 cdn-lfs.hf-mirror.com:443"

# PyPI 与自更新相关源。
# self_update.py 会并行探测多个镜像：
#   - https://pypi.org/pypi/<pkg>/json   ← 版本查询主路径，必须放行 pypi.org
#   - https://pypi.org/simple            ← 官方 index
#   - https://mirrors.cloud.tencent.com/pypi/simple ← 国内镜像，wheel 与 index 同域
#   - (阿里/清华/USTC 镜像默认不放行，探测失败会被跳过，不影响升级)
# 缺失时前端「应用更新」页报 "无法连接 PyPI，请检查网络后重试"，
# 且 CLI 的 octop update 同样失败。files.pythonhosted.org 是 pypi.org 的
# wheel CDN，需一并放行。
PYPI_ALLOW_HOSTS="pypi.org:443 files.pythonhosted.org:443 mirrors.cloud.tencent.com:443"

# 工作台内置浏览器（工作台 → 浏览器）需要访问的目标站点。
# 默认放行一批常用国内站点；用 BROWSER_ALLOW_HOSTS 环境变量可整体覆盖。
# 需要访问新站点时把该域名追加进来，例如：
#   BROWSER_ALLOW_HOSTS="cloud.tencent.com:443 www.baidu.com:443"
BROWSER_ALLOW_HOSTS_DEFAULT="cloud.tencent.com:443 console.cloud.tencent.com:443 qcloud.com:443"
BROWSER_ALLOW_HOSTS="${BROWSER_ALLOW_HOSTS:-$BROWSER_ALLOW_HOSTS_DEFAULT}"

allow_now < <(resolve_allow_specs "${EXTRA_ALLOW_HOSTS:-} ${MARKET_ALLOW_HOSTS} ${EMBED_ALLOW_HOSTS} ${PYPI_ALLOW_HOSTS} ${BROWSER_ALLOW_HOSTS}")

# 6. 拒绝其他所有出站
iptables -A OCTOP_FW -j REJECT --reject-with icmp-port-unreachable

# 挂载到 OUTPUT 链
iptables -I OUTPUT 1 -j OCTOP_FW
log "出站白名单已启用：仅放行 loopback/DNS/Ollama(:${OLLAMA_PORT})/额外白名单"

# 7. 动态刷新白名单 IP（CDN / EO 节点 DNS 轮换）
REFRESH_INTERVAL="${FIREWALL_REFRESH_INTERVAL:-60}"
if [[ "$REFRESH_INTERVAL" =~ ^[0-9]+$ ]] && [ "$REFRESH_INTERVAL" -gt 0 ]; then
    (
        while true; do
            sleep "$REFRESH_INTERVAL"
            allow_now < <(resolve_allow_specs "${EXTRA_ALLOW_HOSTS:-} ${MARKET_ALLOW_HOSTS} ${EMBED_ALLOW_HOSTS} ${PYPI_ALLOW_HOSTS} ${BROWSER_ALLOW_HOSTS}") 2>/dev/null || true
        done
    ) >/dev/null 2>&1 &
    log "已启动白名单动态刷新（每 ${REFRESH_INTERVAL}s）"
fi
