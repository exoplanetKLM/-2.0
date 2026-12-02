/**
 * 3D AI 决策 —— 只输出与人类完全相同的输入结构，绝不直接修改 state。
 *
 * 设计沿用 1.0 的骨架：
 *   · 延迟感知（reactionMs 之前的世界）；
 *   · 每 24 tick 掷一次「要不要躲」，躲避承诺避免抖动；
 *   · 躲不掉 / 不想躲 → 在命中前 shieldWindowMs 开盾；
 *   · 瞄准误差 + 开火纪律（误差长度 <= fireTolerance 才开火）；
 *   · mulberry32 确定性随机。
 *
 * 3D 化的关键改动：
 *   · 威胁检测用「球到 AI 的最近接近点」而不是纵向距离；
 *   · 躲避方向是球面切向，且会计算沿该方向到内外边界的剩余空间；
 *   · 无威胁时绕球壳外层巡航，两个 AI 占据不同轨道相位并互相排斥；
 *   · 瞄准点通过 input.aim 传给 sim（含提前量与随机误差）。
 */

import {
  AI_DIFFICULTY,
  AI_ORBIT,
  SHELL,
  WORLD_PLANE_Y,
  getRoleConfig,
  getInnerBound,
  getAiMinRadius,
  getAiMaxRadius,
} from './config.js';
import { SIDE, SHIELD_STATE } from './constants.js';
import {
  clamp,
  normalize,
  add,
  sub,
  scale,
  dot,
  len,
  lenSq,
  dist,
  cross,
  projectTangent,
  roomAlong,
  randomPlaneOffset,
  degToRad,
  mulberry32,
} from './math3d.js';
import { getEntityBySlot } from './sim.js';

const HISTORY_MAX = 60; // 覆盖最慢难度的反应延迟（585ms ≈ 35 tick，上限 60 tick ≈ 1s）
const THREAT_HORIZON_SEC = 1.6;
const TYPICAL_DISTANCE = 700; // 球壳内玩家到外层 AI 的典型距离；把误差角换算成世界单位
const DODGE_COMMIT_TICKS = 24;
const AIM_REROLL_MIN = 30;
const AIM_REROLL_RANGE = 45;

export function createAI(role, difficultyKey, seed = 1, opts = {}) {
  const d = AI_DIFFICULTY[difficultyKey] || AI_DIFFICULTY.normal;
  const cfg = getRoleConfig(role);
  return {
    role,
    d,
    cfg,
    reactionTicks: Math.max(1, Math.round((d.reactionMs / 1000) * 60)),
    aimNoise: Math.tan(degToRad(d.aimErrorDeg)) * TYPICAL_DISTANCE,
    history: [],
    rng: mulberry32(seed),
    phase: opts.phase ?? 0,
    orbitAngle: opts.orbitAngle ?? 0,

    dodgeDir: { x: 0, y: 0, z: 0 },
    dodgeUntilTick: 0,
    wantShield: false,

    aimOffset: { x: 0, y: 0, z: 0 },
    aimOffsetUntilTick: 0,

    shieldToggle: false,
  };
}

/**
 * @returns {{mx:number,my:number,mz:number,fire:boolean,shield:boolean,targetSlot:number,aim:object|null}}
 */
export function aiThink(ai, state, slot, nowTick) {
  const me = getEntityBySlot(state, slot);
  const zero = { mx: 0, my: 0, mz: 0, fire: false, shield: false, targetSlot: -1, aim: null };
  if (!me || !me.alive) return zero;

  // ---- 1) 选目标 ---------------------------------------------------------
  let foe = null;
  if (me.side === SIDE.PLAYER) {
    let best = null;
    let bestD = Infinity;
    for (const e of state.enemies) {
      if (!e.alive) continue;
      const d = len(sub(e.pos, me.pos));
      if (d < bestD) {
        bestD = d;
        best = e;
      }
    }
    foe = best;
  } else {
    foe = state.player.alive ? state.player : null;
  }
  if (!foe) return zero;

  let other = null;
  if (me.side === SIDE.AI) {
    other = state.enemies.find((e) => e.slot !== slot && e.alive) || null;
  }

  // ---- 2) 记录这一帧的真实世界 -------------------------------------------
  const entry = {
    tick: nowTick,
    me: { x: me.pos.x, y: me.pos.y, z: me.pos.z },
    foe: { x: foe.pos.x, y: foe.pos.y, z: foe.pos.z },
    foeRole: foe.role,
    foeVel: { x: 0, y: 0, z: 0 },
    other: other ? { x: other.pos.x, y: other.pos.y, z: other.pos.z } : null,
    balls: state.balls.map((b) => ({
      x: b.pos.x,
      y: b.pos.y,
      z: b.pos.z,
      vx: b.vel.x,
      vy: b.vel.y,
      vz: b.vel.z,
      r: b.r,
      ownerSlot: b.owner,
      ownerSide: b.ownerSide,
    })),
  };
  ai.history.push(entry);
  if (ai.history.length > HISTORY_MAX) ai.history.shift();

  // ---- 3) 只看 reactionTicks 之前的世界 ----------------------------------
  const idx = Math.max(0, ai.history.length - 1 - ai.reactionTicks);
  const past = ai.history[idx];
  const prev = ai.history[Math.max(0, idx - 6)];
  const dtSec = (past.tick - prev.tick) / 60;
  if (dtSec > 0) {
    const v = {
      x: (past.foe.x - prev.foe.x) / dtSec,
      y: (past.foe.y - prev.foe.y) / dtSec,
      z: (past.foe.z - prev.foe.z) / dtSec,
    };
    const vl = len(v);
    past.foeVel = vl > 400 ? scale(v, 400 / vl) : v;
  }

  const cfg = getRoleConfig(me.role);
  const myRadius = cfg.radius;

  // ---- 4) 威胁评估 ------------------------------------------------------
  const threat = findThreat(ai, past, cfg, me.side);
  let move = zero;
  let wantShield = false;

  if (threat) {
    // 新的躲避决策：掷 dodgeSkill，之后 24 tick 内坚持这个方向
    if (nowTick > ai.dodgeUntilTick) {
      ai.dodgeUntilTick = nowTick + DODGE_COMMIT_TICKS;
      const trying = ai.rng() < ai.d.dodgeSkill;
      ai.dodgeDir = trying ? threat.dodgeDir : { x: 0, y: 0, z: 0 };
      ai.wantShield = !trying || threat.unavoidable;
    }
    wantShield = ai.wantShield;
    if (lenSq(ai.dodgeDir) > 1e-6) {
      move = { mx: ai.dodgeDir.x, my: ai.dodgeDir.y, mz: ai.dodgeDir.z };
    } else {
      move = cruise(ai, past, me, nowTick);
    }
  } else {
    ai.dodgeDir = { x: 0, y: 0, z: 0 };
    ai.wantShield = false;
    move = cruise(ai, past, me, nowTick);
  }

  // ---- 5) 瞄准 ----------------------------------------------------------
  if (nowTick > ai.aimOffsetUntilTick) {
    ai.aimOffsetUntilTick =
      nowTick + Math.round(AIM_REROLL_MIN + ai.rng() * AIM_REROLL_RANGE);
    // 瞄准误差只在水平面内，保证所有能量球也沿同一水平面飞行
    ai.aimOffset = randomPlaneOffset(ai.rng, ai.aimNoise);
  }

  const foeRadius = getRoleConfig(past.foeRole).radius;
  const fireTolerance = (cfg.ballRadius + foeRadius) * (0.45 + 0.55 * ai.d.fireDiscipline);
  const aimOffsetLen = len(ai.aimOffset);

  let ax = past.foe.x + ai.aimOffset.x;
  const ay = WORLD_PLANE_Y;
  let az = past.foe.z + ai.aimOffset.z;
  if (ai.d.lead) {
    const flight = dist(past.me, past.foe) / Math.max(1, cfg.ballSpeed);
    ax += past.foeVel.x * flight;
    az += past.foeVel.z * flight;
  }

  // 躲避优先于瞄准；误差太大时守纪律不开火
  const canFire = !threat && aimOffsetLen <= fireTolerance;

  // ---- 6) 护盾（sim 是边沿触发，这里做双 tick 脉冲）-----------------------
  let shieldOn = false;
  if (wantShield && threat && threat.hitInMs <= ai.d.shieldWindowMs && me.shieldState === SHIELD_STATE.READY && me.shieldCharges > 0) {
    ai.shieldToggle = !ai.shieldToggle;
    shieldOn = ai.shieldToggle;
  } else {
    ai.shieldToggle = false;
  }

  return {
    mx: move.mx,
    my: 0, // 所有角色只能在同一水平面移动
    mz: move.mz,
    fire: canFire,
    shield: shieldOn,
    targetSlot: foe.slot,
    aim: { x: ax, y: ay, z: az },
  };
}

// ---------------------------------------------------------------------------
// 威胁检测 / 躲避
// ---------------------------------------------------------------------------

/**
 * 找出最有威胁的一颗来袭能量球。
 * @returns {{hitInMs:number, dodgeDir:object, unavoidable:boolean} | null}
 */
function findThreat(ai, past, cfg, mySide) {
  const myR = cfg.radius;
  // 玩家在球壳内、AI 在外层，两者的可移动边界完全不同（都在水平面上）
  const inside = mySide === SIDE.PLAYER;
  const minR = inside ? 0 : getAiMinRadius(cfg.role);
  const maxR = inside ? getInnerBound(cfg.role) : getAiMaxRadius();
  const meR = Math.hypot(past.me.x, past.me.z);
  const n = meR > 1e-6 ? { x: past.me.x / meR, y: 0, z: past.me.z / meR } : { x: 0, y: 0, z: 1 };

  let worst = null;

  for (const b of past.balls) {
    if (b.ownerSide === mySide) continue; // 友方弹道不会伤到我

    const rel = sub(past.me, { x: b.x, y: b.y, z: b.z });
    const v = { x: b.vx, y: b.vy, z: b.vz };
    const vv = lenSq(v);
    if (vv < 1e-6) continue;

    const tSec = clamp(-dot(rel, v) / vv, 0, THREAT_HORIZON_SEC);
    const q = add({ x: b.x, y: b.y, z: b.z }, scale(v, tSec));
    const d = dist(past.me, q);
    const need = b.r + myR + 8;
    if (d >= need) continue;

    // 躲避只能在水平面内：取「最近点 → 我」在平面上的投影
    let perp = { x: past.me.x - q.x, y: 0, z: past.me.z - q.z };
    const perpLen = Math.hypot(perp.x, perp.z);
    if (perpLen > 1e-6) {
      perp.x /= perpLen;
      perp.z /= perpLen;
    } else {
      const vh = Math.hypot(v.x, v.z);
      perp =
        vh > 1e-6
          ? { x: -v.z / vh, y: 0, z: v.x / vh }
          : { x: 0, y: 0, z: 1 };
    }

    // 在平面的圆边界内取切向；切向太弱就用向外径向
    let tangent = projectTangent(perp, n);
    tangent.y = 0;
    if (Math.hypot(tangent.x, tangent.z) < 0.3) tangent = n;
    tangent = normalize(tangent);

    const needDist = Math.max(0, need - d);
    const candidates = [tangent, scale(tangent, -1), n];
    let bestDir = tangent;
    let bestAvail = -Infinity;
    let feasible = false;
    for (const dir of candidates) {
      const room = roomAlong(past.me, dir, minR, maxR);
      const avail = Math.min(cfg.moveSpeed * tSec, room);
      if (avail > bestAvail) {
        bestAvail = avail;
        bestDir = dir;
      }
      if (avail >= needDist) {
        feasible = true;
        bestDir = dir;
        bestAvail = avail;
        break;
      }
    }

    if (!worst || tSec < worst.tSec) {
      worst = {
        tSec,
        dodgeDir: bestDir,
        unavoidable: !feasible,
      };
    }
  }

  if (!worst) return null;
  return { hitInMs: worst.tSec * 1000, dodgeDir: worst.dodgeDir, unavoidable: worst.unavoidable };
}

// ---------------------------------------------------------------------------
// 无威胁时的巡航
// ---------------------------------------------------------------------------

function cruise(ai, past, me, nowTick) {
  if (me.side === SIDE.PLAYER) return cruiseInside(ai, past, me, nowTick);
  return cruiseOutside(ai, past, me, nowTick);
}

/** 玩家位在球壳内：绕着球心慢速水平巡航，保持移动（smoke 测试也会用到） */
function cruiseInside(ai, past, me, nowTick) {
  const r = Math.hypot(past.me.x, past.me.z);
  const u = r > 40 ? { x: past.me.x / r, y: 0, z: past.me.z / r } : { x: 0, y: 0, z: 1 };
  const right = normalize(cross({ x: 0, y: 1, z: 0 }, u));
  const outward = Math.sin(nowTick * 0.007 + ai.phase) * 0.25;
  const dir = normalize(add(scale(right, 1), scale(u, outward)));
  return { mx: dir.x, my: 0, mz: dir.z };
}

/** AI 在球壳外：在水平面上巡航到玩家方向 ± orbitAngle 的外环点 */
function cruiseOutside(ai, past, me, nowTick) {
  // 玩家在球心附近时「他的径向方向」没有意义；用初始 +Z 作为共同锚点，
  // 两只 AI 会分别停在玩家视野两侧，而不是各绕各的。
  const foeR = Math.hypot(past.foe.x, past.foe.z);
  const u = foeR > 80 ? { x: past.foe.x / foeR, y: 0, z: past.foe.z / foeR } : { x: 0, y: 0, z: 1 };
  const ref = { x: 0, y: 1, z: 0 };
  const t1 = normalize(cross(ref, u));

  const wander = Math.sin(nowTick * 0.01 + ai.phase) * 0.22 * ai.d.idleJitter;
  const ang = ai.orbitAngle + wander;
  const radial = add(scale(u, Math.cos(ang)), scale(t1, Math.sin(ang)));
  const desiredR = SHELL.radius + AI_ORBIT.standoff;
  const desired = scale(normalize(radial), desiredR);

  let dir = normalize(sub(desired, past.me));
  const r = Math.hypot(past.me.x, past.me.z);
  const outward = r > 1e-6 ? { x: past.me.x / r, y: 0, z: past.me.z / r } : { x: 0, y: 0, z: 1 };

  // 太贴壳 → 往外推；跑太远 → 往回收
  const minR = getAiMinRadius(ai.role);
  if (r < minR + 60) dir = add(dir, scale(outward, 0.9));
  if (r > SHELL.radius + AI_ORBIT.softMax) dir = add(dir, scale(outward, -1.1));

  // 另一个 AI 太近 → 沿切向分开
  if (past.other) {
    const away = sub(past.me, past.other);
    away.y = 0;
    const d = Math.hypot(away.x, away.z);
    if (d < AI_ORBIT.separation && d > 1e-6) {
      const sep = projectTangent({ x: away.x / d, y: 0, z: away.z / d }, outward);
      dir = add(dir, scale(normalize(sep), 1.4));
    }
  }

  // 即使已经到了目标点也保持一点切向漂移，免得站着挨打
  dir = add(dir, scale(t1, 0.12 * Math.sin(nowTick * 0.013 + ai.phase)));

  const out = { x: dir.x, y: 0, z: dir.z };
  const outLen = Math.hypot(out.x, out.z);
  if (outLen < 1e-6) {
    return { mx: t1.x, my: 0, mz: t1.z };
  }
  out.x /= outLen;
  out.z /= outLen;
  return { mx: out.x, my: 0, mz: out.z };
}
