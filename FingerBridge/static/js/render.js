import { GAME_W, GAME_H, clamp, dist, mapLandmarks, roundRect, starPath } from "./util.js";

const PAPER = "#FFFFFF";
const PANEL = "#FFFFFF";
const INK = "#000000";
const MUTED = "#737373";
const LINE = "#E6E6E6";
const ACCENT = "#E53935"; // ball / UI accent, red
const GOLD = "#D4A017"; // goal
const GOLD_DARK = "#A67C00";
const SPIKE = "#B3261E";
const GRID = "#F5F5F5";
const CLIMB = "#66CCFF"; // right-hand climb surface
const CLIMB_LABEL = "#1B86B8";

const HAND_CONNECTIONS = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17],
];

function laserOnAt(laser, t) {
  if (!laser.period) return true;
  const duty = laser.duty == null ? 0.5 : laser.duty;
  return t % laser.period < laser.period * duty;
}

export class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
  }

  draw(state) {
    const ctx = this.ctx;
    const { level, world, phase, hands, previewSurfaces = [], previewPath, drag, time = 0 } = state;

    ctx.clearRect(0, 0, GAME_W, GAME_H);
    ctx.fillStyle = PAPER;
    ctx.fillRect(0, 0, GAME_W, GAME_H);

    if (!level || !world) {
      this._frame(ctx);
      return;
    }

    this._platforms(ctx, level);
    this._walls(ctx, level);
    this._portals(ctx, level, phase === "run" ? world.time : time);
    this._spikes(ctx, level);
    this._lasers(ctx, level, phase === "run" ? world.time : time, world);
    this._surfaces(ctx, world.surfaces, false);
    this._previewSurfaces(ctx, previewSurfaces);
    this._previewPath(ctx, previewPath);
    this._stars(ctx, world, time);
    this._goal(ctx, world, time);
    this._ball(ctx, world);
    this._hands(ctx, hands, state.frameW, state.frameH);
    this._drag(ctx, drag);
    this._frame(ctx);
  }

  _grid(ctx) {
    ctx.save();
    ctx.strokeStyle = GRID;
    ctx.lineWidth = 1;
    for (let x = 0; x <= GAME_W; x += 40) {
      ctx.beginPath();
      ctx.moveTo(x + 0.5, 0);
      ctx.lineTo(x + 0.5, GAME_H);
      ctx.stroke();
    }
    for (let y = 0; y <= GAME_H; y += 40) {
      ctx.beginPath();
      ctx.moveTo(0, y + 0.5);
      ctx.lineTo(GAME_W, y + 0.5);
      ctx.stroke();
    }
    ctx.restore();
  }

  _frame(ctx) {
    ctx.save();
    ctx.strokeStyle = LINE;
    ctx.lineWidth = 2;
    ctx.strokeRect(1, 1, GAME_W - 2, GAME_H - 2);
    ctx.restore();
  }

  _platforms(ctx, level) {
    for (const [x, y, w, h] of level.platforms || []) {
      ctx.save();
      ctx.fillStyle = INK;
      roundRect(ctx, x, y, w, h, 3);
      ctx.fill();
      ctx.fillStyle = "rgba(255,255,255,0.08)";
      ctx.fillRect(x + 2, y + 2, w - 4, 2);
      ctx.restore();
    }
  }

  _walls(ctx, level) {
    for (const [x, y, w, h] of level.walls || []) {
      ctx.save();
      ctx.fillStyle = INK;
      roundRect(ctx, x, y, w, h, 2);
      ctx.fill();
      ctx.restore();
    }
  }

  _portals(ctx, level, time) {
    for (let i = 0; i < (level.portals || []).length; i += 1) {
      const portal = level.portals[i];
      const entry = portal.entry || portal.a;
      const exit = portal.exit || portal.b;
      if (!entry || !exit) continue;
      const pulse = 1 + Math.sin(time * 5 + i) * 0.08;
      ctx.save();
      for (const [x, y, color, label] of [
        [entry[0], entry[1], "#2868D7", "入口"],
        [exit[0], exit[1], "#7A35C8", "出口"],
      ]) {
        ctx.strokeStyle = color;
        ctx.lineWidth = 5;
        ctx.beginPath();
        ctx.arc(x, y, (portal.radius || 28) * pulse, 0, Math.PI * 2);
        ctx.stroke();
        ctx.globalAlpha = 0.16;
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(x, y, (portal.radius || 28) * 0.72, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 1;
        ctx.font = '600 11px "Microsoft YaHei", sans-serif';
        ctx.textAlign = "center";
        ctx.fillStyle = color;
        ctx.fillText(label, x, y - 36);
      }
      ctx.strokeStyle = "rgba(100,70,190,0.18)";
      ctx.setLineDash([4, 8]);
      ctx.beginPath();
      ctx.moveTo(entry[0], entry[1]);
      ctx.lineTo(exit[0], exit[1]);
      ctx.stroke();
      ctx.restore();
    }
  }

  _spikes(ctx, level) {
    for (const [x, y, w, h] of level.spikes || []) {
      ctx.save();
      ctx.fillStyle = SPIKE;
      const n = Math.max(1, Math.floor(w / 28));
      const step = w / n;
      ctx.beginPath();
      for (let i = 0; i < n; i += 1) {
        const x0 = x + i * step;
        ctx.moveTo(x0, y + h);
        ctx.lineTo(x0 + step / 2, y);
        ctx.lineTo(x0 + step, y + h);
        ctx.closePath();
      }
      ctx.fill();
      ctx.restore();
    }
  }

  _lasers(ctx, level, t, world) {
    for (const laser of level.lasers || []) {
      const on = laserOnAt(laser, t);
      const blockY = world ? world.laserBlockY(laser) : null;
      const topY = blockY == null ? laser.y1 : blockY;

      ctx.save();
      // Emitter sits on the floor and fires upward.
      ctx.fillStyle = INK;
      roundRect(ctx, laser.x - 8, laser.y2 - 6, 16, 14, 2);
      ctx.fill();
      ctx.fillStyle = on ? SPIKE : "rgba(201,75,59,0.25)";
      roundRect(ctx, laser.x - 3, laser.y2 - 12, 6, 8, 1);
      ctx.fill();

      ctx.strokeStyle = on
        ? blockY == null
          ? SPIKE
          : "rgba(201,75,59,0.55)"
        : "rgba(201,75,59,0.2)";
      ctx.lineWidth = on ? 3 : 2;
      ctx.setLineDash(on ? [9, 7] : [4, 9]);
      ctx.beginPath();
      ctx.moveTo(laser.x, laser.y2);
      ctx.lineTo(laser.x, topY);
      ctx.stroke();
      ctx.setLineDash([]);

      if (blockY != null) {
        // The black bridge physically blocks the beam at this point.
        ctx.fillStyle = INK;
        roundRect(ctx, laser.x - 10, blockY - 5, 20, 10, 2);
        ctx.fill();
      }

      ctx.font = '600 11px "Microsoft YaHei", sans-serif';
      ctx.fillStyle = on ? (blockY == null ? SPIKE : MUTED) : "rgba(140,135,124,0.7)";
      ctx.textAlign = "left";
      const label = blockY != null ? "激光（被桥挡住）" : on ? "激光" : "激光（关）";
      ctx.fillText(label, laser.x + 14, (topY + laser.y2) / 2);
      ctx.restore();
    }
  }

  _previewPath(ctx, preview) {
    if (!preview || !preview.path || preview.path.length < 2) return;
    ctx.save();
    ctx.strokeStyle = "rgba(140,135,124,0.55)";
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 7]);
    ctx.beginPath();
    preview.path.forEach((p, i) => {
      if (i === 0) ctx.moveTo(p.x, p.y);
      else ctx.lineTo(p.x, p.y);
    });
    ctx.stroke();
    ctx.setLineDash([]);
    for (let i = 0; i < preview.path.length; i += 3) {
      const p = preview.path[i];
      ctx.beginPath();
      ctx.fillStyle = "rgba(140,135,124,0.45)";
      ctx.arc(p.x, p.y, 1.8, 0, Math.PI * 2);
      ctx.fill();
    }
    const last = preview.path[preview.path.length - 1];
    if (preview.status === "won") {
      ctx.fillStyle = GOLD;
      ctx.beginPath();
      ctx.arc(last.x, last.y, 4, 0, Math.PI * 2);
      ctx.fill();
    } else if (preview.status === "failed") {
      ctx.strokeStyle = "rgba(201,75,59,0.65)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(last.x - 4, last.y - 4);
      ctx.lineTo(last.x + 4, last.y + 4);
      ctx.moveTo(last.x + 4, last.y - 4);
      ctx.lineTo(last.x - 4, last.y + 4);
      ctx.stroke();
    }
    ctx.restore();
  }

  _stars(ctx, world, time) {
    for (let i = 0; i < world.stars.length; i += 1) {
      const s = world.stars[i];
      if (s.taken) continue;
      const pulse = 1 + Math.sin(time * 3 + i) * 0.08;
      ctx.save();
      ctx.translate(s.x, s.y);
      ctx.rotate(Math.sin(time * 1.4 + i) * 0.08);
      starPath(ctx, 0, 0, 14 * pulse);
      ctx.fillStyle = GOLD;
      ctx.fill();
      ctx.strokeStyle = PAPER;
      ctx.lineWidth = 2.5;
      ctx.stroke();
      ctx.restore();
    }
  }

  _surfaces(ctx, surfaces, preview) {
    for (const s of surfaces) {
      if (!s || s.broken) continue;
      const isBridge = s.type === "bridge";
      ctx.save();
      ctx.lineCap = "round";
      ctx.strokeStyle = preview
        ? isBridge
          ? "rgba(0,0,0,0.4)"
          : "rgba(102,204,255,0.8)"
        : isBridge
          ? INK
          : CLIMB;
      ctx.lineWidth = (s.thickness || 12) + (preview ? 0 : 2);
      if (preview) {
        ctx.setLineDash([10, 8]);
        ctx.globalAlpha = 0.75;
      }
      ctx.beginPath();
      ctx.moveTo(s.a.x, s.a.y);
      ctx.lineTo(s.b.x, s.b.y);
      ctx.stroke();
      ctx.setLineDash([]);

      if (!isBridge) {
        this._chevrons(ctx, s.a, s.b, preview ? "rgba(0,0,0,0.35)" : INK);
      }

      if (!preview) {
        const mx = (s.a.x + s.b.x) / 2;
        const my = (s.a.y + s.b.y) / 2;
        const dx = s.b.x - s.a.x;
        const dy = s.b.y - s.a.y;
        const len = Math.hypot(dx, dy) || 1;
        const ox = (-dy / len) * 18;
        const oy = (dx / len) * 18;
        ctx.font = '600 12px "Microsoft YaHei", sans-serif';
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.strokeStyle = PAPER;
        ctx.lineWidth = 5;
        ctx.strokeText(isBridge ? "桥" : "坡", mx + ox, my + oy);
        ctx.fillStyle = isBridge ? INK : CLIMB_LABEL;
        ctx.fillText(isBridge ? "桥" : "坡", mx + ox, my + oy);
        if (isBridge && s.durability > 0) {
          ctx.fillStyle = "#B3261E";
          ctx.fillText(`耐久 ${s.durability}`, mx + ox, my + oy + 15);
        }
      }
      ctx.restore();
    }
  }

  _chevrons(ctx, a, b, color) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len;
    const uy = dy / len;
    const nx = -uy;
    const ny = ux;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = 2.4;
    ctx.lineCap = "round";
    for (let i = 0; i < 3; i += 1) {
      const t = 0.3 + i * 0.2;
      const cx = a.x + dx * t;
      const cy = a.y + dy * t;
      const size = 11;
      const tipx = cx + ux * size * 0.8;
      const tipy = cy + uy * size * 0.8;
      const lx = cx - ux * size * 0.5 + nx * size * 0.55;
      const ly = cy - uy * size * 0.5 + ny * size * 0.55;
      const rx = cx - ux * size * 0.5 - nx * size * 0.55;
      const ry = cy - uy * size * 0.5 - ny * size * 0.55;
      ctx.beginPath();
      ctx.moveTo(lx, ly);
      ctx.lineTo(tipx, tipy);
      ctx.lineTo(rx, ry);
      ctx.stroke();
    }
    ctx.restore();
  }

  _previewSurfaces(ctx, surfaces) {
    if (!surfaces || !surfaces.length) return;
    for (const s of surfaces) {
      this._surfaces(ctx, [s], true);
    }
  }

  _goal(ctx, world, time) {
    const g = world.goalPos();
    const moving = !!world.level.movingGoal;
    ctx.save();
    if (moving) {
      ctx.strokeStyle = "rgba(212,160,23,0.3)";
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 6]);
      ctx.beginPath();
      ctx.arc(g.x, g.y, 30 + Math.sin(time * 2) * 3, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.strokeStyle = GOLD;
    ctx.lineWidth = 3;
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(g.x - 18, g.y + 20);
    ctx.lineTo(g.x - 18, g.y - 4);
    ctx.quadraticCurveTo(g.x, g.y - 28, g.x + 18, g.y - 4);
    ctx.lineTo(g.x + 18, g.y + 20);
    ctx.stroke();
    ctx.fillStyle = GOLD;
    ctx.beginPath();
    ctx.arc(g.x, g.y + 6, 6, 0, Math.PI * 2);
    ctx.fill();
    ctx.font = '600 11px "Microsoft YaHei", sans-serif';
    ctx.textAlign = "center";
    const goalLabel = moving ? "移动终点" : "终点";
    ctx.strokeStyle = PAPER;
    ctx.lineWidth = 5;
    ctx.strokeText(goalLabel, g.x, g.y - 38);
    ctx.fillStyle = GOLD_DARK;
    ctx.fillText(goalLabel, g.x, g.y - 38);
    ctx.restore();
  }

  _ball(ctx, world) {
    const b = world.ball;
    ctx.save();
    for (let i = 0; i < world.trail.length; i += 1) {
      const p = world.trail[i];
      const a = (i / world.trail.length) * 0.18;
      ctx.fillStyle = `rgba(217,85,47,${a})`;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 5 * (i / world.trail.length) + 1, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = ACCENT;
    ctx.beginPath();
    ctx.arc(b.pos.x, b.pos.y, b.r, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = PAPER;
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.fillStyle = "rgba(255,255,255,0.8)";
    ctx.beginPath();
    ctx.arc(b.pos.x - 4.5, b.pos.y - 4.5, 3, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  _hands(ctx, hands, frameW = 640, frameH = 480) {
    if (!hands || !hands.length) return;
    for (const hand of hands) {
      if (!hand.landmarks || hand.landmarks.length < 21) continue;
      const pts = mapLandmarks(hand.landmarks, frameW, frameH);
      const label = String(hand.label || "").toLowerCase();
      const low = hand.score < 0.6;

      ctx.save();
      ctx.globalAlpha = low ? 0.28 : 0.62;
      ctx.strokeStyle = "rgba(27,27,27,0.5)";
      ctx.lineWidth = 2;
      ctx.lineCap = "round";
      for (const [a, b] of HAND_CONNECTIONS) {
        ctx.beginPath();
        ctx.moveTo(pts[a].x, pts[a].y);
        ctx.lineTo(pts[b].x, pts[b].y);
        ctx.stroke();
      }
      ctx.fillStyle = "rgba(27,27,27,0.55)";
      for (const p of pts) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, 2.4, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.globalAlpha = low ? 0.35 : 1;
      ctx.strokeStyle = CLIMB;
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.moveTo(pts[4].x, pts[4].y);
      ctx.lineTo(pts[8].x, pts[8].y);
      ctx.stroke();
      ctx.fillStyle = CLIMB;
      for (const i of [4, 8]) {
        ctx.beginPath();
        ctx.arc(pts[i].x, pts[i].y, 4.5, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.globalAlpha = low ? 0.35 : 0.85;
      ctx.font = '700 11px Consolas, monospace';
      ctx.fillStyle = label === "left" ? INK : CLIMB_LABEL;
      ctx.textAlign = "center";
      ctx.fillText(label === "left" ? "L" : "R", pts[0].x, pts[0].y + 20);
      ctx.restore();
    }
  }

  _drag(ctx, drag) {
    if (!drag) return;
    const color = CLIMB;
    const textColor = CLIMB_LABEL;
    const valid = drag.valid !== false;
    ctx.save();
    ctx.strokeStyle = valid ? color : SPIKE;
    ctx.lineWidth = 8;
    ctx.lineCap = "round";
    ctx.setLineDash([10, 8]);
    ctx.beginPath();
    ctx.moveTo(drag.start.x, drag.start.y);
    ctx.lineTo(drag.end.x, drag.end.y);
    ctx.stroke();
    ctx.setLineDash([]);
    for (const p of [drag.start, drag.end]) {
      ctx.fillStyle = valid ? color : SPIKE;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 5, 0, Math.PI * 2);
      ctx.fill();
    }
    const len = dist(drag.start, drag.end);
    const mx = (drag.start.x + drag.end.x) / 2;
    const my = (drag.start.y + drag.end.y) / 2;
    ctx.font = '600 12px Consolas, monospace';
    ctx.textAlign = "center";
    ctx.strokeStyle = PAPER;
    ctx.lineWidth = 5;
    ctx.strokeText(`${Math.round(len)}`, mx, my - 16);
    ctx.fillStyle = valid ? textColor : SPIKE;
    ctx.fillText(`${Math.round(len)}`, mx, my - 16);
    ctx.restore();
  }

  _watermark(ctx, level) {
    ctx.save();
    ctx.font = '700 120px Consolas, monospace';
    ctx.fillStyle = "rgba(27,27,27,0.035)";
    ctx.textAlign = "right";
    ctx.textBaseline = "bottom";
    ctx.fillText(String(level.id).padStart(2, "0"), GAME_W - 28, GAME_H - 20);
    ctx.restore();
  }
}
