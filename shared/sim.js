/**
 * 《燕双鹰 2.0》3D 战斗模拟核心 —— 整个项目的支点。
 *
 * 纯函数、确定性、定步长 60Hz。铁律：
 *   1. 禁止 window / document / process / fs 等宿主 API；
 *   2. 禁止 Math.random()、Date.now() —— 用 state.rng；
 *   3. 相同输入 + 相同 seed → 完全相同的结果。
 *
 * 世界模型：
 *   · 玩家（slot 0）被关在球壳内部 |p| <= 内表面 - 世界视觉半径；
 *   · 两个 AI（slot 1、2）在球壳外部的环带里 |p| >= 外表面 + 世界视觉半径；
 *   · 身体不能穿过球壳，能量球可以双向穿过（穿壳只发事件，不做碰撞）。
 */

import {
  SHELL,
  AI_ORBIT,
  AI_SPAWN_DIRS,
  ENEMY_COUNT,
  MATCH,
  SHIELD,
  BALL_RULES,
  ROLE,
  PLAYER_SLOT,
  PLAYER_SPAWN,
  WORLD_PLANE_Y,
  getRoleConfig,
  otherRole,
  getInnerBound,
  getAiMinRadius,
  getAiMaxRadius,
} from './config.js';
import {
  normalize,
  add,
  scale,
  len,
  lenSq,
  segmentPointDistSq,
  mulberry32,
} from './math3d.js';
import { EV, SHIELD_STATE, SIDE, SIM_PHASE, WIN_REASON } from './constants.js';
import { DT } from './clock.js';

const DT_MS = DT * 1000;

/*
 * 穿透说明：球 vs 角色的命中使用扫掠检测（segmentPointDistSq 对
 * 「上一 tick 位置 → 本 tick 位置」的整段线段求距离），因此单 tick 位移
 * 大于碰撞半径和也不会穿过目标。旧的“位移必须小于半径和”断言已移除：
 * 它会误把「燕子球 + 燕子」这种只可能友伤的配对算进最小值。
 */

// ---------------------------------------------------------------------------
// 状态构造
// ---------------------------------------------------------------------------

export function makeInput() {
  return {
    mx: 0,
    my: 0,
    mz: 0,
    fire: false,
    shield: false,
    targetSlot: -1,
    /**
     * 世界坐标瞄准点；null = 由 sim 自动瞄准锁定目标中心（玩家自动锁定）。
     * 玩家自由锁定会填正前方远处的水平点，AI 会填带提前量 / 误差的点。
     */
    aim: null,
  };
}

/**
 * @param {object} opts
 * @param {number} [opts.seed]
 * @param {string} opts.playerRole 玩家操控的角色
 * @param {number} [opts.timeLimitSec]
 */
export function createMatchState({
  seed = 1,
  playerRole = ROLE.SWALLOW,
  timeLimitSec = MATCH.timeLimitSec,
} = {}) {
  const aiRole = otherRole(playerRole);
  const spawn = { x: PLAYER_SPAWN.x, y: WORLD_PLANE_Y, z: PLAYER_SPAWN.z };

  const enemies = [];
  for (let i = 0; i < ENEMY_COUNT; i++) {
    const dir = AI_SPAWN_DIRS[i % AI_SPAWN_DIRS.length];
    const r = SHELL.radius + AI_ORBIT.standoff;
    enemies.push(
      createEntity({
        slot: PLAYER_SLOT + 1 + i,
        role: aiRole,
        side: SIDE.AI,
        pos: { x: dir.x * r, y: WORLD_PLANE_Y, z: dir.z * r },
      })
    );
  }

  return {
    tick: 0,
    startTick: 0,
    seed: seed >>> 0,
    rng: mulberry32(seed),
    phase: SIM_PHASE.COUNTDOWN,
    countdownTicks: MATCH.countdownTicks,
    timeLimitTicks: Math.max(1, Math.round(timeLimitSec * 60)),
    player: createEntity({
      slot: PLAYER_SLOT,
      role: playerRole,
      side: SIDE.PLAYER,
      pos: spawn,
    }),
    enemies,
    balls: [],
    nextBallId: 1,
    events: [],
    winner: null,
    reason: null,
  };
}

export function createEntity({ slot, role, side, pos }) {
  const cfg = getRoleConfig(role);
  return {
    slot,
    role,
    side,
    alive: true,
    pos: { x: pos.x, y: pos.y, z: pos.z },
    input: makeInput(),
    prevShield: false,
    fireCd: 0,
    hp: cfg.maxHp,
    maxHp: cfg.maxHp,
    shieldState: SHIELD_STATE.READY,
    shieldCharges: cfg.shieldCharges,
    shieldRemain: 0,
    shieldCdRemain: 0,
    shots: 0,
    hits: 0,
  };
}

export function getEntityBySlot(state, slot) {
  if (slot === state.player.slot) return state.player;
  return state.enemies.find((e) => e.slot === slot) || null;
}

export function allEntities(state) {
  return [state.player, ...state.enemies];
}

export function aliveEnemies(state) {
  return state.enemies.filter((e) => e.alive);
}

// ---------------------------------------------------------------------------
// 输入 / 事件
// ---------------------------------------------------------------------------

/** 任何输入源（键盘、AI）都只能通过这里写入 */
export function setInput(state, slot, input) {
  const p = getEntityBySlot(state, slot);
  if (!p) return;
  p.input.mx = Number(input?.mx) || 0;
  p.input.my = Number(input?.my) || 0;
  p.input.mz = Number(input?.mz) || 0;
  p.input.fire = !!input?.fire;
  p.input.shield = !!input?.shield;
  p.input.targetSlot = Number.isInteger(input?.targetSlot) ? input.targetSlot : -1;
  const a = input?.aim;
  p.input.aim =
    a && Number.isFinite(a.x) && Number.isFinite(a.y) && Number.isFinite(a.z)
      ? { x: a.x, y: a.y, z: a.z }
      : null;
}

export function drainEvents(state) {
  const out = state.events;
  state.events = [];
  return out;
}

function addEvent(state, k, pos, a, extra) {
  const ev = {
    k,
    x: pos.x,
    y: pos.y,
    z: pos.z,
    a: a === undefined ? 0 : a,
    tick: state.tick,
  };
  if (extra) Object.assign(ev, extra);
  state.events.push(ev);
}

// ---------------------------------------------------------------------------
// 主循环
// ---------------------------------------------------------------------------

export function step(state, dt = DT) {
  if (state.phase === SIM_PHASE.OVER) return;

  state.tick++;
  state.events.length = 0;
  const dtMs = dt * 1000;

  // 倒计时：只走计时器，不处理任何输入 / 移动 / 开火
  if (state.phase === SIM_PHASE.COUNTDOWN) {
    const before = Math.ceil(state.countdownTicks / 60);
    if (state.countdownTicks === MATCH.countdownTicks) {
      addEvent(state, EV.COUNTDOWN, state.player.pos, 3);
    }
    state.countdownTicks--;
    const after = Math.ceil(state.countdownTicks / 60);
    if (after !== before && after > 0) {
      addEvent(state, EV.COUNTDOWN, state.player.pos, after);
    }
    if (state.countdownTicks <= 0) {
      state.countdownTicks = 0;
      state.phase = SIM_PHASE.PLAYING;
      state.startTick = state.tick;
      addEvent(state, EV.START, state.player.pos, 0);
    }
    return;
  }

  // 1) 计时器（开火冷却、护盾持续 / 冷却）
  for (const p of allEntities(state)) updateTimers(state, p, dtMs);

  // 2) 护盾按键（边沿触发：按住不放不会在冷却结束后自动重新开盾）
  for (const p of allEntities(state)) updateShieldKey(state, p);

  // 3) 开火
  for (const p of allEntities(state)) updateFiring(state, p);

  // 4) 移动积分 + 球壳钳制
  for (const p of allEntities(state)) updateMovement(state, p, dt);

  // 5) 能量球飞行 + 穿壳事件 + 出界 / 超时
  for (const b of state.balls) updateBall(state, b, dt);

  // 6) 球 vs 角色碰撞
  for (const b of state.balls) resolveBallHits(state, b);

  // 7) 清理死亡 / 出界 / 超时的球
  compactBalls(state);

  // 8) 胜负判定
  const result = checkWin(state);
  if (result) {
    state.phase = SIM_PHASE.OVER;
    state.winner = result.winner;
    state.reason = result.reason;
    addEvent(state, EV.WIN, state.player.pos, 0);
  }
}

function updateTimers(state, p, dtMs) {
  const cfg = getRoleConfig(p.role);

  if (p.fireCd > 0) p.fireCd -= dtMs;

  if (p.shieldState === SHIELD_STATE.ACTIVE) {
    p.shieldRemain -= dtMs;
    if (p.shieldRemain <= 0) {
      p.shieldRemain = 0;
      p.shieldState = SHIELD_STATE.COOLDOWN;
      p.shieldCdRemain = SHIELD.cooldownMs;
      addEvent(state, EV.SHIELD_END, p.pos, p.slot);
    }
  } else if (p.shieldState === SHIELD_STATE.COOLDOWN) {
    p.shieldCdRemain -= dtMs;
    if (p.shieldCdRemain <= 0) {
      p.shieldCdRemain = 0;
      p.shieldState = SHIELD_STATE.READY;
      p.shieldCharges = cfg.shieldCharges;
    }
  }
}

function updateShieldKey(state, p) {
  if (!p.alive) {
    p.prevShield = false;
    return;
  }
  const held = !!p.input.shield;
  if (held && !p.prevShield && p.shieldState === SHIELD_STATE.READY && p.shieldCharges > 0) {
    p.shieldState = SHIELD_STATE.ACTIVE;
    p.shieldRemain = SHIELD.durationMs;
    addEvent(state, EV.SHIELD_ON, p.pos, p.slot);
  }
  p.prevShield = held;
}

/** 玩家的锁定目标：优先 input.targetSlot，失效就退到第一个存活敌人 */
export function resolveTarget(state, p) {
  if (p.side === SIDE.PLAYER) {
    const wanted = state.enemies.find((e) => e.slot === p.input.targetSlot && e.alive);
    if (wanted) return wanted;
    return state.enemies.find((e) => e.alive) || null;
  }
  return state.player.alive ? state.player : null;
}

function updateFiring(state, p) {
  if (!p.alive || !p.input.fire || p.fireCd > 0) return;

  // aim 为空 = 自动锁定：必须有存活目标，朝目标中心发射；
  // aim 有值 = 瞄准指定点（AI 的提前量 / 玩家自由锁定的正前方远点），
  // 此时不依赖锁定目标，子弹严格沿这个方向飞行。
  let aim = p.input.aim;
  if (!aim) {
    const target = resolveTarget(state, p);
    if (!target) return;
    aim = target.pos;
  }

  const cfg = getRoleConfig(p.role);
  const dir = normalize({
    x: aim.x - p.pos.x,
    y: aim.y - p.pos.y,
    z: aim.z - p.pos.z,
  });
  if (lenSq(dir) < 1e-8) return;

  const spawn = add(p.pos, scale(dir, cfg.radius + cfg.ballRadius + 2));
  state.balls.push({
    id: state.nextBallId++,
    owner: p.slot,
    ownerSide: p.side,
    pos: { x: spawn.x, y: spawn.y, z: spawn.z },
    prevPos: { x: spawn.x, y: spawn.y, z: spawn.z },
    vel: { x: dir.x * cfg.ballSpeed, y: dir.y * cfg.ballSpeed, z: dir.z * cfg.ballSpeed },
    r: cfg.ballRadius,
    dmg: cfg.damage,
    bornTick: state.tick,
    dead: false,
  });

  // 保留冷却溢出：此刻 p.fireCd <= 0，累加而不是重置，才能让
  // 60Hz 下的平均射速精确等于配置值（2.25 发/秒 = 26.667 tick，
  // 直接重置会被量化成 27 tick；老鹰的浮点残差也会落到 41 tick）。
  p.fireCd += cfg.fireCdMs;
  p.shots++;
  addEvent(state, EV.SHOOT, spawn, p.slot);
}

function updateMovement(state, p, dt) {
  if (!p.alive) return;

  const cfg = getRoleConfig(p.role);
  // 所有角色只在同一水平面内移动：忽略 my，只取 x/z 方向
  const mx = p.input.mx;
  const mz = p.input.mz;
  const l2 = mx * mx + mz * mz;
  if (l2 > 1e-9) {
    const l = Math.sqrt(l2);
    p.pos.x += (mx / l) * cfg.moveSpeed * dt;
    p.pos.z += (mz / l) * cfg.moveSpeed * dt;
  }
  p.pos.y = WORLD_PLANE_Y;

  // 钳制而不是碰撞回退：回退会在贴壳时抖动、高速下会穿透
  if (p.side === SIDE.PLAYER) {
    const bound = getInnerBound(p.role);
    const r = Math.hypot(p.pos.x, p.pos.z);
    if (r > bound) {
      const n = r > 1e-9 ? { x: p.pos.x / r, y: 0, z: p.pos.z / r } : { x: 0, y: 0, z: 1 };
      p.pos.x = n.x * bound;
      p.pos.z = n.z * bound;
    }
  } else {
    const minR = getAiMinRadius(p.role);
    const maxR = getAiMaxRadius();
    const r = Math.hypot(p.pos.x, p.pos.z);
    if (r < minR) {
      const n = r > 1e-9 ? { x: p.pos.x / r, y: 0, z: p.pos.z / r } : { x: 0, y: 0, z: 1 };
      p.pos.x = n.x * minR;
      p.pos.z = n.z * minR;
    } else if (r > maxR) {
      const s = maxR / r;
      p.pos.x *= s;
      p.pos.z *= s;
    }
  }
  p.pos.y = WORLD_PLANE_Y;
}

function updateBall(state, b, dt) {
  b.prevPos.x = b.pos.x;
  b.prevPos.y = b.pos.y;
  b.prevPos.z = b.pos.z;
  b.pos.x += b.vel.x * dt;
  b.pos.y += b.vel.y * dt;
  b.pos.z += b.vel.z * dt;

  const r0 = len(b.prevPos);
  const r1 = len(b.pos);
  if ((r0 < SHELL.radius && r1 >= SHELL.radius) || (r0 >= SHELL.radius && r1 < SHELL.radius)) {
    // 线性插值出穿壳点，交给渲染层画涟漪
    const t = Math.abs(SHELL.radius - r0) / Math.max(1e-6, Math.abs(r1 - r0));
    const px = b.prevPos.x + (b.pos.x - b.prevPos.x) * t;
    const py = b.prevPos.y + (b.pos.y - b.prevPos.y) * t;
    const pz = b.prevPos.z + (b.pos.z - b.prevPos.z) * t;
    const n = normalize({ x: px, y: py, z: pz });
    addEvent(state, EV.SHELL_CROSS, { x: px, y: py, z: pz }, b.owner, {
      nx: n.x,
      ny: n.y,
      nz: n.z,
    });
  }

  if (r1 > BALL_RULES.outRadius) {
    b.dead = true;
    return;
  }
  if (state.tick - b.bornTick > Math.round(BALL_RULES.lifetimeMs / DT_MS)) {
    b.dead = true;
  }
}

function resolveBallHits(state, b) {
  if (b.dead) return;

  const targets =
    b.ownerSide === SIDE.PLAYER ? state.enemies.filter((e) => e.alive) : state.player.alive ? [state.player] : [];

  for (const target of targets) {
    if (b.dead) return;
    const cfg = getRoleConfig(target.role);
    const hitDist = b.r + cfg.radius;
    // 扫掠检测：球的上一帧位置 -> 本帧位置，避免高速球在两帧之间穿过目标
    if (segmentPointDistSq(b.prevPos, b.pos, target.pos) > hitDist * hitDist) continue;

    b.dead = true;
    const owner = getEntityBySlot(state, b.owner);
    if (owner) owner.hits++;

    // 先扣护盾层数，护盾碎了才轮到扣血
    if (target.shieldState === SHIELD_STATE.ACTIVE && target.shieldCharges > 0) {
      target.shieldCharges--;
      if (target.shieldCharges <= 0) {
        target.shieldState = SHIELD_STATE.COOLDOWN;
        target.shieldCdRemain = SHIELD.cooldownMs;
        addEvent(state, EV.BREAK, target.pos, target.slot);
      } else {
        addEvent(state, EV.SHIELD_BLOCK, target.pos, target.slot);
      }
      return;
    }

    target.hp -= b.dmg;
    addEvent(state, EV.HIT, target.pos, target.slot);
    if (target.hp <= 0) {
      target.hp = 0;
      target.alive = false;
      addEvent(state, EV.DEATH, target.pos, target.slot);
    }
    return;
  }
}

function compactBalls(state) {
  const balls = state.balls;
  let w = 0;
  for (let i = 0; i < balls.length; i++) {
    const b = balls[i];
    if (b.dead) continue;
    balls[w++] = b;
  }
  balls.length = w;
  if (balls.length > BALL_RULES.maxBalls) {
    balls.splice(0, balls.length - BALL_RULES.maxBalls);
  }
}

// ---------------------------------------------------------------------------
// 胜负判定
// ---------------------------------------------------------------------------

export function checkWin(state) {
  const playerDead = state.player.hp <= 0;
  const enemiesDead = state.enemies.every((e) => e.hp <= 0);

  if (playerDead && enemiesDead) return { winner: SIDE.DRAW, reason: WIN_REASON.HP };
  if (playerDead) return { winner: SIDE.AI, reason: WIN_REASON.HP };
  if (enemiesDead) return { winner: SIDE.PLAYER, reason: WIN_REASON.HP };

  if (state.tick - state.startTick < state.timeLimitTicks) return null;

  // 超时：先比血量百分比（玩家和 AI 的等级可能不同，绝不能比绝对值）
  const pPct = state.player.hp / state.player.maxHp;
  const aiHp = state.enemies.reduce((s, e) => s + Math.max(0, e.hp), 0);
  const aiMax = state.enemies.reduce((s, e) => s + e.maxHp, 0);
  const aiPct = aiMax > 0 ? aiHp / aiMax : 0;

  if (pPct !== aiPct) {
    return { winner: pPct > aiPct ? SIDE.PLAYER : SIDE.AI, reason: WIN_REASON.TIMEOUT };
  }

  const pShield = state.player.shieldCharges;
  const aiShield = state.enemies.reduce((s, e) => s + Math.max(0, e.shieldCharges), 0);
  if (pShield !== aiShield) {
    return { winner: pShield > aiShield ? SIDE.PLAYER : SIDE.AI, reason: WIN_REASON.TIMEOUT };
  }

  return { winner: SIDE.DRAW, reason: WIN_REASON.TIMEOUT };
}

/** 剩余时间（毫秒），HUD 用 */
export function remainingMs(state) {
  if (state.phase === SIM_PHASE.COUNTDOWN) return state.timeLimitTicks * DT_MS;
  const left = state.timeLimitTicks - (state.tick - state.startTick);
  return Math.max(0, left * DT_MS);
}

/** 某个 slot 的视觉半径（HUD / 渲染用） */
export function entityRadius(entity) {
  return getRoleConfig(entity.role).radius;
}
