/**
 * 客户端入口：菜单状态机 + 60Hz 固定步长循环 + 渲染同步。
 *
 * 数据流：
 *   键盘 ─┐
 *         ├─> sim.setInput ─> sim.step ─> 状态 ─> view/场景同步 ─> 渲染
 *   AI ───┘                                 └─> 事件 ─> VFX / 音效 / HUD
 */

import {
  ROLE,
  ROLE_NAME,
  ENEMY_ACCENTS,
  AI_ORBIT,
  SHELL,
  PLAYER_SPAWN,
  WORLD_PLANE_Y,
  BALL_COLORS,
  getRoleConfig,
  otherRole,
} from '../../shared/config.js';
import { EV, SIDE, SIM_PHASE, WIN_REASON } from '../../shared/constants.js';
import { FixedStepClock } from '../../shared/clock.js';
import {
  createMatchState,
  step,
  setInput,
  drainEvents,
  getEntityBySlot,
} from '../../shared/sim.js';
import { createAI, aiThink } from '../../shared/ai.js';
import { normalize } from '../../shared/math3d.js';
import { WorldScene } from './scene.js';
import { ChaseCamera } from './camera.js';
import { BirdView, BallView } from './models.js';
import { Vfx } from './vfx.js';
import { Hud } from './hud.js';
import { InputManager } from './input.js';
import { AudioKit } from './audio.js';
import { UI, ChoiceGroups, updateEnemyHint, updateAimHint, showResult } from './ui.js';

const canvas = document.getElementById('game');
const hudCanvas = document.getElementById('hud');
const lockHint = document.getElementById('lockHint');
const btnMute = document.getElementById('btnMute');
const btnPause = document.getElementById('btnPause');

const world = new WorldScene(canvas);
const chase = new ChaseCamera(window.innerWidth / window.innerHeight);
const hud = new Hud(hudCanvas);
const vfx = new Vfx(world.scene);
const audio = new AudioKit();
const input = new InputManager(canvas);
const choices = new ChoiceGroups();

const app = {
  mode: 'menu', // 'menu' | 'game'
  paused: false,
  state: null,
  ais: [],
  views: new Map(),
  ballViews: new Map(),
  lockSlot: -1,
  clock: new FixedStepClock(),
  events: [],
  resultDelay: 0,
  resultScheduled: false,
  resultShown: false,
  playerRole: ROLE.SWALLOW,
  difficulty: 'normal',
  /** 'free' = 自由锁定（默认，沿准星直射）；'lock' = 自动锁定 */
  aimMode: 'free',
  time: 0,
  menuViews: [],
  aiMoves: [],
};

// ---------------------------------------------------------------------------
// 菜单展示模型
// ---------------------------------------------------------------------------

function disposeMenuViews() {
  for (const v of app.menuViews) {
    world.scene.remove(v.group);
    if (v.labelSprite) world.scene.remove(v.labelSprite);
    v.dispose();
  }
  app.menuViews = [];
}

function buildMenuViews(role) {
  disposeMenuViews();
  const aiRole = otherRole(role);

  const pv = new BirdView(role, { phase: 0.3 });
  pv.setPosition(PLAYER_SPAWN);
  world.scene.add(pv.group);
  app.menuViews.push(pv);

  // 菜单展示用更宽的夹角，让两只鸟从面板两侧露出来（同样在水平面上）
  const R = SHELL.radius + AI_ORBIT.standoff;
  const menuDirs = [
    { x: 0.827, y: 0, z: 0.562 },
    { x: -0.839, y: 0, z: 0.545 },
  ];
  for (let i = 0; i < menuDirs.length; i++) {
    const d = normalize(menuDirs[i]);
    const v = new BirdView(aiRole, { accent: ENEMY_ACCENTS[i], phase: 1.7 + i * 2.1 });
    v.setPosition({ x: d.x * R, y: d.y * R, z: d.z * R });
    world.scene.add(v.group);
    app.menuViews.push(v);
  }
}

function updateMenu(dt) {
  const t = app.time;
  for (let i = 0; i < app.menuViews.length; i++) {
    const v = app.menuViews[i];
    if (i === 0) {
      v.update(dt, t, {
        dir: { x: Math.sin(t * 0.25), y: Math.sin(t * 0.17) * 0.35, z: Math.cos(t * 0.25) },
        bank: Math.sin(t * 0.4) * 0.15,
      });
    } else {
      const p = v.group.position;
      const dir = normalize({ x: -p.x, y: -p.y, z: -p.z });
      v.update(dt, t, { dir, bank: 0 });
    }
  }
}

// ---------------------------------------------------------------------------
// 开局 / 退出
// ---------------------------------------------------------------------------

function disposeGameViews() {
  for (const v of app.views.values()) {
    world.scene.remove(v.group);
    if (v.labelSprite) world.scene.remove(v.labelSprite);
    v.dispose();
  }
  app.views.clear();
  for (const b of app.ballViews.values()) {
    world.scene.remove(b.group);
    b.dispose();
  }
  app.ballViews.clear();
}

function startMatch() {
  audio.init();
  document.activeElement?.blur?.();

  disposeGameViews();
  disposeMenuViews();

  const seed = (Math.random() * 1e9) | 0;
  const playerRole = choices.get('role') || ROLE.SWALLOW;
  const difficulty = choices.get('difficulty') || 'normal';
  const aimMode = choices.get('aim') || 'free';
  const state = createMatchState({ seed, playerRole });
  const aiRole = otherRole(playerRole);

  app.state = state;
  app.playerRole = playerRole;
  app.difficulty = difficulty;
  app.aimMode = aimMode;
  app.mode = 'game';
  app.paused = false;
  app.resultDelay = 0;
  app.resultScheduled = false;
  app.resultShown = false;
  app.events = [];
  app.lockSlot = aimMode === 'free' ? -1 : state.enemies[0].slot;
  app.aiMoves = state.enemies.map(() => ({ x: 0, y: 0, z: 0 }));

  app.ais = state.enemies.map((e, i) =>
    createAI(aiRole, difficulty, (seed + 101 * (i + 1)) >>> 0, {
      phase: 1.7 + i * 2.1,
      orbitAngle: (i % 2 === 0 ? 1 : -1) * AI_ORBIT.orbitAngle,
    })
  );

  // 玩家模型
  const pv = new BirdView(playerRole, { phase: 0.3 });
  world.scene.add(pv.group);
  app.views.set(state.player.slot, pv);

  // AI 模型
  state.enemies.forEach((e, i) => {
    const v = new BirdView(e.role, {
      accent: ENEMY_ACCENTS[i],
      label: `敌${i + 1}`,
      phase: 1.7 + i * 2.1,
    });
    world.scene.add(v.group);
    if (v.labelSprite) world.scene.add(v.labelSprite);
    app.views.set(e.slot, v);
  });

  // 先同步一次位置，避免第一帧模型全在原点
  input.resetView();
  input.clearAll();
  hud.damageFlash = 0;
  syncViews(0, true);

  vfx.reset();
  chase.reset();
  app.clock = new FixedStepClock();
  app.clock.reset(performance.now());

  UI.hideAll();
  btnPause.hidden = false;
  updateLockHint();
  audio.init();
  audio.startMusic('battle');
  input.requestLock();
}

function leaveToMenu() {
  disposeGameViews();
  app.mode = 'menu';
  app.paused = false;
  app.state = null;
  app.ais = [];
  app.events = [];
  app.resultScheduled = false;
  app.resultShown = false;
  app.resultDelay = 0;
  app.lockSlot = -1;
  vfx.reset();
  hud.clear();
  input.clearAll();
  btnPause.hidden = true;
  lockHint.hidden = true;
  if (document.pointerLockElement) document.exitPointerLock();
  chase.reset();
  buildMenuViews(choices.get('role') || ROLE.SWALLOW);
  UI.show('menu');
  audio.startMusic('menu');
}

function pauseGame() {
  if (app.mode !== 'game' || app.paused) return;
  if (!app.state || app.state.phase === SIM_PHASE.OVER) return;
  app.paused = true;
  UI.show('pause');
  lockHint.hidden = true;
  input.clearAll();
  if (document.pointerLockElement) document.exitPointerLock();
}

function resumeGame() {
  if (!app.paused) return;
  app.paused = false;
  UI.hideAll();
  app.clock.reset(performance.now());
  input.clearAll();
  input.requestLock();
  updateLockHint();
}

// ---------------------------------------------------------------------------
// 每 tick：收集输入 -> sim -> 事件
// ---------------------------------------------------------------------------

function tickGame() {
  const s = app.state;
  if (!s) return;

  const move = input.getMove();
  const freeAim = app.aimMode === 'free';
  // 自由锁定：把「视角水平方向上的远处一点」作为瞄准点，
  // sim 会朝这个点直线发射，不读取锁定目标。
  const aim = freeAim
    ? {
        x: s.player.pos.x + Math.sin(input.yaw) * 4000,
        y: WORLD_PLANE_Y,
        z: s.player.pos.z + Math.cos(input.yaw) * 4000,
      }
    : null;
  setInput(s, 0, {
    mx: move.x,
    my: move.y,
    mz: move.z,
    fire: input.firing,
    shield: input.shielding,
    targetSlot: freeAim ? -1 : app.lockSlot,
    aim,
  });

  s.enemies.forEach((e, i) => {
    const ai = app.ais[i];
    if (!ai) return;
    const out = aiThink(ai, s, e.slot, s.tick);
    app.aiMoves[i] = { x: out.mx, y: out.my, z: out.mz };
    setInput(s, e.slot, out);
  });

  step(s);
  const evs = drainEvents(s);
  if (evs.length) {
    for (const ev of evs) app.events.push(ev);
  }

  if (freeAim) {
    app.lockSlot = -1;
  } else {
    // 自动锁定：锁定目标被击落 → 自动换目标
    const locked = s.enemies.find((e) => e.slot === app.lockSlot && e.alive);
    if (!locked) {
      const alive = s.enemies.find((e) => e.alive);
      app.lockSlot = alive ? alive.slot : -1;
    }
  }
}

function cycleLock() {
  const s = app.state;
  if (!s) return;
  if (app.aimMode === 'free') {
    UI.toast('自由锁定：能量球沿准星方向直射，无需锁定目标', 1100);
    return;
  }
  const alive = s.enemies.filter((e) => e.alive);
  if (alive.length === 0) return;
  const idx = alive.findIndex((e) => e.slot === app.lockSlot);
  const next = alive[(idx + 1) % alive.length];
  app.lockSlot = next.slot;
  UI.toast(`锁定：敌${s.enemies.indexOf(next) + 1}`, 800);
}

// ---------------------------------------------------------------------------
// 事件 -> 特效 / 声音 / HUD
// ---------------------------------------------------------------------------

function slotRoleColor(slot) {
  const e = getEntityBySlot(app.state, slot);
  return e ? getRoleConfig(e.role).color : '#ffffff';
}

/** 能量球 / 枪口 / 穿壳涟漪按阵营取色（玩家青、AI 橙），与角色无关 */
function slotSideColor(slot) {
  const e = getEntityBySlot(app.state, slot);
  return e && e.side === SIDE.PLAYER ? BALL_COLORS.player : BALL_COLORS.enemy;
}

function slotRole(slot) {
  const e = getEntityBySlot(app.state, slot);
  return e ? e.role : null;
}

function consumeEvents() {
  if (!app.events.length) return;
  for (const ev of app.events) {
    switch (ev.k) {
      case EV.SHOOT: {
        vfx.muzzle(ev, slotSideColor(ev.a));
        audio.shoot(slotRole(ev.a));
        break;
      }
      case EV.HIT: {
        const color = slotRoleColor(ev.a);
        vfx.hit(ev, color);
        audio.hit();
        const view = app.views.get(ev.a);
        if (view) view.flash();
        if (ev.a === 0) {
          hud.flashDamage();
          chase.addShake(0.55);
        } else {
          chase.addShake(0.12);
        }
        break;
      }
      case EV.SHIELD_ON: {
        audio.shieldOn();
        break;
      }
      case EV.SHIELD_BLOCK: {
        const color = slotRoleColor(ev.a);
        vfx.shieldBlock(ev, color);
        audio.shieldBlock();
        const view = app.views.get(ev.a);
        if (view) view.flash();
        break;
      }
      case EV.BREAK: {
        const color = slotRoleColor(ev.a);
        vfx.shieldBreak(ev, color);
        audio.shieldBreak();
        chase.addShake(0.3);
        break;
      }
      case EV.DEATH: {
        const color = slotRoleColor(ev.a);
        vfx.explosion(ev, color);
        audio.explosion();
        chase.addShake(0.9);
        const view = app.views.get(ev.a);
        if (view) view.setAlive(false);
        break;
      }
      case EV.SHELL_CROSS: {
        vfx.ripple(ev, { x: ev.nx, y: ev.ny, z: ev.nz }, slotSideColor(ev.a));
        break;
      }
      case EV.COUNTDOWN: {
        audio.countdown(ev.a);
        break;
      }
      case EV.START: {
        audio.countdown(0);
        break;
      }
      default:
        break;
    }
  }
  app.events.length = 0;
}

// ---------------------------------------------------------------------------
// 渲染同步
// ---------------------------------------------------------------------------

function syncViews(dt, snap = false) {
  const s = app.state;
  if (!s) return;

  const player = s.player;
  const pview = app.views.get(player.slot);

  // 玩家朝向：
  //   自由锁定 → 始终面向准星方向（子弹也沿这个方向直射）；
  //   自动锁定 → 有水平移动方向就用移动方向，否则用视角的水平投影。
  const move = input.getMove();
  const mlen = Math.hypot(move.x, move.z);
  const viewDir = { x: Math.sin(input.yaw), y: 0, z: Math.cos(input.yaw) };
  let pdir;
  if (app.aimMode === 'free') {
    pdir = viewDir;
  } else if (mlen > 1e-4) {
    pdir = normalize(move);
  } else {
    const f = input.getForward();
    const fl = Math.hypot(f.x, f.z);
    pdir = fl > 1e-4 ? { x: f.x / fl, y: 0, z: f.z / fl } : viewDir;
  }
  const right = input.getRight();
  // 压翼幅度取「移动方向」的侧向分量：自由锁定面向准星时，侧移仍会压翼。
  const lat = mlen > 1e-4 ? (move.x * right.x + move.z * right.z) / mlen : 0;
  // 向屏幕右移动时向右压翼（模型局部 +X 是屏幕左，正滚转 = 右侧下沉）
  const bank = Math.max(-0.65, Math.min(0.65, lat * 0.55));

  if (pview) {
    pview.setPosition(player.pos);
    pview.setAlive(player.alive);
    pview.setShield(player.shieldState, player.shieldCharges);
    pview.update(snap ? 0.016 : dt, app.time, { dir: pdir, bank });
  }

  s.enemies.forEach((e, i) => {
    const v = app.views.get(e.slot);
    if (!v) return;
    v.setPosition(e.pos);
    v.setAlive(e.alive);
    v.setShield(e.shieldState, e.shieldCharges);
    const m = app.aiMoves[i] || { x: 0, y: 0, z: 0 };
    let dir = { x: m.x, y: 0, z: m.z };
    if (m.x * m.x + m.z * m.z < 1e-5) {
      dir = normalize({ x: player.pos.x - e.pos.x, y: 0, z: player.pos.z - e.pos.z });
    }
    v.update(snap ? 0.016 : dt, app.time, { dir, bank: 0 });
  });

  // 能量球
  const seen = new Set();
  for (const b of s.balls) {
    seen.add(b.id);
    let bv = app.ballViews.get(b.id);
    if (!bv) {
      const e = getEntityBySlot(s, b.owner);
      const cfg = getRoleConfig(e ? e.role : ROLE.SWALLOW);
      // 弹体大小仍按角色（燕子小球 / 老鹰大球），颜色按阵营（青 / 橙）
      const sideColor = b.ownerSide === SIDE.PLAYER ? BALL_COLORS.player : BALL_COLORS.enemy;
      bv = new BallView(sideColor, cfg.ballRadius);
      world.scene.add(bv.group);
      app.ballViews.set(b.id, bv);
    }
    bv.update(b.pos, b.vel);
  }
  for (const [id, bv] of app.ballViews) {
    if (seen.has(id)) continue;
    world.scene.remove(bv.group);
    bv.dispose();
    app.ballViews.delete(id);
  }
}

// ---------------------------------------------------------------------------
// 主循环
// ---------------------------------------------------------------------------

let lastFrame = performance.now();

function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.05, (now - lastFrame) / 1000);
  lastFrame = now;
  app.time += dt;

  if (input.consumeMute()) toggleMute();
  if (input.consumeEsc() && app.mode === 'game' && !app.paused && !input.locked) pauseGame();

  if (app.mode === 'menu') {
    updateMenu(dt);
    chase.updateMenu(dt, app.time);
    vfx.update(dt);
    world.render(chase.camera, dt, app.time);
    hud.clear();
    return;
  }

  const s = app.state;
  if (!s) return;

  if (!app.paused) {
    if (input.consumeTab()) cycleLock();
    const steps = app.clock.advance(now);
    for (let i = 0; i < steps; i++) tickGame();
    consumeEvents();
    updateLockHint();

    // 对局结束 → 延迟弹结算
    if (s.phase === SIM_PHASE.OVER && !app.resultScheduled) {
      app.resultScheduled = true;
      app.resultDelay = 1.4;
      lockHint.hidden = true;
      btnPause.hidden = true;
      if (document.pointerLockElement) document.exitPointerLock();
    }
  } else {
    input.consumeTab();
  }

  chase.update(dt, s.player.pos, getRoleConfig(s.player.role).radius, input.yaw, input.pitch);
  syncViews(dt);
  vfx.update(dt);
  hud.draw(s, {
    camera: chase.camera,
    lockSlot: app.aimMode === 'free' ? -1 : app.lockSlot,
    aimMode: app.aimMode,
    time: app.time,
    visible: true,
  });
  world.render(chase.camera, dt, app.time);

  if (app.resultDelay > 0) {
    app.resultDelay -= dt;
    if (app.resultDelay <= 0 && !app.resultShown) {
      app.resultShown = true;
      showMatchResult();
    }
  }
}

function showMatchResult() {
  const s = app.state;
  if (!s) return;
  const player = s.player;
  const cfg = getRoleConfig(player.role);
  const aiRole = otherRole(player.role);
  const shots = player.shots;
  const hits = player.hits;
  const acc = shots > 0 ? Math.round((hits / shots) * 100) : 0;

  let outcome = 'draw';
  let title = '平  局';
  let reason = '';

  if (s.winner === SIDE.PLAYER) {
    outcome = 'win';
    title = '胜  利';
    reason =
      s.reason === WIN_REASON.TIMEOUT
        ? '时间到，你的血量百分比占优'
        : `两只${ROLE_NAME[aiRole]}都被你击落了`;
  } else if (s.winner === SIDE.AI) {
    outcome = 'lose';
    title = '失  败';
    reason =
      s.reason === WIN_REASON.TIMEOUT
        ? '时间到，AI 方血量百分比占优'
        : `你的${ROLE_NAME[player.role]}被击落了`;
  } else {
    reason =
      s.reason === WIN_REASON.TIMEOUT
        ? '时间到，双方血量与护盾完全相同'
        : '双方同归于尽';
  }

  showResult({
    outcome,
    title,
    reason,
    stats: [
      { value: shots, label: '发射' },
      { value: hits, label: '命中' },
      { value: `${acc}%`, label: '命中率' },
    ],
  });
  btnPause.hidden = true;
  lockHint.hidden = true;

  if (outcome === 'win') audio.win();
  else if (outcome === 'lose') audio.lose();
  else audio.draw();
  audio.stopMusic();
}

// ---------------------------------------------------------------------------
// 界面事件
// ---------------------------------------------------------------------------

for (const el of document.querySelectorAll('[data-go]')) {
  el.addEventListener('click', () => {
    audio.init();
    UI.show(el.dataset.go);
  });
}

document.getElementById('btnStart')?.addEventListener('click', () => {
  startMatch();
});

document.getElementById('btnResume')?.addEventListener('click', () => {
  resumeGame();
});

document.getElementById('btnRestartPause')?.addEventListener('click', () => {
  startMatch();
});

document.getElementById('btnMenuPause')?.addEventListener('click', () => {
  leaveToMenu();
});

document.getElementById('btnRematch')?.addEventListener('click', () => {
  startMatch();
});

document.getElementById('btnMenuResult')?.addEventListener('click', () => {
  leaveToMenu();
});

btnPause?.addEventListener('click', () => {
  if (input.locked) document.exitPointerLock();
  pauseGame();
});

let muted = false;
function toggleMute() {
  muted = !muted;
  audio.init();
  audio.setMuted(muted);
  if (btnMute) {
    btnMute.textContent = muted ? '🔇' : '♪';
    btnMute.classList.toggle('muted', muted);
  }
}
btnMute?.addEventListener('click', () => {
  toggleMute();
  btnMute.blur();
});

choices.onChange((name, value) => {
  if (name === 'role') {
    updateEnemyHint(value);
    if (app.mode === 'menu') buildMenuViews(value);
  } else if (name === 'aim') {
    updateAimHint(value);
  }
});

// ---------------------------------------------------------------------------
// 指针锁定 / 窗口事件
// ---------------------------------------------------------------------------

input.onLockChange = (locked) => {
  updateLockHint();
  if (!locked && app.mode === 'game' && !app.paused && app.state && app.state.phase !== SIM_PHASE.OVER && !app.resultScheduled) {
    pauseGame();
  }
};

function updateLockHint() {
  if (!lockHint) return;
  const show =
    app.mode === 'game' &&
    !app.paused &&
    app.state &&
    app.state.phase !== SIM_PHASE.OVER &&
    !input.locked;
  lockHint.hidden = !show;
}

canvas.addEventListener('click', () => {
  if (app.mode === 'game' && !app.paused && !input.locked) {
    audio.init();
    input.requestLock();
  }
});

window.addEventListener('resize', () => {
  world.resize();
  hud.resize();
  chase.setAspect(window.innerWidth / window.innerHeight);
});

window.addEventListener('blur', () => {
  input.clearAll();
  if (app.mode === 'game' && !app.paused && app.state && app.state.phase !== SIM_PHASE.OVER) {
    pauseGame();
  }
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  const now = performance.now();
  lastFrame = now;
  app.clock.reset(now);
  audio.resume();
  updateLockHint();
});

// 音频必须在用户手势里初始化
function unlockAudio() {
  audio.init();
  if (app.mode === 'menu') audio.startMusic('menu');
}
window.addEventListener('pointerdown', unlockAudio, { once: true });
window.addEventListener('keydown', unlockAudio, { once: true });

// ---------------------------------------------------------------------------
// 启动
// ---------------------------------------------------------------------------

input.attach();
updateEnemyHint(choices.get('role') || ROLE.SWALLOW);
updateAimHint(choices.get('aim') || 'free');
buildMenuViews(choices.get('role') || ROLE.SWALLOW);
UI.show('menu');
audio.startMusic('menu');
requestAnimationFrame(frame);

window.__ysy2Booted = true;
window.__ysy2 = {
  app,
  world,
  chase,
  hud,
  input,
  audio,
  vfx,
  startMatch,
  leaveToMenu,
  pauseGame,
  resumeGame,
};
