/**
 * 无头浏览器自检 —— 用本机 Edge/Chrome 真正把 3D 页面跑起来。
 *
 * 检查：
 *   1. 控制台没有报错 / 未捕获异常；
 *   2. Three.js 真的渲染出了东西（draw calls / triangles > 0）；
 *   3. 点「开始对战」后进入 game，倒计时结束后 tick 在推进；
 *   4. 键盘/鼠标输入：移动、开火、左右转向、上下不改变俯仰；
 *   5. 自由锁定：默认选中，子弹沿准星方向直射，Tab 不生效；自动锁定仍可选；
 *   6. 双方子弹颜色按阵营区分（玩家青 / AI 橙）；
 *   7. 截图保存到 tools/shots/。
 *
 * 用法：先 npm start，再 npm run check
 * 零依赖：用 Node 22+ 自带的全局 WebSocket 走 CDP。
 */

import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const BROWSER =
  process.env.BROWSER ||
  [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  ].find((p) => fs.existsSync(p));

const PAGE_URL = process.env.URL || 'http://localhost:3100';
// 随机调试端口：避免上一次无头浏览器残留进程占着 9333 时，新进程连到旧页面
const PORT = Number(process.env.CDP_PORT) || 9300 + Math.floor(Math.random() * 500);
const SHOT_DIR = path.resolve('tools/shots');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let passed = 0;
let failed = 0;
const errors = [];

function check(name, cond, detail = '') {
  if (cond) {
    passed++;
    console.log(`  ✓ ${name}`);
  } else {
    failed++;
    console.log(`  ✗ ${name}${detail ? '  —— ' + detail : ''}`);
  }
}

if (!BROWSER) {
  console.error('找不到 Edge 或 Chrome，请用 BROWSER=<路径> 指定');
  process.exit(1);
}
if (typeof WebSocket !== 'function') {
  console.error('需要 Node 22+（自带全局 WebSocket）');
  process.exit(1);
}

class CDP {
  constructor(url) {
    this.url = url;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.handlers = new Map();
  }

  async connect() {
    this.ws = new WebSocket(this.url);
    await new Promise((res, rej) => {
      this.ws.onopen = res;
      this.ws.onerror = (e) => rej(new Error('WebSocket 连接失败'));
    });
    this.ws.onmessage = (e) => {
      let msg;
      try {
        msg = JSON.parse(e.data);
      } catch {
        return;
      }
      if (msg.id) {
        const p = this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error.message));
        else p.resolve(msg.result);
        return;
      }
      const list = this.handlers.get(msg.method);
      if (list) for (const fn of list) fn(msg.params);
    };
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  on(method, fn) {
    if (!this.handlers.has(method)) this.handlers.set(method, []);
    this.handlers.get(method).push(fn);
  }

  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.text || 'evaluate failed');
    }
    return res.result?.value;
  }

  close() {
    try {
      this.ws?.close();
    } catch {
      /* ignore */
    }
  }
}

/** 轮询一个布尔表达式，规避无头浏览器帧率抖动造成的固定 sleep 假失败 */
async function waitFor(cdp, expr, timeoutMs = 8000, interval = 120) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const v = await cdp.eval(expr);
    if (v) return v;
    await sleep(interval);
  }
  return null;
}

async function clickAt(cdp, id) {
  const p = await cdp.eval(`(() => {
    const r = document.getElementById('${id}').getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  })()`);
  await cdp.send('Input.dispatchMouseEvent', {
    type: 'mousePressed', x: p.x, y: p.y, button: 'left', clickCount: 1,
  });
  await cdp.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased', x: p.x, y: p.y, button: 'left', clickCount: 1,
  });
}

async function waitForEndpoint(timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/json/version`);
      if (r.ok) return await r.json();
    } catch {
      /* retry */
    }
    await sleep(250);
  }
  throw new Error('浏览器调试端口没有起来');
}

async function main() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ysy2-edge-'));
  fs.mkdirSync(SHOT_DIR, { recursive: true });

  const args = [
    '--headless=new',
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-extensions',
    '--disable-component-update',
    '--mute-audio',
    '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader',
    '--window-size=1440,900',
    'about:blank',
  ];

  const child = spawn(BROWSER, args, { stdio: 'ignore' });
  let cdp = null;
  try {
    await waitForEndpoint();
    const list = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json());
    let page = list.find((t) => t.type === 'page');
    if (!page) {
      page = await fetch(
        `http://127.0.0.1:${PORT}/json/new?${encodeURIComponent(PAGE_URL)}`,
        { method: 'PUT' }
      ).then((r) => r.json());
    }

    cdp = new CDP(page.webSocketDebuggerUrl);
    await cdp.connect();
    cdp.on('Runtime.exceptionThrown', (p) => {
      const d = p.exceptionDetails;
      errors.push(d?.exception?.description || d?.text || 'unknown exception');
    });
    cdp.on('Runtime.consoleAPICalled', (p) => {
      if (p.type !== 'error') return;
      const text = (p.args || [])
        .map((a) => a.value ?? a.description ?? '')
        .join(' ');
      errors.push(text || 'console.error');
    });
    cdp.on('Log.entryAdded', (p) => {
      if (p.entry?.level === 'error') errors.push(p.entry.text);
    });

    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable');
    await cdp.send('Page.enable');
    await cdp.send('Page.bringToFront').catch(() => {});
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});

    await cdp.send('Page.navigate', { url: PAGE_URL });
    const booted = await waitFor(cdp, '!!window.__ysy2Booted && !!window.__ysy2', 10000);
    await sleep(600);
    check('页面模块启动成功', booted === true, String(booted));

    if (!booted) {
      console.log('  页面错误：', errors.slice(0, 8));
      throw new Error('页面没有启动，后续检查无法进行');
    }

    const menuInfo = await cdp.eval(`(() => {
      const r = window.__ysy2.world.renderer;
      return {
        calls: r.info.render.calls,
        tris: r.info.render.triangles,
        canvases: document.querySelectorAll('canvas').length,
        mode: window.__ysy2.app.mode,
        aimDefault: document.querySelector('[data-choice="aim"] .chip[data-value="free"]').classList.contains('active'),
        aimHint: document.getElementById('aimHint').textContent,
      };
    })()`);
    check('菜单渲染有 draw call', menuInfo.calls > 0, `calls=${menuInfo.calls}`);
    check('场景里有三角形', menuInfo.tris > 0, `tris=${menuInfo.tris}`);
    check('两个 canvas（3D + HUD）', menuInfo.canvases === 2, `实际 ${menuInfo.canvases}`);
    check('初始在菜单', menuInfo.mode === 'menu', String(menuInfo.mode));
    check('默认瞄准方式是自由锁定', menuInfo.aimDefault === true, menuInfo.aimHint);

    const menuShot = await cdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(SHOT_DIR, 'menu.png'), Buffer.from(menuShot.data, 'base64'));

    // 下面的自动锁定 / Tab 测试需要显式切回自动锁定；默认自由锁定已在上方验证。
    await cdp.eval(`document.querySelector('[data-choice="aim"] .chip[data-value="lock"]').click()`);
    await sleep(150);

    // ---- 开始一局（用真实鼠标事件，才能拿到 pointer lock 的用户手势）-------
    await clickAt(cdp, 'btnStart');
    await waitFor(
      cdp,
      `document.pointerLockElement === document.getElementById('game') && document.getElementById('lockHint').hidden`,
      4000
    );
    await sleep(300);
    const started = await cdp.eval(`(() => {
      const a = window.__ysy2.app;
      return {
        mode: a.mode,
        enemies: a.state ? a.state.enemies.length : -1,
        phase: a.state?.phase,
        locked: document.pointerLockElement === document.getElementById('game'),
        hintHidden: document.getElementById('lockHint').hidden,
      };
    })()`);
    check('点击开始后进入对局', started.mode === 'game', String(started.mode));
    check('球壳外有 2 个 AI', started.enemies === 2, `实际 ${started.enemies}`);
    check('真实点击能锁定鼠标', started.locked === true, `locked=${started.locked}`);
    check('锁定时隐藏「点击画面锁定鼠标」提示', started.hintHidden === true);

    // 等倒计时结束（3 秒），用轮询避免无头浏览器掉帧导致固定等待不够
    await waitFor(cdp, `window.__ysy2.app.state && window.__ysy2.app.state.phase === 'playing'`, 10000);
    await sleep(250);
    const before = await cdp.eval(`(() => {
      const s = window.__ysy2.app.state;
      return { tick: s.tick, phase: s.phase, px: s.player.pos.x, py: s.player.pos.y, pz: s.player.pos.z, shots: s.player.shots };
    })()`);
    check('倒计时结束进入 playing', before.phase === 'playing', String(before.phase));
    check('模拟 tick 在推进', before.tick > 180, `tick=${before.tick}`);

    const framing = await cdp.eval(`(() => {
      const c = window.__ysy2.chase;
      const p = window.__ysy2.app.state.player.pos;
      const v = c.projectPoint(p);
      return { ndcY: v.y, fromTop: 0.5 - v.y * 0.5 };
    })()`);
    check(
      '玩家角色位于画面下三分之一',
      framing.fromTop > 0.6 && framing.fromTop < 0.75,
      `距顶部 ${(framing.fromTop * 100).toFixed(1)}%`
    );

    // 键盘输入：向前飞
    await cdp.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW' }))`);
    await sleep(650);
    await cdp.eval(`window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyW' }))`);
    const after = await cdp.eval(`(() => {
      const s = window.__ysy2.app.state;
      return { px: s.player.pos.x, py: s.player.pos.y, pz: s.player.pos.z };
    })()`);
    const moved = Math.hypot(after.px - before.px, after.py - before.py, after.pz - before.pz);
    check('WASD 输入能移动玩家', moved > 5, `位移 ${moved.toFixed(1)}`);

    // ---- 贴壳取景：相机跟到球壳外，角色仍在画面下三分之一 -----------------
    await cdp.eval(`(() => {
      const a = window.__ysy2;
      const p = a.app.state.player.pos;
      p.x = 0; p.y = 0; p.z = 589; // 燕子内壁 (613 - 24)
      a.input.yaw = Math.PI;
      a.input.pitch = 0;
    })()`);
    await sleep(900);
    const edge = await cdp.eval(`(() => {
      const a = window.__ysy2;
      const cam = a.chase.camera;
      const v = a.chase.projectPoint(a.app.state.player.pos);
      return {
        camR: Math.hypot(cam.position.x, cam.position.y, cam.position.z),
        fromTop: 0.5 - v.y * 0.5,
      };
    })()`);
    check(
      '贴壳时相机跟到球壳外，不再卡在边界',
      edge.camR > 620,
      `|cam|=${edge.camR.toFixed(0)}`
    );
    check(
      '贴壳时角色仍在画面下三分之一',
      edge.fromTop > 0.6 && edge.fromTop < 0.75,
      `距顶部 ${(edge.fromTop * 100).toFixed(1)}%`
    );
    const edgeShot = await cdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(SHOT_DIR, 'boundary.png'), Buffer.from(edgeShot.data, 'base64'));

    await cdp.eval(`(() => {
      const a = window.__ysy2;
      const p = a.app.state.player.pos;
      p.x = 0; p.y = 0; p.z = 0;
      a.input.yaw = 0;
      a.input.pitch = 0;
    })()`);
    await sleep(500);

    // 后面全是输入/UI 测试：先回满血并让 AI 停火，
    // 避免 960 速度的 AI 球在测试期间击落玩家。
    await cdp.eval(`(() => {
      const s = window.__ysy2.app.state;
      s.player.hp = s.player.maxHp;
      for (const e of s.enemies) e.fireCd = 1e12;
      s.balls.length = 0;
    })()`);
    await sleep(150);

    // 开火
    const shots0 = await cdp.eval(`window.__ysy2.app.state.player.shots`);
    await cdp.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyJ' }))`);
    await sleep(700);
    await cdp.eval(`window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyJ' }))`);
    const shots1 = await cdp.eval(`window.__ysy2.app.state.player.shots`);
    check('J 键能开火', shots1 > shots0, `${shots0} → ${shots1}`);

    const gameInfo = await cdp.eval(`(() => {
      const a = window.__ysy2.app;
      const r = window.__ysy2.world.renderer;
      const s = a.state;
      return {
        calls: r.info.render.calls,
        tris: r.info.render.triangles,
        balls: s.balls.length,
        ballViews: a.ballViews.size,
        views: a.views.size,
        scales: [...a.views.entries()].map(([slot, v]) => [slot, v.group.scale.x]),
        birdStats: [...a.views.values()].map((v) => {
          let meshes = 0;
          let tris = 0;
          const walk = (o) => {
            if (!o.visible) return;
            if (o.isMesh) {
              meshes++;
              const g = o.geometry;
              tris += (g.index ? g.index.count : g.attributes.position.count) / 3;
            }
            for (const c of o.children) walk(c);
          };
          for (const c of v.group.children) if (c !== v.shieldGroup) walk(c);
          return { role: v.role, meshes, tris: Math.round(tris) };
        }),
        hp: s.player.hp,
        aiHp: s.enemies.map(e => e.hp),
        ys: [s.player.pos.y, ...s.enemies.map(e => e.pos.y)],
        ballYs: s.balls.map(b => b.pos.y),
        phase: s.phase,
      };
    })()`);
    check('对局中仍在渲染', gameInfo.calls > 0 && gameInfo.tris > 0, `calls=${gameInfo.calls} tris=${gameInfo.tris}`);
    check('三个角色模型都在', gameInfo.views === 3, `views=${gameInfo.views}`);
    const scaleBySlot = Object.fromEntries(gameInfo.scales);
    check(
      '玩家模型保持 1×，AI 老鹰模型缩到 2/3',
      Math.abs(scaleBySlot[0] - 1) < 1e-9 &&
        [1, 2].every((slot) => Math.abs(scaleBySlot[slot] - 2 / 3) < 1e-9),
      JSON.stringify(scaleBySlot)
    );
    const totalBirdMeshes = gameInfo.birdStats.reduce((sum, s) => sum + s.meshes, 0);
    const totalBirdTris = gameInfo.birdStats.reduce((sum, s) => sum + s.tris, 0);
    check(
      '每只鸟的 mesh 数受控（合并羽片）',
      gameInfo.birdStats.every((s) => s.meshes <= 12),
      JSON.stringify(gameInfo.birdStats)
    );
    check(
      '每只鸟的三角形数受控',
      gameInfo.birdStats.every((s) => s.tris <= 5000),
      JSON.stringify(gameInfo.birdStats)
    );
    check(
      '三只鸟总模型预算受控',
      totalBirdMeshes <= 36 && totalBirdTris <= 15000,
      `meshes=${totalBirdMeshes} tris=${totalBirdTris}`
    );
    check('整场景 draw call 预算', gameInfo.calls <= 110, `calls=${gameInfo.calls}`);
    check('整场景三角形预算', gameInfo.tris <= 40000, `tris=${gameInfo.tris}`);
    check('能量球视图数量与模拟一致', gameInfo.ballViews === gameInfo.balls, `${gameInfo.ballViews} vs ${gameInfo.balls}`);
    check('所有角色都在同一水平面', gameInfo.ys.every((y) => Math.abs(y) < 1e-6), JSON.stringify(gameInfo.ys));
    check('所有能量球都在同一水平面', gameInfo.ballYs.every((y) => Math.abs(y) < 1e-6), JSON.stringify(gameInfo.ballYs));
    check('AI 仍在战斗', gameInfo.phase === 'playing' || gameInfo.phase === 'over', String(gameInfo.phase));

    const battleShot = await cdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(SHOT_DIR, 'battle.png'), Buffer.from(battleShot.data, 'base64'));

    // ---- 鼠标视角、Tab 切换、护盾 ----------------------------------------
    const yaw0 = await cdp.eval('window.__ysy2.input.yaw');
    await cdp.eval(`(() => {
      const ev = new MouseEvent('mousemove', { bubbles: true });
      Object.defineProperty(ev, 'movementX', { value: 160 });
      Object.defineProperty(ev, 'movementY', { value: 0 });
      document.dispatchEvent(ev);
    })()`);
    await sleep(200);
    const yaw1 = await cdp.eval('window.__ysy2.input.yaw');
    check(
      '鼠标右移让视角向右转（yaw 减小）',
      Math.abs(yaw1 - yaw0) > 0.05 && yaw1 < yaw0,
      `${yaw0} → ${yaw1}`
    );

    // 鼠标上下不能控制视角俯仰（俯仰固定为 0）
    const pitch0 = await cdp.eval('window.__ysy2.input.pitch');
    await cdp.eval(`(() => {
      const ev = new MouseEvent('mousemove', { bubbles: true });
      Object.defineProperty(ev, 'movementX', { value: 0 });
      Object.defineProperty(ev, 'movementY', { value: 240 });
      document.dispatchEvent(ev);
    })()`);
    await sleep(180);
    const pitch1 = await cdp.eval('window.__ysy2.input.pitch');
    check(
      '鼠标上下不能改变视角俯仰',
      pitch1 === pitch0 && Math.abs(pitch1) < 1e-9,
      `${pitch0} → ${pitch1}`
    );

    // D 键必须朝屏幕右侧（相机朝向 +Z 时，屏幕右是世界 -X）
    await cdp.eval(`(() => {
      const a = window.__ysy2;
      a.input.yaw = 0;
      a.input.pitch = 0;
      const p = a.app.state.player.pos;
      p.x = 0; p.y = 0; p.z = 0;
    })()`);
    await sleep(100);
    const d0 = await cdp.eval(`(() => { const p = window.__ysy2.app.state.player.pos; return { x: p.x, z: p.z }; })()`);
    await cdp.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyD' }))`);
    await sleep(350);
    await cdp.eval(`window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyD' }))`);
    const d1 = await cdp.eval(`(() => { const p = window.__ysy2.app.state.player.pos; return { x: p.x, z: p.z }; })()`);
    check(
      'D 键朝屏幕右侧移动（世界 -X）',
      d1.x - d0.x < -20 && Math.abs(d1.z - d0.z) < 10,
      `Δx=${(d1.x - d0.x).toFixed(1)} Δz=${(d1.z - d0.z).toFixed(1)}`
    );

    const lock0 = await cdp.eval('window.__ysy2.app.lockSlot');
    await cdp.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Tab' }))`);
    await sleep(250);
    const lock1 = await cdp.eval('window.__ysy2.app.lockSlot');
    check('Tab 能切换锁定目标', lock1 !== lock0, `${lock0} → ${lock1}`);

    await cdp.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyK' }))`);
    await sleep(250);
    const shieldState = await cdp.eval('window.__ysy2.app.state.player.shieldState');
    await cdp.eval(`window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyK' }))`);
    check('K 键能开启护盾', shieldState === 1, `state=${shieldState}`);
    const shieldShot = await cdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(SHOT_DIR, 'shield.png'), Buffer.from(shieldShot.data, 'base64'));

    // ---- 暂停 / 继续 -----------------------------------------------------
    await cdp.eval(`window.__ysy2.app.state.player.hp = window.__ysy2.app.state.player.maxHp`);
    await cdp.eval('document.exitPointerLock()');
    await sleep(450);
    const paused = await cdp.eval(`({
      paused: window.__ysy2.app.paused,
      screen: document.querySelector('[data-screen="pause"]').classList.contains('active'),
      tick: window.__ysy2.app.state.tick,
    })`);
    check('释放鼠标会自动暂停', paused.paused === true && paused.screen === true, JSON.stringify(paused));
    await sleep(550);
    const tickWhilePaused = await cdp.eval('window.__ysy2.app.state.tick');
    check('暂停时模拟冻结', tickWhilePaused === paused.tick, `${paused.tick} → ${tickWhilePaused}`);

    await clickAt(cdp, 'btnResume');
    await sleep(600);
    const resumed = await cdp.eval(`({
      paused: window.__ysy2.app.paused,
      locked: document.pointerLockElement === document.getElementById('game'),
      tick: window.__ysy2.app.state.tick,
    })`);
    check('继续游戏会重新锁定鼠标', resumed.paused === false && resumed.locked === true, JSON.stringify(resumed));
    check('继续后模拟继续推进', resumed.tick > paused.tick, `${paused.tick} → ${resumed.tick}`);

    // ---- 结算 / 再来一局 -------------------------------------------------
    await cdp.eval(`(() => {
      const s = window.__ysy2.app.state;
      s.player.hp = s.player.maxHp;
      s.player.alive = true;
      for (const e of s.enemies) { e.hp = 0; e.alive = false; }
    })()`);
    await waitFor(
      cdp,
      `window.__ysy2.app.resultShown === true && document.querySelector('[data-screen="result"]').classList.contains('active')`,
      10000
    );
    const result = await cdp.eval(`(() => {
      const s = window.__ysy2.app.state;
      const panel = document.querySelector('.result-panel');
      return {
        active: document.querySelector('[data-screen="result"]').classList.contains('active'),
        title: document.getElementById('resultTitle').textContent,
        winner: s.winner,
        winClass: panel.classList.contains('win'),
        stats: document.getElementById('resultStats').children.length,
      };
    })()`);
    check('击落全部 AI 后弹出胜利结算', result.active && result.winner === 'player', `winner=${result.winner}`);
    check('结算标题是胜利', result.title.includes('胜'), result.title);
    check('结算面板是胜利样式', result.winClass === true);
    check('结算显示三项统计', result.stats === 3, `实际 ${result.stats}`);

    const resultShot = await cdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(SHOT_DIR, 'result.png'), Buffer.from(resultShot.data, 'base64'));

    await cdp.eval(`document.getElementById('btnRematch').click()`);
    await waitFor(
      cdp,
      `(() => { const a = window.__ysy2.app; return a.mode === 'game' && a.state && a.state.phase === 'countdown'; })()`,
      4000
    );
    await sleep(200);
    const rematch = await cdp.eval(`(() => {
      const a = window.__ysy2.app;
      const s = a.state;
      return {
        mode: a.mode,
        phase: s?.phase,
        hp: s?.player.hp,
        enemies: s?.enemies.length,
        resultActive: document.querySelector('[data-screen="result"]').classList.contains('active'),
      };
    })()`);
    check('再来一局能重开', rematch.mode === 'game' && rematch.enemies === 2, JSON.stringify(rematch));
    check('重开后回到倒计时且血量重置', rematch.phase === 'countdown' && rematch.hp === 10, JSON.stringify(rematch));
    check('重开后结算界面关闭', rematch.resultActive === false);

    // ---- 失败结算 + 返回菜单 ---------------------------------------------
    await waitFor(
      cdp,
      `(() => { const s = window.__ysy2.app.state; return !!s && s.phase === 'playing'; })()`,
      10000
    );
    await cdp.eval(`(() => {
      const s = window.__ysy2.app.state;
      s.player.hp = 0;
      s.player.alive = false;
    })()`);
    await waitFor(
      cdp,
      `(() => { const a = window.__ysy2.app; return !!a.state && a.state.phase === 'over' && a.resultShown; })()`,
      10000
    );
    const lose = await cdp.eval(`(() => {
      const s = window.__ysy2.app.state;
      return {
        active: document.querySelector('[data-screen="result"]').classList.contains('active'),
        title: document.getElementById('resultTitle').textContent,
        winner: s?.winner,
        loseClass: document.querySelector('.result-panel').classList.contains('lose'),
      };
    })()`);
    check('玩家阵亡后弹出失败结算', lose.active && lose.winner === 'ai', `winner=${lose.winner}`);
    check('结算标题是失败', lose.title.includes('失'), lose.title);
    check('结算面板是失败样式', lose.loseClass === true);

    await cdp.eval(`document.getElementById('btnMenuResult').click()`);
    await waitFor(cdp, `window.__ysy2.app.mode === 'menu'`, 3000);
    await sleep(200);
    const menuBack = await cdp.eval(`(() => ({
      mode: window.__ysy2.app.mode,
      menuActive: document.querySelector('[data-screen="menu"]').classList.contains('active'),
      state: window.__ysy2.app.state,
      menuViews: window.__ysy2.app.menuViews.length,
    }))()`);
    check('返回菜单会清理对局', menuBack.mode === 'menu' && menuBack.state === null, JSON.stringify(menuBack));
    check('返回菜单后菜单界面可见', menuBack.menuActive === true);
    check('菜单展示模型重新建立', menuBack.menuViews === 3, `实际 ${menuBack.menuViews}`);

    // ---- 自由锁定：菜单选择 + 沿准星直射 + Tab 无效 -----------------------
    await cdp.eval(`document.querySelector('[data-choice="aim"] .chip[data-value="free"]').click()`);
    await sleep(150);
    const freeSelected = await cdp.eval(`(() => ({
      active: document.querySelector('[data-choice="aim"] .chip[data-value="free"]').classList.contains('active'),
      hint: document.getElementById('aimHint').textContent,
    }))()`);
    check('菜单可以选择自由锁定', freeSelected.active === true, JSON.stringify(freeSelected));
    check('自由锁定的菜单说明已更新', freeSelected.hint.includes('直射'), freeSelected.hint);

    await clickAt(cdp, 'btnStart');
    await waitFor(
      cdp,
      `(() => { const a = window.__ysy2.app; return a.mode === 'game' && a.state && a.state.phase === 'playing'; })()`,
      12000
    );
    await waitFor(cdp, `document.pointerLockElement === document.getElementById('game')`, 4000);
    const freeStart = await cdp.eval(`(() => {
      const a = window.__ysy2.app;
      return { aimMode: a.aimMode, lockSlot: a.lockSlot, phase: a.state?.phase };
    })()`);
    check(
      '对局进入自由锁定模式',
      freeStart.aimMode === 'free' && freeStart.phase === 'playing',
      JSON.stringify(freeStart)
    );
    check('自由锁定没有锁定目标', freeStart.lockSlot === -1, `lockSlot=${freeStart.lockSlot}`);

    // AI 停火、玩家回到球心，朝 yaw = 90°（世界 +X）开火
    await cdp.eval(`(() => {
      const a = window.__ysy2;
      const s = a.app.state;
      s.player.hp = s.player.maxHp;
      for (const e of s.enemies) e.fireCd = 1e12;
      s.balls.length = 0;
      const p = s.player.pos;
      p.x = 0; p.y = 0; p.z = 0;
      a.input.yaw = Math.PI / 2;
    })()`);
    await sleep(120);
    const freeShots0 = await cdp.eval('window.__ysy2.app.state.player.shots');
    await cdp.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyJ' }))`);
    await sleep(300);
    await cdp.eval(`window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyJ' }))`);
    const freeShot = await cdp.eval(`(() => {
      const s = window.__ysy2.app.state;
      const b = s.balls.find((x) => x.owner === 0);
      if (!b) return { shots: s.player.shots, ball: null };
      const L = Math.hypot(b.vel.x, b.vel.y, b.vel.z);
      return {
        shots: s.player.shots,
        ball: { x: b.vel.x / L, y: b.vel.y / L, z: b.vel.z / L },
      };
    })()`);
    check('自由锁定模式能开火', freeShot.shots > freeShots0, `${freeShots0} → ${freeShot.shots}`);
    check(
      '自由锁定子弹沿准星方向直射（yaw=90° → 世界 +X）',
      freeShot.ball && Math.abs(freeShot.ball.x - 1) < 0.02 && Math.abs(freeShot.ball.z) < 0.02,
      JSON.stringify(freeShot.ball)
    );
    check(
      '自由锁定子弹仍沿水平面飞行',
      freeShot.ball && Math.abs(freeShot.ball.y) < 1e-6,
      JSON.stringify(freeShot.ball)
    );

    await cdp.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Tab' }))`);
    await sleep(200);
    const freeLockAfterTab = await cdp.eval('window.__ysy2.app.lockSlot');
    check('自由锁定模式下 Tab 不会改变锁定', freeLockAfterTab === -1, `lockSlot=${freeLockAfterTab}`);

    const freeShotImg = await cdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(SHOT_DIR, 'freeaim.png'), Buffer.from(freeShotImg.data, 'base64'));

    // ---- 双方子弹颜色：玩家青 / AI 橙 ------------------------------------
    await sleep(1200); // 让 Tab 的提示条淡出
    await cdp.eval(`(() => {
      const s = window.__ysy2.app.state;
      s.balls.length = 0;
      const mk = (owner, ownerSide, z, r) => ({
        id: s.nextBallId++,
        owner,
        ownerSide,
        pos: { x: 260, y: 0, z },
        prevPos: { x: 260, y: 0, z },
        vel: { x: 0, y: 0, z: 0 },
        r,
        dmg: 1,
        bornTick: s.tick,
        dead: false,
      });
      // 玩家在球心且视角朝 +X，两颗静止球放在正前方左右两侧
      s.balls.push(mk(0, 'player', -60, 7), mk(1, 'ai', 60, 11));
    })()`);
    await sleep(350);
    const bulletColors = await cdp.eval(`(() => {
      const s = window.__ysy2.app.state;
      const out = {};
      for (const b of s.balls) {
        const v = window.__ysy2.app.ballViews.get(b.id);
        if (v) out[b.ownerSide] = v.colorHex;
      }
      return out;
    })()`);
    check(
      '玩家方子弹是青色',
      String(bulletColors.player).toUpperCase() === '#2EE6FF',
      JSON.stringify(bulletColors)
    );
    check(
      'AI 方子弹是橙色',
      String(bulletColors.ai).toUpperCase() === '#FF5A1F',
      JSON.stringify(bulletColors)
    );
    check('双方子弹颜色不同', bulletColors.player !== bulletColors.ai, JSON.stringify(bulletColors));

    const bulletShot = await cdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(SHOT_DIR, 'bullets.png'), Buffer.from(bulletShot.data, 'base64'));

    // ---- 玩家老鹰近景：检查模型细节（截图工件，不算胜负逻辑） -----------
    await cdp.eval(`window.__ysy2.leaveToMenu()`);
    await waitFor(cdp, `window.__ysy2.app.mode === 'menu'`, 3000);
    await sleep(200);
    await cdp.eval(`document.querySelector('[data-choice="role"] .chip[data-value="eagle"]').click()`);
    await sleep(200);
    await clickAt(cdp, 'btnStart');
    await waitFor(
      cdp,
      `(() => { const a = window.__ysy2.app; return a.mode === 'game' && !!a.state; })()`,
      8000
    );
    await cdp.eval(`(() => {
      const a = window.__ysy2;
      const s = a.app.state;
      s.phase = 'playing';
      s.countdownTicks = 0;
      s.player.hp = s.player.maxHp;
      for (const e of s.enemies) e.fireCd = 1e12;
      s.balls.length = 0;
      const p = s.player.pos;
      p.x = 0; p.y = 0; p.z = 0;
      a.input.yaw = 0;
      a.chase.update = () => {};
      a.chase.camera.position.set(25, 80, 120);
      a.chase.camera.lookAt(0, 0, 8);
      document.getElementById('hud').style.display = 'none';
      document.getElementById('overlay').style.display = 'none';
      document.getElementById('lockHint').hidden = true;
      document.getElementById('btnPause').hidden = true;
      document.getElementById('btnMute').style.display = 'none';
    })()`);
    await sleep(600);
    const closeShot = await cdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(SHOT_DIR, 'closeup-eagle.png'), Buffer.from(closeShot.data, 'base64'));
    await cdp.eval(`(() => {
      const c = window.__ysy2.chase.camera;
      c.position.set(80, 30, 80);
      c.lookAt(0, 5, 30);
    })()`);
    await sleep(400);
    const closeHeadShot = await cdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(SHOT_DIR, 'closeup-eagle-head.png'), Buffer.from(closeHeadShot.data, 'base64'));
    check(
      '玩家老鹰近景截图已生成',
      fs.existsSync(path.join(SHOT_DIR, 'closeup-eagle.png')) &&
        fs.existsSync(path.join(SHOT_DIR, 'closeup-eagle-head.png'))
    );

    check('控制台没有报错', errors.length === 0, errors.slice(0, 3).join(' | '));
  } catch (err) {
    failed++;
    console.log(`  ✗ 自检异常：${err.message}`);
  } finally {
    cdp?.close();
    try {
      if (process.platform === 'win32') {
        // Windows 上 child.kill() 只杀启动器，Edge 子进程会继续占着调试端口；
        // 必须同步地 taskkill /T 杀掉整棵进程树，否则下一次自检会连到旧页面。
        execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
      } else {
        child.kill();
      }
    } catch {
      /* ignore */
    }
    await sleep(600);
    try {
      fs.rmSync(profile, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }

  console.log(`\n${'─'.repeat(52)}`);
  console.log(`  浏览器自检：通过 ${passed} 项，失败 ${failed} 项`);
  console.log(`  截图：${SHOT_DIR}`);
  console.log(`${'─'.repeat(52)}\n`);
  process.exit(failed > 0 ? 1 : 0);
}

main();
