"""Download the MediaPipe hand_landmarker.task model.

Usage:
    python scripts/download_model.py
"""
from __future__ import annotations

import sys
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TARGET = ROOT / "models" / "hand_landmarker.task"
URL = (
    "https://storage.googleapis.com/mediapipe-models/hand_landmarker/"
    "hand_landmarker/float16/1/hand_landmarker.task"
)


def main() -> int:
    if TARGET.exists() and TARGET.stat().st_size > 1_000_000:
        print(f"[i] 模型已存在：{TARGET} ({TARGET.stat().st_size / 1e6:.1f} MB)")
        return 0

    TARGET.parent.mkdir(parents=True, exist_ok=True)
    print(f"[i] 下载 {URL}")
    request = urllib.request.Request(URL, headers={"User-Agent": "freeze-bridge-course-project"})
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            total = int(response.headers.get("Content-Length", 0))
            part = TARGET.with_suffix(".part")
            downloaded = 0
            with part.open("wb") as handle:
                while True:
                    chunk = response.read(1024 * 256)
                    if not chunk:
                        break
                    handle.write(chunk)
                    downloaded += len(chunk)
                    if total:
                        print(f"\r    {downloaded / total * 100:5.1f}%  {downloaded / 1e6:.1f} MB", end="")
            print()
        part.replace(TARGET)
    except Exception as exc:  # noqa: BLE001
        print(f"[!] 下载失败：{exc}")
        print("    可以手动下载后放到：")
        print(f"    {TARGET}")
        print("    Windows 可用：")
        print(f'    curl -L -o "{TARGET}" "{URL}"')
        return 1

    print(f"[i] 完成：{TARGET} ({TARGET.stat().st_size / 1e6:.1f} MB)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
