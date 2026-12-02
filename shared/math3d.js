/**
 * 纯数学工具 —— 3D 版，双端共用，禁止依赖任何宿主 API。
 *
 * 约定：三维向量一律用普通对象 { x, y, z }，不引入任何库，
 * 这样 sim.js / ai.js 可以在 Node 和浏览器里跑出完全一致的结果。
 */

export function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

export function lerp(a, b, t) {
  return a + (b - a) * t;
}

export function degToRad(deg) {
  return (deg * Math.PI) / 180;
}

export function add(a, b) {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

export function sub(a, b) {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

export function scale(a, s) {
  return { x: a.x * s, y: a.y * s, z: a.z * s };
}

export function dot(a, b) {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

export function cross(a, b) {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

export function lenSq(a) {
  return a.x * a.x + a.y * a.y + a.z * a.z;
}

export function len(a) {
  return Math.sqrt(lenSq(a));
}

export function distSq(a, b) {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  return dx * dx + dy * dy + dz * dz;
}

export function dist(a, b) {
  return Math.sqrt(distSq(a, b));
}

/** 向量归一化；零向量返回 {x:0,y:0,z:0} */
export function normalize(a) {
  const l = len(a);
  if (l < 1e-9) return { x: 0, y: 0, z: 0 };
  return { x: a.x / l, y: a.y / l, z: a.z / l };
}

/** 单位向量 a 在单位向量 b 上的切向投影：a - b·dot(a,b)（不重新归一化） */
export function projectTangent(a, normal) {
  const d = dot(a, normal);
  return { x: a.x - normal.x * d, y: a.y - normal.y * d, z: a.z - normal.z * d };
}

/**
 * 线段 p0→p1 到点 c 的最短距离的平方。
 * 能量球碰撞用它做扫掠检测：球的高速位移不会在两帧之间「穿过」角色。
 */
export function segmentPointDistSq(p0, p1, c) {
  const ab = sub(p1, p0);
  const ac = sub(c, p0);
  const abLen2 = lenSq(ab);
  let t = 0;
  if (abLen2 > 1e-12) t = clamp(dot(ac, ab) / abLen2, 0, 1);
  const q = add(p0, scale(ab, t));
  return distSq(q, c);
}

/**
 * 从 pos 沿单位方向 dir 还能走多远（不越过半径为 minR / maxR 的两个球面）。
 * AI 被夹在球壳外层，躲避时必须知道「这个方向有多少空间」。
 */
export function roomAlong(pos, dir, minR, maxR) {
  const d = dot(pos, dir);
  const p2 = lenSq(pos);
  let best = Infinity;

  // 向内：与 minR 球面的第一个交点
  if (d < 0) {
    const disc = d * d - (p2 - minR * minR);
    if (disc >= 0) {
      const t = -d - Math.sqrt(disc);
      if (t > 0) best = Math.min(best, t);
    }
  }
  // 向外：与 maxR 球面的交点
  if (d > 0) {
    const disc = d * d + (maxR * maxR - p2);
    if (disc >= 0) {
      const t = -d + Math.sqrt(disc);
      if (t > 0) best = Math.min(best, t);
    }
  }
  return best;
}

/** 球面上均匀分布的随机单位向量（确定性 rng） */
export function randomDirection(rng) {
  const z = rng() * 2 - 1;
  const phi = rng() * Math.PI * 2;
  const s = Math.sqrt(Math.max(0, 1 - z * z));
  return { x: s * Math.cos(phi), y: s * Math.sin(phi), z };
}

/** 在半径 radius 的球内均匀取一个随机向量（体积均匀） */
export function randomBallOffset(rng, radius) {
  const d = randomDirection(rng);
  const r = radius * Math.cbrt(rng());
  return { x: d.x * r, y: d.y * r, z: d.z * r };
}

/**
 * 水平面内的 AI 瞄准误差：方向随机、长度在 [0, radius] 均匀分布。
 * 这样「误差长度 <= fireTolerance」的概率是 tolerance/radius，
 * 与 1.0 的一维均匀瞄准误差完全同构；同时保证能量球也沿水平面飞行。
 */
export function randomPlaneOffset(rng, radius) {
  const a = rng() * Math.PI * 2;
  const r = rng() * radius;
  return { x: Math.cos(a) * r, y: 0, z: Math.sin(a) * r };
}

/** 取一个与 v 垂直的确定性向量；用于躲避方向退化时的兜底 */
export function perpendicular(rng, v) {
  const n = normalize(v);
  const ref = Math.abs(n.y) < 0.85 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
  let p = cross(n, ref);
  if (lenSq(p) < 1e-8) {
    const a = rng() * Math.PI * 2;
    p = { x: Math.cos(a), y: 0, z: Math.sin(a) };
  }
  return normalize(p);
}

/**
 * 确定性伪随机数生成器（mulberry32）—— sim / ai 里禁止 Math.random。
 */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 状态指纹（FNV-1a 变体），用于确定性自检 */
export function hashState(state) {
  let h = 0x811c9dc5;
  const mix = (n) => {
    const v = Math.round(n * 1000) | 0;
    h ^= v & 0xff;
    h = Math.imul(h, 0x01000193);
    h ^= (v >>> 8) & 0xff;
    h = Math.imul(h, 0x01000193);
    h ^= (v >>> 16) & 0xff;
    h = Math.imul(h, 0x01000193);
    h ^= (v >>> 24) & 0xff;
    h = Math.imul(h, 0x01000193);
  };

  const mixEntity = (p) => {
    mix(p.pos.x);
    mix(p.pos.y);
    mix(p.pos.z);
    mix(p.hp);
    mix(p.fireCd);
    mix(p.shieldState);
    mix(p.shieldCharges);
    mix(p.shieldRemain);
    mix(p.shieldCdRemain);
    mix(p.shots);
    mix(p.hits);
  };

  mix(state.tick);
  mix(state.phase === 'over' ? 1 : 0);
  mixEntity(state.player);
  for (const e of state.enemies) mixEntity(e);
  mix(state.balls.length);
  for (const b of state.balls) {
    mix(b.id);
    mix(b.pos.x);
    mix(b.pos.y);
    mix(b.pos.z);
    mix(b.vel.x);
    mix(b.vel.y);
    mix(b.vel.z);
  }
  return h >>> 0;
}
