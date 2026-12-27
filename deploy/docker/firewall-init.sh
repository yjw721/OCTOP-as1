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
#   8. 线上模型供应商 API 域名（见 MODEL_ALLOW_HOSTS）
#   9. 消息渠道服务端点（见 CHANNEL_ALLOW_HOSTS）
#  10. 邮箱连接器 IMAP/SMTP 端点（见 MAIL_ALLOW_HOSTS，非 443 端口）
#
# 入站不限制（Web 控制台 8088 仍需访问）。
# 需要容器 capability: NET_ADMIN。
# 通过 ALLOW_EXTERNAL=1 可临时放行全部出站（调试用，生产勿开）。
# 通过 EXTRA_ALLOW_HOSTS="host1:port host2:port" 追加白名单。
# 通过 BROWSER_ALLOW_HOSTS="host1:port ..." 覆盖内置浏览器白名单。
# 通过 MODEL_ALLOW_HOSTS / CHANNEL_ALLOW_HOSTS / MAIL_ALLOW_HOSTS 覆盖内置的
# 模型/渠道/邮箱域名白名单。
#
# ── 为什么需要 8/9 两组内置白名单 ────────────────────────────────────────
# 白名单按「解析后的 IP」放行，而模型供应商与渠道服务商的域名普遍使用
# CDN/ECS 弹性 IP，DNS 轮换频繁。缺失任何一组都会让「模型配置 → 线上模型」
# 与「渠道管理」里的**测试连接**立刻失败：
#   容器内 httpx 收到 ICMP port-unreachable → 抛 ConnectError →
#   后端返回 "连接模型服务超时或网络异常" → 前端表格状态显示为「不可用」。
# 表现为「Failed to fetch」/「Connection refused (Errno 111)」，
# 但这**不是外网故障**，而是本脚本末尾的 REJECT 规则命中。
# 因此这两组名单必须内置，且必须与其它名单一样参与 60s 动态刷新，
# 否则域名换 IP 后又会退化成同一类「假性网络故障」。
# ─────────────────────────────────────────────────────────────────────────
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

# ── 自动发现「已配置的 provider / 渠道 / 连接器」端点 ───────────────────────
# 内置名单只能覆盖官方预置的供应商。用户自己新增的私有端点
# （自建 OpenAI 兼容网关、私有知识服务、第三方 IM 厂商、企业邮箱…）不在内置名单里，
# 若不放行，「测试连接」会立刻报 Connection refused / Errno 111，
# 表现为「Failed to fetch」——但根因仍是本脚本的 REJECT，而非外网故障。
#
# 这里直接读 Octop 的 SQLite，把已启用 provider 的 base_url、渠道 config 里的
# URL，以及连接器的 HTTP 端点与 IMAP/SMTP 邮箱服务器纳入白名单，
# 做到「配好即放行」，无需手工改 compose。
# 数据库不可读时静默跳过（不影响其它白名单，也不阻断启动）。
OCTOP_DB="${OCTOP_DB:-/data/.octop/octop.db}"

discover_configured_hosts() {
    [ -r "$OCTOP_DB" ] || return 0
    command -v python3 >/dev/null 2>&1 || return 0
    python3 - "$OCTOP_DB" <<'PY' 2>/dev/null || true
import json
import os
import re
import shutil
import sqlite3
import sys
import tempfile
from urllib.parse import urlparse

db_path = sys.argv[1]


def open_readonly(path: str):
    """Open the Octop SQLite DB read-only.

    The DB lives on a shared volume and the running Octop process holds it in
    WAL mode, so a plain connect() would try to create the -wal/-shm sidecar
    files and fail with "unable to open database file". Copying the trio to a
    private temp dir sidesteps that without touching the live database.
    """
    tmp = tempfile.mkdtemp(prefix="octop-fw-")
    target = os.path.join(tmp, "octop.db")
    try:
        for ext in ("", "-wal", "-shm"):
            src = path + ext
            if os.path.exists(src):
                shutil.copy2(src, target + ext)
        return sqlite3.connect(target, timeout=3)
    except Exception:
        # Fall back to immutable mode (reads the main file only).
        try:
            return sqlite3.connect(f"file:{path}?immutable=1", uri=True, timeout=3)
        except Exception:
            return None
    finally:
        pass


conn = open_readonly(db_path)
if conn is None:
    raise SystemExit(0)

pairs = set()

# IMAP / SMTP / IMAPS / SMTPS / submission 常用端口
MAIL_PORTS = (993, 587, 465, 143, 25, 995)

# 与 src/octop/infra/connectors/mail_servers.py 保持一致；
# 凭据中的 imap_host / smtp_host 是加密存储的，只能由邮箱域名推导。
MAIL_DOMAIN_HOSTS = {
    "qq.com": ("imap.qq.com", "smtp.qq.com"),
    "foxmail.com": ("imap.qq.com", "smtp.qq.com"),
    "163.com": ("imap.163.com", "smtp.163.com"),
    "126.com": ("imap.126.com", "smtp.126.com"),
    "yeah.net": ("imap.yeah.net", "smtp.yeah.net"),
    "gmail.com": ("imap.gmail.com", "smtp.gmail.com"),
    "aliyun.com": ("imap.qiye.aliyun.com", "smtp.qiye.aliyun.com"),
    "exmail.qq.com": ("imap.exmail.qq.com", "smtp.exmail.qq.com"),
}


def add_pair(host: str, port: int = 443) -> None:
    host = (host or "").strip().lower().rstrip(".")
    if not host:
        return
    # 容器内自身的地址与宿主网关无需走白名单（已在基础规则里放行）
    if host in {"localhost", "127.0.0.1", "host.docker.internal", "0.0.0.0"}:
        return
    if not re.fullmatch(r"[a-z0-9._-]+", host):
        return
    pairs.add(f"{host}:{int(port)}")


def add_host(raw: str, port: int = 443) -> None:
    raw = (raw or "").strip()
    if not raw:
        return
    if "://" not in raw:
        raw = "https://" + raw
    try:
        host = urlparse(raw).hostname
    except Exception:
        return
    if host:
        add_pair(host, port)


def add_mail_hosts(config: dict) -> None:
    """Allow IMAP/SMTP ports for a connector's mailbox endpoint."""
    explicit = False
    for key, pkey, default_port in (
        ("imap_host", "imap_port", 993),
        ("smtp_host", "smtp_port", 587),
    ):
        host = config.get(key)
        if host:
            try:
                port = int(config.get(pkey) or default_port)
            except (TypeError, ValueError):
                port = default_port
            add_pair(str(host), port)
            explicit = True
    if explicit:
        return

    email = str(config.get("email") or "").strip().lower()
    domain = email.rsplit("@", 1)[-1] if "@" in email else ""
    if not domain:
        return
    servers = MAIL_DOMAIN_HOSTS.get(domain)
    if servers is None:
        # 自建企业邮常见约定：imap.<domain> / smtp.<domain>
        servers = (f"imap.{domain}", f"smtp.{domain}")
    for host in servers:
        for port in MAIL_PORTS:
            add_pair(host, port)


try:
    rows = conn.execute(
        "SELECT base_url FROM providers WHERE enabled = 1 AND base_url IS NOT NULL"
    ).fetchall()
except Exception:
    rows = []
for (base_url,) in rows:
    add_host(base_url)

# 渠道配置里的 URL 字段（不同插件键名不同，直接扫所有 http(s) 字面量）
try:
    rows = conn.execute(
        "SELECT config_json FROM channels WHERE enabled = 1 AND config_json IS NOT NULL"
    ).fetchall()
except Exception:
    rows = []
url_re = re.compile(r"https?://[^\s\"'<>]+")
for (config_json,) in rows:
    for match in url_re.findall(config_json or ""):
        add_host(match)

# 连接器：HTTP/MCP/OAuth 端点走 443，邮箱连接器走 IMAP/SMTP 端口。
try:
    rows = conn.execute(
        "SELECT kind, config_json FROM connectors WHERE status = 'active' AND config_json IS NOT NULL"
    ).fetchall()
except Exception:
    rows = []
for (kind, config_json) in rows:
    try:
        config = json.loads(config_json or "{}")
    except Exception:
        config = {}
    if not isinstance(config, dict):
        config = {}
    for match in url_re.findall(config_json or ""):
        add_host(match)
    if kind in ("mail", "qq-mail") or config.get("email"):
        add_mail_hosts(config)

for pair in sorted(pairs):
    print(pair)
PY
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

# ── 线上模型供应商 API 域名（模型配置 → 线上模型 的「测试连接」依赖） ─────
# 覆盖 Octop 预置的全部云端 provider base_url 主机名 + 常见自建/兼容端点。
# 用 MODEL_ALLOW_HOSTS 环境变量可整体覆盖（留空字符串则**清空**该组）。
#
# 注意：这里只写主机名，实际放行的是解析出的全部 A 记录；模型服务商普遍
# 使用弹性 IP，DNS 会轮换，故必须参与下面的定时刷新。
#
# 三态语义（compose 传 __default__ 表示「未覆盖」）：
#   __default__ / 未设置 → 使用内置名单
#   空字符串            → 清空该组（不放行任何模型域名）
#   非空字符串          → 整体替换内置名单
MODEL_ALLOW_HOSTS_DEFAULT="api.minimax.io:443 api.minimaxi.com:443 api.minimax.chat:443 api.deepseek.com:443 api.openai.com:443 api.anthropic.com:443 api.groq.com:443 api.moonshot.ai:443 api.moonshot.cn:443 api.kimi.com:443 api.z.ai:443 open.bigmodel.cn:443 openrouter.ai:443 api.siliconflow.cn:443 api.siliconflow.com:443 api.xiaomimimo.com:443 api-inference.modelscope.cn:443 generativelanguage.googleapis.com:443 dashscope.aliyuncs.com:443 coding.dashscope.aliyuncs.com:443 coding-intl.dashscope.aliyuncs.com:443 dashscope-intl.aliyuncs.com:443 dashscope-us.aliyuncs.com:443 token-plan.cn-beijing.maas.aliyuncs.com:443 token-plan.ap-southeast-1.maas.aliyuncs.com:443 ark.cn-beijing.volces.com:443 api.lkeap.cloud.tencent.com:443 tokenhub.tencentmaas.com:443 api.model.haihub.cn:443 maas-token-api.cn-huabei-1.xf-yun.com:443 opencode.ai:443"
if [ "${MODEL_ALLOW_HOSTS-__default__}" = "__default__" ]; then
    MODEL_ALLOW_HOSTS="$MODEL_ALLOW_HOSTS_DEFAULT"
fi

# ── 消息渠道服务端点（渠道管理的「测试连接」依赖） ────────────────────────
# 覆盖常见 IM/云厂商渠道的 API 与回调域名。
# 语义与 MODEL_ALLOW_HOSTS 一致（__default__ / 空 / 非空 三态）。
#
# 微信系需要 7 个域名，缺一不可：
#   ilinkai.weixin.qq.com       —— iLink Bot 二维码登录/轮询/消息收发（核心）
#   novac2c.cdn.weixin.qq.com   —— c2c 媒体（图片/文件）下载
#   liteapp.weixin.qq.com       —— 二维码图片落地页
#   work.weixin.qq.com          —— 企业微信 AI 机器人二维码绑定
#   api.weixin.qq.com           —— 微信开放平台（公众号 / 客服消息）
#   qyapi.weixin.qq.com         —— 企业微信 API
#   weixin.qq.com               —— 微信主站
# 少了 ilinkai.weixin.qq.com 时，「新建通道 → 微信」报
# "Failed to fetch WeChat QR code: All connection attempts failed"，
# 少了 work.weixin.qq.com 时企业微信二维码绑定同样失败。
CHANNEL_ALLOW_HOSTS_DEFAULT="open.feishu.cn:443 open.larksuite.com:443 api.dingtalk.com:443 api.telegram.org:443 discord.com:443 api.discord.com:443 qyapi.weixin.qq.com:443 api.weixin.qq.com:443 weixin.qq.com:443 ilinkai.weixin.qq.com:443 novac2c.cdn.weixin.qq.com:443 liteapp.weixin.qq.com:443 work.weixin.qq.com:443 api.slack.com:443 slack.com:443 aegis.tencentcloudapi.com:443 tcb-api.tencentcloudapi.com:443 sts.tencentcloudapi.com:443 cos.ap-guangzhou.myqcloud.com:443"
if [ "${CHANNEL_ALLOW_HOSTS-__default__}" = "__default__" ]; then
    CHANNEL_ALLOW_HOSTS="$CHANNEL_ALLOW_HOSTS_DEFAULT"
fi

# ── 邮箱连接器 IMAP/SMTP 服务端点（连接器的「探测」依赖） ────────────────────
# 与渠道/模型不同，邮箱连接器**不走 443**：IMAP over SSL 用 993，
# SMTP submission 用 587（部分服务商还有 465/995/143/25）。
# 白名单此前只放行 443，导致所有邮箱连接器探测都报
# "[Errno 111] Connection refused" —— 实为本脚本 REJECT 规则命中。
# 语义与 MODEL_ALLOW_HOSTS 一致（__default__ / 空 / 非空 三态）。
MAIL_ALLOW_HOSTS_DEFAULT="imap.qq.com:993 imap.qq.com:143 smtp.qq.com:587 smtp.qq.com:465 imap.163.com:993 smtp.163.com:587 smtp.163.com:465 imap.126.com:993 smtp.126.com:587 imap.yeah.net:993 smtp.yeah.net:587 imap.gmail.com:993 smtp.gmail.com:587 smtp.gmail.com:465 imap.qiye.aliyun.com:993 smtp.qiye.aliyun.com:587 smtp.qiye.aliyun.com:465 imap.exmail.qq.com:993 smtp.exmail.qq.com:587 smtp.exmail.qq.com:465"
if [ "${MAIL_ALLOW_HOSTS-__default__}" = "__default__" ]; then
    MAIL_ALLOW_HOSTS="$MAIL_ALLOW_HOSTS_DEFAULT"
fi

# 汇总所有需要参与解析的白名单来源（新增名单只需在此追加一次，
# 下面 allow_now 与 60s 刷新循环都会自动覆盖）。
#
# CONFIG_ALLOW_HOSTS 是运行时从 Octop 数据库里发现的「已配置 provider / 渠道 /
# 连接器」端点（含邮箱的 IMAP/SMTP 端口）——用户在界面上新增供应商/邮箱后，
# 无需重启容器，60s 刷新循环会把它补进白名单。
CONFIG_ALLOW_HOSTS="${CONFIG_ALLOW_HOSTS:-}"
if [ -z "$CONFIG_ALLOW_HOSTS" ]; then
    CONFIG_ALLOW_HOSTS="$(discover_configured_hosts)"
fi

ALLOW_HOSTS_COMBINED="${EXTRA_ALLOW_HOSTS:-} ${MARKET_ALLOW_HOSTS} ${EMBED_ALLOW_HOSTS} ${PYPI_ALLOW_HOSTS} ${BROWSER_ALLOW_HOSTS} ${MODEL_ALLOW_HOSTS} ${CHANNEL_ALLOW_HOSTS} ${MAIL_ALLOW_HOSTS} ${CONFIG_ALLOW_HOSTS}"

allow_now < <(resolve_allow_specs "$ALLOW_HOSTS_COMBINED")

# 6. 拒绝其他所有出站
iptables -A OCTOP_FW -j REJECT --reject-with icmp-port-unreachable

# 挂载到 OUTPUT 链
iptables -I OUTPUT 1 -j OCTOP_FW
log "出站白名单已启用：仅放行 loopback/DNS/Ollama(:${OLLAMA_PORT})/市场/Embedding/PyPI/浏览器/线上模型/渠道/邮箱(IMAP/SMTP)"

# 自检：若某个「线上模型/渠道」域名解析成功但未进入白名单，说明解析与
# 放行动作之间有偏差——这正是「测试连接」报错的根因。此处只做提示。
{
    resolved_total=0
    allowed_total=0
    while read -r pair; do
        [ -n "$pair" ] || continue
        resolved_total=$((resolved_total + 1))
        ip="${pair%%:*}"
        port="${pair##*:}"
        if iptables -C OCTOP_FW -d "$ip" -p tcp --dport "$port" -j ACCEPT >/dev/null 2>&1; then
            allowed_total=$((allowed_total + 1))
        fi
    done < <(resolve_allow_specs "$ALLOW_HOSTS_COMBINED")
    log "白名单自检：解析 ${resolved_total} 条，已放行 ${allowed_total} 条"
    if [ "$allowed_total" -lt "$resolved_total" ]; then
        missing=$((resolved_total - allowed_total))
        log "提示：${missing} 条白名单暂未生效（IP 轮换竞态），60s 刷新循环会自动补齐"
    fi
} 2>/dev/null || true

# 自检 2：关键域名必须真的能出网。
#
# 上面的「解析/放行」自检只看白名单内部一致性，**查不出两类真实故障**：
#   1. 端口写错（如 api.discord.com:413 —— 413 是 typo，本该是 443）：
#      规则存在且与白名单一致，自检通过，但实际连的是 413 端口，
#      对外表现为 "Connection refused (Errno 111)" / "Failed to fetch"。
#   2. 域名整个漏了（如 ilinkai.weixin.qq.com 未列入渠道名单）：
#      白名单里压根没有它，自检同样「通过」，但功能直接不可用。
#
# 所以这里对**关键域名**做一次真实的 TCP 握手探测 —— 只有握手成功才算放行。
# 这类故障在日志里一眼可见，不再需要人工二分排查。
CRITICAL_HOSTS="ilinkai.weixin.qq.com work.weixin.qq.com novac2c.cdn.weixin.qq.com api.weixin.qq.com qyapi.weixin.qq.com weixin.qq.com api.slack.com api.discord.com api.telegram.org open.feishu.cn api.dingtalk.com"
# 邮箱连接器走 993/587，必须单独探测（443 通不代表 IMAP/SMTP 通）
CRITICAL_MAIL_ENDPOINTS="imap.163.com:993 smtp.163.com:465 smtp.163.com:587 imap.qq.com:993 smtp.qq.com:587 imap.qiye.aliyun.com:993 smtp.qiye.aliyun.com:587"
probe_critical_hosts() {
    command -v python3 >/dev/null 2>&1 || return 0
    python3 - "$CRITICAL_HOSTS" "$CRITICAL_MAIL_ENDPOINTS" <<'PY' 2>/dev/null || true
import socket
import sys

for host in sys.argv[1].split():
    ok = False
    try:
        with socket.create_connection((host, 443), timeout=6):
            ok = True
    except Exception:
        ok = False
    print(f"{'OK  ' if ok else 'FAIL'} {host}:443")

for spec in sys.argv[2].split():
    host, port = spec.rsplit(":", 1)
    ok = False
    try:
        with socket.create_connection((host, int(port)), timeout=6):
            ok = True
    except Exception:
        ok = False
    print(f"{'OK  ' if ok else 'FAIL'} {host}:{port}")
PY
}
log "关键域名连通性自检（失败说明该域名未放行或端口写错）："
probe_critical_hosts

# 7. 动态刷新白名单 IP（CDN / EO 节点 DNS 轮换）
REFRESH_INTERVAL="${FIREWALL_REFRESH_INTERVAL:-60}"
if [[ "$REFRESH_INTERVAL" =~ ^[0-9]+$ ]] && [ "$REFRESH_INTERVAL" -gt 0 ]; then
    (
        while true; do
            sleep "$REFRESH_INTERVAL"
            # 每轮重新发现已配置的 provider / 渠道域名：
            # 用户在界面新增供应商后，最多一个刷新周期即可自动放行。
            local_conf="$(discover_configured_hosts)"
            if [ -n "$local_conf" ]; then
                ALLOW_HOSTS_COMBINED="${ALLOW_HOSTS_COMBINED} ${local_conf}"
            fi
            allow_now < <(resolve_allow_specs "$ALLOW_HOSTS_COMBINED") 2>/dev/null || true
        done
    ) >/dev/null 2>&1 &
    log "已启动白名单动态刷新（每 ${REFRESH_INTERVAL}s）"
fi
