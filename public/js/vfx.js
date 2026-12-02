/**
 * 视觉特效：粒子爆炸、命中火花、护盾碎片、穿壳涟漪。
 * 全部是渲染层，不参与 sim；随机数用 Math.random 也无所谓。
 */

import * as THREE from 'three';

const MAX_PARTICLES = 760;
const MAX_RIPPLES = 12;

function makeGlowTexture() {
  const size = 64;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  const grd = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  grd.addColorStop(0, 'rgba(255,255,255,1)');
  grd.addColorStop(0.3, 'rgba(255,255,255,0.7)');
  grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, size, size);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

const PARTICLE_VERT = /* glsl */ `
  attribute vec3 color;
  attribute float size;
  attribute float alpha;
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    vColor = color;
    vAlpha = alpha;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = clamp(size * (320.0 / max(1.0, -mv.z)), 1.0, 130.0);
    gl_Position = projectionMatrix * mv;
  }
`;

const PARTICLE_FRAG = /* glsl */ `
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    vec2 c = gl_PointCoord - vec2(0.5);
    float d = length(c);
    if (d > 0.5) discard;
    float a = smoothstep(0.5, 0.06, d) * vAlpha;
    gl_FragColor = vec4(vColor, a);
  }
`;

export class Vfx {
  constructor(scene) {
    this.scene = scene;
    const glowTex = makeGlowTexture();

    const geo = new THREE.BufferGeometry();
    this.pos = new Float32Array(MAX_PARTICLES * 3);
    this.col = new Float32Array(MAX_PARTICLES * 3);
    this.size = new Float32Array(MAX_PARTICLES);
    this.alpha = new Float32Array(MAX_PARTICLES);
    this.vel = new Float32Array(MAX_PARTICLES * 3);
    this.life = new Float32Array(MAX_PARTICLES);
    this.maxLife = new Float32Array(MAX_PARTICLES);
    this.drag = new Float32Array(MAX_PARTICLES);
    this.baseSize = new Float32Array(MAX_PARTICLES);

    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('color', new THREE.BufferAttribute(this.col, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('size', new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('alpha', new THREE.BufferAttribute(this.alpha, 1).setUsage(THREE.DynamicDrawUsage));

    const mat = new THREE.ShaderMaterial({
      vertexShader: PARTICLE_VERT,
      fragmentShader: PARTICLE_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.points = new THREE.Points(geo, mat);
    this.points.frustumCulled = false;
    this.geo = geo;
    scene.add(this.points);

    this.cursor = 0;
    this.ripples = [];
    for (let i = 0; i < MAX_RIPPLES; i++) {
      const ringMat = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
        toneMapped: false,
      });
      const ring = new THREE.Mesh(new THREE.RingGeometry(0.93, 1, 48), ringMat);
      ring.visible = false;
      ring.frustumCulled = false;
      scene.add(ring);
      this.ripples.push({ mesh: ring, mat: ringMat, life: 0, maxLife: 1, scale: 1 });
    }

    this.glowTex = glowTex;
  }

  _emit(x, y, z, vx, vy, vz, color, size, lifeSec, drag = 2.6) {
    const i = this.cursor;
    this.cursor = (this.cursor + 1) % MAX_PARTICLES;
    const i3 = i * 3;
    this.pos[i3] = x;
    this.pos[i3 + 1] = y;
    this.pos[i3 + 2] = z;
    this.vel[i3] = vx;
    this.vel[i3 + 1] = vy;
    this.vel[i3 + 2] = vz;
    this.col[i3] = color.r;
    this.col[i3 + 1] = color.g;
    this.col[i3 + 2] = color.b;
    this.baseSize[i] = size;
    this.size[i] = size;
    this.life[i] = lifeSec;
    this.maxLife[i] = lifeSec;
    this.drag[i] = drag;
    this.alpha[i] = 1;
  }

  _randDir() {
    const z = Math.random() * 2 - 1;
    const a = Math.random() * Math.PI * 2;
    const s = Math.sqrt(Math.max(0, 1 - z * z));
    return { x: s * Math.cos(a), y: s * Math.sin(a), z };
  }

  burst(pos, colorHex, count, speedMin, speedMax, sizeMin, sizeMax, lifeSec = 0.7) {
    const color = new THREE.Color(colorHex);
    for (let i = 0; i < count; i++) {
      const d = this._randDir();
      const sp = speedMin + Math.random() * (speedMax - speedMin);
      const size = sizeMin + Math.random() * (sizeMax - sizeMin);
      this._emit(
        pos.x, pos.y, pos.z,
        d.x * sp, d.y * sp, d.z * sp,
        color, size, lifeSec * (0.6 + Math.random() * 0.6)
      );
    }
  }

  hit(pos, colorHex) {
    this.burst(pos, colorHex, 16, 60, 420, 2.5, 7, 0.55);
  }

  muzzle(pos, colorHex) {
    this.burst(pos, colorHex, 6, 30, 140, 2, 4.5, 0.22);
  }

  shieldBlock(pos, colorHex) {
    this.burst(pos, colorHex, 12, 40, 260, 2, 5, 0.42);
  }

  shieldBreak(pos, colorHex) {
    this.burst(pos, colorHex, 46, 80, 520, 3, 9, 0.95);
  }

  explosion(pos, colorHex) {
    const color = new THREE.Color(colorHex);
    for (let i = 0; i < 110; i++) {
      const d = this._randDir();
      const sp = 80 + Math.random() * 720;
      const size = 4 + Math.random() * 13;
      this._emit(
        pos.x, pos.y, pos.z,
        d.x * sp, d.y * sp, d.z * sp,
        color, size, 0.8 + Math.random() * 1.0, 1.4
      );
    }
    // 白热核心
    const white = new THREE.Color(0xffffff);
    for (let i = 0; i < 22; i++) {
      const d = this._randDir();
      const sp = 30 + Math.random() * 180;
      this._emit(pos.x, pos.y, pos.z, d.x * sp, d.y * sp, d.z * sp, white, 4 + Math.random() * 8, 0.4 + Math.random() * 0.3, 3);
    }
  }

  ripple(pos, normal, colorHex) {
    let slot = this.ripples.find((r) => r.life <= 0);
    if (!slot) slot = this.ripples[0];
    const n = new THREE.Vector3(normal.x, normal.y, normal.z);
    if (n.lengthSq() < 1e-8) n.set(0, 1, 0);
    n.normalize();
    slot.mesh.position.set(pos.x, pos.y, pos.z);
    slot.mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
    slot.mat.color.set(colorHex);
    slot.mat.opacity = 1.0;
    slot.mesh.scale.setScalar(3);
    slot.mesh.visible = true;
    slot.life = 0.4;
    slot.maxLife = 0.4;
    slot.scale = 3;
  }

  update(dt) {
    for (let i = 0; i < MAX_PARTICLES; i++) {
      if (this.life[i] <= 0) {
        this.alpha[i] = 0;
        continue;
      }
      this.life[i] -= dt;
      const i3 = i * 3;
      const damp = Math.exp(-this.drag[i] * dt);
      this.vel[i3] *= damp;
      this.vel[i3 + 1] *= damp;
      this.vel[i3 + 2] *= damp;
      this.pos[i3] += this.vel[i3] * dt;
      this.pos[i3 + 1] += this.vel[i3 + 1] * dt;
      this.pos[i3 + 2] += this.vel[i3 + 2] * dt;
      const t = Math.max(0, this.life[i] / this.maxLife[i]);
      this.alpha[i] = t;
      this.size[i] = this.baseSize[i] * (0.5 + 0.5 * t);
    }
    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.color.needsUpdate = true;
    this.geo.attributes.size.needsUpdate = true;
    this.geo.attributes.alpha.needsUpdate = true;

    for (const r of this.ripples) {
      if (r.life <= 0) {
        if (r.mesh.visible) r.mesh.visible = false;
        continue;
      }
      r.life -= dt;
      const t = Math.max(0, r.life / r.maxLife);
      r.mesh.scale.setScalar(3 + (1 - t) * 22);
      r.mat.opacity = 1.0 * t;
      if (r.life <= 0) r.mesh.visible = false;
    }
  }

  reset() {
    for (let i = 0; i < MAX_PARTICLES; i++) {
      this.life[i] = 0;
      this.alpha[i] = 0;
    }
    for (const r of this.ripples) {
      r.life = 0;
      r.mesh.visible = false;
    }
  }
}
