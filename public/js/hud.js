/**
 * 游戏内 HUD —— 独立 2D canvas，覆盖在 3D 画面之上。
 *
 * 显示：玩家血条/护盾、两个 AI 的血条/护盾、计时器、锁定括号、
 *       屏幕外敌人方向箭头、倒计时、受击红闪、低血量警示。
 */

import * as THREE from 'three';
import { ROLE_NAME, ENEMY_ACCENTS, getRoleConfig } from '../../shared/config.js';
import { SHIELD_STATE, SIM_PHASE } from '../../shared/constants.js';

const FONT = `'Segoe UI', 'Microsoft YaHei', 'PingFang SC', sans-serif`;

function roundRect(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

export class Hud {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.w = 0;
    this.h = 0;
    this.dpr = 1;
    this.damageFlash = 0;
    this._v = new THREE.Vector3();
    this._camDir = new THREE.Vector3();
    this._local = new THREE.Vector3();
    this.resize();
  }

  resize() {
    this.w = window.innerWidth;
    this.h = window.innerHeight;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.round(this.w * this.dpr);
    this.canvas.height = Math.round(this.h * this.dpr);
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
  }

  flashDamage() {
    this.damageFlash = 1;
  }

  clear() {
    this.ctx.clearRect(0, 0, this.w, this.h);
  }

  /**
   * @param {object} state sim 状态
   * @param {object} opts {camera, lockSlot, aimMode, time, visible}
   */
  draw(state, { camera, lockSlot, aimMode = 'lock', time, visible = true }) {
    const ctx = this.ctx;
    this.clear();
    if (!visible || !state) return;

    const S = Math.max(0.82, Math.min(1.5, Math.min(this.w / 1280, this.h / 720)));
    const player = state.player;
    const enemies = state.enemies;

    // 受击红闪 / 低血量暗角（先画在最底层）
    if (this.damageFlash > 0) {
      this.damageFlash = Math.max(0, this.damageFlash - 0.035);
      this._edgeGlow(ctx, `rgba(255,60,50,${0.36 * this.damageFlash})`, 160 * S);
    }
    const hpPct = player.hp / player.maxHp;
    if (hpPct > 0 && hpPct < 0.34) {
      const pulse = 0.16 + 0.1 * Math.sin(time * 6);
      this._edgeGlow(ctx, `rgba(255,50,40,${pulse * (1 - hpPct / 0.34)})`, 120 * S);
    }

    this._drawTimer(ctx, state, S);
    this._drawPlayerPanel(ctx, state, S);
    this._drawEnemyPanel(ctx, state, S);

    if (camera) {
      const info = this._enemyScreenInfo(camera, state, lockSlot, S);
      this._drawLockAndArrows(ctx, state, info, lockSlot, S, time);
    }

    this._drawCrosshair(ctx, S, state, lockSlot, aimMode);

    if (state.phase === SIM_PHASE.COUNTDOWN) this._drawCountdown(ctx, state, S);
  }

  // -------------------------------------------------------------------------

  _edgeGlow(ctx, color, size) {
    const g = ctx.createRadialGradient(
      this.w / 2, this.h / 2, Math.min(this.w, this.h) * 0.32,
      this.w / 2, this.h / 2, Math.max(this.w, this.h) * 0.72
    );
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(1, color);
    ctx.save();
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, this.w, this.h);
    ctx.restore();
  }

  _drawTimer(ctx, state, S) {
    const left = Math.max(0, Math.ceil(this._remainingMs(state) / 1000));
    const mm = Math.floor(left / 60);
    const ss = left % 60;
    const urgent = left <= 30 && state.phase === SIM_PHASE.PLAYING;
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `800 ${Math.round(28 * S)}px ${FONT}`;
    ctx.fillStyle = urgent ? '#ff6b57' : 'rgba(232,238,252,0.92)';
    ctx.shadowColor = urgent ? 'rgba(255,80,60,0.6)' : 'rgba(120,190,255,0.3)';
    ctx.shadowBlur = 18 * S;
    ctx.fillText(`${mm}:${String(ss).padStart(2, '0')}`, this.w / 2, 34 * S);
    ctx.shadowBlur = 0;
    ctx.font = `600 ${Math.round(10 * S)}px ${FONT}`;
    ctx.fillStyle = 'rgba(140,155,181,0.72)';
    ctx.fillText('剩余时间', this.w / 2, 55 * S);
    ctx.restore();
  }

  _remainingMs(state) {
    const TICK_MS = 1000 / 60;
    if (state.phase === SIM_PHASE.COUNTDOWN) return state.timeLimitTicks * TICK_MS;
    return Math.max(0, (state.timeLimitTicks - (state.tick - state.startTick)) * TICK_MS);
  }

  _drawPlayerPanel(ctx, state, S) {
    const p = state.player;
    const cfg = getRoleConfig(p.role);
    const pad = 20 * S;
    const x = pad;
    const y = this.h - 96 * S;
    const w = 330 * S;

    ctx.save();
    ctx.fillStyle = 'rgba(7,11,20,0.58)';
    roundRect(ctx, x - 12 * S, y - 10 * S, w + 24 * S, 94 * S, 12 * S);
    ctx.fill();
    ctx.strokeStyle = 'rgba(140,170,220,0.14)';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.font = `800 ${Math.round(17 * S)}px ${FONT}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = cfg.color;
    ctx.fillText(ROLE_NAME[p.role], x, y + 10 * S);
    ctx.font = `700 ${Math.round(10 * S)}px ${FONT}`;
    ctx.fillStyle = 'rgba(232,238,252,0.6)';
    ctx.fillText('你', x + 52 * S, y + 10 * S);

    this._hpBar(ctx, x, y + 20 * S, w, 17 * S, p, cfg);

    // 护盾层数与冷却
    const sy = y + 55 * S;
    const max = cfg.shieldCharges;
    const active = p.shieldState === SHIELD_STATE.ACTIVE;
    const cooling = p.shieldState === SHIELD_STATE.COOLDOWN;
    ctx.font = `700 ${Math.round(11 * S)}px ${FONT}`;
    ctx.fillStyle = active ? cfg.color : cooling ? 'rgba(255,255,255,0.42)' : 'rgba(255,255,255,0.65)';
    ctx.fillText(active ? '护盾展开' : cooling ? `护盾冷却 ${(p.shieldCdRemain / 1000).toFixed(1)}s` : '护盾就绪', x, sy + 5 * S);

    const pipX = x + 110 * S;
    for (let i = 0; i < max; i++) {
      const cx = pipX + i * 16 * S;
      const filled = i < p.shieldCharges;
      ctx.beginPath();
      ctx.arc(cx, sy, 4.6 * S, 0, Math.PI * 2);
      if (filled) {
        ctx.fillStyle = active ? cfg.color : 'rgba(232,238,252,0.8)';
        ctx.fill();
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.fillStyle = `rgba(${cfg.glowRgb},0.18)`;
        ctx.beginPath();
        ctx.arc(cx, sy, 9 * S, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      } else {
        ctx.strokeStyle = 'rgba(255,255,255,0.25)';
        ctx.lineWidth = 1.2;
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  _hpBar(ctx, x, y, w, h, entity, cfg) {
    ctx.fillStyle = 'rgba(255,255,255,0.09)';
    roundRect(ctx, x, y, w, h, 5 * S_round(h));
    ctx.fill();

    const ratio = Math.max(0, Math.min(1, entity.hp / entity.maxHp));
    if (ratio > 0) {
      const grd = ctx.createLinearGradient(x, 0, x + w, 0);
      grd.addColorStop(0, cfg.colorDim);
      grd.addColorStop(1, cfg.color);
      ctx.fillStyle = grd;
      roundRect(ctx, x, y, Math.max(3, w * ratio), h, 5 * S_round(h));
      ctx.fill();
    }
    ctx.strokeStyle = 'rgba(255,255,255,0.18)';
    ctx.lineWidth = 1;
    roundRect(ctx, x, y, w, h, 5 * S_round(h));
    ctx.stroke();

    ctx.font = `800 ${Math.round(11 * h / 17)}px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#fff';
    ctx.fillText(`${Math.max(0, Math.ceil(entity.hp))} / ${entity.maxHp}`, x + w / 2, y + h / 2 + 0.5);
  }

  _drawEnemyPanel(ctx, state, S) {
    const pad = 20 * S;
    const w = 292 * S;
    const x = this.w - pad - w;
    let y = 20 * S;

    ctx.save();
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';

    for (let i = 0; i < state.enemies.length; i++) {
      const e = state.enemies[i];
      const cfg = getRoleConfig(e.role);
      const accent = ENEMY_ACCENTS[i % ENEMY_ACCENTS.length];

      ctx.fillStyle = 'rgba(7,11,20,0.5)';
      roundRect(ctx, x - 10 * S, y - 6 * S, w + 20 * S, 56 * S, 10 * S);
      ctx.fill();
      ctx.strokeStyle = e.alive ? 'rgba(140,170,220,0.12)' : 'rgba(140,170,220,0.06)';
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(x + 5 * S, y + 10 * S, 4.5 * S, 0, Math.PI * 2);
      ctx.fillStyle = e.alive ? accent : 'rgba(140,155,181,0.35)';
      ctx.fill();

      ctx.font = `800 ${Math.round(13 * S)}px ${FONT}`;
      ctx.fillStyle = e.alive ? accent : 'rgba(140,155,181,0.55)';
      ctx.fillText(`敌${i + 1}`, x + 16 * S, y + 14 * S);
      ctx.font = `600 ${Math.round(10.5 * S)}px ${FONT}`;
      ctx.fillStyle = 'rgba(232,238,252,0.55)';
      ctx.fillText(ROLE_NAME[e.role], x + 52 * S, y + 14 * S);

      if (!e.alive) {
        ctx.font = `700 ${Math.round(11 * S)}px ${FONT}`;
        ctx.textAlign = 'right';
        ctx.fillStyle = 'rgba(255,120,100,0.75)';
        ctx.fillText('已击落', x + w - 8 * S, y + 14 * S);
        ctx.textAlign = 'left';
      } else {
        this._hpBar(ctx, x, y + 23 * S, w, 13 * S, e, cfg);

        // 小护盾点
        const max = cfg.shieldCharges;
        const startX = x + w - (max * 12 + 2) * S;
        for (let k = 0; k < max; k++) {
          const cx = startX + k * 12 * S;
          ctx.beginPath();
          ctx.arc(cx, y + 47 * S, 3 * S, 0, Math.PI * 2);
          if (k < e.shieldCharges) {
            ctx.fillStyle = accent;
            ctx.fill();
          } else {
            ctx.strokeStyle = 'rgba(255,255,255,0.22)';
            ctx.lineWidth = 1;
            ctx.stroke();
          }
        }
        ctx.font = `600 ${Math.round(9.5 * S)}px ${FONT}`;
        ctx.textAlign = 'right';
        ctx.fillStyle = 'rgba(232,238,252,0.42)';
        ctx.fillText(
          e.shieldState === SHIELD_STATE.ACTIVE ? '护盾展开' : e.shieldState === SHIELD_STATE.COOLDOWN ? '护盾冷却' : '护盾就绪',
          startX - 8 * S,
          y + 50 * S
        );
        ctx.textAlign = 'left';
      }

      y += 66 * S;
    }
    ctx.restore();
  }

  /** 计算所有敌人的屏幕位置 / 是否在视野内 */
  _enemyScreenInfo(camera, state, lockSlot, S) {
    camera.getWorldDirection(this._camDir);
    const out = [];
    for (let i = 0; i < state.enemies.length; i++) {
      const e = state.enemies[i];
      this._v.set(e.pos.x, e.pos.y, e.pos.z);
      this._local.copy(this._v).applyMatrix4(camera.matrixWorldInverse);
      const behind = this._local.z > 0;

      this._v.project(camera);
      let sx = (this._v.x * 0.5 + 0.5) * this.w;
      let sy = (-this._v.y * 0.5 + 0.5) * this.h;
      const margin = 58 * S;
      const onScreen = !behind && sx > margin && sx < this.w - margin && sy > margin && sy < this.h - margin;

      // 屏幕方向（相机空间 → 屏幕方向）
      let dx = this._local.x;
      let dy = -this._local.y;
      if (behind) {
        dx = -dx;
        dy = -dy;
      }
      if (Math.abs(dx) < 1e-4 && Math.abs(dy) < 1e-4) dy = 1;
      const len = Math.hypot(dx, dy) || 1;
      dx /= len;
      dy /= len;

      out.push({
        enemy: e,
        index: i,
        sx,
        sy,
        onScreen,
        behind,
        dx,
        dy,
        accent: ENEMY_ACCENTS[i % ENEMY_ACCENTS.length],
        isLock: e.slot === lockSlot,
        dist: Math.hypot(e.pos.x - state.player.pos.x, e.pos.y - state.player.pos.y, e.pos.z - state.player.pos.z),
      });
    }
    return out;
  }

  _drawLockAndArrows(ctx, state, info, lockSlot, S, time) {
    const margin = 58 * S;
    for (const it of info) {
      if (!it.enemy.alive) continue;
      if (it.onScreen) {
        if (it.isLock) {
          this._lockBracket(ctx, it.sx, it.sy, it.enemy, it.accent, S, time);
        } else {
          // 非锁定敌人只画一个很淡的小圈，避免干扰
          ctx.save();
          ctx.strokeStyle = `${it.accent}66`;
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.arc(it.sx, it.sy, 18 * S, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        }
      } else {
        // 屏幕外方向箭头
        const cx = this.w / 2;
        const cy = this.h / 2;
        const tx = Math.abs(it.dx) > 1e-4 ? (cx - margin) / Math.abs(it.dx) : Infinity;
        const ty = Math.abs(it.dy) > 1e-4 ? (cy - margin) / Math.abs(it.dy) : Infinity;
        const t = Math.min(tx, ty);
        const ax = cx + it.dx * t;
        const ay = cy + it.dy * t;
        const ang = Math.atan2(it.dy, it.dx);

        ctx.save();
        ctx.translate(ax, ay);
        ctx.rotate(ang);
        ctx.fillStyle = it.accent;
        ctx.globalAlpha = it.isLock ? 0.95 : 0.62;
        ctx.beginPath();
        ctx.moveTo(13 * S, 0);
        ctx.lineTo(-8 * S, 8 * S);
        ctx.lineTo(-8 * S, -8 * S);
        ctx.closePath();
        ctx.fill();
        ctx.restore();

        ctx.save();
        ctx.font = `700 ${Math.round(10.5 * S)}px ${FONT}`;
        ctx.fillStyle = it.accent;
        ctx.globalAlpha = it.isLock ? 0.95 : 0.62;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(`敌${it.index + 1} · ${Math.round(it.dist)}`, ax - it.dx * 20 * S, ay - it.dy * 20 * S);
        ctx.restore();
      }
    }
  }

  _lockBracket(ctx, x, y, enemy, accent, S, time) {
    const cfg = getRoleConfig(enemy.role);
    const r = Math.max(24 * S, Math.min(66 * S, cfg.radius * 1.4 * S));
    const a0 = time * 1.5;
    const arc = Math.PI / 3.2;

    ctx.save();
    ctx.strokeStyle = accent;
    ctx.lineWidth = 2;
    ctx.shadowColor = accent;
    ctx.shadowBlur = 12 * S;
    for (let i = 0; i < 4; i++) {
      const base = a0 + (i * Math.PI) / 2;
      ctx.beginPath();
      ctx.arc(x, y, r, base, base + arc);
      ctx.stroke();
    }
    ctx.shadowBlur = 0;

    ctx.font = `800 ${Math.round(10.5 * S)}px ${FONT}`;
    ctx.fillStyle = accent;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText('锁定', x, y + r + 7 * S);
    ctx.font = `600 ${Math.round(9.5 * S)}px ${FONT}`;
    ctx.fillStyle = 'rgba(232,238,252,0.6)';
    ctx.fillText(ROLE_NAME[enemy.role], x, y + r + 23 * S);
    ctx.restore();
  }

  _drawCrosshair(ctx, S, state, lockSlot, aimMode) {
    const cx = this.w / 2;
    const cy = this.h / 2;
    ctx.save();
    if (aimMode === 'free') {
      // 自由锁定：四向刻线准星，明确提示「子弹沿准星直射」
      const inner = 5.5 * S;
      const outer = 16 * S;
      ctx.strokeStyle = 'rgba(232,238,252,0.82)';
      ctx.lineWidth = 1.6;
      for (let i = 0; i < 4; i++) {
        const a = (i * Math.PI) / 2;
        const ca = Math.cos(a);
        const sa = Math.sin(a);
        ctx.beginPath();
        ctx.moveTo(cx + ca * inner, cy + sa * inner);
        ctx.lineTo(cx + ca * outer, cy + sa * outer);
        ctx.stroke();
      }
      ctx.strokeStyle = 'rgba(232,238,252,0.4)';
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.arc(cx, cy, 3.2 * S, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = 'rgba(160,210,255,0.95)';
      ctx.beginPath();
      ctx.arc(cx, cy, 1.5 * S, 0, Math.PI * 2);
      ctx.fill();

      ctx.font = `700 ${Math.round(10 * S)}px ${FONT}`;
      ctx.fillStyle = 'rgba(150,190,240,0.72)';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText('自由锁定 · 直射', cx, cy + 23 * S);
    } else {
      ctx.strokeStyle = 'rgba(232,238,252,0.55)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(cx, cy, 3.5 * S, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = 'rgba(232,238,252,0.75)';
      ctx.beginPath();
      ctx.arc(cx, cy, 1.2 * S, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  _drawCountdown(ctx, state, S) {
    const n = Math.ceil(state.countdownTicks / 60);
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `900 ${Math.round(110 * S)}px ${FONT}`;
    ctx.fillStyle = 'rgba(232,238,252,0.92)';
    ctx.shadowColor = 'rgba(100,180,255,0.5)';
    ctx.shadowBlur = 36 * S;
    ctx.fillText(n > 0 ? String(n) : '开始', this.w / 2, this.h / 2 - 30 * S);
    ctx.shadowBlur = 0;
    ctx.font = `600 ${Math.round(14 * S)}px ${FONT}`;
    ctx.fillStyle = 'rgba(140,155,181,0.85)';
    ctx.fillText('准备', this.w / 2, this.h / 2 + 56 * S);
    ctx.restore();
  }
}

function S_round(h) {
  return Math.max(2, Math.min(8, h / 3));
}
