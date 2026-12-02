/**
 * 纯逻辑常量：阶段、护盾状态、事件码、胜负原因。
 * 2.0 没有联机，所以没有任何网络消息枚举。
 */

export const SIM_PHASE = {
  COUNTDOWN: 'countdown',
  PLAYING: 'playing',
  OVER: 'over',
};

/** 护盾状态 */
export const SHIELD_STATE = {
  READY: 0,
  ACTIVE: 1,
  COOLDOWN: 2,
};

/** 阵营 / 胜负方 */
export const SIDE = {
  PLAYER: 'player',
  AI: 'ai',
  DRAW: 'draw',
};

/** 一次性事件（渲染层读完即弃） */
export const EV = {
  COUNTDOWN: 0, // 倒计时数字变化（a = 剩余秒）
  START: 1, // 倒计时结束
  SHOOT: 2, // 发射（a = 所在 slot）
  SHELL_CROSS: 3, // 能量球穿过球壳（a = 所在 slot）
  HIT: 4, // 命中扣血（a = 被打中的 slot）
  SHIELD_ON: 5, // 开盾
  SHIELD_BLOCK: 6, // 护盾挡下一次伤害
  BREAK: 7, // 护盾被打碎
  SHIELD_END: 8, // 护盾自然到期
  DEATH: 9, // 阵亡（a = 所在 slot）
  WIN: 10, // 对局结束（a 不使用）
};

export const WIN_REASON = {
  HP: 'hp',
  TIMEOUT: 'timeout',
};

export const WIN_REASON_TEXT = {
  [WIN_REASON.HP]: '击落',
  [WIN_REASON.TIMEOUT]: '时间到',
};
