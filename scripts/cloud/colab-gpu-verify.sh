#!/usr/bin/env bash
# ==============================================================================
# svgvideo (Video Master) — Google Colab GPU Bootstrap & Hardware WebGL Verifier
# ==============================================================================
# Designed specifically for Google Colab GPU runtimes (NVIDIA T4 / L4 / A100):
#   1. Verifies NVIDIA GPU via `nvidia-smi` + installs EGL/GL/Vulkan runtime libs
#   2. Automatically reuses `/content/drive/MyDrive/svgvideo-cache` if Google
#      Drive is mounted (cuts subsequent Colab cold-starts to < 60 seconds!)
#   3. Runs `bootstrap-linux.sh` to install Node 22, pnpm@11.5.3, Kinocut, and
#      locked Chrome 154.0.8037.57 + Remotion Headless Shell
#   4. Runs `probe-webgl-gpu.mjs --require-hardware` to confirm real NVIDIA
#      hardware WebGL (`UNMASKED_RENDERER` = NVIDIA T4/L4, NOT SwiftShader)
#
# Note on ANGLE Backend (Linux Colab vs Windows):
#   `PINNED_GL_BACKEND` in `gl-launch-config.ts` defaults to `"d3d11"` (Windows
#   Direct3D 11), while `ANGLE_BACKENDS` already allowlists `"gl"` and `"vulkan"`
#   for Linux NVIDIA EGL/Vulkan GPUs (`buildGlChromiumArgs("gl")`).
#
# Usage inside a Colab cell:
#   !git clone https://github.com/Beritwu/video-master.git /content/svgvideo
#   %cd /content/svgvideo
#   !bash scripts/cloud/colab-gpu-verify.sh
# ==============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"

echo "=== [Colab 1/4] Checking NVIDIA GPU & installing EGL/Vulkan libraries ==="
if ! command -v nvidia-smi >/dev/null 2>&1; then
  echo "[FAIL] nvidia-smi not found! In Google Colab: Runtime -> Change runtime type -> T4 / L4 GPU." >&2
  exit 1
fi
nvidia-smi --query-gpu=name,driver_version,memory.total --format=csv

apt-get update -y
DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
  libegl1 \
  libgl1 \
  libgles2 \
  libglvnd0 \
  libvulkan1 \
  mesa-vulkan-drivers \
  vulkan-tools

# Google Colab mounts NVIDIA driver libraries under `/usr/lib64-nvidia` with
# `NVIDIA_DRIVER_CAPABILITIES=compute,utility`, which omits the GLVND EGL vendor
# ICD (`10_nvidia.json`) and Vulkan ICD (`nvidia_icd.json`). Register them when
# `/usr/lib64-nvidia` is present so libglvnd and Vulkan loader discover Tesla T4/L4/A100.
if [[ -f "/usr/lib64-nvidia/libEGL_nvidia.so.0" ]]; then
  mkdir -p /usr/share/glvnd/egl_vendor.d
  cat > /usr/share/glvnd/egl_vendor.d/10_nvidia.json <<'EOF'
{
    "file_format_version" : "1.0.0",
    "ICD" : {
        "library_path" : "libEGL_nvidia.so.0"
    }
}
EOF
  echo "Registered NVIDIA EGL vendor ICD -> /usr/share/glvnd/egl_vendor.d/10_nvidia.json"
fi

if [[ -f "/usr/lib64-nvidia/libGLX_nvidia.so.0" ]]; then
  NVIDIA_VK_LIB="libGLX_nvidia.so.0"
else
  NVIDIA_VK_LIB="$(ls /usr/lib64-nvidia/libGLX_nvidia.so.* 2>/dev/null | head -n 1 || true)"
fi
if [[ -n "${NVIDIA_VK_LIB:-}" ]]; then
  mkdir -p /etc/vulkan/icd.d
  cat > /etc/vulkan/icd.d/nvidia_icd.json <<EOF
{
    "file_format_version" : "1.0.0",
    "ICD" : {
        "library_path" : "${NVIDIA_VK_LIB}",
        "api_version" : "1.3"
    }
}
EOF
  echo "Registered NVIDIA Vulkan ICD -> /etc/vulkan/icd.d/nvidia_icd.json (${NVIDIA_VK_LIB})"
fi

echo "=== [Colab 2/4] Configuring persistent cache (if Google Drive is mounted) ==="
if [[ -d "/content/drive/MyDrive" ]]; then
  CACHE_ROOT="/content/drive/MyDrive/svgvideo-cache"
  mkdir -p "$CACHE_ROOT/puppeteer" "$CACHE_ROOT/pnpm-store" "$CACHE_ROOT/tools"
  export PUPPETEER_CACHE_DIR="$CACHE_ROOT/puppeteer"
  export SVGVIDEO_TOOLS_DIR="$CACHE_ROOT/tools"
  echo "Detected Google Drive! Caching browsers & tools under $CACHE_ROOT"
else
  echo "Google Drive not mounted (/content/drive/MyDrive absent); using instance SSD."
fi

echo "=== [Colab 3/4] Running Linux toolchain & browser bootstrap ==="
bash "$SCRIPT_DIR/bootstrap-linux.sh" "$@"

# shellcheck disable=SC1091
source "$HOME/.svgvideo.env"
if [[ -d "/content/drive/MyDrive/svgvideo-cache/puppeteer" ]]; then
  export PUPPETEER_CACHE_DIR="/content/drive/MyDrive/svgvideo-cache/puppeteer"
fi

echo "=== [Colab 4/4] Verifying Headless Chrome Hardware WebGL on NVIDIA GPU ==="
cd "$REPO_ROOT"
node "$SCRIPT_DIR/probe-webgl-gpu.mjs" --require-hardware

echo ""
echo "=================================================================="
echo "  Google Colab NVIDIA Hardware WebGL READY!"
echo "  Run Remotion suites: REMOTION_E2E=1 pnpm --filter @motion/renderer-remotion test"
echo "=================================================================="
