/**
 * DOM 界面：菜单、操作说明、暂停、结算、提示条。
 * 游戏内 HUD 在 hud.js 里画，不放在 DOM（避免窗口缩放时飘）。
 */

import { ROLE_NAME } from '../../shared/config.js';

const screens = new Map();
for (const el of document.querySelectorAll('.screen')) {
  screens.set(el.dataset.screen, el);
}

let current = 'menu';
let toastTimer = 0;

export const UI = {
  show(name) {
    if (!screens.has(name)) return;
    for (const [key, el] of screens) el.classList.toggle('active', key === name);
    current = name;
  },
  hideAll() {
    for (const el of screens.values()) el.classList.remove('active');
    current = null;
  },
  get current() {
    return current;
  },
  toast(text, ms = 2400) {
    const el = document.getElementById('toast');
    if (!el) return;
    el.textContent = text;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), ms);
  },
  hideToast() {
    document.getElementById('toast')?.classList.remove('show');
  },
};

export class ChoiceGroups {
  constructor(root = document) {
    this.groups = new Map();
    this.listeners = [];
    for (const group of root.querySelectorAll('[data-choice]')) {
      const name = group.dataset.choice;
      const chips = [...group.querySelectorAll('.chip')];
      this.groups.set(name, { el: group, chips });
      for (const chip of chips) {
        chip.addEventListener('click', () => {
          this.set(name, chip.dataset.value);
          for (const fn of this.listeners) fn(name, chip.dataset.value);
        });
      }
    }
  }

  onChange(fn) {
    this.listeners.push(fn);
  }

  get(name) {
    const g = this.groups.get(name);
    if (!g) return null;
    const active = g.chips.find((c) => c.classList.contains('active'));
    return active ? active.dataset.value : null;
  }

  set(name, value) {
    const g = this.groups.get(name);
    if (!g) return;
    for (const chip of g.chips) {
      chip.classList.toggle('active', chip.dataset.value === value);
    }
  }
}

export function updateEnemyHint(role) {
  const el = document.getElementById('enemyHint');
  if (!el) return;
  const aiRole = role === 'eagle' ? 'swallow' : 'eagle';
  const cls = aiRole === 'eagle' ? 'accent-red' : 'accent-blue';
  el.innerHTML = `球壳外会出现 <b class="${cls}">2 只${ROLE_NAME[aiRole]}</b>`;
}

/** 主菜单「瞄准方式」下方的说明 */
export function updateAimHint(mode) {
  const el = document.getElementById('aimHint');
  if (!el) return;
  if (mode === 'free') {
    el.innerHTML =
      '自由锁定：能量球<b>沿准星水平方向直射</b>，不会自动追踪；需要自己左右转向瞄准';
  } else {
    el.innerHTML = '自动锁定：能量球<b>自动飞向锁定目标</b>，Tab 切换目标';
  }
}

export function showResult({ outcome, title, reason, stats }) {
  const panel = document.querySelector('.result-panel');
  panel?.classList.remove('win', 'lose', 'draw');
  if (outcome) panel?.classList.add(outcome);

  document.getElementById('resultTitle').textContent = title;
  document.getElementById('resultReason').textContent = reason;
  document.getElementById('resultStats').innerHTML = stats
    .map(
      (s) =>
        `<div class="stat"><b>${s.value}</b><span>${s.label}</span></div>`
    )
    .join('');
  UI.show('result');
}
