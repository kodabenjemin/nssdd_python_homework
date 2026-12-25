import { median } from "./util.js";

const FRAME_W = 640;
const FRAME_H = 480;

export class CameraClient {
  constructor({ video, onHands, onStatus }) {
    this.video = video;
    this.onHands = onHands;
    this.onStatus = onStatus;
    this.active = false;
    this.stream = null;
    this.ws = null;
    this.history = [];
    this.latest = null;
    this.swapHands = false;
    this.sending = false;
    this.loopTimer = null;
    this.reconnectTimer = null;
    this.canvas = document.createElement("canvas");
    this.canvas.width = FRAME_W;
    this.canvas.height = FRAME_H;
    this.ctx = this.canvas.getContext("2d");
  }

  async start() {
    if (this.active) return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error("当前环境不支持摄像头，请用 localhost 或 HTTPS 打开");
    }
    this.stream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: FRAME_W }, height: { ideal: FRAME_H }, facingMode: "user" },
      audio: false,
    });
    this.video.srcObject = this.stream;
    await this.video.play();
    this.active = true;
    this._connect();
    this._loop();
    this.onStatus?.("camera_ready");
  }

  _connect() {
    if (!this.active) return;
    const scheme = location.protocol === "https:" ? "wss" : "ws";
    const url = `${scheme}://${location.host}/ws/hand`;
    try {
      this.ws = new WebSocket(url);
    } catch (err) {
      this.onStatus?.("ws_error");
      this._scheduleReconnect();
      return;
    }
    this.ws.binaryType = "arraybuffer";
    this.ws.onopen = () => this.onStatus?.("ws_open");
    this.ws.onmessage = (event) => {
      if (typeof event.data !== "string") return;
      try {
        const msg = JSON.parse(event.data);
        if (msg.error) {
          this.onStatus?.(`server_error:${msg.error}`);
          return;
        }
        if (!Array.isArray(msg.hands)) return;
        if (this.swapHands) {
          msg.hands = msg.hands.map((hand) => {
            const label = hand.label === "Left" ? "Right" : hand.label === "Right" ? "Left" : hand.label;
            return { ...hand, label };
          });
        }
        this.latest = msg;
        this.history.push(msg);
        if (this.history.length > 10) this.history.shift();
        this.onHands?.(msg);
      } catch {
        // Ignore malformed messages.
      }
    };
    this.ws.onclose = () => {
      this.onStatus?.("ws_closed");
      this.ws = null;
      this._scheduleReconnect();
    };
    this.ws.onerror = () => {
      // onclose will follow and handle the retry.
    };
  }

  _scheduleReconnect() {
    if (!this.active || this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.active) this._connect();
    }, 1600);
  }

  _loop() {
    if (!this.active) return;
    const video = this.video;
    if (video.readyState >= 2 && this.ws && this.ws.readyState === WebSocket.OPEN && !this.sending) {
      const vw = video.videoWidth || FRAME_W;
      const vh = video.videoHeight || FRAME_H;
      const scale = Math.max(FRAME_W / vw, FRAME_H / vh);
      const dw = vw * scale;
      const dh = vh * scale;
      const ox = (FRAME_W - dw) / 2;
      const oy = (FRAME_H - dh) / 2;

      this.ctx.save();
      this.ctx.translate(FRAME_W, 0);
      this.ctx.scale(-1, 1);
      this.ctx.drawImage(video, ox, oy, dw, dh);
      this.ctx.restore();

      this.sending = true;
      this.canvas.toBlob(
        (blob) => {
          if (blob && this.ws && this.ws.readyState === WebSocket.OPEN) {
            try {
              this.ws.send(blob);
            } catch {
              // Ignore a single failed send.
            }
          }
          this.sending = false;
        },
        "image/jpeg",
        0.72,
      );
    }
    this.loopTimer = setTimeout(() => this._loop(), 70);
  }

  setSwapHands(value) {
    this.swapHands = !!value;
    // The old history uses the previous labels; drop it so a snapshot
    // never mixes swapped and unswapped hands.
    this.history = [];
    this.latest = null;
  }

  getHand(label) {
    if (!this.latest || !this.latest.hands) return null;
    const matches = this.latest.hands
      .filter((h) => String(h.label).toLowerCase() === label && h.score >= 0.4)
      .sort((a, b) => b.score - a.score);
    return matches[0] || null;
  }

  snapshot(labels) {
    const recent = this.history.slice(-6);
    const points = {};
    let reason = null;

    for (const label of labels) {
      const samples = [];
      for (const msg of recent) {
        const matches = (msg.hands || [])
          .filter((h) => String(h.label).toLowerCase() === label && h.score >= 0.6)
          .sort((a, b) => b.score - a.score);
        if (matches[0]) samples.push(matches[0]);
      }
      if (samples.length < 3) {
        reason = reason || `missing_${label}`;
        continue;
      }

      const use = samples.slice(-5);
      const pts = [];
      for (let i = 0; i < 21; i += 1) {
        pts.push([
          median(use.map((h) => h.landmarks[i][0])),
          median(use.map((h) => h.landmarks[i][1])),
          median(use.map((h) => h.landmarks[i][2])),
        ]);
      }

      const endpoints = label === "left" ? [4, 8] : [9, 12];
      for (const hand of use) {
        for (const idx of endpoints) {
          const dx = hand.landmarks[idx][0] - pts[idx][0];
          const dy = hand.landmarks[idx][1] - pts[idx][1];
          if (Math.hypot(dx, dy) > 0.06) {
            reason = reason || `shaky_${label}`;
          }
        }
      }
      points[label] = pts;
    }

    if (labels.some((label) => !points[label])) {
      reason = reason || "missing";
    }
    return { ok: !reason, reason, points };
  }

  stop() {
    this.active = false;
    if (this.loopTimer) {
      clearTimeout(this.loopTimer);
      this.loopTimer = null;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // Ignore.
      }
      this.ws = null;
    }
    if (this.stream) {
      this.stream.getTracks().forEach((track) => track.stop());
      this.stream = null;
    }
    if (this.video) this.video.srcObject = null;
    this.history = [];
    this.latest = null;
    this.sending = false;
    this.onStatus?.("camera_stopped");
  }
}
