#!/usr/bin/env bash
# =============================================================================
# 一键构建并启动 Octop 涉密加固完整版镜像
#
# 用法（在仓库根目录执行）:
#   bash deploy/docker/build_and_run_secure.sh              # 完整流程
#   bash deploy/docker/build_and_run_secure.sh --skip-front # 复用已有前端产物
#   bash deploy/docker/build_and_run_secure.sh --tag myreg/octop:secure
#
# 流程：
#   1. 构建前端产物（dashboard → src/octop/dashboard）
#   2. 生成 .br / .gz 预压缩旁文件（服务端按 Accept-Encoding 协商）
#   3. 构建完整版镜像（后端 + 前端全部内置，运行时不再依赖 volume 挂载）
#   4. docker compose 起服务并等待健康检查通过
#
# 环境变量：
#   OCTOP_PORT     宿主端口（默认 8088）
#   OCTOP_DATA     数据目录（默认 ~/.octop）
#   BASE_IMAGE     基镜像（默认 ghcr.nju.edu.cn/tencentcloud/octop:1.0.3-full）
# =============================================================================
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$REPO_ROOT"

IMAGE_TAG="octop:secure"
SKIP_FRONTEND=0
BASE_IMAGE="${BASE_IMAGE:-ghcr.nju.edu.cn/tencentcloud/octop:1.0.3-full}"

while [ $# -gt 0 ]; do
    case "$1" in
        --skip-front|--skip-frontend)
            SKIP_FRONTEND=1
            shift
            ;;
        --tag)
            IMAGE_TAG="${2:?--tag 需要一个值}"
            shift 2
            ;;
        --base-image)
            BASE_IMAGE="${2:?--base-image 需要一个值}"
            shift 2
            ;;
        -h|--help)
            sed -n '2,25p' "${BASH_SOURCE[0]}"
            exit 0
            ;;
        *)
            echo "未知参数: $1" >&2
            exit 2
            ;;
    esac
done

step() { printf '\n\033[1;36m▶ %s\033[0m\n' "$1"; }

# --- 1. 前端产物 -----------------------------------------------------------
if [ "$SKIP_FRONTEND" -eq 0 ]; then
    step "构建前端产物 (npm run build:docker)"
    (cd dashboard && npm run build:docker)
else
    step "跳过前端构建，复用 src/octop/dashboard"
fi

if [ ! -f src/octop/dashboard/index.html ]; then
    echo "错误: src/octop/dashboard/index.html 不存在，请先构建前端（去掉 --skip-front）" >&2
    exit 1
fi

# --- 2. 预压缩旁文件 -------------------------------------------------------
step "生成 .br / .gz 预压缩旁文件"
node deploy/docker/precompress-dashboard.mjs src/octop/dashboard

# --- 3. 构建镜像 -----------------------------------------------------------
step "构建完整版镜像 ${IMAGE_TAG}（基镜像 ${BASE_IMAGE}）"
export DOCKER_BUILDKIT=1
docker build \
    -t "$IMAGE_TAG" \
    -f "${REPO_ROOT}/deploy/docker/Dockerfile.secure" \
    --build-arg "BASE_IMAGE=${BASE_IMAGE}" \
    "$REPO_ROOT"

# --- 4. 启动 ---------------------------------------------------------------
step "启动服务 (docker compose up -d)"
docker compose -f deploy/docker/docker-compose.secure.yml up -d

# --- 5. 等待健康 -----------------------------------------------------------
PORT="${OCTOP_PORT:-8088}"
step "等待健康检查 http://127.0.0.1:${PORT}/api/health"
for _ in $(seq 1 60); do
    if curl -sf "http://127.0.0.1:${PORT}/api/health" >/dev/null 2>&1; then
        echo ""
        echo "✅ 启动完成: http://127.0.0.1:${PORT}/"
        exit 0
    fi
    sleep 2
done

echo "" >&2
echo "❌ 健康检查超时，查看日志: docker logs -f octop" >&2
exit 1
