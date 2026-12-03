"""
Christmas display launcher (Python / .exe version).

Instead of redrawing everything in Python, this starts a tiny web server for the
HTML display and opens it fullscreen in Chrome / Edge / Chromium (kiosk mode).
So it looks exactly like the HTML version (WebGL aurora, bloom, 3D school, ...).

Run:   python main.py                          fullscreen (for the TV)
       python main.py --windowed               normal window (testing)
       python main.py --windowed --scene recess --time 15:10
       python main.py --debug                  opens the debug page (small buttons)
       python main.py --no-browser             only serve; open the printed URL yourself
Esc does nothing in kiosk mode: close with Alt+F4.

Files: config.json next to the .exe (or one folder up when run as main.py) is the
one you edit. Videos: put them in a "videos" folder next to the .exe.
"""
import argparse
import http.server
import os
import shutil
import socket
import subprocess
import sys
import threading
import time
import urllib.parse
import webbrowser
from pathlib import Path

# ---------- where things are ----------
if getattr(sys, "frozen", False):                  # running as the .exe
    EXE_DIR = Path(sys.executable).resolve().parent
    BUNDLE = Path(getattr(sys, "_MEIPASS", EXE_DIR))  # html/ packed inside the exe
    # an html/ folder next to the exe wins, so html updates need no rebuild
    HTML_DIR = EXE_DIR / "html" if (EXE_DIR / "html" / "index.html").exists() else BUNDLE / "html"
    CONFIGS = [EXE_DIR / "config.json", BUNDLE / "config.json"]
    VIDEO_DIRS = [EXE_DIR / "videos", HTML_DIR / "videos"]
else:                                              # running as python main.py
    ROOT = Path(__file__).resolve().parent.parent
    EXE_DIR = ROOT
    HTML_DIR = ROOT / "html"
    CONFIGS = [ROOT / "config.json"]
    VIDEO_DIRS = [HTML_DIR / "videos"]


class Handler(http.server.SimpleHTTPRequestHandler):
    """Serves /html/... from the html folder and /config.json from the editable copy."""

    def translate_path(self, path):
        p = urllib.parse.unquote(urllib.parse.urlparse(path).path)
        if p == "/config.json":
            for c in CONFIGS:
                if c.exists():
                    return str(c)
        if p.startswith("/html/videos/"):
            name = p[len("/html/videos/"):]
            for d in VIDEO_DIRS:
                if (d / name).exists():
                    return str(d / name)
        if p.startswith("/html/"):
            rel = Path(p[len("/html/"):])
            if ".." not in rel.parts:
                return str(HTML_DIR / rel)
        return str(HTML_DIR / "__missing__")

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")  # always show the latest files
        super().end_headers()

    def log_message(self, *args):                      # keep quiet
        pass


def free_port(preferred=8765):
    for port in (preferred, 0):
        with socket.socket() as s:
            try:
                s.bind(("127.0.0.1", port))
                return s.getsockname()[1]
            except OSError:
                continue
    return 8765


def find_browser():
    """Chrome / Edge / Chromium, whichever is installed."""
    local = os.environ.get("LOCALAPPDATA", "")
    candidates = [
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
        os.path.join(local, r"Google\Chrome\Application\chrome.exe"),
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    ]
    for c in candidates:
        if c and os.path.exists(c):
            return c
    for name in ("chromium-browser", "chromium", "google-chrome", "msedge", "chrome"):
        found = shutil.which(name)
        if found:
            return found
    return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--scene", help="force a scene, e.g. recess")
    ap.add_argument("--time", help="pretend it is this time, e.g. 15:10")
    ap.add_argument("--windowed", action="store_true", help="normal window instead of fullscreen")
    ap.add_argument("--size", default="1280x720", help="window size with --windowed (WxH)")
    ap.add_argument("--debug", action="store_true", help="open the debug page")
    ap.add_argument("--no-browser", action="store_true", help="only run the server")
    args = ap.parse_args()

    # 1. web server in the background
    port = free_port()
    server = http.server.ThreadingHTTPServer(("127.0.0.1", port), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()

    page = "debug.html" if args.debug else "index.html"
    q = {}
    if args.scene: q["scene"] = args.scene
    if args.time: q["time"] = args.time
    if args.windowed: q["windowed"] = ""
    url = f"http://127.0.0.1:{port}/html/{page}" + ("?" + urllib.parse.urlencode(q) if q else "")
    print("Serving", url, flush=True)

    if args.no_browser:
        try:
            while True: time.sleep(1)
        except KeyboardInterrupt:
            return

    # 2. open it in a browser, fullscreen kiosk (own profile so the flags always apply)
    browser = find_browser()
    if not browser:
        webbrowser.open(url)                           # last resort: default browser
        try:
            while True: time.sleep(1)
        except KeyboardInterrupt:
            return

    profile = Path(os.environ.get("LOCALAPPDATA", EXE_DIR)) / "ChristmasDisplay" / "browser-profile"
    profile.mkdir(parents=True, exist_ok=True)
    flags = [
        f"--user-data-dir={profile}", "--no-first-run", "--no-default-browser-check",
        "--noerrdialogs", "--disable-infobars", "--disable-session-crashed-bubble",
        "--autoplay-policy=no-user-gesture-required", "--disable-translate",
    ]
    if args.windowed:
        w, h = args.size.lower().split("x")
        flags += [f"--app={url}", f"--window-size={w},{h}"]
    else:
        flags += ["--kiosk", "--start-fullscreen", url]
    proc = subprocess.Popen([browser] + flags)

    # 3. stay alive while the browser window is open
    try:
        proc.wait()
    except KeyboardInterrupt:
        proc.terminate()
    server.shutdown()


if __name__ == "__main__":
    main()
