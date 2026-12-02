/**
 * 冒烟测试 —— 在 Node 里逐条核对 2.0 的规则，并校验 3D 模拟的确定性。
 *
 * 运行：npm run smoke（不需要启动服务器）
 *
 * 重点把关：
 *   1. 1.0 锁定的血量/伤害/护盾没被改坏；
 *      2.0 攻速/移速/球速/老鹰体积和 AI 难度符合当前平衡值；
 *   2. 球壳不变量：玩家永远在内、AI 永远在外；
 *   3. 能量球可以双向穿壳，但角色不能穿；
 *   4. 1v2 的胜负 / 超时判定；
 *   5. 自由锁定：子弹沿瞄准方向直射，自动锁定仍然瞄准目标；
 *   6. 相同 seed + 相同输入 → 完全相同的结果。
 */

import {
  createMatchState,
  createEntity,
  step,
  setInput,
  drainEvents,
  allEntities,
  aliveEnemies,
  getEntityBySlot,
  checkWin,
} from '../shared/sim.js';
import { createAI, aiThink } from '../shared/ai.js';
import { hashState, len, normalize, scale, sub, add } from '../shared/math3d.js';
import { EV, SHIELD_STATE, SIDE, SIM_PHASE, WIN_REASON } from '../shared/constants.js';
import {
  SWALLOW,
  EAGLE,
  SHELL,
  SHIELD,
  BALL_RULES,
  MATCH,
  MODEL,
  AI_DIFFICULTY,
  AI_DIFFICULTY_ORDER,
  getRoleConfig,
  getWorldVisualRadius,
  getInnerBound,
  getOuterBound,
  getAiMinRadius,
  getAiMaxRadius,
} from '../shared/config.js';

let passed = 0;
let failed = 0;

function check(name, cond, detail = '') {
  if (cond) {
    passed++;
    console.log(`  ✓ ${name}`);
  } else {
    failed++;
    console.log(`  ✗ ${name}${detail ? '  —— ' + detail : ''}`);
  }
}

function section(title) {
  console.log(`\n${title}`);
}

/** 跳过倒计时，直接进入可操作的 playing 阶段 */
function playingMatch(playerRole = 'swallow', seed = 1) {
  const s = createMatchState({ seed, playerRole });
  s.phase = SIM_PHASE.PLAYING;
  s.countdownTicks = 0;
  s.startTick = 0;
  return s;
}

function putBall(state, ownerSlot, target, aimOffset = { x: 0, y: 0, z: 0 }) {
  const owner = getEntityBySlot(state, ownerSlot);
  const cfg = getRoleConfig(owner.role);
  const dir = normalize({ x: 1, y: 0, z: 0 });
  const start = add(target.pos, add({ x: -20, y: 0, z: 0 }, aimOffset));
  const spawn = { x: start.x, y: start.y, z: start.z };
  state.balls.push({
    id: state.nextBallId++,
    owner: ownerSlot,
    ownerSide: owner.side,
    pos: { ...spawn },
    prevPos: { ...spawn },
    vel: scale(dir, cfg.ballSpeed),
    r: cfg.ballRadius,
    dmg: cfg.damage,
    bornTick: state.tick,
    dead: false,
  });
  return state.balls[state.balls.length - 1];
}

/** 按住开火 ticks 个 tick，返回发射次数；每 tick 清球，避免命中/击杀干扰计时 */
function countShots(role, ticks) {
  const s = playingMatch(role);
  let shots = 0;
  for (let i = 0; i < ticks; i++) {
    setInput(s, 0, { fire: true, targetSlot: 1 });
    step(s);
    for (const ev of drainEvents(s)) if (ev.k === EV.SHOOT) shots++;
    s.balls.length = 0;
  }
  return shots;
}

// ---------------------------------------------------------------------------
section('1. 基础数值（1.0 锁定值 + 2.0 平衡值）');
// ---------------------------------------------------------------------------
check('燕子 10 点生命值', SWALLOW.maxHp === 10, `实际 ${SWALLOW.maxHp}`);
check('老鹰 20 点生命值', EAGLE.maxHp === 20, `实际 ${EAGLE.maxHp}`);
check('燕子能量球伤害 1', SWALLOW.damage === 1, `实际 ${SWALLOW.damage}`);
check('老鹰能量球伤害 2', EAGLE.damage === 2, `实际 ${EAGLE.damage}`);
check('燕子护盾 3 次', SWALLOW.shieldCharges === 3, `实际 ${SWALLOW.shieldCharges}`);
check('老鹰护盾 5 次', EAGLE.shieldCharges === 5, `实际 ${EAGLE.shieldCharges}`);
check('老鹰移速 390', EAGLE.moveSpeed === 390, `实际 ${EAGLE.moveSpeed}`);
check('燕子移速 585', SWALLOW.moveSpeed === 585, `实际 ${SWALLOW.moveSpeed}`);
check('燕子移速是老鹰的 1.5 倍', SWALLOW.moveSpeed === EAGLE.moveSpeed * 1.5);
check(
  '移速相对上一版均为 ×1.5',
  SWALLOW.moveSpeed === 390 * 1.5 && EAGLE.moveSpeed === 260 * 1.5,
  `${SWALLOW.moveSpeed} / ${EAGLE.moveSpeed}`
);
check('老鹰攻速 1.5 发/秒', Math.abs(1000 / EAGLE.fireCdMs - 1.5) < 1e-9, `实际 ${(1000 / EAGLE.fireCdMs).toFixed(4)}`);
check('燕子攻速 2.25 发/秒', Math.abs(1000 / SWALLOW.fireCdMs - 2.25) < 1e-9, `实际 ${(1000 / SWALLOW.fireCdMs).toFixed(4)}`);
check(
  '燕子攻速是老鹰的 1.5 倍',
  Math.abs(1000 / SWALLOW.fireCdMs - (1000 / EAGLE.fireCdMs) * 1.5) < 1e-9,
  `${(1000 / SWALLOW.fireCdMs).toFixed(4)} vs ${((1000 / EAGLE.fireCdMs) * 1.5).toFixed(4)}`
);
check('燕子半径 10', SWALLOW.radius === 10);
check(
  '老鹰半径 20（燕子的 2 倍）',
  EAGLE.radius === 20 && EAGLE.radius === SWALLOW.radius * 2,
  `实际 ${EAGLE.radius}`
);
check('燕子球速 1350 / 老鹰球速 960', SWALLOW.ballSpeed === 1350 && EAGLE.ballSpeed === 960);
check('球速相对 1.0 均为 ×1.5', SWALLOW.ballSpeed === 900 * 1.5 && EAGLE.ballSpeed === 640 * 1.5);
check(
  '燕子模型缩放 1，世界视觉半径 24',
  MODEL[SWALLOW.role].renderScale === 1 && getWorldVisualRadius(SWALLOW.role) === 24
);
check(
  '老鹰模型缩到 2/3，世界视觉半径 44',
  Math.abs(MODEL[EAGLE.role].renderScale - 2 / 3) < 1e-9 &&
    Math.abs(getWorldVisualRadius(EAGLE.role) - 44) < 1e-9,
  `实际 ${getWorldVisualRadius(EAGLE.role)}`
);
check(
  '老鹰内边界使用缩放后视觉半径（569）',
  Math.abs(getInnerBound(EAGLE.role) - 569) < 1e-9,
  `实际 ${getInnerBound(EAGLE.role)}`
);
check(
  '老鹰外边界使用缩放后视觉半径（671）',
  Math.abs(getOuterBound(EAGLE.role) - 671) < 1e-9,
  `实际 ${getOuterBound(EAGLE.role)}`
);
check('燕子颜色 #4FC3F7', SWALLOW.color === '#4FC3F7');
check('老鹰颜色 #FF4D3D', EAGLE.color === '#FF4D3D');

// ---------------------------------------------------------------------------
section('1b. AI 难度梯度与历史覆盖');
// ---------------------------------------------------------------------------
{
  const easy = AI_DIFFICULTY.easy;
  const normal = AI_DIFFICULTY.normal;
  const hard = AI_DIFFICULTY.hard;
  check(
    'AI 三档难度齐全',
    AI_DIFFICULTY_ORDER.length === 3 && AI_DIFFICULTY_ORDER.every((k) => AI_DIFFICULTY[k])
  );
  check(
    'AI 反应时间梯度：简单 > 普通 > 困难',
    easy.reactionMs > normal.reactionMs && normal.reactionMs > hard.reactionMs,
    `${easy.reactionMs} / ${normal.reactionMs} / ${hard.reactionMs}`
  );
  check(
    'AI 瞄准误差梯度：简单 > 普通 > 困难',
    easy.aimErrorDeg > normal.aimErrorDeg && normal.aimErrorDeg > hard.aimErrorDeg,
    `${easy.aimErrorDeg} / ${normal.aimErrorDeg} / ${hard.aimErrorDeg}`
  );
  check(
    'AI 躲避/开盾/开火纪律梯度保持',
    easy.dodgeSkill < normal.dodgeSkill &&
      normal.dodgeSkill < hard.dodgeSkill &&
      easy.shieldWindowMs < normal.shieldWindowMs &&
      normal.shieldWindowMs < hard.shieldWindowMs &&
      easy.fireDiscipline < normal.fireDiscipline &&
      normal.fireDiscipline < hard.fireDiscipline
  );
  check(
    '只有简单难度不计算提前量',
    easy.lead === false && normal.lead === true && hard.lead === true
  );
  const easyTicks = createAI('eagle', 'easy').reactionTicks;
  check('AI 反应延迟不超过历史缓冲', easyTicks < 60, `easy reactionTicks=${easyTicks}`);
}

// ---------------------------------------------------------------------------
section('2. 开局：倒计时与 1v2 编队');
// ---------------------------------------------------------------------------
{
  const s = createMatchState({ seed: 1, playerRole: 'swallow' });
  check('开局处于倒计时', s.phase === SIM_PHASE.COUNTDOWN);
  check('球壳外恰好 2 个 AI', s.enemies.length === 2, `实际 ${s.enemies.length}`);
  check('玩家选燕子 → AI 全是老鹰', s.enemies.every((e) => e.role === 'eagle'));
  check('玩家在球心', len(s.player.pos) < 1e-6);
  step(s);
  const ev = drainEvents(s);
  check('倒计时发出 3 事件', ev.some((e) => e.k === EV.COUNTDOWN && e.a === 3));
  for (let i = 0; i < MATCH.countdownTicks; i++) step(s);
  check('倒计时结束后进入 playing', s.phase === SIM_PHASE.PLAYING);
  check('两个 AI 都在球壳外', s.enemies.every((e) => len(e.pos) >= getAiMinRadius(e.role)));
  const s2 = createMatchState({ seed: 2, playerRole: 'eagle' });
  check('玩家选老鹰 → AI 全是燕子', s2.enemies.every((e) => e.role === 'swallow'));
}

// ---------------------------------------------------------------------------
section('3. 伤害与护盾');
// ---------------------------------------------------------------------------
{
  const s = playingMatch('swallow');
  const foe = s.enemies[0];
  putBall(s, 0, foe);
  step(s);
  check('燕子的球打中老鹰 → 老鹰掉 1 血', foe.hp === 19, `实际 ${foe.hp}`);
  check('命中后球被销毁', s.balls.length === 0, `还剩 ${s.balls.length}`);
}
{
  const s = playingMatch('eagle');
  const foe = s.enemies[0];
  putBall(s, 0, foe);
  step(s);
  check('老鹰的球打中燕子 → 燕子掉 2 血', foe.hp === 8, `实际 ${foe.hp}`);
}
{
  const s = playingMatch('swallow');
  const foe = s.enemies[0];
  // 自己的球放在自己身上不应有友伤
  putBall(s, 0, s.player);
  step(s);
  check('关闭友伤：自己的球打不到自己', s.player.hp === 10);
}
{
  const s = playingMatch('swallow');
  const foe = s.enemies[0];
  foe.shieldState = SHIELD_STATE.ACTIVE;
  foe.shieldRemain = SHIELD.durationMs;
  putBall(s, 0, foe);
  step(s);
  check('护盾先扣层数，血量不变', foe.hp === 20 && foe.shieldCharges === 4, `hp=${foe.hp} 层=${foe.shieldCharges}`);
}
{
  const s = playingMatch('swallow');
  const foe = s.enemies[0];
  foe.shieldState = SHIELD_STATE.ACTIVE;
  foe.shieldRemain = SHIELD.durationMs;
  foe.shieldCharges = 1;
  putBall(s, 0, foe);
  step(s);
  check('最后一层被打掉 → 破盾进入冷却', foe.shieldCharges === 0 && foe.shieldState === SHIELD_STATE.COOLDOWN);
  check('冷却时长符合配置', Math.abs(foe.shieldCdRemain - SHIELD.cooldownMs) < 20);
}
{
  const s = playingMatch('swallow');
  const p = s.player;
  setInput(s, 0, { shield: true });
  step(s);
  check('按盾后护盾激活', p.shieldState === SHIELD_STATE.ACTIVE);
  check('护盾层数等于角色配置', p.shieldCharges === 3);
  // 一直按住，把护盾耗到自然结束
  p.shieldRemain = 1;
  setInput(s, 0, { shield: true });
  step(s);
  check('自然到期后进入冷却', p.shieldState === SHIELD_STATE.COOLDOWN);
  p.shieldCdRemain = 1;
  setInput(s, 0, { shield: true });
  step(s);
  check('冷却结束后回到 READY', p.shieldState === SHIELD_STATE.READY);
  check('按住不放不会自动重新开盾（边沿触发）', p.shieldState === SHIELD_STATE.READY);
}
{
  // 扫掠碰撞：单 tick 位移远大于判定半径和，球也不能从目标身上跳过去
  const s = playingMatch('eagle'); // 玩家老鹰，敌人燕子
  const foe = s.enemies[0];
  s.balls.push({
    id: 902,
    owner: s.player.slot,
    ownerSide: s.player.side,
    pos: { x: foe.pos.x - 40, y: 0, z: foe.pos.z },
    prevPos: { x: foe.pos.x - 40, y: 0, z: foe.pos.z },
    vel: { x: 4000, y: 0, z: 0 },
    r: EAGLE.ballRadius,
    dmg: EAGLE.damage,
    bornTick: 0,
    dead: false,
  });
  step(s);
  check(
    '高速球一帧跨越目标仍能命中（扫掠检测）',
    foe.hp === 8 && s.balls.length === 0,
    `hp=${foe.hp} balls=${s.balls.length}`
  );
}

// ---------------------------------------------------------------------------
section('4. 球壳边界（角色不能穿，球可以）');
// ---------------------------------------------------------------------------
{
  const s = playingMatch('swallow');
  const bound = getInnerBound('swallow');
  for (let i = 0; i < 300; i++) {
    setInput(s, 0, { mx: 1, my: 0.3, mz: -0.4 });
    step(s);
  }
  check('玩家被球壳内表面挡住', len(s.player.pos) <= bound + 1e-6, `|p|=${len(s.player.pos).toFixed(2)} bound=${bound}`);
  check('玩家确实飞到了壳边', len(s.player.pos) > bound - 2, `|p|=${len(s.player.pos).toFixed(2)}`);
}
{
  const s = playingMatch('swallow');
  const foe = s.enemies[0];
  const minR = getAiMinRadius(foe.role);
  for (let i = 0; i < 600; i++) {
    const inward = scale(normalize(foe.pos), -1);
    setInput(s, foe.slot, { mx: inward.x, my: inward.y, mz: inward.z });
    step(s);
  }
  check('AI 被球壳外表面挡在外面', len(foe.pos) >= minR - 1e-6, `|p|=${len(foe.pos).toFixed(2)} min=${minR}`);
  check('AI 确实冲到了壳边', len(foe.pos) < minR + 2, `|p|=${len(foe.pos).toFixed(2)}`);
  check('AI 不会超过外层硬上限', s.enemies.every((e) => len(e.pos) <= getAiMaxRadius() + 1e-6));
}
{
  // 从内向外穿壳
  const s = playingMatch('swallow');
  s.player.pos = { x: 0, y: 0, z: -300 };
  const ball = {
    id: 900, owner: 0, ownerSide: 'player',
    pos: { x: 0, y: 0, z: 0 }, prevPos: { x: 0, y: 0, z: 0 },
    vel: { x: 0, y: 0, z: SWALLOW.ballSpeed }, r: 7, dmg: 1, bornTick: 0, dead: false,
  };
  s.balls.push(ball);
  let crossed = false;
  for (let i = 0; i < 60; i++) {
    step(s);
    if (drainEvents(s).some((e) => e.k === EV.SHELL_CROSS)) crossed = true;
  }
  check('能量球可以从内向外穿过球壳', crossed);
  check('球穿壳后不会被销毁（还在飞行）', s.balls.length === 1);
}
{
  // 从外向内穿壳
  const s = playingMatch('swallow');
  s.player.pos = { x: 200, y: 0, z: 0 };
  const ball = {
    id: 901, owner: 1, ownerSide: 'ai',
    pos: { x: 0, y: 0, z: 700 }, prevPos: { x: 0, y: 0, z: 700 },
    vel: { x: 0, y: 0, z: -EAGLE.ballSpeed }, r: 11, dmg: 2, bornTick: 0, dead: false,
  };
  s.balls.push(ball);
  let crossed = false;
  for (let i = 0; i < 20; i++) {
    step(s);
    if (drainEvents(s).some((e) => e.k === EV.SHELL_CROSS)) crossed = true;
  }
  check('能量球可以从外向内穿过球壳', crossed);
}

// ---------------------------------------------------------------------------
section('4.5 所有角色锁定在同一水平面');
// ---------------------------------------------------------------------------
{
  const s = playingMatch('swallow');
  check('玩家出生在水平面上', Math.abs(s.player.pos.y) < 1e-9);
  check('两个 AI 出生在水平面上', s.enemies.every((e) => Math.abs(e.pos.y) < 1e-9));

  // 模拟旧版“上升”输入：my 必须被忽略，y 仍为 0，但平面内仍能移动
  const x0 = s.player.pos.x;
  for (let i = 0; i < 60; i++) {
    setInput(s, 0, { mx: 1, my: 1, mz: 0 });
    step(s);
  }
  check('玩家按“上”也不会离开水平面', Math.abs(s.player.pos.y) < 1e-9, `y=${s.player.pos.y}`);
  check('玩家仍能在水平面内移动', Math.abs(s.player.pos.x - x0) > 1, `Δx=${(s.player.pos.x - x0).toFixed(1)}`);

  const foe = s.enemies[0];
  for (let i = 0; i < 60; i++) {
    setInput(s, foe.slot, { mx: 1, my: 1, mz: 0 });
    step(s);
  }
  check('AI 也不会离开水平面', Math.abs(foe.pos.y) < 1e-9, `y=${foe.pos.y}`);
}
{
  const s = playingMatch('swallow');
  setInput(s, 0, { fire: true, targetSlot: 1 });
  step(s);
  step(s);
  check(
    '玩家发射的能量球沿水平面飞行',
    s.balls.length > 0 && s.balls.every((b) => Math.abs(b.pos.y) < 1e-9 && Math.abs(b.vel.y) < 1e-9),
    `球数=${s.balls.length}`
  );
}

// ---------------------------------------------------------------------------
section('4.6 自由锁定：子弹沿玩家正前方直射');
// ---------------------------------------------------------------------------
{
  const s = playingMatch('swallow');
  s.player.pos = { x: 0, y: 0, z: 0 };
  s.enemies[0].pos = { x: 0, y: 0, z: 740 }; // 锁定目标在 +Z
  s.enemies[1].pos = { x: 0, y: 0, z: -740 };
  // 瞄准点在 +X：自由锁定必须沿 +X 直射，而不是飞向 +Z 的锁定目标
  setInput(s, 0, { fire: true, targetSlot: 1, aim: { x: 1000, y: 0, z: 0 } });
  step(s);
  const shot = s.balls.find((b) => b.owner === 0);
  const v = shot ? normalize(shot.vel) : { x: 0, y: 0, z: 0 };
  check('自由锁定能发射能量球', !!shot);
  check(
    '自由锁定子弹沿玩家正面（+X），而不是锁定目标（+Z）',
    !!shot && Math.abs(v.x - 1) < 1e-6 && Math.abs(v.z) < 1e-6,
    `方向 (${v.x.toFixed(3)}, ${v.y.toFixed(3)}, ${v.z.toFixed(3)})`
  );
  check('自由锁定子弹仍在水平面内', !!shot && Math.abs(shot.vel.y) < 1e-9);
}
{
  const s = playingMatch('swallow');
  s.player.pos = { x: 0, y: 0, z: 0 };
  // 无效的 targetSlot 也不影响自由锁定：瞄准点本身就是方向
  setInput(s, 0, { fire: true, targetSlot: 99, aim: { x: 0, y: 0, z: 1000 } });
  step(s);
  check('自由锁定不依赖锁定目标（targetSlot 无效也能开火）', s.player.shots === 1, `发射 ${s.player.shots} 次`);
}
{
  const s = playingMatch('swallow');
  s.player.pos = { x: 0, y: 0, z: 0 };
  const foe = s.enemies[0];
  foe.pos = { x: 0, y: 0, z: 740 };
  // 不填 aim → sim 自动瞄准锁定目标中心
  setInput(s, 0, { fire: true, targetSlot: foe.slot });
  step(s);
  const shot = s.balls.find((b) => b.owner === 0);
  const v = shot ? normalize(shot.vel) : { x: 0, y: 0, z: 0 };
  check(
    '自动锁定仍自动瞄准锁定目标',
    !!shot && Math.abs(v.x) < 1e-6 && v.z > 0.999999,
    `方向 (${v.x.toFixed(3)}, ${v.y.toFixed(3)}, ${v.z.toFixed(3)})`
  );
}
{
  // 端到端：把敌人放在正前方，自由锁定朝 +X 连续开火，必须能命中
  const s = playingMatch('swallow');
  s.player.pos = { x: 0, y: 0, z: 0 };
  const foe = s.enemies[0];
  foe.pos = { x: 740, y: 0, z: 0 };
  s.enemies[1].pos = { x: -740, y: 0, z: 0 };
  setInput(s, 0, { fire: true, targetSlot: -1, aim: { x: 1000, y: 0, z: 0 } });
  let hit = false;
  for (let i = 0; i < 200 && !hit; i++) {
    step(s);
    for (const ev of drainEvents(s)) {
      if (ev.k === EV.HIT && ev.a === foe.slot) hit = true;
    }
  }
  check('自由锁定直射能命中正前方的敌人', hit, `tick 内未命中；hp=${foe.hp}`);
  check('命中的是正前方目标（没有锁定到别处）', foe.hp < foe.maxHp, `hp=${foe.hp}`);
}

// ---------------------------------------------------------------------------
section('5. 移动速度与射速实测');
// ---------------------------------------------------------------------------
{
  const s = playingMatch('swallow');
  const x0 = s.player.pos.x;
  for (let i = 0; i < 30; i++) {
    setInput(s, 0, { mx: 1 });
    step(s);
  }
  const d = s.player.pos.x - x0;
  check('燕子 0.5 秒位移 = 292.5', Math.abs(d - 292.5) < 1, `实际 ${d.toFixed(1)}`);
}
{
  const s = playingMatch('eagle');
  const x0 = s.player.pos.x;
  for (let i = 0; i < 30; i++) {
    setInput(s, 0, { mx: 1 });
    step(s);
  }
  const d = s.player.pos.x - x0;
  check('老鹰 0.5 秒位移 = 195', Math.abs(d - 195) < 1, `实际 ${d.toFixed(1)}`);
}
{
  // 6000 tick = 100 秒。1 秒窗口无法区分 1.5/2.25 发每秒，
  // 用长窗口同时锁定「保留冷却余量」后的精确平均射速。
  const swallowShots = countShots('swallow', 6000);
  const eagleShots = countShots('eagle', 6000);
  check('燕子 100 秒发射 225 发（2.25 发/秒）', swallowShots === 225, `实际 ${swallowShots}`);
  check('老鹰 100 秒发射 150 发（1.5 发/秒）', eagleShots === 150, `实际 ${eagleShots}`);
  check(
    '实测射速比 = 1.5',
    Math.abs(swallowShots / eagleShots - 1.5) < 1e-9,
    `${swallowShots}/${eagleShots}`
  );
}

// ---------------------------------------------------------------------------
section('6. 胜负判定（1v2）');
// ---------------------------------------------------------------------------
{
  const s = playingMatch('swallow');
  s.enemies[0].hp = 0;
  s.enemies[0].alive = false;
  step(s);
  check('只击落一个 AI 时对局继续', s.phase === SIM_PHASE.PLAYING);
  check('另一个 AI 还在', aliveEnemies(s).length === 1);
}
{
  const s = playingMatch('swallow');
  for (const e of s.enemies) {
    e.hp = 0;
    e.alive = false;
  }
  step(s);
  check('两个 AI 都被击落 → 玩家胜', s.phase === SIM_PHASE.OVER && s.winner === SIDE.PLAYER);
  check('原因是击落', s.reason === WIN_REASON.HP);
}
{
  const s = playingMatch('swallow');
  s.player.hp = 0;
  step(s);
  check('玩家阵亡 → AI 胜', s.phase === SIM_PHASE.OVER && s.winner === SIDE.AI);
}
{
  const s = playingMatch('swallow');
  s.player.hp = 0;
  for (const e of s.enemies) {
    e.hp = 0;
    e.alive = false;
  }
  step(s);
  check('同归于尽 → 平局', s.winner === SIDE.DRAW);
}
{
  const s = playingMatch('swallow');
  s.player.hp = 8; // 80%
  s.enemies[0].hp = 16; // 80%
  s.enemies[1].hp = 16; // 80%
  s.player.shieldCharges = 3;
  s.enemies[0].shieldCharges = 5;
  s.enemies[1].shieldCharges = 5;
  s.tick = s.startTick + s.timeLimitTicks - 1;
  step(s);
  check('超时先比血量百分比（相同）', s.reason === WIN_REASON.TIMEOUT);
  check('再比护盾总层数 → AI 胜', s.winner === SIDE.AI, `实际 ${s.winner}`);
}
{
  const s = playingMatch('swallow');
  s.player.hp = 8;
  s.enemies[0].hp = 14;
  s.enemies[1].hp = 14; // 28/40 = 70%
  s.tick = s.startTick + s.timeLimitTicks - 1;
  step(s);
  check('超时血量百分比高的一方获胜', s.winner === SIDE.PLAYER);
}
{
  const s = playingMatch('swallow');
  s.player.hp = 8;
  s.enemies[0].hp = 16;
  s.enemies[1].hp = 16;
  s.player.shieldCharges = 0;
  s.enemies[0].shieldCharges = 0;
  s.enemies[1].shieldCharges = 0;
  s.tick = s.startTick + s.timeLimitTicks - 1;
  step(s);
  check('血量、护盾都相同 → 平局', s.winner === SIDE.DRAW);
}

// ---------------------------------------------------------------------------
section('7. 确定性（相同 seed + 相同输入 → 相同指纹）');
// ---------------------------------------------------------------------------
function runAI(seed, ticks) {
  const s = createMatchState({ seed, playerRole: 'eagle' });
  const ais = [
    createAI('eagle', 'normal', seed + 1, { phase: 0 }),
    createAI('swallow', 'normal', seed + 2, { phase: 1.7, orbitAngle: 0.42 }),
    createAI('swallow', 'normal', seed + 3, { phase: 3.1, orbitAngle: -0.42 }),
  ];
  for (let i = 0; i < ticks; i++) {
    for (let slot = 0; slot < 3; slot++) {
      setInput(s, slot, aiThink(ais[slot], s, slot, s.tick));
    }
    step(s);
    drainEvents(s);
    if (s.phase === SIM_PHASE.OVER) break;
  }
  return hashState(s);
}
{
  const a = runAI(12345, 900);
  const b = runAI(12345, 900);
  check('同一 seed 跑两遍指纹一致', a === b, `${a} vs ${b}`);
  const c = runAI(999, 900);
  check('不同 seed 产生不同结果', a !== c, `${a} vs ${c}`);
}

// ---------------------------------------------------------------------------
section('8. AI 自对战整局跑通 + 球壳不变量');
// ---------------------------------------------------------------------------
{
  const results = { player: 0, ai: 0, draw: 0 };
  let totalTicks = 0;
  let maxBalls = 0;
  let badInside = 0;
  let badOutside = 0;
  let badPlane = 0;
  let badBallY = 0;
  const games = 24;
  for (let g = 0; g < games; g++) {
    const role = g % 2 ? 'swallow' : 'eagle';
    const aiRole = role === 'swallow' ? 'eagle' : 'swallow';
    const s = createMatchState({ seed: 2000 + g, playerRole: role });
    const ais = [
      createAI(role, 'normal', 7000 + g, { phase: 0 }),
      createAI(aiRole, 'normal', 9000 + g, { phase: 1.3, orbitAngle: 0.42 }),
      createAI(aiRole, 'normal', 11000 + g, { phase: 2.7, orbitAngle: -0.42 }),
    ];
    let t = 0;
    while (s.phase !== SIM_PHASE.OVER && t < 15000) {
      for (let slot = 0; slot < 3; slot++) setInput(s, slot, aiThink(ais[slot], s, slot, s.tick));
      step(s);
      drainEvents(s);
      t++;
      maxBalls = Math.max(maxBalls, s.balls.length);
      if (Math.abs(s.player.pos.y) > 1e-6) badPlane++;
      if (s.player.alive && len(s.player.pos) > getInnerBound(s.player.role) + 0.01) badInside++;
      for (const e of s.enemies) {
        if (Math.abs(e.pos.y) > 1e-6) badPlane++;
        if (!e.alive) continue;
        if (len(e.pos) < getAiMinRadius(e.role) - 0.01 || len(e.pos) > getAiMaxRadius() + 0.01) badOutside++;
      }
      for (const b of s.balls) {
        if (Math.abs(b.pos.y) > 1e-6 || Math.abs(b.vel.y) > 1e-6) badBallY++;
      }
    }
    results[s.winner || 'draw']++;
    totalTicks += t;
  }
  check(`${games} 局 AI 对战全部结束`, results.player + results.ai + results.draw === games);
  check('没有一局卡死到时间上限', totalTicks / games < 15000, `平均 ${(totalTicks / games).toFixed(0)} tick`);
  check('玩家从未穿过球壳', badInside === 0, `越界 ${badInside} 次`);
  check('AI 从未穿过球壳', badOutside === 0, `越界 ${badOutside} 次`);
  check('所有角色始终在同一水平面', badPlane === 0, `越界 ${badPlane} 次`);
  check('所有能量球始终沿水平面飞行', badBallY === 0, `异常 ${badBallY} 次`);
  check('能量球数量不超过安全阀', maxBalls <= BALL_RULES.maxBalls, `峰值 ${maxBalls}`);
  console.log(
    `    普通难度 AI 自对战 ${games} 局：玩家位胜 ${results.player}，AI 胜 ${results.ai}，平 ${results.draw}`
  );
}

// ---------------------------------------------------------------------------
console.log(`\n${'─'.repeat(52)}`);
console.log(`  通过 ${passed} 项，失败 ${failed} 项`);
console.log(`${'─'.repeat(52)}\n`);
process.exit(failed > 0 ? 1 : 0);
