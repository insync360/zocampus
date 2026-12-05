#!/usr/bin/env bash
# Local Android debug build on Windows (Git Bash). Usage: scripts/build-android-local.sh [staging|production]
# Everything machine-specific is an overridable env var; nothing here is committed with a user name.
#   JAVA_HOME    JDK 17
#   ANDROID_HOME Android SDK (needs NDK 28.2.13676358, platforms android-37, cmake 3.31.4)
#   NINJA_DIR    folder holding a long-path-capable ninja (>= 1.12). The cmake bundled with the SDK ships
#                ninja 1.10, which fails on Windows paths over 260 characters.
set -euo pipefail

VARIANT="${1:-staging}"
BB="${BUBBLEWRAP_HOME:-$HOME/.bubblewrap}"
export JAVA_HOME="${JAVA_HOME:-$BB/jdk/jdk-17.0.21.1+2}"
export ANDROID_HOME="${ANDROID_HOME:-$BB/android_sdk}"
export ANDROID_SDK_ROOT="$ANDROID_HOME"
NINJA_DIR="${NINJA_DIR:-$BB/ninja-1.12.1}"
CMAKE_VERSION="${CMAKE_VERSION:-3.31.4}"
CMAKE_COPY="${CMAKE_COPY:-$BB/cmake-$CMAKE_VERSION-ninja}"

cd "$(dirname "$0")/.."

# A private copy of the SDK's cmake with the newer ninja swapped in (the SDK itself stays untouched).
if [ ! -x "$CMAKE_COPY/bin/ninja.exe" ] || ! "$CMAKE_COPY/bin/ninja.exe" --version | grep -qv '^1\.10'; then
  rm -rf "$CMAKE_COPY"
  cp -r "$ANDROID_HOME/cmake/$CMAKE_VERSION" "$CMAKE_COPY"
  cp "$NINJA_DIR/ninja.exe" "$CMAKE_COPY/bin/ninja.exe"
fi

APP_VARIANT="$VARIANT" npx expo prebuild --platform android --clean

# prebuild regenerates android/ (git-ignored); local.properties is machine-local too.
{
  echo "sdk.dir=$(cygpath -m "$ANDROID_HOME")"
  echo "cmake.dir=$(cygpath -m "$CMAKE_COPY")"
} > android/local.properties

cd android
APP_VARIANT="$VARIANT" ./gradlew assembleDebug --no-daemon
echo "APK: $(pwd)/app/build/outputs/apk/debug/app-debug.apk"
