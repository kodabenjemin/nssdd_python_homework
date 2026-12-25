import { CameraClient } from "./camera.js";
import { PhysicsWorld } from "./physics.js";
import { Renderer } from "./render.js";
import { AudioFx } from "./audio.js";
import {
  GAME_W,
  GAME_H,
  clamp,
  dist,
  mapPoint,
  mapLandmarks,
  angleDeg,
  sleep,
  formatTime,
} from "./util.js";

const $ = (id) => document.getElementById(id);

const canvas = $("game");
const menu = $("menu");
const gameScreen = $("gameScreen");
const resultScreen = $("resultScreen");
const countdownEl = $("countdown");
const countdownNum = $("countdownNum");
const toastEl = $("toast");
const levelButtons = $("levelButtons");
const menuError = $("menuError");

const renderer = new Renderer(canvas);
const audio = new AudioFx();

const state = {
  levels: [],
  levelIndex: 0,
  level: null,
  mode: "camera",
  screen: "menu",
  phase: "build",
  slots: [],
  activeSlot: -1,
  mouseTool: null,
  surfaces: [],
  world: null,
  hands: null,
  frameW: 640,
  frameH: 480,
  previewPath: null,
  drag: null,
  countdown: null,
  countdownToken: null,
  elapsed: 0,
  toastTimer: null,
  lastPreviewAt: 0,
  lastFrame: performance.now(),
  cleared: new Set(),
  unlocked: 1,
};

const camera = new CameraClient({
  video: $("camera"),
  onHands: handleHands,
  onStatus: handleCameraStatus,
});

/* ------------------------------------------------------------------ */
/* boot / menu                                                        */
/* ------------------------------------------------------------------ */
async function init() {
  bindUI();
  try {
    const res = await fetch("/api/levels", { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    state.levels = await res.json();
  } catch (err) {
    console.error(err);
    showMenuError("无法连接后端：请先在项目目录运行 python app.py");
    return;
  }
  if (!state.levels.length) {
    showMenuError("没有关卡数据");
    return;
  }

  loadProgress();
  const params = new URLSearchParams(location.search);
  try {
    const swap = params.get("swap");
    if (swap === "1") {
      camera.setSwapHands(true);
      localStorage.setItem("fingerbridge-swap-hands", "1");
    } else if (swap === "0") {
      camera.setSwapHands(false);
      localStorage.removeItem("fingerbridge-swap-hands");
    } else if (localStorage.getItem("fingerbridge-swap-hands") === "1") {
      camera.setSwapHands(true);
    }
  } catch {
    // Ignore storage errors.
  }

  const unlock = parseInt(params.get("unlock") || "0", 10);
  if (Number.isFinite(unlock) && unlock > 0) {
    state.cleared = new Set(state.levels.slice(0, unlock).map((level) => level.id));
    saveProgress();
    computeUnlocked();
  }

  try {
    const health = await fetch("/api/health", { cache: "no-store" }).then((res) => res.json());
    if (health && health.model === false) {
      showMenuError("模型文件缺失：请运行 python scripts/download_model.py");
    }
  } catch {
    // The camera path will report a clearer error if the backend is down.
  }

  buildMenu();
  show(menu);
  hide(gameScreen);
  requestAnimationFrame(loop);

  if (params.get("auto") === "1") {
    autoDemo(params);
  } else if (params.get("mouse") === "1") {
    const raw = parseInt(params.get("level") || "0", 10);
    const index = Number.isFinite(raw) && raw > 0
      ? clamp(raw - 1, 0, state.levels.length - 1)
      : firstUnclearedIndex();
    startGame(index, "mouse");
  }
}

function showMenuError(text) {
  if (!menuError) return;
  menuError.textContent = text;
  show(menuError);
}

function loadProgress() {
  try {
    const raw = JSON.parse(localStorage.getItem("fingerbridge-progress") || "{}");
    const ids = Array.isArray(raw.cleared) ? raw.cleared : [];
    const valid = new Set(state.levels.map((level) => level.id));
    state.cleared = new Set(ids.filter((id) => valid.has(id)));
  } catch {
    state.cleared = new Set();
  }
  computeUnlocked();
}

function saveProgress() {
  try {
    localStorage.setItem(
      "fingerbridge-progress",
      JSON.stringify({ cleared: [...state.cleared] }),
    );
  } catch {
    // Ignore storage errors.
  }
}

function computeUnlocked() {
  let unlocked = 1;
  for (const level of state.levels) {
    if (state.cleared.has(level.id)) {
      unlocked = Math.min(state.levels.length, unlocked + 1);
    } else {
      break;
    }
  }
  state.unlocked = unlocked;
}

function firstUnclearedIndex() {
  const index = state.levels.findIndex((level) => !state.cleared.has(level.id));
  return index >= 0 ? index : 0;
}

function buildMenu() {
  $("btnStart").textContent = "开始游戏";
  levelButtons.innerHTML = "";
  const showButtons = state.unlocked > 1 || state.cleared.size > 0;
  levelButtons.classList.toggle("hidden", !showButtons);
  if (!showButtons) return;

  state.levels.slice(0, state.unlocked).forEach((level, index) => {
    const button = document.createElement("button");
    button.textContent = String(level.id).padStart(2, "0");
    button.title = level.name;
    if (state.cleared.has(level.id)) button.classList.add("cleared");
    button.addEventListener("click", () => startGame(index, "camera"));
    levelButtons.appendChild(button);
  });
}

/* ------------------------------------------------------------------ */
/* level lifecycle                                                    */
/* ------------------------------------------------------------------ */
function startGame(index, mode) {
  if (!state.levels.length) return;
  audio.ensure();
  state.mode = mode;
  state.levelIndex = index;
  state.screen = "playing";
  hide(menu);
  hide(resultScreen);
  show(gameScreen);
  setupLevel(index);

  if (mode === "camera") {
    camera
      .start()
      .then(() => {
        toast(levelHint(state.level), 4800);
      })
      .catch((err) => {
        camera.stop();
        state.mode = "mouse";
        toast(
          `摄像头不可用：${cameraError(err)}。已切换为鼠标模式：点「绘制」拖出桥/坡。`,
          5600,
        );
        renderSlots();
      });
  } else {
    if (camera.active) camera.stop();
    toast(mouseHint(state.level), 5600);
  }
  updateHUD();
  renderSlots();
}

function setupLevel(index) {
  state.levelIndex = index;
  state.level = state.levels[index];
  state.slots = Array.from({ length: state.level.captures }, () => ({
    bridge: null,
    ramp: null,
    complete: false,
  }));
  state.activeSlot = -1;
  state.mouseTool = null;
  state.surfaces = [];
  state.world = new PhysicsWorld(state.level, state.surfaces);
  state.world.resetBall();
  state.previewPath = state.world.simulate([], 5);
  state.phase = "build";
  state.hands = null;
  state.drag = null;
  state.countdown = null;
  state.countdownToken = null;
  state.elapsed = 0;
  hide(countdownEl);
  hide(resultScreen);
  renderSlots();
  updateHUD();
}

function backToMenu() {
  if (state.screen === "menu") return;
  state.countdownToken = null;
  state.countdown = null;
  hide(countdownEl);
  camera.stop();
  state.hands = null;
  state.screen = "menu";
  state.phase = "build";
  state.level = null;
  state.world = null;
  state.slots = [];
  state.surfaces = [];
  state.drag = null;
  state.activeSlot = -1;
  state.mouseTool = null;
  hide(gameScreen);
  hide(resultScreen);
  show(menu);
  buildMenu();
}

function levelHint(level) {
  if (!level) return "";
  if (level.portals?.length) {
    return `第 ${level.id} 关：先把球送进传送门，再用第二次定格接住出口`;
  }
  const captures = level.captures;
  const needsRight = level.hands.includes("right");
  if (captures > 1) {
    return `第 ${level.id} 关：两次定格都必填，双手拇指食指张开`;
  }
  if (needsRight) {
    return `第 ${level.id} 关：左右手都拇指食指张开，点「定格」`;
  }
  return `第 ${level.id} 关：左手拇指和食指张开，点「定格」`;
}

function mouseHint(level) {
  if (!level) return "";
  if (level.portals?.length) {
    return "鼠标模式：先画桥和坡把球送进传送门，再画第二段路线接住出口";
  }
  const captures = level.captures;
  const needsRight = level.hands.includes("right");
  if (captures > 1) {
    return "鼠标模式：两次都必填，点「绘制」后在画面上拖出传送带";
  }
  return needsRight
    ? "鼠标模式：点「绘制」，分别拖出左、右传送带"
    : "鼠标模式：点「绘制」，在画面上拖一条传送带";
}

/* ------------------------------------------------------------------ */
/* capture / freeze                                                   */
/* ------------------------------------------------------------------ */
function beginFreeze(index) {
  if (state.screen !== "playing" || state.phase !== "build" || state.countdown) return;
  if (state.mode !== "camera") {
    beginMouseSlot(index);
    return;
  }
  const slot = state.slots[index];
  if (!slot) return;
  if (slot.complete) {
    slot.bridge = null;
    slot.ramp = null;
    slot.complete = false;
    syncSurfaces();
  }
  state.activeSlot = index;
  renderSlots();
  runCountdown(index);
}

function runCountdown(index) {
  state.countdown = {
    slot: index,
    stableMs: 0,
    lastSample: performance.now(),
    stable: false,
  };
  show(countdownEl);
  countdownNum.textContent = "摆好别动…";
  renderSlots();
}

function _sampleStability() {
  if (!state.countdown || state.mode !== "camera" || state.screen !== "playing" || state.phase !== "build") return;
  const slot = state.slots[state.countdown.slot];
  if (!slot) return;
  const req = requirementsFor(slot);

  const now = performance.now();
  if (now - state.countdown.lastSample < 200) return;

  const needed = [];
  if (req.bridge) needed.push("left");
  if (req.ramp) needed.push("right");

  let allPresent = true;
  for (const label of needed) {
    const hand = state.hands.find((h) => String(h.label || "").toLowerCase() === label && h.score >= 0.4);
    if (!hand || !hand.landmarks) { allPresent = false; break; }
    const p4 = hand.landmarks[4];
    const p8 = hand.landmarks[8];
    const dx = p8[0] - p4[0];
    const dy = p8[1] - p4[1];
    const len = Math.hypot(dx, dy);
    const ang = Math.atan2(dy, dx);
    const mx = (p4[0] + p8[0]) / 2;
    const my = (p4[1] + p8[1]) / 2;
    const buf = state.countdown[`${label}Hist`] || [];
    buf.push({ len, ang, mx, my });
    if (buf.length > 10) buf.shift();
    state.countdown[`${label}Hist`] = buf;
  }

  if (!allPresent) {
    state.countdown.stableMs = 0;
    countdownNum.textContent = "摆好别动…";
    state.countdown.lastSample = now;
    return;
  }

  let allStable = true;
  for (const label of needed) {
    const buf = state.countdown[`${label}Hist`];
    if (buf.length < 5) { allStable = false; break; }
    const med = (v) => {
      const s = [...v].sort((a, b) => a - b);
      const m = Math.floor(s.length / 2);
      return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
    };
    const mLen = med(buf.map((f) => f.len));
    const mAng = med(buf.map((f) => f.ang));
    const mMx = med(buf.map((f) => f.mx));
    const mMy = med(buf.map((f) => f.my));
    const cur = buf[buf.length - 1];
    const dLen = Math.abs(cur.len - mLen) / Math.max(mLen, 0.01);
    let dAng = Math.abs(cur.ang - mAng);
    if (dAng > Math.PI) dAng = 2 * Math.PI - dAng;
    const dMid = Math.hypot(cur.mx - mMx, cur.my - mMy);
    if (dLen > 0.25 || dAng > 0.25 || dMid > 0.15) allStable = false;
  }

  if (allStable) {
    state.countdown.stableMs += 200;
    const secs = Math.min(4, Math.round(state.countdown.stableMs / 1000));
    countdownNum.textContent = secs >= 4 ? "定格" : `${secs}/4`;
    if (state.countdown.stableMs >= 4000) {
      audio.freeze();
      hide(countdownEl);
      const index = state.countdown.slot;
      state.countdown = null;
      finishFreeze(index);
      renderSlots();
      return;
    }
  } else {
    state.countdown.stableMs = Math.max(0, state.countdown.stableMs - 400);
    countdownNum.textContent = state.countdown.stableMs > 0 ? `${Math.round(state.countdown.stableMs / 1000)}/4` : "摆好别动…";
  }
  state.countdown.lastSample = now;
}

function finishFreeze(index) {
  const slot = state.slots[index];
  if (!slot) return;
  const req = requirementsFor(slot);
  const labels = [];
  if (req.bridge) labels.push("left");
  if (req.ramp) labels.push("right");

  const snap = camera.snapshot(labels);
  if (!snap.ok) {
    toast(snapshotMessage(snap.reason), 3000);
    state.activeSlot = -1;
    renderSlots();
    return;
  }

  let bridge = null;
  let ramp = null;
  if (req.bridge) {
    const result = buildBridge(snap.points.left);
    if (result.error) {
      toast(result.error, 2800);
      state.activeSlot = -1;
      renderSlots();
      return;
    }
    bridge = result.surface;
  }
  if (req.ramp) {
    const result = buildRamp(snap.points.right);
    if (result.error) {
      toast(result.error, 2800);
      state.activeSlot = -1;
      renderSlots();
      return;
    }
    ramp = result.surface;
  }

  slot.bridge = bridge;
  slot.ramp = ramp;
  slot.complete = slotIsComplete(slot);
  state.activeSlot = -1;
  syncSurfaces();
  flash();
  audio.star();
  toast("定格成功", 1100);
  renderSlots();
}

function buildClimb(points, handLabel) {
  if (!points) return { error: `没看到${handLabel === "left" ? "左手" : "右手"}` };
  const a = mapPoint(points[4], state.frameW, state.frameH);
  const b = mapPoint(points[8], state.frameW, state.frameH);
  const len = dist(a, b);
  if (len < 60) return { error: "张开拇指和食指，指间距再大一点" };
  if (len > 560) return { error: "两只手指张得太开，收一点" };
  if (!insideGame(a) || !insideGame(b)) return { error: "手往画面中间一点" };
  return { surface: { type: "climb", a, b, thickness: 12 } };
}

function buildBridge(points) {
  const result = buildClimb(points, "left");
  if (result.surface) {
    result.surface.type = "bridge";
    result.surface.durability = state.level?.bridgeDurability || 0;
  }
  return result;
}

function buildRamp(points) {
  return buildClimb(points, "right");
}

function snapshotMessage(reason) {
  if (reason === "missing_left") return "没看到左手：把左手放进画面";
  if (reason === "missing_right") return "没看到右手：把右手放进画面";
  if (reason === "shaky_left") return "左手在抖：停稳半秒再定格";
  if (reason === "shaky_right") return "右手在抖：停稳半秒再定格";
  if (reason === "missing") return "两只手都要入镜";
  return "没抓到稳定的手，再试一次";
}

/* ------------------------------------------------------------------ */
/* mouse build                                                        */
/* ------------------------------------------------------------------ */
function beginMouseSlot(index) {
  if (state.screen !== "playing" || state.phase !== "build" || state.countdown) return;
  if (state.mode !== "mouse") return;
  const slot = state.slots[index];
  if (!slot) return;
  if (slot.complete) {
    slot.bridge = null;
    slot.ramp = null;
    slot.complete = false;
    syncSurfaces();
  }
  state.activeSlot = index;
  state.mouseTool = nextMouseTool(slot);
  renderSlots();
  if (!state.mouseTool) return;
  toast(
    state.mouseTool === "bridge"
      ? "在画面上拖出桥"
      : "在画面上拖出坡（从坡底拖向坡顶）",
    2600,
  );
}

function nextMouseTool(slot) {
  const req = requirementsFor(slot);
  if (req.bridge && !slot.bridge) return "bridge";
  if (req.ramp && !slot.ramp) return "ramp";
  return null;
}

function onPointerDown(event) {
  if (state.screen !== "playing" || state.phase !== "build" || state.mode !== "mouse") return;
  if (state.activeSlot < 0 || !state.mouseTool) return;
  const p = toGame(event);
  state.drag = { start: p, end: p, tool: state.mouseTool, valid: true };
  try {
    canvas.setPointerCapture(event.pointerId);
  } catch {
    // Ignore.
  }
  event.preventDefault();
}

function onPointerMove(event) {
  if (!state.drag) return;
  const p = toGame(event);
  state.drag.end = p;
  const len = dist(state.drag.start, state.drag.end);
  state.drag.valid =
    state.drag.tool === "bridge" ? len >= 70 && len <= 560 : len >= 60 && len <= 440;
}

function onPointerUp(event) {
  if (!state.drag) return;
  const drag = state.drag;
  state.drag = null;
  const slot = state.slots[state.activeSlot];
  if (!slot) return;
  const len = dist(drag.start, drag.end);
  if (drag.tool === "bridge" && (len < 70 || len > 560)) {
    toast("桥的长度要在 70–560 之间", 2200);
    return;
  }
  if (drag.tool === "ramp" && (len < 60 || len > 440)) {
    toast("坡的长度要在 60–440 之间", 2200);
    return;
  }

  const surface = {
    type: drag.tool === "bridge" ? "bridge" : "climb",
    a: { x: drag.start.x, y: drag.start.y },
    b: { x: drag.end.x, y: drag.end.y },
    thickness: 12,
  };
  if (surface.type === "bridge") surface.durability = state.level?.bridgeDurability || 0;
  if (drag.tool === "bridge") slot.bridge = surface;
  else slot.ramp = surface;
  slot.complete = slotIsComplete(slot);

  if (!slot.complete) {
    state.mouseTool = nextMouseTool(slot);
    toast("再拖一条", 2200);
  } else {
    state.activeSlot = -1;
    state.mouseTool = null;
    flash();
    audio.star();
    toast("面已放好", 900);
  }
  syncSurfaces();
  renderSlots();
  event.preventDefault();
}

function onPointerCancel() {
  state.drag = null;
}

function toGame(event) {
  const rect = canvas.getBoundingClientRect();
  return {
    x: clamp(((event.clientX - rect.left) * GAME_W) / rect.width, 0, GAME_W),
    y: clamp(((event.clientY - rect.top) * GAME_H) / rect.height, 0, GAME_H),
  };
}

/* ------------------------------------------------------------------ */
/* run / result                                                       */
/* ------------------------------------------------------------------ */
function releaseBall() {
  if (state.screen !== "playing" || state.phase !== "build" || state.countdown) return;
  if (!state.slots.every((slot) => slotIsComplete(slot))) {
    toast("先把定格完成", 1600);
    return;
  }
  state.phase = "run";
  state.world.release();
  state.elapsed = 0;
  state.activeSlot = -1;
  state.mouseTool = null;
  state.drag = null;
  state.previewPath = null;
  renderSlots();
  updateHUD();
  audio.click();
}

function onWin() {
  if (state.screen !== "playing") return;
  state.phase = "result";
  state.screen = "result";
  const level = state.level;
  const total = level.stars.length;
  const stars = state.world.stars.filter((s) => s.taken).length;
  const time = state.world.time;

  state.cleared.add(level.id);
  saveProgress();
  computeUnlocked();
  buildMenu();

  $("resultStars").innerHTML =
    "★".repeat(stars) + `<span class="empty">${"☆".repeat(Math.max(0, total - stars))}</span>`;
  $("resultTitle").textContent = stars === total ? "完美通关" : "过关";
  $("resultStats").textContent = `用时 ${time.toFixed(1)} 秒 · 星星 ${stars}/${total}`;
  $("btnNext").textContent =
    state.levelIndex < state.levels.length - 1 ? "下一关" : "回到主界面";
  show(resultScreen);
  audio.win();
  renderSlots();
}

function onFail() {
  if (state.screen !== "playing") return;
  const reason = state.world.failReason;
  const messages = {
    spikes: "碰到尖刺了，再试一次",
    laser: "被激光扫到了，调整路线或等它关掉",
    fall: "球掉出画面了，调整一下桥的角度",
  };
  toast(messages[reason] || "失败了，再试一次", 2600);
  audio.fail();
  state.phase = "build";
  state.world.resetBall();
  state.elapsed = 0;
  state.previewPath = state.world.simulate(state.surfaces, 5);
  renderSlots();
  updateHUD();
}

function resetLevel() {
  if (state.screen !== "playing") return;
  state.countdownToken = null;
  state.countdown = null;
  hide(countdownEl);
  setupLevel(state.levelIndex);
  toast("本关已重置", 1400);
  renderSlots();
  updateHUD();
}

function nextLevel() {
  hide(resultScreen);
  if (state.levelIndex >= state.levels.length - 1) {
    backToMenu();
    return;
  }
  startGame(state.levelIndex + 1, state.mode);
}

/* ------------------------------------------------------------------ */
/* render loop                                                        */
/* ------------------------------------------------------------------ */
function loop(t) {
  const dt = Math.min(0.05, (t - state.lastFrame) / 1000);
  state.lastFrame = t;

  if (state.screen === "playing" && state.phase === "run") {
    state.world.update(dt);
    state.elapsed = state.world.time;
    if (state.world.status === "won") onWin();
    else if (state.world.status === "failed") onFail();
    else updateHUD();
  }

  const live = livePreviewSurfaces();
  if (state.screen === "playing" && state.phase === "build" && t - state.lastPreviewAt > 130) {
    const simSurfaces = state.surfaces.concat(
      live.map((s) => ({ a: s.a, b: s.b, type: s.type, thickness: s.thickness })),
    );
    state.previewPath = state.world.simulate(simSurfaces, 5);
    state.lastPreviewAt = t;
  }

  _sampleStability();

  if (state.level && state.world) {
    renderer.draw({
      level: state.level,
      world: state.world,
      phase: state.phase,
      hands: state.hands,
      frameW: state.frameW,
      frameH: state.frameH,
      previewSurfaces: live,
      previewPath: state.previewPath,
      drag: state.drag,
      time: t / 1000,
    });
  }

  requestAnimationFrame(loop);
}

function livePreviewSurfaces() {
  if (state.screen !== "playing" || state.phase !== "build" || state.mode !== "camera") return [];
  if (state.activeSlot < 0 || !state.hands || !state.hands.length) return [];
  const slot = state.slots[state.activeSlot];
  if (!slot) return [];
  const req = requirementsFor(slot);
  const out = [];
  for (const hand of state.hands) {
    const label = String(hand.label || "").toLowerCase();
    if (hand.score < 0.4 || !hand.landmarks) continue;
    const pts = mapLandmarks(hand.landmarks, state.frameW, state.frameH);
    if ((req.bridge && label === "left") || (req.ramp && label === "right")) {
      out.push({
        type: label === "left" ? "bridge" : "climb",
        a: pts[4], b: pts[8], thickness: 12, preview: true,
      });
    }
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* camera callbacks                                                   */
/* ------------------------------------------------------------------ */
function handleHands(msg) {
  state.hands = Array.isArray(msg.hands) ? msg.hands : [];
  state.frameW = msg.w || 640;
  state.frameH = msg.h || 480;
}

function handleCameraStatus(status) {
  if (status === "ws_closed") toast("识别服务断开，正在重连…", 2600);
  else if (status.startsWith("server_error:")) toast("识别服务报错，请检查后端", 3200);
}

function cameraError(err) {
  const name = err && err.name ? err.name : "";
  if (name === "NotAllowedError") return "摄像头权限被拒绝";
  if (name === "NotFoundError") return "没有找到摄像头";
  if (name === "NotReadableError") return "摄像头被其他程序占用";
  if (name === "SecurityError") return "需要 localhost 或 HTTPS";
  return (err && err.message) || "未知错误";
}

/* ------------------------------------------------------------------ */
/* UI helpers                                                         */
/* ------------------------------------------------------------------ */
function updateHUD() {
  if (!state.level || !state.world) return;
  $("timer").textContent = state.phase === "run" ? formatTime(state.world.time) : "00:00";
  const taken = state.world.stars.filter((s) => s.taken).length;
  $("starCount").textContent = `★ ${taken}/${state.level.stars.length}`;
}

function renderSlots() {
  const host = $("slots");
  host.innerHTML = "";
  if (!state.level) return;

  state.slots.forEach((slot, index) => {
    const req = requirementsFor(slot);
    const complete = slotIsComplete(slot);
    const busy = state.countdown && state.countdown.slot === index;
    const button = document.createElement("button");
    button.className =
      "slot-btn" +
      (complete ? " complete" : "") +
      (state.activeSlot === index ? " active" : "");
    let label;
    if (state.mode === "mouse") {
      label = state.level.captures > 1 ? `绘制 ${index + 1}` : "绘制";
    } else {
      label = state.level.captures > 1 ? `定格 ${index + 1}` : "定格";
    }
    if (complete) label += " ✓";
    if (busy) label = "…";
    button.textContent = label;
    button.title = [req.bridge ? "左手拇指+食指" : "", req.ramp ? "右手拇指+食指" : ""]
      .filter(Boolean)
      .join(" / ");
    button.disabled =
      state.screen !== "playing" || state.phase !== "build" || !!state.countdown;
    button.addEventListener("click", () => {
      if (complete) retakeSlot(index);
      else if (state.mode === "mouse") beginMouseSlot(index);
      else beginFreeze(index);
    });
    host.appendChild(button);
  });

  const all = state.slots.length > 0 && state.slots.every((slot) => slotIsComplete(slot));
  $("btnRelease").disabled =
    !all || state.phase !== "build" || state.screen !== "playing" || !!state.countdown;
  $("btnReset").disabled = state.screen !== "playing";
}

function retakeSlot(index) {
  if (state.phase !== "build" || state.countdown) return;
  if (state.mode === "mouse") beginMouseSlot(index);
  else beginFreeze(index);
}

function requirementsFor(slot) {
  if (!state.level) return { bridge: false, ramp: false };
  return {
    bridge: state.level.hands.includes("left"),
    ramp: state.level.hands.includes("right"),
  };
}

function slotIsComplete(slot) {
  const req = requirementsFor(slot);
  return (!req.bridge || !!slot.bridge) && (!req.ramp || !!slot.ramp);
}

function syncSurfaces() {
  state.surfaces = [];
  for (const slot of state.slots) {
    if (slot.bridge) state.surfaces.push(slot.bridge);
    if (slot.ramp) state.surfaces.push(slot.ramp);
  }
  if (state.world) {
    state.world.surfaces = state.surfaces;
    state.previewPath = state.world.simulate(state.surfaces, 5);
  }
}

function toast(message, ms = 2400) {
  toastEl.textContent = message;
  toastEl.classList.add("show");
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => toastEl.classList.remove("show"), ms);
}

function flash() {
  const el = $("flash");
  el.classList.remove("on");
  void el.offsetWidth;
  el.classList.add("on");
}

function show(el) {
  el.classList.remove("hidden");
}

function hide(el) {
  el.classList.add("hidden");
}

function insideGame(p) {
  return p.x > 28 && p.x < GAME_W - 28 && p.y > 28 && p.y < GAME_H - 28;
}

/* ------------------------------------------------------------------ */
/* test helpers: fake hand landmarks                                  */
/* ------------------------------------------------------------------ */
function gameToNorm(p) {
  return [clamp(p[0] / GAME_W, 0, 1), clamp((p[1] + 120) / 960, 0, 1), 0];
}

function lerp3(a, b, t) {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, 0];
}

function fakeLeftHand(aGame, bGame) {
  const a = gameToNorm(aGame);
  const b = gameToNorm(bGame);
  const wrist = [(a[0] + b[0]) / 2, clamp((a[1] + b[1]) / 2 + 0.12, 0, 1), 0];
  const pts = Array.from({ length: 21 }, () => [...wrist]);
  pts[0] = wrist;
  pts[4] = a;
  pts[8] = b;
  for (let k = 1; k <= 3; k += 1) pts[k] = lerp3(wrist, a, k / 4);
  for (let k = 0; k < 3; k += 1) pts[5 + k] = lerp3(wrist, b, (k + 1) / 4);
  const curled = [
    [9, 0.00, 0.02], [10, 0.01, 0.04], [11, 0.02, 0.06], [12, 0.03, 0.08],
    [13, -0.01, 0.025], [14, -0.01, 0.045], [15, -0.01, 0.065], [16, -0.01, 0.085],
    [17, -0.02, 0.03], [18, -0.02, 0.05], [19, -0.02, 0.07], [20, -0.02, 0.09],
  ];
  for (const [index, dx, dy] of curled) {
    pts[index] = [clamp(wrist[0] + dx, 0, 1), clamp(wrist[1] + dy, 0, 1), 0];
  }
  return pts;
}

function fakeRightHand(aGame, bGame) {
  const a = gameToNorm(aGame);
  const b = gameToNorm(bGame);
  const wrist = [a[0], clamp(a[1] + 0.12, 0, 1), 0];
  const pts = Array.from({ length: 21 }, () => [...wrist]);
  pts[0] = wrist;
  pts[9] = a;
  pts[10] = lerp3(a, b, 1 / 3);
  pts[11] = lerp3(a, b, 2 / 3);
  pts[12] = b;
  const put = (index, x, y) => {
    pts[index] = [clamp(x, 0, 1), clamp(y, 0, 1), 0];
  };
  put(5, a[0] - 0.035, a[1] + 0.02);
  put(6, a[0] - 0.045, a[1] - 0.03);
  put(7, a[0] - 0.05, a[1] - 0.08);
  put(8, a[0] - 0.055, a[1] - 0.12);
  put(13, a[0] + 0.035, a[1] + 0.02);
  put(14, a[0] + 0.045, a[1] - 0.03);
  put(15, a[0] + 0.05, a[1] - 0.08);
  put(16, a[0] + 0.055, a[1] - 0.12);
  put(17, a[0] + 0.07, a[1] + 0.03);
  put(18, a[0] + 0.08, a[1] - 0.01);
  put(19, a[0] + 0.085, a[1] - 0.05);
  put(20, a[0] + 0.09, a[1] - 0.09);
  put(1, wrist[0] - 0.03, wrist[1] - 0.01);
  put(2, wrist[0] - 0.06, wrist[1] - 0.02);
  put(3, wrist[0] - 0.08, wrist[1] - 0.03);
  put(4, a[0] - 0.10, a[1] + 0.02);
  return pts;
}

function fakeCaptureAll() {
  state.mode = "camera";
  for (let index = 0; index < state.slots.length; index += 1) {
    const req = requirementsFor(state.slots[index]);
    const hint = (state.level.hint && state.level.hint[index]) || {};
    const bridge = hint.bridge || [[400, 300], [700, 300]];
    const ramp = hint.ramp || [[700, 500], [850, 380]];
    const hands = [];
    if (req.bridge) {
      hands.push({ label: "Left", score: 0.95, landmarks: fakeLeftHand(bridge[0], bridge[1]) });
    }
    if (req.ramp) {
      hands.push({ label: "Right", score: 0.95, landmarks: fakeRightHand(ramp[0], ramp[1]) });
    }
    camera.history = Array.from({ length: 5 }, (_, k) => ({
      hands: hands.map((h) => ({ ...h, landmarks: h.landmarks.map((p) => [...p]) })),
      w: 640,
      h: 480,
      ts: k,
    }));
    state.hands = hands;
    finishFreeze(index);
  }
  camera.history = [];
  state.hands = null;
  renderSlots();
}

/* ------------------------------------------------------------------ */
/* auto demo (?auto=1&level=1&run=0)                                  */
/* ------------------------------------------------------------------ */
async function autoDemo(params) {
  const raw = parseInt(params.get("level") || "1", 10);
  const idx = clamp(Number.isFinite(raw) ? raw - 1 : 0, 0, state.levels.length - 1);
  await startGame(idx, "mouse");
  if (params.get("fake") === "1") {
    fakeCaptureAll();
    if (params.get("run") !== "0") releaseBall();
    return;
  }
  prefillHints();
  if (params.get("result") === "1") {
    if (state.world.stars.length) state.world.stars[0].taken = true;
    state.world.time = 12.3;
    state.phase = "run";
    onWin();
    return;
  }
  if (params.get("run") !== "0") releaseBall();
}

function prefillHints() {
  if (!state.level) return;
  const hints = state.level.hint || [];
  state.slots.forEach((slot, index) => {
    const hint = hints[index];
    if (!hint) return;
    if (hint.bridge) slot.bridge = surfaceFrom(hint.bridge, "bridge", 14);
    if (hint.ramp) slot.ramp = surfaceFrom(hint.ramp, "climb", 12);
    slot.complete = slotIsComplete(slot);
  });
  syncSurfaces();
  renderSlots();
  updateHUD();
}

function surfaceFrom(pair, type, thickness) {
  const surface = {
    type,
    a: { x: pair[0][0], y: pair[0][1] },
    b: { x: pair[1][0], y: pair[1][1] },
    thickness,
  };
  if (type === "bridge") surface.durability = state.level?.bridgeDurability || 0;
  return surface;
}

/* ------------------------------------------------------------------ */
/* events                                                             */
/* ------------------------------------------------------------------ */
function bindUI() {
  $("btnStart").addEventListener("click", () => startGame(firstUnclearedIndex(), "camera"));
  $("btnBack").addEventListener("click", backToMenu);
  $("btnRelease").addEventListener("click", releaseBall);
  $("btnReset").addEventListener("click", resetLevel);
  $("btnNext").addEventListener("click", nextLevel);
  $("btnMenu").addEventListener("click", backToMenu);

  canvas.addEventListener("pointerdown", onPointerDown);
  canvas.addEventListener("pointermove", onPointerMove);
  canvas.addEventListener("pointerup", onPointerUp);
  canvas.addEventListener("pointercancel", onPointerCancel);

  window.addEventListener("keydown", (event) => {
    if (event.target && ["INPUT", "TEXTAREA"].includes(event.target.tagName)) return;
    const key = event.key.toLowerCase();
    if (key === " " && state.screen === "playing" && state.phase === "build" && !state.countdown) {
      event.preventDefault();
      const index = state.slots.findIndex((slot) => !slotIsComplete(slot));
      if (index >= 0) {
        if (state.mode === "mouse") beginMouseSlot(index);
        else beginFreeze(index);
      }
    } else if (key === "enter" && state.screen === "playing" && state.phase === "build") {
      event.preventDefault();
      releaseBall();
    } else if (key === "r" && state.screen === "playing") {
      event.preventDefault();
      resetLevel();
    } else if (key === "escape" && state.screen !== "menu") {
      event.preventDefault();
      backToMenu();
    }
  });
}

init();
