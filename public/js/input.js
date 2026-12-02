/**
 * 输入：键盘 + 指针锁定鼠标。
 *
 * 键位（物理 e.code，免疫中文输入法）：
 *   WASD 水平移动（相对视角）、左键/J 开火、右键/K 护盾、
 *   Tab 切锁定（仅自动锁定模式）、Esc 暂停、M 静音。
 *
 * 视角只有左右转向：鼠标上下不再改变俯仰。所有角色都在同一水平面内，
 * 俯仰固定后准星的水平方向就是自由锁定模式下的子弹方向。
 */

import { CAMERA } from '../../shared/config.js';

const MOVE_KEYS = new Set([
  'KeyW',
  'KeyA',
  'KeyS',
  'KeyD',
  'Space',
  'ShiftLeft',
  'ShiftRight',
  'KeyC',
  'KeyJ',
  'KeyK',
]);

export class InputManager {
  constructor(canvas) {
    this.canvas = canvas;
    this.down = new Set();
    this.mouseLeft = false;
    this.mouseRight = false;
    this.locked = false;
    this.yaw = 0;
    /** 固定为 0：鼠标上下不控制视角，相机始终水平取景 */
    this.pitch = 0;
    this.tabEdge = false;
    this.muteEdge = false;
    this.escEdge = false;
    this.onLockChange = null;
    this._attached = false;
  }

  attach() {
    if (this._attached) return;
    this._attached = true;

    window.addEventListener('keydown', (e) => this._onKeyDown(e));
    window.addEventListener('keyup', (e) => this._onKeyUp(e));
    document.addEventListener('mousemove', (e) => this._onMouseMove(e));
    document.addEventListener('mousedown', (e) => this._onMouseDown(e));
    document.addEventListener('mouseup', (e) => this._onMouseUp(e));
    document.addEventListener('pointerlockchange', () => this._onPointerLockChange());
    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('blur', () => this.clearAll());
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.clearAll();
    });
  }

  get isTyping() {
    const el = document.activeElement;
    return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable);
  }

  async requestLock() {
    try {
      const p = this.canvas.requestPointerLock();
      if (p && typeof p.catch === 'function') await p;
    } catch {
      // 浏览器可能拒绝（例如太短时间内的重复请求）；交给 lockHint 提示
    }
  }

  _onPointerLockChange() {
    this.locked = document.pointerLockElement === this.canvas;
    if (!this.locked) {
      this.mouseLeft = false;
      this.mouseRight = false;
    }
    if (this.onLockChange) this.onLockChange(this.locked);
  }

  _onKeyDown(e) {
    if (e.ctrlKey || e.altKey || e.metaKey) return; // F12 / Ctrl+R 等浏览器快捷键放行
    if (this.isTyping) return;

    if (e.code === 'Tab') {
      e.preventDefault();
      this.tabEdge = true;
      return;
    }
    if (e.code === 'KeyM') {
      this.muteEdge = true;
      return;
    }
    if (e.code === 'Escape') {
      this.escEdge = true;
      return;
    }
    if (MOVE_KEYS.has(e.code)) e.preventDefault();
    this.down.add(e.code);
  }

  _onKeyUp(e) {
    this.down.delete(e.code);
  }

  _onMouseMove(e) {
    if (!this.locked) return;
    // 相机在角色身后朝 +Z 看时，世界 +X 在屏幕左侧（屏幕右是 -X）。
    // 因此鼠标右移要让 yaw 减小，视线才会往屏幕右侧转。
    // movementY 被刻意忽略：俯仰固定为 0，鼠标不能上下转视角。
    this.yaw -= (e.movementX || 0) * CAMERA.sensitivity;
  }

  _onMouseDown(e) {
    if (!this.locked) return;
    if (e.button === 0) this.mouseLeft = true;
    if (e.button === 2) {
      e.preventDefault();
      this.mouseRight = true;
    }
  }

  _onMouseUp(e) {
    if (e.button === 0) this.mouseLeft = false;
    if (e.button === 2) this.mouseRight = false;
  }

  clearAll() {
    this.down.clear();
    this.mouseLeft = false;
    this.mouseRight = false;
  }

  resetView() {
    this.yaw = 0;
    this.pitch = 0;
  }

  _down(code) {
    return this.down.has(code);
  }

  get firing() {
    return this.mouseLeft || this._down('KeyJ');
  }

  get shielding() {
    return this.mouseRight || this._down('KeyK');
  }

  /** 视角方向（单位向量，+Z 为 yaw=0 时的正前方） */
  getForward() {
    const cp = Math.cos(this.pitch);
    return {
      x: Math.sin(this.yaw) * cp,
      y: Math.sin(this.pitch),
      z: Math.cos(this.yaw) * cp,
    };
  }

  /**
   * 屏幕右方向（相机空间 +X 在世界空间的方向）。
   * 相机朝 +Z 时这是 -X —— 不是直觉上的 +X，弄反会让 A/D 左右颠倒。
   */
  getRight() {
    return { x: -Math.cos(this.yaw), y: 0, z: Math.sin(this.yaw) };
  }

  /**
   * 世界坐标移动方向（未归一化；sim 会归一化）。
   * 所有角色只在同一水平面内移动：只取视角的 yaw 水平方向，忽略 pitch，
   * 也不再响应空格 / Shift 的升降。
   */
  getMove() {
    const fwd = (this._down('KeyW') ? 1 : 0) - (this._down('KeyS') ? 1 : 0);
    const strafe = (this._down('KeyD') ? 1 : 0) - (this._down('KeyA') ? 1 : 0);

    const f = { x: Math.sin(this.yaw), y: 0, z: Math.cos(this.yaw) };
    const r = this.getRight();
    return {
      x: f.x * fwd + r.x * strafe,
      y: 0,
      z: f.z * fwd + r.z * strafe,
    };
  }

  consumeTab() {
    const v = this.tabEdge;
    this.tabEdge = false;
    return v;
  }

  consumeMute() {
    const v = this.muteEdge;
    this.muteEdge = false;
    return v;
  }

  consumeEsc() {
    const v = this.escEdge;
    this.escEdge = false;
    return v;
  }
}
