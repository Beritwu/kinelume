#!/usr/bin/env bash
# ==============================================================================
# svgvideo (Video Master) — Ubuntu 22.04 / 24.04 Cloud VM One-Click Bootstrap
# ==============================================================================
# Idempotently provisions everything needed to build, test, and run gated E2E
# suites on a fresh Linux x86_64 CPU Cloud VM or Container:
#   1. OS packages: FFmpeg, libsndfile1, CJK fonts, Headless Chrome shared libs
#   2. Node.js 22 LTS (>=22.0.0 <25.0.0) + Corepack pnpm@11.5.3
#   3. Astral uv + CPython 3.12 & 3.11.15
#   4. Pinned Kinocut fork (Beritwu/kinocut @ 5fd7ce56b993b3ebe1ba4e6658450f8a6a75bc97)
#   5. Workspace dependencies (pnpm install --frozen-lockfile) + .githooks
#   6. Locked Puppeteer Chrome (154.0.8037.57) + Remotion Headless Shell
#   7. Optional (--with-melotts): Offline MeloTTS bundle + SHA-256 PINS.json
#   8. Environment profile (~/.svgvideo.env) + dev:doctor --strict + mcp:smoke
#
# Usage:
#   bash scripts/cloud/bootstrap-linux.sh
#   bash scripts/cloud/bootstrap-linux.sh --with-melotts
#   HF_ENDPOINT=https://hf-mirror.com bash scripts/cloud/bootstrap-linux.sh --with-melotts
# ==============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"

WITH_MELOTTS=0
MELOTTS_SMOKE=0
WORK_DIR="${SVGVIDEO_WORK_DIR:-$HOME/svgvideo-work}"
TOOLS_DIR="${SVGVIDEO_TOOLS_DIR:-$HOME/Tools}"
KINOCUT_COMMIT="5fd7ce56b993b3ebe1ba4e6658450f8a6a75bc97"
KINOCUT_REPO="https://github.com/Beritwu/kinocut.git"
LOCKED_CHROME_VERSION="154.0.8037.57"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --with-melotts)
      WITH_MELOTTS=1
      shift
      ;;
    --with-melotts-smoke)
      WITH_MELOTTS=1
      MELOTTS_SMOKE=1
      shift
      ;;
    --work-dir)
      WORK_DIR="$2"
      shift 2
      ;;
    -h|--help)
      sed -n '2,23p' "$0"
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 2
      ;;
  esac
done

SUDO=""
if [[ "$(id -u)" -ne 0 ]] && command -v sudo >/dev/null 2>&1; then
  SUDO="sudo"
fi

echo "=== [1/8] Installing Ubuntu system dependencies (FFmpeg + Headless Chromium libs) ==="
if command -v apt-get >/dev/null 2>&1; then
  $SUDO env DEBIAN_FRONTEND=noninteractive apt-get update -y
  # Ubuntu 24.04 renamed libasound2 -> libasound2t64; pick whichever exists.
  ASOUND_PKG="libasound2"
  if apt-cache show libasound2t64 >/dev/null 2>&1; then
    ASOUND_PKG="libasound2t64"
  fi
  $SUDO env DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    git \
    unzip \
    xz-utils \
    build-essential \
    pkg-config \
    ffmpeg \
    libsndfile1 \
    libnss3 \
    libnspr4 \
    libatk1.0-0 \
    libatk-bridge2.0-0 \
    libcups2 \
    libdrm2 \
    libxkbcommon0 \
    libxcomposite1 \
    libxdamage1 \
    libxfixes3 \
    libxrandr2 \
    libgbm1 \
    libpango-1.0-0 \
    libcairo2 \
    libegl1 \
    libgl1 \
    "$ASOUND_PKG" \
    fonts-liberation \
    fonts-noto-cjk
fi

echo "=== [2/8] Ensuring Node.js (>=22.12.0 <25.0.0 with bundled SQLite >=3.51.3) + pnpm@11.5.3 ==="
export PATH="$HOME/.local/share/fnm:$HOME/.local/bin:$PATH"
if [[ -d "$HOME/.local/share/fnm" ]] && command -v fnm >/dev/null 2>&1; then
  eval "$(fnm env --shell bash)"
fi

need_node=1
if command -v node >/dev/null 2>&1; then
  if node -e '
    const [maj, min] = process.versions.node.split(".").map(Number);
    const nodeOk = (maj === 22 && min >= 12) || maj === 23 || maj === 24;
    const sq = (process.versions.sqlite || "0.0.0").split(".").map(Number);
    const sqOk = sq[0] > 3 || (sq[0] === 3 && (sq[1] > 51 || (sq[1] === 51 && sq[2] >= 3)));
    process.exit(nodeOk && sqOk ? 0 : 1);
  '; then
    need_node=0
  fi
fi

if [[ "$need_node" -eq 1 ]]; then
  if ! command -v fnm >/dev/null 2>&1; then
    curl -fsSL https://fnm.vercel.app/install | bash -s -- --skip-shell
    export PATH="$HOME/.local/share/fnm:$PATH"
  fi
  eval "$(fnm env --shell bash)"
  fnm install 22
  fnm default 22
  eval "$(fnm env --shell bash)"
fi

echo "Node: $(node -v) ($(command -v node))"
if command -v corepack >/dev/null 2>&1; then
  corepack enable || true
  corepack prepare pnpm@11.5.3 --activate
else
  npm install -g pnpm@11.5.3
fi
echo "pnpm: $(pnpm -v)"

echo "=== [3/8] Ensuring Astral uv + Python 3.12 & 3.11.15 ==="
if ! command -v uv >/dev/null 2>&1; then
  curl -LsSf https://astral.sh/uv/install.sh | sh
  export PATH="$HOME/.local/bin:$PATH"
fi
uv python install 3.12 3.11.15
if ! command -v python3 >/dev/null 2>&1; then
  ln -sf "$(uv python find 3.12)" "$HOME/.local/bin/python3"
fi
ln -sf "$(command -v python3)" "$HOME/.local/bin/python"
echo "Python: $(python3 --version) | uv: $(uv --version)"

echo "=== [4/8] Installing pinned Kinocut fork (${KINOCUT_COMMIT:0:7}) ==="
mkdir -p "$TOOLS_DIR" "$WORK_DIR/run-logs"
KINOCUT_VENV="$TOOLS_DIR/kinocut-vm-exact-5fd7ce5"
KINOCUT_BIN="$KINOCUT_VENV/bin/kino"
if [[ ! -x "$KINOCUT_BIN" ]]; then
  uv venv --python 3.12 "$KINOCUT_VENV"
  uv pip install --python "$KINOCUT_VENV/bin/python" "git+${KINOCUT_REPO}@${KINOCUT_COMMIT}"
fi
"$KINOCUT_BIN" --version
"$KINOCUT_BIN" info --help | grep -q -- "--exact"
echo "Kinocut verified: $KINOCUT_BIN (--exact probe ready)"

echo "=== [5/8] Installing workspace dependencies & git hooks ==="
cd "$REPO_ROOT"
git config core.hooksPath .githooks
pnpm install --frozen-lockfile

echo "=== [6/8] Pre-warming locked Chrome (${LOCKED_CHROME_VERSION}) & Remotion Headless Shell ==="
pnpm --filter @motion/renderer-canvas exec puppeteer browsers install "chrome@${LOCKED_CHROME_VERSION}"
(
  cd "$REPO_ROOT/packages/renderer-remotion"
  node --input-type=module -e '
    const { ensureBrowser } = await import("@remotion/renderer");
    const status = await ensureBrowser({ logLevel: "info" });
    console.log("Remotion browser ready:", status);
  '
)
if [[ -d "$REPO_ROOT/packages/renderer-remotion/node_modules/.remotion" ]] && [[ ! -d "$REPO_ROOT/node_modules/.remotion" ]]; then
  cp -a "$REPO_ROOT/packages/renderer-remotion/node_modules/.remotion" "$REPO_ROOT/node_modules/.remotion"
fi

if [[ "$WITH_MELOTTS" -eq 1 ]]; then
  echo "=== [7/8] Provisioning offline MeloTTS bundle & verifying SHA-256 PINS.json ==="
  SMOKE_ARG=()
  if [[ "$MELOTTS_SMOKE" -eq 1 ]]; then
    SMOKE_ARG+=(--smoke)
  fi
  python3 "$REPO_ROOT/scripts/cloud/setup-melotts.py" --root "$TOOLS_DIR/melotts" "${SMOKE_ARG[@]}"
else
  echo "=== [7/8] Skipping MeloTTS 1.5 GB model download (pass --with-melotts anytime to enable) ==="
fi

echo "=== [8/8] Writing ~/.svgvideo.env & running strict environment diagnostics ==="
ENV_FILE="$HOME/.svgvideo.env"
cat >"$ENV_FILE" <<EOF
# Auto-generated by scripts/cloud/bootstrap-linux.sh
export PATH="\$HOME/.local/share/fnm:\$HOME/.local/bin:\$PATH"
if command -v fnm >/dev/null 2>&1; then
  eval "\$(fnm env --shell bash)"
fi
export KINOCUT_BIN="${KINOCUT_BIN}"
export MELOTTS_ROOT="${TOOLS_DIR}/melotts"
export MELOTTS_PYTHON="${TOOLS_DIR}/melotts/venv/bin/python"
export SVGVIDEO_RUN_LOG_DIR="${WORK_DIR}/run-logs"
export NODE_OPTIONS="--max-old-space-size=8192"
EOF

if [[ -f "$HOME/.bashrc" ]] && ! grep -q '\.svgvideo\.env' "$HOME/.bashrc"; then
  printf '\n# svgvideo cloud environment\n[ -f "$HOME/.svgvideo.env" ] && . "$HOME/.svgvideo.env"\n' >>"$HOME/.bashrc"
fi

# shellcheck disable=SC1090
source "$ENV_FILE"

pnpm run dev:doctor --strict
pnpm run mcp:smoke

echo ""
echo "=================================================================="
echo "  svgvideo Linux Cloud Build Environment READY!"
echo "  Reload shell env:  source ~/.svgvideo.env"
echo "  Run unit + E2E:    pnpm test && pnpm run test:e2e:happy"
echo "  Run Remotion E2E:  REMOTION_E2E=1 pnpm --filter @motion/renderer-remotion test"
echo "  Run Kinocut E2E:   KINOCUT_E2E=1 pnpm --filter @motion/export-kinocut test"
echo "=================================================================="
