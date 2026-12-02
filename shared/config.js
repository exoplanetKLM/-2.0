/**
 * 《燕双鹰 2.0》全局配置 —— 所有数值的唯一来源
 *
 * 血量、伤害、护盾层数沿用 1.0；
 * 攻速、移速、球速、老鹰体积和 AI 难度已按 2.0 平衡值调整（见文件底部的平衡备忘）。
 * 调平衡只需要改这一个文件；tools/smoke.js 会断言当前锁定值与 AI 难度梯度。
 */

export const CONFIG_VERSION = 1;
export const SIM_VERSION = 1;

// ---------------------------------------------------------------------------
// 角色（血量/伤害/护盾沿用 1.0；攻速/移速/球速/老鹰体积为 2.0 平衡值）
// ---------------------------------------------------------------------------

export const ROLE = {
  SWALLOW: 'swallow',
  EAGLE: 'eagle',
};

export const ROLE_NAME = {
  [ROLE.SWALLOW]: '燕子',
  [ROLE.EAGLE]: '老鹰',
};

/** 燕子 —— 灵巧刺客：血少、伤害低，但移动速度/射速是老鹰的 1.5 倍，体型小得多 */
export const SWALLOW = {
  role: ROLE.SWALLOW,
  name: '燕子',
  radius: 10, // 【规格锁定】10；老鹰的碰撞半径是它的 2 倍（视觉模型更大，见 MODEL）
  maxHp: 10, // 【规格锁定】10 点生命值
  damage: 1, // 【规格锁定】能量球伤害 1
  fireCdMs: 1000 / 2.25, // 【2.0 平衡】2.25 发/秒（≈444.4ms），是老鹰的 1.5 倍
  moveSpeed: 585, // 【2.0 平衡】是老鹰 390 的 1.5 倍（1.0 移速整体 ×1.5）
  shieldCharges: 3, // 【规格锁定】护盾抵挡 3 次
  ballSpeed: 1350, // 【2.0 平衡】1.0 的 1.5 倍（900→1350），压缩老鹰反应窗口
  ballRadius: 7,
  color: '#4FC3F7',
  colorBright: '#D6F2FF',
  colorDim: '#1B5A78',
  glowRgb: '79, 195, 247',
};

/** 老鹰 —— 重装战士：血厚、伤害高、体型大，移动/射速为燕子的 1/1.5 */
export const EAGLE = {
  role: ROLE.EAGLE,
  name: '老鹰',
  radius: 20, // 【2.0 平衡】恰为燕子 10 的 2 倍；3D 模型同步缩到 2/3（见 MODEL）
  maxHp: 20, // 【规格锁定】20 点生命值
  damage: 2, // 【规格锁定】能量球伤害 2
  fireCdMs: 1000 / 1.5, // 【2.0 平衡】1.5 发/秒（≈666.7ms）
  moveSpeed: 390, // 【2.0 平衡】基准移速（1.0 的 1.5 倍），燕子是它的 1.5 倍
  shieldCharges: 5, // 【规格锁定】护盾抵挡 5 次
  ballSpeed: 960, // 【2.0 平衡】1.0 的 1.5 倍（640→960）
  ballRadius: 11,
  color: '#FF4D3D',
  colorBright: '#FFCFC7',
  colorDim: '#7A2318',
  glowRgb: '255, 77, 61',
};

export function getRoleConfig(role) {
  return role === ROLE.EAGLE ? EAGLE : SWALLOW;
}

export function otherRole(role) {
  return role === ROLE.EAGLE ? ROLE.SWALLOW : ROLE.EAGLE;
}

/** 玩家固定占 slot 0；球壳外的 AI 占 slot 1、2 */
export const PLAYER_SLOT = 0;
export const ENEMY_COUNT = 2;

/** 两个 AI 的识别色（HUD / 标记环同色） */
export const ENEMY_ACCENTS = ['#FFB020', '#B06BFF'];

// ---------------------------------------------------------------------------
// 球壳战场（3D 新增）
// ---------------------------------------------------------------------------

/**
 * 球壳把世界分成内外两半：
 *   玩家在 |p| < 内表面；AI 在 |p| > 外表面。
 *   角色身体不能穿过球壳，能量球可以双向穿过。
 */
export const SHELL = {
  radius: 620, // 球壳中面半径
  thickness: 14, // 视觉厚度：内表面 613，外表面 627
  gridSeg: 24, // 经线数量
  gridRings: 12, // 纬线数量
};

/**
 * 纯视觉参数：visualRadius 是设计空间包围半径；renderScale 会应用到整个鸟模型组。
 * 世界空间视觉半径 = visualRadius * renderScale，见 getWorldVisualRadius。
 * 模型比判定半径大，避免「看着撞上了却没判定」。
 * bodyLen / tailLen 目前仅作设计参考（几何尺寸在 models.js 中硬编码）。
 */
export const MODEL = {
  [ROLE.SWALLOW]: {
    visualRadius: 24, // 设计空间；世界半径 = 24 * 1
    renderScale: 1,
    bodyLen: 42,
    bodyW: 9,
    wingSpan: 56,
    wingChord: 12,
    tailLen: 20,
    flapHz: 6.5,
  },
  [ROLE.EAGLE]: {
    visualRadius: 66, // 设计空间；世界半径 = 66 * 2/3 = 44
    renderScale: 2 / 3, // 2.0 平衡：整体缩到 2/3，与碰撞半径 20 同步
    bodyLen: 126,
    bodyW: 26,
    wingSpan: 190,
    wingChord: 36,
    tailLen: 44,
    flapHz: 2.6,
  },
};

/** 设计空间视觉半径 → 世界空间视觉半径（边界 / 标签锚点用） */
export function getWorldVisualRadius(role) {
  const model = MODEL[role];
  return model.visualRadius * (model.renderScale ?? 1);
}

/** 玩家可活动到的最大半径（内表面 - 世界视觉半径） */
export function getInnerBound(role) {
  return SHELL.radius - SHELL.thickness / 2 - getWorldVisualRadius(role);
}

/** AI 可活动到的最小半径（外表面 + 世界视觉半径） */
export function getOuterBound(role) {
  return SHELL.radius + SHELL.thickness / 2 + getWorldVisualRadius(role);
}

/** 球壳内半径 / 外半径（能量球穿壳事件用） */
export const SHELL_INNER = SHELL.radius - SHELL.thickness / 2;
export const SHELL_OUTER = SHELL.radius + SHELL.thickness / 2;

/**
 * 所有角色（玩家 + 两个 AI）都被约束在这一个水平面上移动。
 * 球壳仍是 3D 的视觉边界；角色只能沿它的「赤道平面」活动：
 * 玩家在平面内的球壳内圆里，AI 在外面的环形带里。
 */
export const WORLD_PLANE_Y = 0;

/** 玩家出生点（球心）；相机初始朝向 +Z，两个 AI 都在 +Z 方向 */
export const PLAYER_SPAWN = { x: 0, y: WORLD_PLANE_Y, z: 0 };

/**
 * 两个 AI 的出生方向（x/z 已归一化，y 固定为 0），
 * 再乘 (SHELL.radius + AI_ORBIT.standoff)。
 * 刻意让它们落在初始视角（+Z）两侧约 ±25°，开局玩家一眼能看到两只。
 */
export const AI_SPAWN_DIRS = [
  { x: 0.416, y: 0, z: 0.912 },
  { x: -0.431, y: 0, z: 0.902 },
];

/**
 * AI 在外层的活动带：首选 740，软上限 950，硬上限 1100。
 * 外层不能无限大，否则 AI 永远可以往外躲，1.0 的「躲不掉 → 开盾」就不成立了。
 */
export const AI_ORBIT = {
  standoff: 120, // 首选 |p| = SHELL.radius + 120 = 740
  softMax: 330, // |p| > 950 时软推回
  hardMax: 480, // |p| > 1100 硬钳制
  separation: 120, // 两个 AI 的最小间距（转向排斥）
  orbitAngle: 0.42, // 两个 AI 分别占据玩家径向方向两侧约 ±24°
};

export function getAiMinRadius(role) {
  return getOuterBound(role);
}

export function getAiMaxRadius() {
  return SHELL.radius + AI_ORBIT.hardMax;
}

// ---------------------------------------------------------------------------
// 相机（纯渲染）
// ---------------------------------------------------------------------------

export const CAMERA = {
  fov: 68,
  near: 2,
  far: 6000,
  distBase: 118,
  distPerRadius: 1.5,
  // 相机高度和注视点距离都按「实际追尾距离」的比例算：
  // 0.5 / 1.0 时角色固定在屏幕从上往下约 2/3（画面下三分之一）处。
  heightRatio: 0.5,
  lookAheadRatio: 1.0,
  // 视角俯仰固定为 0（水平）：所有战斗都在水平面内，
  // 鼠标只控制左右转向，这样自由锁定模式下准星方向就是子弹方向。
  sensitivity: 0.0018, // 弧度 / 像素（2.0 视觉调整：0.0022 → 0.0018）
  smooth: 14, // 相机平滑速率（指数）
};

// ---------------------------------------------------------------------------
// 回合 / 护盾 / 能量球
// ---------------------------------------------------------------------------

export const MATCH = {
  countdownTicks: 180, // 开局倒计时 3 秒
  timeLimitSec: 120, // 2 分钟时限
  maxTimeLimitSec: 600,
};

export const SHIELD = {
  durationMs: 8000,
  cooldownMs: 5000,
  /** 护盾判定半径 = 角色半径 + 这个值（纯判定，能量球先撞护盾） */
  radiusPad: 14,
};

export const BALL_RULES = {
  lifetimeMs: 5000,
  outRadius: 1620, // 球心超过这个半径就销毁
  maxBalls: 64, // 安全阀；1v2 且球可横穿整个球体，正常并发约 20 颗
};

/**
 * 能量球按「阵营」着色，而不是按燕子/老鹰的角色色：
 * 玩家方恒为青色，AI 方恒为橙色。镜像对局里无论玩家选谁，
 * 弹幕颜色都固定，青色 = 你的球，橙色 = 对面的球，辨认可控。
 * 色相刻意拉开（青 ↔ 橙），比原来的浅蓝/浅红在白热核心下更容易区分。
 */
export const BALL_COLORS = {
  player: '#2EE6FF',
  enemy: '#FF5A1F',
};

// ---------------------------------------------------------------------------
// AI 难度（2.0 在 1.0 参数上整体小幅下调；三档保持 简单 < 普通 < 困难）
// ---------------------------------------------------------------------------
//
// 2.0 平衡：相对 1.0 统一调整（数值已四舍五入）：
//   reactionMs ×1.3、aimErrorDeg ×1.4、dodgeSkill ×0.85、
//   shieldWindowMs ×0.8、fireDiscipline ×0.9；lead / idleJitter 不变。
//   瞄准误差与开火纪律是平方关系，实际开火窗口约降到原来的 45%。

export const AI_DIFFICULTY = {
  easy: {
    key: 'easy',
    name: '简单',
    reactionMs: 585,
    aimErrorDeg: 19.5,
    dodgeSkill: 0.47,
    shieldWindowMs: 200,
    lead: false,
    fireDiscipline: 0.5,
    idleJitter: 0.5,
  },
  normal: {
    key: 'normal',
    name: '普通',
    reactionMs: 365,
    aimErrorDeg: 10,
    dodgeSkill: 0.61,
    shieldWindowMs: 360,
    lead: true,
    fireDiscipline: 0.74,
    idleJitter: 0.8,
  },
  hard: {
    key: 'hard',
    name: '困难',
    reactionMs: 210,
    aimErrorDeg: 3.5,
    dodgeSkill: 0.75,
    shieldWindowMs: 640,
    lead: true,
    fireDiscipline: 0.9,
    idleJitter: 1.0,
  },
};

export const AI_DIFFICULTY_ORDER = ['easy', 'normal', 'hard'];

// ---------------------------------------------------------------------------
// 平衡备忘（改动数值前先读这段）
// ---------------------------------------------------------------------------
//
// 1.0 锁定、2.0 不改的数值：
//   燕子 10 血 / 1 伤 / 3 层盾，老鹰 20 血 / 2 伤 / 5 层盾；
//   护盾时长与冷却也沿用 1.0。
// 2.0 平衡值（已调整）：
//   老鹰 1.5 发/秒、移速 390；燕子 2.25 发/秒、移速 585（均为老鹰的 1.5 倍）。
//   球速：燕子 1350 / 老鹰 960（均为 1.0 的 1.5 倍）。
//   老鹰体积：碰撞半径 20（燕子的 2 倍），3D 模型整体缩到 2/3。
//   AI 难度相对 1.0 整体小幅下调：reaction +30%、aimError +40%、
//   dodge -15%、shieldWindow -20%、fireDiscipline -10%；三档保持梯度。
//   瞄准误差与开火纪律是平方关系，实际开火窗口约降到原来的 45%。
//   60Hz 下开火冷却会保留溢出量，长局平均速率才能精确到 2.25 / 1.5。
// 1v2 现状：玩家选燕子时，外面是 2 只老鹰（合计 40 血、合计 3 发/秒）；
//   玩家选老鹰时，外面是 2 只燕子（合计 20 血、合计 4.5 发/秒、移速是玩家的 1.5 倍）。
//   本轮 AI 已整体削弱、双方移速提高，1v2 难度需要实际试玩确认；自对战只作参考。
//
// 想调难度，优先改：
//   · AI_DIFFICULTY 里的 reactionMs / aimErrorDeg / dodgeSkill /
//     shieldWindowMs / fireDiscipline；
//   · AI_ORBIT.standoff（AI 离球壳越远，球飞得越久，玩家越好躲）；
//   · ENEMY_COUNT（改 1 就退化成 1v1，需要同步检查 HUD 布局）。
// 攻速/移速/球速/老鹰体积/AI 难度都是 2.0 的平衡杠杆，可以继续调；
// smoke 会断言移速/球速等当前值和 AI 难度梯度。
// 当前不建议改的规格值：血量 10/20、伤害 1/2、护盾 3/5。
