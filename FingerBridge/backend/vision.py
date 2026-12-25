"""MediaPipe HandLandmarker wrapper.

MediaPipe 1.3.x removed the old ``mp.solutions.hands`` API, so this project
uses the Tasks API (``mediapipe.tasks.python.vision.HandLandmarker``).
The browser sends a mirrored JPEG (selfie view); the model's handedness
labels then match the player's anatomical left/right hand.
"""
from __future__ import annotations

import os
import shutil
import tempfile
import threading
import time
from pathlib import Path
from typing import Any

os.environ.setdefault("GLOG_minloglevel", "2")
os.environ.setdefault("TF_CPP_MIN_LOG_LEVEL", "3")

import cv2
import mediapipe as mp
import numpy as np
from mediapipe.tasks import python as mp_python
from mediapipe.tasks.python import vision as mp_vision


class HandTracker:
    """Thread-safe wrapper around a single video-mode HandLandmarker."""

    def __init__(self, model_path: str | Path, max_hands: int = 2) -> None:
        model_path = Path(model_path)
        if not model_path.exists():
            raise FileNotFoundError(f"hand model not found: {model_path}")

        load_path = self._safe_model_path(model_path)

        base = mp_python.BaseOptions(model_asset_path=str(load_path))
        options = mp_vision.HandLandmarkerOptions(
            base_options=base,
            running_mode=mp_vision.RunningMode.VIDEO,
            num_hands=max_hands,
            min_hand_detection_confidence=0.5,
            min_hand_presence_confidence=0.5,
            min_tracking_confidence=0.5,
        )
        self._landmarker = mp_vision.HandLandmarker.create_from_options(options)
        self._lock = threading.Lock()
        self._last_ts = 0

    @staticmethod
    def _safe_model_path(model_path: Path) -> Path:
        """MediaPipe's C++ backend chokes on non-ASCII paths (e.g. Chinese).

        If the original path contains any character > U+007F, copy the
        model to an ASCII-only temp directory and return that path instead.
        """
        str_path = str(model_path.resolve())
        if all(ord(c) < 128 for c in str_path):
            return model_path

        tmp_dir = Path(tempfile.gettempdir()) / "fingerbridge"
        tmp_dir.mkdir(parents=True, exist_ok=True)
        tmp_path = tmp_dir / model_path.name

        if (
            not tmp_path.exists()
            or tmp_path.stat().st_size != model_path.stat().st_size
            or tmp_path.stat().st_mtime < model_path.stat().st_mtime
        ):
            shutil.copy2(model_path, tmp_path)
        return tmp_path

    def detect_frame(self, bgr: np.ndarray) -> dict[str, Any]:
        """Run one frame (BGR, uint8) and return JSON-friendly hands."""
        if bgr is None or bgr.size == 0:
            return {"hands": [], "w": 0, "h": 0, "error": "empty_frame"}

        h, w = bgr.shape[:2]
        rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
        rgb = np.ascontiguousarray(rgb)
        image = mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb)

        with self._lock:
            # detect_for_video needs strictly increasing timestamps.
            ts = time.monotonic_ns() // 1_000_000
            if ts <= self._last_ts:
                ts = self._last_ts + 1
            self._last_ts = ts
            result = self._landmarker.detect_for_video(image, ts)

        hands: list[dict[str, Any]] = []
        for landmarks, handedness in zip(result.hand_landmarks, result.handedness):
            if not handedness:
                continue
            category = handedness[0]
            if len(landmarks) != 21:
                continue
            hands.append(
                {
                    "label": category.category_name,  # "Left" / "Right"
                    "score": round(float(category.score), 3),
                    "landmarks": [
                        [round(float(p.x), 5), round(float(p.y), 5), round(float(p.z), 5)]
                        for p in landmarks
                    ],
                }
            )

        return {"hands": hands, "w": w, "h": h, "ts": ts}

    def detect_bytes(self, data: bytes) -> dict[str, Any]:
        """Decode a JPEG/PNG byte payload and run detection."""
        if not data:
            return {"hands": [], "error": "empty_payload"}
        buf = np.frombuffer(data, dtype=np.uint8)
        frame = cv2.imdecode(buf, cv2.IMREAD_COLOR)
        if frame is None:
            return {"hands": [], "error": "decode_failed"}
        return self.detect_frame(frame)

    def close(self) -> None:
        with self._lock:
            try:
                self._landmarker.close()
            except Exception:
                pass
