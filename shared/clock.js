/**
 * 定步长时钟（累加器模式）—— 浏览器端使用。
 *
 * 为什么不能用 setInterval(fn, 16.67)：定时器误差会累积。
 * 正确做法是 rAF 里把真实时间累加，凑够一个 tick 就推进一次模拟。
 */

export const TICK_HZ = 60;
export const TICK_MS = 1000 / 60;
export const DT = 1 / 60;

const MAX_STEPS_PER_FRAME = 5;
const MAX_FRAME_MS = 250;

export class FixedStepClock {
  constructor() {
    this.tick = 0;
    this.acc = 0;
    this.last = 0;
    this.started = false;
  }

  /** 从暂停/后台恢复时调用，丢弃积压的时间 */
  reset(nowMs) {
    this.last = nowMs;
    this.acc = 0;
    this.started = true;
  }

  advance(nowMs) {
    if (!this.started) {
      this.reset(nowMs);
      return 0;
    }
    let ms = nowMs - this.last;
    this.last = nowMs;
    if (ms < 0) ms = 0;
    if (ms > MAX_FRAME_MS) ms = MAX_FRAME_MS;

    this.acc += ms;
    let steps = 0;
    while (this.acc >= TICK_MS && steps < MAX_STEPS_PER_FRAME) {
      this.acc -= TICK_MS;
      steps++;
      this.tick++;
    }
    if (this.acc >= TICK_MS) this.acc = 0; // 追不上就放弃积压，避免死亡螺旋
    return steps;
  }

  get alpha() {
    return this.acc / TICK_MS;
  }
}
