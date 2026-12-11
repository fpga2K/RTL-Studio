#!/usr/bin/env bash
set -euo pipefail

# Automated installer for RTL Studio dependencies (OSS CAD Suite: yosys, slang, dot, ghdl).
# Usage: ./scripts/install-deps.sh [install_dir] [--with-vaporview]

INSTALL_DIR="${HOME}/.rtl-studio"
WITH_VAPORVIEW=0

for arg in "$@"; do
  case "$arg" in
    --with-vaporview) WITH_VAPORVIEW=1 ;;
    -h|--help)
      echo "Usage: $0 [install_dir] [--with-vaporview]"
      exit 0
      ;;
    *)
      INSTALL_DIR="$arg"
      ;;
  esac
done

OS_RAW="$(uname -s)"
ARCH_RAW="$(uname -m)"

case "$OS_RAW" in
  Darwin) OS_TAG="darwin" ;;
  Linux)  OS_TAG="linux" ;;
  *)
    echo "Error: Unsupported OS '$OS_RAW'. Use scripts/install-deps.ps1 on Windows." >&2
    exit 1
    ;;
esac

case "$ARCH_RAW" in
  arm64|aarch64) ARCH_TAG="arm64" ;;
  x86_64|amd64)  ARCH_TAG="x64" ;;
  *)
    echo "Error: Unsupported architecture '$ARCH_RAW'." >&2
    exit 1
    ;;
esac

ASSET_PREFIX="oss-cad-suite-${OS_TAG}-${ARCH_TAG}-"
API_URL="https://api.github.com/repos/YosysHQ/oss-cad-suite-build/releases/latest"

echo "[RTL Studio] Detecting latest OSS CAD Suite release for ${OS_TAG}-${ARCH_TAG}..."

RELEASE_JSON="$(curl -fsSL -H "Accept: application/vnd.github+json" "$API_URL")"
DOWNLOAD_URL=""

if command -v python3 >/dev/null 2>&1; then
  DOWNLOAD_URL="$(printf '%s' "$RELEASE_JSON" | python3 -c "
import json, sys
data = json.load(sys.stdin)
prefix = '${ASSET_PREFIX}'
for asset in data.get('assets', []):
    name = asset.get('name', '')
    if name.startswith(prefix) and name.endswith('.tgz'):
        print(asset.get('browser_download_url', ''))
        break
")"
else
  DOWNLOAD_URL="$(printf '%s' "$RELEASE_JSON" | grep -oE "https://[^\"]+${ASSET_PREFIX}[^\"]+\\.tgz" | head -n 1 || true)"
fi

if [ -z "$DOWNLOAD_URL" ]; then
  echo "Error: Could not find release asset matching '${ASSET_PREFIX}*.tgz' at ${API_URL}" >&2
  exit 1
fi

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT
ARCHIVE_PATH="${TMP_DIR}/oss-cad-suite.tgz"

echo "[RTL Studio] Downloading ${DOWNLOAD_URL}..."
curl -fL --progress-bar "$DOWNLOAD_URL" -o "$ARCHIVE_PATH"

mkdir -p "$INSTALL_DIR"
rm -rf "${INSTALL_DIR}/oss-cad-suite"

echo "[RTL Studio] Extracting to ${INSTALL_DIR}/oss-cad-suite..."
tar -xzf "$ARCHIVE_PATH" -C "$INSTALL_DIR"

SUITE_DIR="${INSTALL_DIR}/oss-cad-suite"
YOSYS_BIN="${SUITE_DIR}/bin/yosys"

if [ ! -x "$YOSYS_BIN" ]; then
  echo "Error: Extraction succeeded but ${YOSYS_BIN} was not found." >&2
  exit 1
fi

if [ "$OS_TAG" = "darwin" ] && command -v xattr >/dev/null 2>&1; then
  echo "[RTL Studio] Clearing macOS Gatekeeper quarantine attributes..."
  xattr -dr com.apple.quarantine "$SUITE_DIR" 2>/dev/null || true
fi

if [ "$WITH_VAPORVIEW" -eq 1 ] && command -v code >/dev/null 2>&1; then
  echo "[RTL Studio] Installing VaporView VS Code extension (lramseyer.vaporview)..."
  code --install-extension lramseyer.vaporview || true
fi

echo "[RTL Studio] Verifying installed toolchain:"
"$YOSYS_BIN" -V
echo "RTL_STUDIO_YOSYS_PATH=${YOSYS_BIN}"
