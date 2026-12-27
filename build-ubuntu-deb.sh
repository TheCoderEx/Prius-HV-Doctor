#!/usr/bin/env bash
set -euo pipefail

# Prius HV Doctor — Native Ubuntu/Debian .deb Package Builder
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT_DIR"

PKG_NAME="prius-hv-doctor"
VERSION="$(node -p "require('./package.json').version")"
ARCH="all"
STAGE_DIR="$(mktemp -d)"
chmod 0755 "$STAGE_DIR"
OUT_FILE="$ROOT_DIR/${PKG_NAME}_${VERSION}_${ARCH}.deb"

cleanup() {
  rm -rf "$STAGE_DIR"
}
trap cleanup EXIT

echo "============================================================"
echo "  Prius HV Doctor — Ubuntu .deb Builder (v${VERSION})"
echo "============================================================"

if [ ! -d "$ROOT_DIR/dist" ] || [ ! -f "$ROOT_DIR/dist/index.html" ]; then
  echo "[1/4] Building production web bundle..."
  npm run build
else
  echo "[1/4] Using existing production bundle in dist/..."
fi

echo "[2/4] Staging Debian filesystem layout..."
install -d "$STAGE_DIR/DEBIAN"
install -d "$STAGE_DIR/usr/bin"
install -d "$STAGE_DIR/usr/share/${PKG_NAME}/www"
install -d "$STAGE_DIR/usr/share/applications"
install -d "$STAGE_DIR/usr/share/icons/hicolor/scalable/apps"
install -d "$STAGE_DIR/usr/share/icons/hicolor/192x192/apps"
install -d "$STAGE_DIR/usr/share/icons/hicolor/512x512/apps"
install -d "$STAGE_DIR/usr/share/doc/${PKG_NAME}"

cp -r "$ROOT_DIR/dist/." "$STAGE_DIR/usr/share/${PKG_NAME}/www/"
install -m 0644 "$ROOT_DIR/public/icon.svg" "$STAGE_DIR/usr/share/icons/hicolor/scalable/apps/${PKG_NAME}.svg"
install -m 0644 "$ROOT_DIR/public/pwa-192x192.png" "$STAGE_DIR/usr/share/icons/hicolor/192x192/apps/${PKG_NAME}.png"
install -m 0644 "$ROOT_DIR/public/pwa-512x512.png" "$STAGE_DIR/usr/share/icons/hicolor/512x512/apps/${PKG_NAME}.png"
install -m 0644 "$ROOT_DIR/README.md" "$STAGE_DIR/usr/share/doc/${PKG_NAME}/README.md"

cat > "$STAGE_DIR/usr/bin/${PKG_NAME}" <<'PYEOF'
#!/usr/bin/python3
"""Prius HV Doctor — Ubuntu Desktop Launcher & Local Secure-Origin Server."""

import argparse
import functools
import http.server
import json
import os
import signal
import shutil
import socket
import socketserver
import subprocess
import sys
import time
import urllib.request

APP_NAME = "prius-hv-doctor"
WWW_DIR = "/usr/share/prius-hv-doctor/www"
DEFAULT_PORT = 4180


def state_file_path() -> str:
    runtime = os.environ.get("XDG_RUNTIME_DIR")
    if runtime and os.path.isdir(runtime):
        return os.path.join(runtime, f"{APP_NAME}.json")
    return f"/tmp/{APP_NAME}-{os.getuid()}.json"


def read_state():
    path = state_file_path()
    if not os.path.exists(path):
        return None
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return None


def write_state(pid: int, port: int):
    path = state_file_path()
    with open(path, "w", encoding="utf-8") as f:
        json.dump({"pid": pid, "port": port}, f)


def clear_state():
    path = state_file_path()
    try:
        if os.path.exists(path):
            os.remove(path)
    except OSError:
        pass


def is_pid_alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


def is_server_healthy(port: int) -> bool:
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/index.html", timeout=0.8) as r:
            return r.status == 200
    except Exception:
        return False


def pick_port(preferred: int) -> int:
    for candidate in (preferred, 0):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                s.bind(("127.0.0.1", candidate))
                return s.getsockname()[1]
            except OSError:
                continue
    raise RuntimeError("Unable to bind a local TCP port on 127.0.0.1")


class PriusHttpHandler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        ".js": "application/javascript; charset=utf-8",
        ".mjs": "application/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8",
        ".svg": "image/svg+xml",
        ".png": "image/png",
        ".webmanifest": "application/manifest+json",
        ".json": "application/json; charset=utf-8",
        ".wasm": "application/wasm",
    }

    def end_headers(self):
        if self.path in ("/", "/index.html", "/sw.js", "/registerSW.js"):
            self.send_header("Cache-Control", "no-cache, must-revalidate")
        super().end_headers()

    def log_message(self, format, *args):
        # Suppress noisy access logs in desktop mode
        pass

    def do_GET(self):
        path_only = self.path.split("?", 1)[0]
        fs_path = os.path.join(WWW_DIR, path_only.lstrip("/"))
        if path_only != "/" and not os.path.exists(fs_path):
            self.path = "/index.html"
        super().do_GET()


class ReusableThreadingHTTPServer(socketserver.ThreadingMixIn, http.server.HTTPServer):
    allow_reuse_address = True
    daemon_threads = True


def run_server(port: int):
    handler = functools.partial(PriusHttpHandler, directory=WWW_DIR)
    httpd = ReusableThreadingHTTPServer(("127.0.0.1", port), handler)
    write_state(os.getpid(), port)

    def handle_sigterm(_signum, _frame):
        clear_state()
        sys.exit(0)

    signal.signal(signal.SIGTERM, handle_sigterm)
    signal.signal(signal.SIGINT, handle_sigterm)

    try:
        httpd.serve_forever()
    finally:
        clear_state()


def open_app_window(url: str):
    # Prefer Chromium-based browsers in standalone --app window mode for full Web Serial & Web Bluetooth support
    chromium_bins = [
        "google-chrome",
        "google-chrome-stable",
        "chromium",
        "chromium-browser",
        "microsoft-edge",
        "brave-browser",
    ]
    for binary in chromium_bins:
        exe = shutil.which(binary)
        if exe:
            subprocess.Popen(
                [exe, f"--app={url}", "--class=prius-hv-doctor"],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                start_new_session=True,
            )
            return binary

    xdg = shutil.which("xdg-open")
    if xdg:
        subprocess.Popen(
            [xdg, url],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
        )
        return "xdg-open"
    return None


def stop_server():
    st = read_state()
    if not st:
        print("Prius HV Doctor server is not running.")
        return
    pid = st.get("pid")
    if pid and is_pid_alive(pid):
        try:
            os.kill(pid, signal.SIGTERM)
            print(f"Stopped Prius HV Doctor (PID {pid}).")
        except OSError as exc:
            print(f"Could not stop PID {pid}: {exc}", file=sys.stderr)
    clear_state()


def main():
    parser = argparse.ArgumentParser(
        prog=APP_NAME,
        description="Prius HV Doctor — 2008-2015 Toyota Prius Hybrid Battery Analyzer",
    )
    parser.add_argument("--port", type=int, default=DEFAULT_PORT, help="Localhost port (default: 4180)")
    parser.add_argument("--no-browser", action="store_true", help="Run server in foreground without opening a window")
    parser.add_argument("--serve-only", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--stop", action="store_true", help="Stop background Prius HV Doctor server")
    parser.add_argument("--status", action="store_true", help="Show server status and URL")
    args = parser.parse_args()

    if not os.path.isdir(WWW_DIR):
        print(f"Error: Web assets missing at {WWW_DIR}", file=sys.stderr)
        sys.exit(1)

    if args.stop:
        stop_server()
        return

    if args.status:
        st = read_state()
        if st and is_pid_alive(st.get("pid", -1)) and is_server_healthy(st.get("port", 0)):
            print(f"Running (PID {st['pid']}) at http://127.0.0.1:{st['port']}")
        else:
            print("Not running.")
        return

    if args.serve_only:
        run_server(args.port)
        return

    if args.no_browser:
        port = pick_port(args.port)
        print(f"Prius HV Doctor serving at http://127.0.0.1:{port} (Press Ctrl+C to stop)")
        run_server(port)
        return

    # Check if already running
    st = read_state()
    if st and is_pid_alive(st.get("pid", -1)) and is_server_healthy(st.get("port", 0)):
        port = st["port"]
    else:
        port = pick_port(args.port)
        subprocess.Popen(
            [sys.executable, os.path.abspath(__file__), "--serve-only", "--port", str(port)],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
        )
        for _ in range(30):
            if is_server_healthy(port):
                break
            time.sleep(0.1)

    url = f"http://127.0.0.1:{port}"
    launcher = open_app_window(url)
    if launcher:
        print(f"Prius HV Doctor launched via {launcher} at {url}")
    else:
        print(f"Prius HV Doctor server running at {url} — open this URL in Chromium/Chrome.")


if __name__ == "__main__":
    main()
PYEOF
chmod 0755 "$STAGE_DIR/usr/bin/${PKG_NAME}"

cat > "$STAGE_DIR/usr/share/applications/${PKG_NAME}.desktop" <<EOF
[Desktop Entry]
Version=1.0
Type=Application
Name=Prius HV Doctor
GenericName=Toyota Prius HV Battery Analyzer
Comment=2008-2015 Toyota Prius (Gen 2 & Gen 3) 14-block HV battery monitor, load test, cooling fan override, and NiMH reconditioning tracker
Exec=/usr/bin/${PKG_NAME}
Icon=${PKG_NAME}
Terminal=false
Categories=Utility;Engineering;System;
Keywords=Prius;Toyota;OBD2;ELM327;Hybrid;Battery;NiMH;CAN;
StartupWMClass=${PKG_NAME}
EOF
chmod 0644 "$STAGE_DIR/usr/share/applications/${PKG_NAME}.desktop"

INSTALLED_KB="$(du -sk "$STAGE_DIR/usr" | awk '{print $1}')"

echo "[3/4] Writing DEBIAN control & post-install scripts..."
cat > "$STAGE_DIR/DEBIAN/control" <<EOF
Package: ${PKG_NAME}
Version: ${VERSION}
Section: utils
Priority: optional
Architecture: ${ARCH}
Depends: python3
Recommends: xdg-utils
Installed-Size: ${INSTALLED_KB}
Maintainer: TheCoderEx <53160280+TheCoderEx@users.noreply.github.com>
Homepage: https://github.com/TheCoderEx/Prius-HV-Doctor
Description: 2008-2015 Toyota Prius HV Battery Analyzer & Cooling Fan Controller
 Standalone hybrid battery diagnostic suite for 2008-2009 Gen 2 (NHW20)
 and 2010-2015 Gen 3 (ZVW30) Toyota Prius vehicles. Includes live 14-block
 voltage and internal resistance monitoring, guided 15s discharge load test,
 Toyota Mode 30 HV cooling fan speed override (1-6), multi-ECU HV fault
 scanner, NiMH 3-cycle reconditioning logger, and Virtual Prius Bench.
EOF

cat > "$STAGE_DIR/DEBIAN/postinst" <<'EOF'
#!/bin/sh
set -e
if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database -q /usr/share/applications || true
fi
if command -v gtk-update-icon-cache >/dev/null 2>&1; then
  gtk-update-icon-cache -q -t -f /usr/share/icons/hicolor || true
fi
echo ""
echo "Prius HV Doctor installed!"
echo "  - Launch from your Ubuntu Applications menu or run: prius-hv-doctor"
echo "  - For USB ELM327 OBD-II cables, ensure your user is in the dialout group:"
echo "      sudo usermod -aG dialout \$USER   (then log out and back in)"
echo ""
EOF
chmod 0755 "$STAGE_DIR/DEBIAN/postinst"

cat > "$STAGE_DIR/DEBIAN/postrm" <<'EOF'
#!/bin/sh
set -e
if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database -q /usr/share/applications || true
fi
if command -v gtk-update-icon-cache >/dev/null 2>&1; then
  gtk-update-icon-cache -q -t -f /usr/share/icons/hicolor || true
fi
EOF
chmod 0755 "$STAGE_DIR/DEBIAN/postrm"

echo "[4/4] Building Ubuntu .deb package..."
dpkg-deb --root-owner-group --build "$STAGE_DIR" "$OUT_FILE"
echo "SUCCESS! Built Ubuntu package: $OUT_FILE"
ls -lh "$OUT_FILE"
