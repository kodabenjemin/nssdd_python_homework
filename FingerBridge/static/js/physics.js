import { GAME_W, GAME_H, clamp, dist, closestPointOnSegment } from "./util.js";

export const BALL_R = 14;
const GRAVITY = 1500;
const REST = 0.08;
const FRICTION = 0.985;
const MAX_SPEED = 1500;
const CONVEYOR_ACCEL = 2100;
const CONVEYOR_MAX = 1050;

export class PhysicsWorld {
  constructor(level, surfaces = []) {
    this.level = level;
    this.surfaces = surfaces;
    this.ball = { pos: { x: 0, y: 0 }, vel: { x: 0, y: 0 }, r: BALL_R };
    this.time = 0;
    this.status = "idle";
    this.failReason = "";
    this.stars = (level.stars || []).map(([x, y]) => ({ x, y, taken: false }));
    this.trail = [];
    this._accum = 0;
    this.portalCooldown = 0;
    this.resetBall();
  }

  resetBall() {
    const [sx, sy] = this.level.start;
    this.ball.pos.x = sx;
    this.ball.pos.y = sy;
    this.ball.vel.x = 0;
    this.ball.vel.y = 0;
    this.time = 0;
    this.status = "idle";
    this.failReason = "";
    this.stars.forEach((s) => {
      s.taken = false;
    });
    this.trail = [];
    this._accum = 0;
    this.portalCooldown = 0;
  }

  release() {
    this.resetBall();
    this.ball.vel.x = 260;
    this.ball.vel.y = 0;
    this.status = "running";
  }

  goalPos() {
    const [gx, gy] = this.level.goal;
    const mv = this.level.movingGoal;
    if (!mv) return { x: gx, y: gy };
    const period = mv.period || 4;
    const amp = mv.amplitude || 40;
    const offset = Math.sin((this.time / period) * Math.PI * 2) * amp;
    if (mv.axis === "x") return { x: gx + offset, y: gy };
    return { x: gx, y: gy + offset };
  }

  laserOn(laser) {
    if (!laser.period) return true;
    const duty = laser.duty == null ? 0.5 : laser.duty;
    return this.time % laser.period < laser.period * duty;
  }

  // A black bridge crossing the vertical beam blocks it.  Returns the
  // lowest intersection y (largest y) so the beam can be drawn from the
  // bottom emitter up to the shield, or null when the beam is clear.
  laserBlockY(laser) {
    let block = null;
    for (const s of this.surfaces) {
      if (s.type !== "bridge") continue;
      const x = laser.x;
      const minX = Math.min(s.a.x, s.b.x);
      const maxX = Math.max(s.a.x, s.b.x);
      if (x < minX - 0.001 || x > maxX + 0.001) continue;
      if (Math.abs(s.a.x - s.b.x) < 0.001) {
        const lo = Math.max(Math.min(s.a.y, s.b.y), laser.y1);
        const hi = Math.min(Math.max(s.a.y, s.b.y), laser.y2);
        if (lo <= hi) block = block == null ? hi : Math.max(block, hi);
        continue;
      }
      const t = (x - s.a.x) / (s.b.x - s.a.x);
      if (t < 0 || t > 1) continue;
      const y = s.a.y + (s.b.y - s.a.y) * t;
      if (y >= laser.y1 && y <= laser.y2) {
        block = block == null ? y : Math.max(block, y);
      }
    }
    return block;
  }

  update(dt) {
    if (this.status !== "running") return;
    this._accum += Math.min(dt, 0.05);
    const h = 1 / 120;
    let steps = 0;
    while (this._accum >= h && steps < 10) {
      this.step(h);
      this._accum -= h;
      steps += 1;
      if (this.status !== "running") break;
    }
  }

  step(dt) {
    if (this.status !== "running") return;
    this.time += dt;
    const b = this.ball;
    const prevY = b.pos.y;

    b.vel.y += GRAVITY * dt;
    b.pos.x += b.vel.x * dt;
    b.pos.y += b.vel.y * dt;
    this.portalCooldown = Math.max(0, this.portalCooldown - dt);

    for (const s of this.surfaces) this._resolveSurface(s, dt);
    this.surfaces = this.surfaces.filter((surface) => !surface.broken);
    for (const r of this.level.platforms || []) this._resolvePlatform(r, prevY);
    for (const r of this.level.walls || []) this._resolveRect(r, 0.18);

    this._checkPortals();

    this._checkHazards();
    if (this.status !== "running") return;

    const gp = this.goalPos();
    if (dist(b.pos, gp) < 36) {
      this.status = "won";
      return;
    }
    for (const s of this.stars) {
      if (!s.taken && dist(b.pos, s) < 27) {
        s.taken = true;
      }
    }

    const speed = Math.hypot(b.vel.x, b.vel.y);
    if (speed > MAX_SPEED) {
      b.vel.x *= MAX_SPEED / speed;
      b.vel.y *= MAX_SPEED / speed;
    }

    const last = this.trail[this.trail.length - 1];
    if (!last || dist(last, b.pos) > 6) {
      this.trail.push({ x: b.pos.x, y: b.pos.y });
      if (this.trail.length > 28) this.trail.shift();
    }
  }

  _resolveSurface(surface, dt) {
    const b = this.ball;
    const cp = closestPointOnSegment(b.pos, surface.a, surface.b);
    let dx = b.pos.x - cp.x;
    let dy = b.pos.y - cp.y;
    let d = Math.hypot(dx, dy);
    const minD = b.r + (surface.thickness || 12) / 2;
    if (d >= minD) return;

    if (d < 0.0001) {
      dx = 0;
      dy = -1;
      d = 1;
    }
    const nx = dx / d;
    const ny = dy / d;
    b.pos.x += nx * (minD - d);
    b.pos.y += ny * (minD - d);

    // The climb surface is deliberately sticky: no normal bounce and a
    // little extra tangential drag, so the ball settles onto the ramp
    // instead of pinging off it.
    const sticky = surface.type === "climb";
    const restitution = sticky ? 0.03 : REST;
    const friction = sticky ? 0.97 : FRICTION;

    const vn = b.vel.x * nx + b.vel.y * ny;
    if (vn < 0) {
      b.vel.x -= (1 + restitution) * vn * nx;
      b.vel.y -= (1 + restitution) * vn * ny;
    }

    const tx = -ny;
    const ty = nx;
    const vt = b.vel.x * tx + b.vel.y * ty;
    b.vel.x -= vt * (1 - friction) * tx;
    b.vel.y -= vt * (1 - friction) * ty;

    if (surface.type === "climb") {
      const len = Math.hypot(surface.b.x - surface.a.x, surface.b.y - surface.a.y) || 1;
      const ux = (surface.b.x - surface.a.x) / len;
      const uy = (surface.b.y - surface.a.y) / len;
      const along = b.vel.x * ux + b.vel.y * uy;
      if (along < CONVEYOR_MAX) {
        b.vel.x += ux * CONVEYOR_ACCEL * dt;
        b.vel.y += uy * CONVEYOR_ACCEL * dt;
      }
    }

    if (surface.durability > 0 && !surface.broken) {
      surface.durability -= 1;
      if (surface.durability <= 0) surface.broken = true;
    }
  }

  _resolvePlatform(rect, prevY) {
    // Level platforms are one-way: the ball lands on the top but never
    // gets caught on a side or the underside.  This keeps hand-built
    // routes readable and avoids "hit the goal platform's left wall".
    const [x, y, w, h] = rect;
    const b = this.ball;
    if (b.vel.y < 0) return;
    if (b.pos.y - b.r > y + h) return;
    const prevBottom = prevY + b.r;
    const newBottom = b.pos.y + b.r;
    if (
      prevBottom <= y + 1 &&
      newBottom > y &&
      b.pos.x + b.r > x &&
      b.pos.x - b.r < x + w
    ) {
      b.pos.y = y - b.r;
      b.vel.y = -Math.abs(b.vel.y) * 0.08;
      b.vel.x *= 0.996;
    }
  }

  _resolveRect(rect, restitution = 0.1) {
    const [x, y, w, h] = rect;
    const b = this.ball;
    const cx = clamp(b.pos.x, x, x + w);
    const cy = clamp(b.pos.y, y, y + h);
    let dx = b.pos.x - cx;
    let dy = b.pos.y - cy;
    const d = Math.hypot(dx, dy);
    if (d >= b.r) return;

    if (d < 0.0001) {
      const left = b.pos.x - x;
      const right = x + w - b.pos.x;
      const top = b.pos.y - y;
      const bottom = y + h - b.pos.y;
      const m = Math.min(left, right, top, bottom);
      if (m === top) {
        b.pos.y = y - b.r;
        b.vel.y = -Math.abs(b.vel.y) * restitution;
      } else if (m === bottom) {
        b.pos.y = y + h + b.r;
        b.vel.y = Math.abs(b.vel.y) * restitution;
      } else if (m === left) {
        b.pos.x = x - b.r;
        b.vel.x = -Math.abs(b.vel.x) * restitution;
      } else {
        b.pos.x = x + w + b.r;
        b.vel.x = Math.abs(b.vel.x) * restitution;
      }
      return;
    }

    const nx = dx / d;
    const ny = dy / d;
    b.pos.x += nx * (b.r - d);
    b.pos.y += ny * (b.r - d);
    const vn = b.vel.x * nx + b.vel.y * ny;
    if (vn < 0) {
      b.vel.x -= (1 + restitution) * vn * nx;
      b.vel.y -= (1 + restitution) * vn * ny;
    }
  }

  _checkHazards() {
    const b = this.ball;
    for (const [x, y, w, h] of this.level.spikes || []) {
      if (b.pos.x > x - b.r && b.pos.x < x + w + b.r && b.pos.y > y - b.r && b.pos.y < y + h + b.r) {
        this._fail("spikes");
        return;
      }
    }
    for (const laser of this.level.lasers || []) {
      if (this.laserBlockY(laser) != null) continue;
      if (this.laserOn(laser) && Math.abs(b.pos.x - laser.x) < b.r + 3 && b.pos.y > laser.y1 && b.pos.y < laser.y2) {
        this._fail("laser");
        return;
      }
    }
    if (b.pos.y > GAME_H + 70) {
      this._fail("fall");
    }
  }

  _checkPortals() {
    if (this.portalCooldown > 0) return;
    const portals = this.level.portals || [];
    const b = this.ball;
    for (let i = 0; i < portals.length; i += 1) {
      const portal = portals[i];
      const entry = portal.entry || portal.a;
      const exit = portal.exit || portal.b;
      if (!entry || !exit || Math.hypot(b.pos.x - entry[0], b.pos.y - entry[1]) > (portal.radius || 28)) continue;
      b.pos.x = exit[0];
      b.pos.y = exit[1];
      if (Array.isArray(portal.velocity) && portal.velocity.length >= 2) {
        b.vel.x = portal.velocity[0];
        b.vel.y = portal.velocity[1];
      }
      this.portalCooldown = portal.cooldown || 0.45;
      return;
    }
  }

  _fail(reason) {
    this.status = "failed";
    this.failReason = reason;
  }

  simulate(surfaces, maxTime = 5) {
    const copiedSurfaces = surfaces.map((surface) => ({
      ...surface,
      a: { ...surface.a },
      b: { ...surface.b },
    }));
    const world = new PhysicsWorld(this.level, copiedSurfaces);
    world.release();
    const h = 1 / 120;
    const path = [];
    for (let t = 0; t < maxTime && world.status === "running"; t += h) {
      world.step(h);
      const last = path[path.length - 1];
      if (!last || dist(last, world.ball.pos) > 9) {
        path.push({ x: world.ball.pos.x, y: world.ball.pos.y });
      }
    }
    return {
      path,
      status: world.status,
      reason: world.failReason,
      stars: world.stars.filter((s) => s.taken).length,
    };
  }
}

export { GAME_W, GAME_H };



