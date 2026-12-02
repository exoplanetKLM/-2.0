/**
 * 音效与背景音乐 —— 全部 WebAudio 实时合成，零音频素材。
 *
 * 两个必须注意的点：
 *   1. AudioContext 必须在用户手势（点击/按键）里创建或 resume；
 *   2. 同一帧多个命中会叠加削波，所以走主压缩器 + 复音上限。
 */

const SEMITONE = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

function hz(name) {
  const m = /^([A-G])(#?)(-?\d)$/.exec(name);
  if (!m) return 440;
  const midi = (Number(m[3]) + 1) * 12 + SEMITONE[m[1]] + (m[2] ? 1 : 0);
  return 440 * Math.pow(2, (midi - 69) / 12);
}

const PROG_MENU = [
  { bass: 'A2', chord: ['A3', 'C4', 'E4'] },
  { bass: 'F2', chord: ['F3', 'A3', 'C4'] },
  { bass: 'C3', chord: ['C4', 'E4', 'G4'] },
  { bass: 'G2', chord: ['G3', 'B3', 'D4'] },
];
const PROG_BATTLE = [
  { bass: 'A2', chord: ['A3', 'C4', 'E4'] },
  { bass: 'A2', chord: ['A3', 'C4', 'E4'] },
  { bass: 'F2', chord: ['F3', 'A3', 'C4'] },
  { bass: 'G2', chord: ['G3', 'B3', 'D4'] },
];

function buildTrack({ bpm, progression, arpSteps, kickSteps, padGain, bassGain, arpGain }) {
  const steps = [];
  let arpIdx = 0;
  for (const bar of progression) {
    for (let i = 0; i < 16; i++) {
      const step = { bass: null, arp: null, pad: null, kick: false };
      if (i === 0) {
        step.bass = bar.bass;
        step.pad = bar.chord;
      }
      if (i === 8) step.bass = bar.bass;
      if (arpSteps.includes(i)) {
        step.arp = bar.chord[arpIdx % bar.chord.length];
        arpIdx++;
      }
      if (kickSteps && kickSteps.includes(i)) step.kick = true;
      steps.push(step);
    }
  }
  return { bpm, steps, stepDur: 60 / bpm / 4, padGain, bassGain, arpGain };
}

const TRACKS = {
  menu: buildTrack({
    bpm: 64,
    progression: PROG_MENU,
    arpSteps: [0, 4, 8, 12],
    padGain: 0.16,
    bassGain: 0.22,
    arpGain: 0.09,
  }),
  battle: buildTrack({
    bpm: 126,
    progression: PROG_BATTLE,
    arpSteps: [0, 2, 4, 6, 8, 10, 12, 14],
    kickSteps: [0, 6, 8, 14],
    padGain: 0.09,
    bassGain: 0.26,
    arpGain: 0.1,
  }),
};

export class AudioKit {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.sfxBus = null;
    this.musicBus = null;
    this.muted = false;
    this.noiseBuffer = null;
    this.pendingMusic = null;
    this.musicName = null;
    this.track = null;
    this.stepIdx = 0;
    this.nextTime = 0;
    this._timer = 0;
    this._voices = 0;
  }

  init() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = new AC();
    this.ctx = ctx;

    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.knee.value = 24;
    comp.ratio.value = 6;
    comp.attack.value = 0.003;
    comp.release.value = 0.22;

    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : 0.9;
    this.master.connect(comp);
    comp.connect(ctx.destination);

    this.sfxBus = ctx.createGain();
    this.sfxBus.gain.value = 0.6;
    this.sfxBus.connect(this.master);

    this.musicBus = ctx.createGain();
    this.musicBus.gain.value = 0.34;
    this.musicBus.connect(this.master);

    const len = Math.floor(ctx.sampleRate * 0.6);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    this.noiseBuffer = buf;

    if (this.pendingMusic) {
      const name = this.pendingMusic;
      this.pendingMusic = null;
      this.startMusic(name);
    }
  }

  resume() {
    if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
  }

  setMuted(muted) {
    this.muted = muted;
    if (this.master && this.ctx) {
      this.master.gain.setTargetAtTime(muted ? 0 : 0.9, this.ctx.currentTime, 0.03);
    }
  }

  // -------------------------------------------------------------------------
  // 基础发声
  // -------------------------------------------------------------------------

  _tone({ freq, end, dur = 0.2, type = 'sine', gain = 0.2, delay = 0, bus = null }) {
    if (!this.ctx || this.muted) return;
    if (this._voices > 14) return;
    this._voices++;
    const ctx = this.ctx;
    const t0 = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(20, freq), t0);
    if (end && end !== freq) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, end), t0 + dur);
    }
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(gain, t0 + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(g);
    g.connect(bus || this.sfxBus);
    osc.start(t0);
    osc.stop(t0 + dur + 0.03);
    osc.onended = () => {
      this._voices = Math.max(0, this._voices - 1);
      try {
        osc.disconnect();
        g.disconnect();
      } catch {
        /* ignore */
      }
    };
  }

  _noise({ dur = 0.12, freq = 900, q = 0.9, gain = 0.2, delay = 0, bus = null }) {
    if (!this.ctx || this.muted || !this.noiseBuffer) return;
    const ctx = this.ctx;
    const t0 = ctx.currentTime + delay;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = freq;
    filter.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(gain, t0 + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    src.connect(filter);
    filter.connect(g);
    g.connect(bus || this.sfxBus);
    src.start(t0);
    src.stop(t0 + dur + 0.03);
    src.onended = () => {
      try {
        src.disconnect();
        filter.disconnect();
        g.disconnect();
      } catch {
        /* ignore */
      }
    };
  }

  // -------------------------------------------------------------------------
  // 音效
  // -------------------------------------------------------------------------

  shoot(role) {
    if (role === 'eagle') {
      this._tone({ freq: 340, end: 150, dur: 0.2, type: 'square', gain: 0.075 });
      this._noise({ dur: 0.08, freq: 420, gain: 0.05 });
    } else {
      this._tone({ freq: 980, end: 520, dur: 0.1, type: 'triangle', gain: 0.06 });
      this._noise({ dur: 0.05, freq: 1600, gain: 0.03 });
    }
  }

  hit() {
    this._noise({ dur: 0.12, freq: 1200, q: 0.6, gain: 0.16 });
    this._tone({ freq: 180, end: 90, dur: 0.12, type: 'sine', gain: 0.14 });
  }

  shieldOn() {
    this._tone({ freq: 260, end: 760, dur: 0.24, type: 'sine', gain: 0.12 });
    this._tone({ freq: 390, end: 1140, dur: 0.24, type: 'triangle', gain: 0.05, delay: 0.02 });
  }

  shieldBlock() {
    this._tone({ freq: 1300, end: 900, dur: 0.1, type: 'triangle', gain: 0.08 });
    this._noise({ dur: 0.06, freq: 2400, q: 2, gain: 0.05 });
  }

  shieldBreak() {
    this._noise({ dur: 0.32, freq: 1800, q: 0.5, gain: 0.22 });
    this._tone({ freq: 700, end: 120, dur: 0.3, type: 'sawtooth', gain: 0.08 });
  }

  explosion() {
    this._noise({ dur: 0.8, freq: 260, q: 0.25, gain: 0.3 });
    this._tone({ freq: 130, end: 34, dur: 0.75, type: 'sine', gain: 0.28 });
  }

  countdown(n) {
    if (n > 0) {
      this._tone({ freq: 480 + (3 - n) * 90, dur: 0.13, type: 'square', gain: 0.055 });
    } else {
      this._tone({ freq: 1040, dur: 0.32, type: 'square', gain: 0.07 });
    }
  }

  win() {
    const notes = ['A4', 'C5', 'E5', 'A5'];
    notes.forEach((n, i) => {
      this._tone({ freq: hz(n), dur: 0.3, type: 'triangle', gain: 0.1, delay: i * 0.12 });
    });
  }

  lose() {
    const notes = ['E4', 'C4', 'A3', 'F3'];
    notes.forEach((n, i) => {
      this._tone({ freq: hz(n), dur: 0.34, type: 'sawtooth', gain: 0.055, delay: i * 0.14 });
    });
  }

  draw() {
    const notes = ['A4', 'E4', 'A3'];
    notes.forEach((n, i) => {
      this._tone({ freq: hz(n), dur: 0.3, type: 'triangle', gain: 0.07, delay: i * 0.15 });
    });
  }

  // -------------------------------------------------------------------------
  // 背景音乐（提前调度）
  // -------------------------------------------------------------------------

  startMusic(name) {
    if (!this.ctx) {
      this.pendingMusic = name;
      return;
    }
    if (this.musicName === name) return;
    this.stopMusic();
    this.track = TRACKS[name] || TRACKS.menu;
    this.musicName = name;
    this.stepIdx = 0;
    this.nextTime = this.ctx.currentTime + 0.12;
    this._timer = setInterval(() => this._schedule(), 40);
  }

  stopMusic() {
    if (this._timer) clearInterval(this._timer);
    this._timer = 0;
    this.musicName = null;
    this.track = null;
  }

  _schedule() {
    if (!this.ctx || !this.track) return;
    const horizon = this.ctx.currentTime + 0.28;
    while (this.nextTime < horizon) {
      this._playStep(this.track.steps[this.stepIdx % this.track.steps.length], this.nextTime);
      this.nextTime += this.track.stepDur;
      this.stepIdx++;
    }
  }

  _playStep(step, t) {
    if (!step) return;
    const ctx = this.ctx;
    const t0 = t;

    if (step.pad) {
      for (const note of step.pad) {
        const osc = ctx.createOscillator();
        osc.type = 'sine';
        osc.frequency.value = hz(note);
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, t0);
        g.gain.linearRampToValueAtTime(this.track.padGain, t0 + 0.35);
        g.gain.linearRampToValueAtTime(0.0001, t0 + this.track.stepDur * 15);
        osc.connect(g);
        g.connect(this.musicBus);
        osc.start(t0);
        osc.stop(t0 + this.track.stepDur * 15 + 0.1);
        osc.onended = () => {
          try {
            osc.disconnect();
            g.disconnect();
          } catch {
            /* ignore */
          }
        };
      }
    }

    if (step.bass) {
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.value = hz(step.bass);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(this.track.bassGain, t0 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + this.track.stepDur * 7);
      osc.connect(g);
      g.connect(this.musicBus);
      osc.start(t0);
      osc.stop(t0 + this.track.stepDur * 7 + 0.05);
      osc.onended = () => {
        try {
          osc.disconnect();
          g.disconnect();
        } catch {
          /* ignore */
        }
      };
    }

    if (step.arp) {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = hz(step.arp) * 2;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(this.track.arpGain, t0 + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + this.track.stepDur * 2.4);
      osc.connect(g);
      g.connect(this.musicBus);
      osc.start(t0);
      osc.stop(t0 + this.track.stepDur * 2.6);
      osc.onended = () => {
        try {
          osc.disconnect();
          g.disconnect();
        } catch {
          /* ignore */
        }
      };
    }

    if (step.kick && this.noiseBuffer) {
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 160;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(0.22, t0 + 0.006);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.16);
      src.connect(filter);
      filter.connect(g);
      g.connect(this.musicBus);
      src.start(t0);
      src.stop(t0 + 0.18);
      src.onended = () => {
        try {
          src.disconnect();
          filter.disconnect();
          g.disconnect();
        } catch {
          /* ignore */
        }
      };
    }
  }
}
