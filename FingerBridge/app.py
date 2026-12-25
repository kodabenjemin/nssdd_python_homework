"""FreezeBridge / 定格造桥 — Flask entry point.

Run:
    python app.py
    python app.py --no-browser --port 5000

The Python backend owns MediaPipe inference.  The browser sends mirrored
JPEG frames over a WebSocket and receives 21 landmarks + handedness for up
to two hands.
"""
from __future__ import annotations

import argparse
import json
import threading
import time
import webbrowser
from pathlib import Path

from flask import Flask, jsonify, render_template
from flask_sock import Sock

from backend.levels import load_levels
from backend.vision import HandTracker

ROOT = Path(__file__).resolve().parent
MODEL_PATH = ROOT / "models" / "hand_landmarker.task"

app = Flask(
    __name__,
    static_folder=str(ROOT / "static"),
    template_folder=str(ROOT / "templates"),
)
app.config["JSON_AS_ASCII"] = False
app.config["SEND_FILE_MAX_AGE_DEFAULT"] = 0
app.config["TEMPLATES_AUTO_RELOAD"] = True
app.jinja_env.auto_reload = True
sock = Sock(app)

_tracker: HandTracker | None = None
_tracker_lock = threading.Lock()
_tracker_error: str | None = None


def get_tracker() -> HandTracker:
    global _tracker, _tracker_error
    with _tracker_lock:
        if _tracker is None:
            try:
                _tracker = HandTracker(MODEL_PATH)
                _tracker_error = None
            except Exception as exc:  # noqa: BLE001 - surfaced to the UI
                _tracker_error = f"{type(exc).__name__}: {exc}"
                raise
        return _tracker


@app.after_request
def no_cache(response):
    if response.mimetype in {"text/html", "text/javascript", "application/javascript", "text/css"}:
        response.headers["Cache-Control"] = "no-store"
    return response


@app.route("/")
def index():
    return render_template("index.html")


@app.route("/api/health")
def health():
    return jsonify(
        {
            "ok": True,
            "model": MODEL_PATH.exists(),
            "model_path": str(MODEL_PATH),
            "tracker": _tracker is not None,
            "error": _tracker_error,
        }
    )


@app.route("/api/levels")
def api_levels():
    return jsonify(load_levels())


@sock.route("/ws/hand")
def ws_hand(ws):
    try:
        tracker = get_tracker()
    except Exception as exc:  # noqa: BLE001
        ws.send(json.dumps({"hands": [], "error": f"tracker_init_failed: {exc}"}))
        return

    while True:
        try:
            data = ws.receive()
        except Exception:
            break
        if data is None:
            break
        if isinstance(data, str):
            # Reserved for small control messages such as {"type":"ping"}.
            if data == "ping":
                ws.send('{"type":"pong"}')
            continue
        try:
            result = tracker.detect_bytes(data)
            ws.send(json.dumps(result, ensure_ascii=False))
        except Exception as exc:  # noqa: BLE001
            try:
                ws.send(json.dumps({"hands": [], "error": f"detect_failed: {exc}"}))
            except Exception:
                break


def _open_browser(url: str) -> None:
    time.sleep(0.8)
    try:
        webbrowser.open(url)
    except Exception:
        pass


def main() -> None:
    parser = argparse.ArgumentParser(description="定格造桥 FreezeBridge")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=5000)
    parser.add_argument("--no-browser", action="store_true", help="do not open a browser tab")
    parser.add_argument("--debug", action="store_true")
    args = parser.parse_args()

    if not MODEL_PATH.exists():
        print(f"[!] 模型文件不存在：{MODEL_PATH}")
        print("    请先运行：python scripts/download_model.py")
    if args.debug:
        print("[i] debug 模式会启动 reloader，MediaPipe 可能被加载两次。")

    url = f"http://{args.host}:{args.port}"
    if not args.no_browser:
        threading.Thread(target=_open_browser, args=(url,), daemon=True).start()

    print(f"[i] FreezeBridge 启动：{url}")
    app.run(host=args.host, port=args.port, debug=args.debug, threaded=True, use_reloader=args.debug)


if __name__ == "__main__":
    main()
