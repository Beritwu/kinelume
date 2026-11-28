#!/usr/bin/env bash
# CLOSURE-S3 — provision the real native/Blender/export toolchain used by CI.
#
# Installs and verifies, fail-closed:
#   * ffmpeg + ffprobe (the sole video/audio encode & verify boundary),
#   * kinocut (the pinned patched build & capability contract),
#   * the locked Puppeteer Chrome build (native Chrome CDP renderer), and
#   * official Blender 4.2.9 LTS (Blender Cycles renderer).
#
# Every binary is exported through `$GITHUB_ENV` so later steps see the exact
# executables this script verified. There are no Remotion references: the
# legacy `packages/renderer-remotion` adapter is only a harness seam.
set -euo pipefail

sudo apt-get update -qq
sudo apt-get install -y --no-install-recommends apparmor ffmpeg libsndfile1 xz-utils curl

# --- FFmpeg + FFprobe ------------------------------------------------------
ffmpeg -version
ffprobe -version

# Use the same patched build and capability contract as the production exporter.
kinocut_sha=$(node --experimental-strip-types --input-type=module -e '
  import { PINNED_KINOCUT_PATCHED_SOURCE_SHA } from "./packages/export-ffmpeg/src/contracts.ts";
  console.log(PINNED_KINOCUT_PATCHED_SOURCE_SHA);
')
python -m venv "$RUNNER_TEMP/kinocut"
"$RUNNER_TEMP/kinocut/bin/python" -m pip install --disable-pip-version-check \
  "git+https://github.com/Beritwu/kinocut.git@${kinocut_sha}"
kino="$RUNNER_TEMP/kinocut/bin/kino"
"$kino" --version
info_help=$("$kino" info --help)
image_help=$("$kino" create-from-images --help)
grep -F -- '--exact' <<<"$info_help"
grep -F -- '--list FILE' <<<"$image_help"
grep -F -- 'num/den' <<<"$image_help"
echo "KINOCUT_BIN=$kino" >> "$GITHUB_ENV"

# Ubuntu restricts user namespaces for Chrome binaries outside its system profile.
# Permit the pinned Puppeteer executable to create its own renderer sandbox.
chrome=$(cd packages/renderer-canvas && node --experimental-strip-types --input-type=module -e '
  import { homedir } from "node:os";
  import { join } from "node:path";
  import { Browser, install } from "@puppeteer/browsers";
  import { LOCKED_CHROME_VERSION } from "./src/chrome-version-lock/policy.ts";
  const browser = await install({
    browser: Browser.CHROME,
    buildId: LOCKED_CHROME_VERSION,
    cacheDir: join(homedir(), ".cache", "puppeteer"),
  });
  console.log(browser.executablePath);
')
test -x "$chrome"
"$chrome" --version
sudo apparmor_parser -r <<PROFILE
abi <abi/4.0>,
include <tunables/global>
profile video-master-ci-chrome "$chrome" flags=(unconfined) {
  userns,
}
PROFILE
echo "CHROME_BIN=$chrome" >> "$GITHUB_ENV"
echo "MOTION_CHROME_BIN=$chrome" >> "$GITHUB_ENV"

# --- Official Blender 4.2.9 LTS (headless Cycles renderer) -----------------
blender="$RUNNER_TEMP/blender/blender"
if [ ! -x "$blender" ]; then
  mkdir -p "$RUNNER_TEMP/blender"
  curl -fsSL \
    "https://download.blender.org/release/Blender4.2/blender-4.2.9-linux-x64.tar.xz" \
    | tar -xJ -C "$RUNNER_TEMP/blender" --strip-components=1
fi
test -x "$blender"
"$blender" --version
echo "BLENDER_BIN=$blender" >> "$GITHUB_ENV"
echo "MOTION_BLENDER_BIN=$blender" >> "$GITHUB_ENV"
