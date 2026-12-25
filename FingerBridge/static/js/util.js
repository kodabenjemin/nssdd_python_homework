export const GAME_W = 1280;
export const GAME_H = 720;

export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

export function mapPoint(p, frameW = 640, frameH = 480, gameW = GAME_W, gameH = GAME_H) {
  const x = p && typeof p.x === "number" ? p.x : p[0];
  const y = p && typeof p.y === "number" ? p.y : p[1];
  const scale = Math.max(gameW / frameW, gameH / frameH);
  const dw = frameW * scale;
  const dh = frameH * scale;
  const ox = (gameW - dw) / 2;
  const oy = (gameH - dh) / 2;
  return { x: ox + x * dw, y: oy + y * dh };
}

export function mapLandmarks(points, frameW = 640, frameH = 480) {
  return points.map((p) => mapPoint(p, frameW, frameH));
}

export function angleDeg(a, b, c) {
  const v1x = a.x - b.x;
  const v1y = a.y - b.y;
  const v2x = c.x - b.x;
  const v2y = c.y - b.y;
  const l1 = Math.hypot(v1x, v1y);
  const l2 = Math.hypot(v2x, v2y);
  if (l1 < 1e-6 || l2 < 1e-6) return 180;
  const dot = clamp((v1x * v2x + v1y * v2y) / (l1 * l2), -1, 1);
  return (Math.acos(dot) * 180) / Math.PI;
}

export function closestPointOnSegment(p, a, b) {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const len2 = abx * abx + aby * aby;
  if (len2 < 1e-9) return { x: a.x, y: a.y, t: 0 };
  const t = clamp(((p.x - a.x) * abx + (p.y - a.y) * aby) / len2, 0, 1);
  return { x: a.x + t * abx, y: a.y + t * aby, t };
}

export function starPath(ctx, x, y, r, rot = 0) {
  ctx.beginPath();
  for (let i = 0; i < 10; i += 1) {
    const ang = -Math.PI / 2 + rot + (i * Math.PI) / 5;
    const rr = i % 2 === 0 ? r : r * 0.44;
    const px = x + Math.cos(ang) * rr;
    const py = y + Math.sin(ang) * rr;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
}

export function roundRect(ctx, x, y, w, h, r = 4) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

export function formatTime(seconds) {
  const total = Math.max(0, Math.floor(seconds));
  const m = String(Math.floor(total / 60)).padStart(2, "0");
  const s = String(total % 60).padStart(2, "0");
  return `${m}:${s}`;
}

export function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
