#!/usr/bin/env bash
set -euo pipefail

# Prius HV Doctor — Standalone Android .APK Builder (Capacitor 8 + BLE)
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT_DIR"

echo "============================================================"
echo "  Prius HV Doctor — Android APK Builder (Capacitor 8)"
echo "============================================================"

npm install --legacy-peer-deps
npm run build

if [ ! -d "$ROOT_DIR/android" ]; then
  echo "[1/3] Initializing native android/ project..."
  npx cap add android
fi

MANIFEST="$ROOT_DIR/android/app/src/main/AndroidManifest.xml"
if [ -f "$MANIFEST" ]; then
  echo "[2/3] Verifying Android BLE, Location & WakeLock permissions..."
  node -e '
    const fs = require("fs");
    const file = process.argv[1];
    let xml = fs.readFileSync(file, "utf8");
    const perms = [
      "    <uses-permission android:name=\"android.permission.BLUETOOTH\" android:maxSdkVersion=\"30\" />",
      "    <uses-permission android:name=\"android.permission.BLUETOOTH_ADMIN\" android:maxSdkVersion=\"30\" />",
      "    <uses-permission android:name=\"android.permission.BLUETOOTH_SCAN\" android:usesPermissionFlags=\"neverForLocation\" />",
      "    <uses-permission android:name=\"android.permission.BLUETOOTH_CONNECT\" />",
      "    <uses-permission android:name=\"android.permission.ACCESS_FINE_LOCATION\" android:maxSdkVersion=\"30\" />",
      "    <uses-permission android:name=\"android.permission.WAKE_LOCK\" />",
      "    <uses-feature android:name=\"android.hardware.bluetooth_le\" android:required=\"false\" />"
    ];
    const missing = perms.filter((line) => !xml.includes(line.trim()));
    if (missing.length > 0) {
      xml = xml.replace("</manifest>", missing.join("\n") + "\n</manifest>");
      fs.writeFileSync(file, xml, "utf8");
    }
  ' "$MANIFEST"
fi

echo "[3/3] Syncing web bundle & compiling Gradle Debug APK..."
npx cap sync android

if [ -x "$ROOT_DIR/android/gradlew" ] && { [ -n "${ANDROID_HOME:-}" ] || [ -n "${ANDROID_SDK_ROOT:-}" ]; }; then
  (cd "$ROOT_DIR/android" && ./gradlew assembleDebug)
  echo "SUCCESS! APK built at: $ROOT_DIR/android/app/build/outputs/apk/debug/app-debug.apk"
fi
