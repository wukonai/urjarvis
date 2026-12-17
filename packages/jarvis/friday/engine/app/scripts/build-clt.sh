#!/usr/bin/env bash
set -euo pipefail

# Build FreefallCore, FreefallClient, freefall-client, and FreefallApp directly via swiftc.
# Works with Apple Command Line Tools alone (no full Xcode or SwiftPM manifest linker needed).

APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
OUT_DIR="${APP_DIR}/.build/release"
SDK="$(xcrun --show-sdk-path)"
ARCH="$(uname -m)"
TARGET="${ARCH}-apple-macosx14.0"
CLIENT_ONLY="${1:-}"

mkdir -p "${OUT_DIR}"
cd "${APP_DIR}"

echo "[freefall-clt] building FreefallCore (${TARGET})..."
swiftc -O -swift-version 5 -target "${TARGET}" -sdk "${SDK}" \
  -module-name FreefallCore -emit-module -emit-library -parse-as-library \
  -Xlinker -install_name -Xlinker @rpath/libFreefallCore.dylib \
  -o "${OUT_DIR}/libFreefallCore.dylib" \
  -emit-module-path "${OUT_DIR}/FreefallCore.swiftmodule" \
  $(find Sources/FreefallCore -name '*.swift' | sort)

echo "[freefall-clt] building FreefallClient (${TARGET})..."
swiftc -O -swift-version 5 -target "${TARGET}" -sdk "${SDK}" \
  -module-name FreefallClient -emit-module -emit-library -parse-as-library \
  -I "${OUT_DIR}" -L "${OUT_DIR}" -lFreefallCore \
  -Xlinker -rpath -Xlinker @loader_path \
  -Xlinker -install_name -Xlinker @rpath/libFreefallClient.dylib \
  -framework ScreenCaptureKit -framework AVFoundation -framework ApplicationServices \
  -framework AppKit -framework Carbon -framework CoreAudio -framework AudioToolbox \
  -framework ServiceManagement \
  -o "${OUT_DIR}/libFreefallClient.dylib" \
  -emit-module-path "${OUT_DIR}/FreefallClient.swiftmodule" \
  $(find Sources/FreefallClient -name '*.swift' | sort)

echo "[freefall-clt] building freefall-client (${TARGET})..."
swiftc -O -swift-version 5 -target "${TARGET}" -sdk "${SDK}" \
  -I "${OUT_DIR}" -L "${OUT_DIR}" -lFreefallCore -lFreefallClient \
  -Xlinker -rpath -Xlinker @executable_path \
  -framework AppKit -framework AVFoundation -framework ApplicationServices -framework ScreenCaptureKit \
  -o "${OUT_DIR}/freefall-client" \
  $(find Sources/freefall-client -name '*.swift' | sort)

if [[ "${CLIENT_ONLY}" != "--client-only" ]]; then
  echo "[freefall-clt] building FreefallApp (${TARGET})..."
  swiftc -O -swift-version 5 -target "${TARGET}" -sdk "${SDK}" \
    -I "${OUT_DIR}" -L "${OUT_DIR}" -lFreefallCore -lFreefallClient \
    -Xlinker -rpath -Xlinker @executable_path \
    -framework AppKit -framework Carbon -framework Security -framework SwiftUI \
    -o "${OUT_DIR}/FreefallApp" \
    $(find Sources/FreefallApp -name '*.swift' | sort)
  echo "[freefall-clt] build complete: ${OUT_DIR}/freefall-client & ${OUT_DIR}/FreefallApp"
else
  echo "[freefall-clt] build complete: ${OUT_DIR}/freefall-client"
fi
