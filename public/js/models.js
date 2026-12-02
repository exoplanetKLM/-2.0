/**
 * 程序化 3D 模型：燕子、老鹰、护盾、能量球、敌人编号牌。
 *
 * 全部用 Three.js 基础几何体拼装，零外部贴图 / 模型文件。
 * 模型只做视觉，尺寸参考 config.MODEL.visualRadius × renderScale（判定仍用 radius）。
 */

import * as THREE from 'three';
import { ROLE, MODEL, getRoleConfig, getWorldVisualRadius } from '../../shared/config.js';

const GLOW_TEX = makeGlowTexture();

function makeGlowTexture() {
  const size = 64;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  const grd = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  grd.addColorStop(0, 'rgba(255,255,255,1)');
  grd.addColorStop(0.25, 'rgba(255,255,255,0.9)');
  grd.addColorStop(0.55, 'rgba(255,255,255,0.28)');
  grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, size, size);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// ---------------------------------------------------------------------------
// 几何 / 材质工具
// ---------------------------------------------------------------------------

function stdMat({
  color = 0xffffff,
  emissive = 0x000000,
  emissiveIntensity = 0.4,
  roughness = 0.5,
  metalness = 0.12,
  side = THREE.FrontSide,
  flatShading = false,
  vertexColors = false,
} = {}) {
  return new THREE.MeshStandardMaterial({
    color,
    emissive,
    emissiveIntensity,
    roughness,
    metalness,
    flatShading,
    side,
    vertexColors,
  });
}

function colorize(geo, fn) {
  const pos = geo.attributes.position;
  const colors = new Float32Array(pos.count * 3);
  const c = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    fn(c, pos.getX(i), pos.getY(i), pos.getZ(i), i);
    colors[i * 3] = c.r;
    colors[i * 3 + 1] = c.g;
    colors[i * 3 + 2] = c.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geo;
}

function transformGeo(geo, position, rotation = { x: 0, y: 0, z: 0 }, scale = { x: 1, y: 1, z: 1 }) {
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(rotation.x, rotation.y, rotation.z));
  m.compose(
    new THREE.Vector3(position.x, position.y, position.z),
    q,
    new THREE.Vector3(scale.x, scale.y, scale.z)
  );
  geo.applyMatrix4(m);
  return geo;
}

/**
 * 合并非索引/索引几何；只保留 position + color + index，法线在合并后重算。
 * 源几何会被 dispose（调用方不应复用）。
 */
function mergeGeometries(geos) {
  let totalV = 0;
  let totalI = 0;
  for (const g of geos) {
    const n = g.attributes.position.count;
    totalV += n;
    totalI += g.index ? g.index.count : n;
  }

  const pos = new Float32Array(totalV * 3);
  const col = new Float32Array(totalV * 3);
  const idx = new Uint32Array(totalI);
  let vOff = 0;
  let iOff = 0;

  for (const g of geos) {
    const p = g.attributes.position;
    const c = g.attributes.color;
    const base = vOff;
    for (let i = 0; i < p.count; i++) {
      const o = vOff * 3;
      pos[o] = p.getX(i);
      pos[o + 1] = p.getY(i);
      pos[o + 2] = p.getZ(i);
      if (c) {
        col[o] = c.getX(i);
        col[o + 1] = c.getY(i);
        col[o + 2] = c.getZ(i);
      } else {
        col[o] = 1;
        col[o + 1] = 1;
        col[o + 2] = 1;
      }
      vOff++;
    }
    if (g.index) {
      for (let i = 0; i < g.index.count; i++) idx[iOff++] = g.index.getX(i) + base;
    } else {
      for (let i = 0; i < p.count; i++) idx[iOff++] = base + i;
    }
    g.dispose();
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  geo.computeVertexNormals();
  return geo;
}

/** 沿一条折线放样一根管子（喙/腿趾用），首尾自动封口。 */
function makeTube(path, radii, radialSegments, colorFn) {
  const verts = [];
  const indices = [];
  const segs = radialSegments;
  for (let s = 0; s < path.length; s++) {
    const p = path[s];
    const r = radii[s];
    for (let j = 0; j < segs; j++) {
      const a = (j / segs) * Math.PI * 2;
      verts.push(p.x + Math.cos(a) * r, p.y + Math.sin(a) * r, p.z);
    }
  }
  for (let s = 0; s < path.length - 1; s++) {
    for (let j = 0; j < segs; j++) {
      const a = s * segs + j;
      const b = s * segs + ((j + 1) % segs);
      const c = (s + 1) * segs + j;
      const d = (s + 1) * segs + ((j + 1) % segs);
      indices.push(a, c, b, b, c, d);
    }
  }

  const tipIndex = verts.length / 3;
  const tip = path[path.length - 1];
  verts.push(tip.x, tip.y, tip.z);
  for (let j = 0; j < segs; j++) {
    const a = (path.length - 1) * segs + j;
    const b = (path.length - 1) * segs + ((j + 1) % segs);
    indices.push(a, b, tipIndex);
  }

  const baseIndex = verts.length / 3;
  verts.push(path[0].x, path[0].y, path[0].z);
  for (let j = 0; j < segs; j++) {
    const a = j;
    const b = (j + 1) % segs;
    indices.push(b, a, baseIndex);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  geo.setIndex(indices);
  colorize(geo, colorFn);
  geo.computeVertexNormals();
  return geo;
}

/** 由左右两条边构成的羽片/尾羽条带。 */
function makeStrip(rows, side = 1) {
  const verts = [];
  const cols = [];
  const indices = [];
  for (const row of rows) {
    verts.push(row.l.x, row.l.y, row.l.z, row.r.x, row.r.y, row.r.z);
    cols.push(row.l.c.r, row.l.c.g, row.l.c.b, row.r.c.r, row.r.c.g, row.r.c.b);
  }
  for (let i = 0; i < rows.length - 1; i++) {
    const a = i * 2;
    const b = a + 1;
    const c = (i + 1) * 2;
    const d = c + 1;
    if (side > 0) indices.push(a, c, b, b, c, d);
    else indices.push(a, b, c, b, d, c);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function teamPalette(isEagle) {
  const C = (hex) => new THREE.Color(hex);
  if (isEagle) {
    return {
      bodyBack: C(0x57150f),
      bodyBelly: C(0xd9a273),
      bodyGlow: C(0x4a0f0a),
      headTop: C(0xf2f3f5),
      headLow: C(0xb9c2cc),
      headGlow: C(0x22303a),
      brow: C(0x1c232e),
      beakBase: C(0xffd36a),
      beakTip: C(0xb06a1f),
      beakGlow: C(0xffc24a),
      wingDark: C(0x7a2318),
      wingLight: C(0xff4d3d),
      accent: C(0xff6b57),
      tailDark: C(0x57150f),
      tailLight: C(0xa83227),
      legBase: C(0xffc24a),
      legTip: C(0x5a3a12),
      legGlow: C(0x6a4a10),
    };
  }
  return {
    bodyBack: C(0x17618a),
    bodyBelly: C(0xcdefff),
    bodyGlow: C(0x0d3a52),
    headTop: C(0x4fc3f7),
    headLow: C(0x1b5a78),
    headGlow: C(0x1b5a78),
    brow: C(0x0c2433),
    beakBase: C(0x18303e),
    beakTip: C(0x0c1a22),
    beakGlow: C(0x18303e),
    wingDark: C(0x1b6f96),
    wingLight: C(0x4fc3f7),
    accent: C(0x7fe3ff),
    tailDark: C(0x1d7ba7),
    tailLight: C(0x4fc3f7),
    legBase: C(0x18303e),
    legTip: C(0x0c1a22),
    legGlow: C(0x0d2430),
  };
}

function makeWingSurface(side, span, chord, uStart, stations, colorFn) {
  const vSamples = [0, 0.25, 0.5, 0.75, 1];
  const verts = [];
  const cols = [];
  const indices = [];
  const color = new THREE.Color();

  for (const u of stations) {
    const w = chord * (1 - 0.96 * Math.pow(u, 1.05));
    const zc = -1.14 * chord * Math.pow(u, 1.25);
    for (const v of vSamples) {
      const x = side * (u - uStart) * span;
      const z = zc + (0.5 - v) * w;
      const y = 0.08 * chord * Math.sin(Math.PI * v) * (1 - 0.25 * u) + 0.05 * u * (z - zc);
      verts.push(x, y, z);
      colorFn(color, u, v);
      cols.push(color.r, color.g, color.b);
    }
  }

  const ns = stations.length;
  const nv = vSamples.length;
  for (let i = 0; i < ns - 1; i++) {
    for (let j = 0; j < nv - 1; j++) {
      const a = i * nv + j;
      const b = a + 1;
      const c = (i + 1) * nv + j;
      const d = c + 1;
      if (side > 0) indices.push(a, b, c, b, d, c);
      else indices.push(a, c, b, b, c, d);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function makeWingFeathers(side, span, chord, uStart, cards, pal) {
  const geos = [];
  for (let i = 0; i < cards.length; i++) {
    const card = cards[i];
    const u = card.u;
    const cardLen = Math.min(card.len, (0.98 - u) * 1.0);
    if (cardLen <= 0.005) continue;
    const w = chord * (1 - 0.96 * Math.pow(u, 1.05));
    const zc = -1.14 * chord * Math.pow(u, 1.25);
    const baseZ = zc - w * 0.5 + chord * 0.02;
    const rows = [];
    for (let r = 0; r < 3; r++) {
      const t = r / 2;
      const xx = side * ((u - uStart) + cardLen * t) * span;
      const zCenter = baseZ - chord * (0.07 + 0.11 * t);
      const half = card.halfWidth * chord * 0.5 * (1 - 0.5 * t) + 0.18;
      const y = 0.22 + 0.05 * chord + 0.12 * t;
      const color = (i % 2 === 0 ? pal.wingLight : pal.wingDark).clone().lerp(pal.accent, 0.12 + 0.35 * t);
      rows.push({
        l: { x: xx, y, z: zCenter + half, c: color },
        r: { x: xx, y, z: zCenter - half, c: color },
      });
    }
    geos.push(makeStrip(rows, side));
  }
  return geos;
}

function makeLabelTexture(text, color) {
  const w = 256;
  const h = 128;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d');
  g.clearRect(0, 0, w, h);

  g.fillStyle = 'rgba(6,10,20,0.72)';
  g.strokeStyle = color;
  g.lineWidth = 5;
  roundRect(g, 22, 14, 212, 74, 18);
  g.fill();
  g.stroke();

  g.fillStyle = color;
  g.font = '700 42px "Microsoft YaHei", "PingFang SC", sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(text, 128, 52);

  // 向下的小三角，指向机体
  g.beginPath();
  g.moveTo(112, 88);
  g.lineTo(144, 88);
  g.lineTo(128, 112);
  g.closePath();
  g.fill();

  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function roundRect(g, x, y, w, h, r) {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}

// ---------------------------------------------------------------------------
// 鸟
// ---------------------------------------------------------------------------

export class BirdView {
  constructor(role, opts = {}) {
    this.role = role;
    this.cfg = getRoleConfig(role);
    this.shape = MODEL[role];
    this.accent = opts.accent || null;
    this.phase = opts.phase ?? 0;
    this.group = new THREE.Group();
    this.group.rotation.order = 'YXZ';
    this.bodyGroup = new THREE.Group();
    this.group.add(this.bodyGroup);
    this.materials = [];
    this.wings = [];
    this.flashValue = 0;
    this.alive = true;
    this.opacity = 1;
    this.time = 0;
    this._lastDir = new THREE.Vector3(0, 0, 1);
    this._targetQuat = new THREE.Quaternion();
    this._bankQuat = new THREE.Quaternion();
    this._bankAxis = new THREE.Vector3(0, 0, 1);
    this._m = new THREE.Matrix4();
    this._xAxis = new THREE.Vector3();
    this._yAxis = new THREE.Vector3();
    this._zAxis = new THREE.Vector3();
    this._up = new THREE.Vector3(0, 1, 0);
    this._quatReady = false;

    this._build();

    // 模型缩放：所有鸟部件挂在 bodyGroup / group 下，一次整体缩放即可。
    this.group.scale.setScalar(this.shape.renderScale ?? 1);

    this.labelSprite = null;
    if (opts.label) this._buildLabel(opts.label, opts.accent || '#ffffff');
  }

  _addMat(mat) {
    mat.userData.baseEmissive = mat.emissiveIntensity || 0;
    this.materials.push(mat);
    return mat;
  }

  _build() {
    const isEagle = this.role === ROLE.EAGLE;
    const pal = teamPalette(isEagle);
    this._buildBody(pal, isEagle);
    this._buildHead(pal, isEagle);
    this._buildWings(pal, isEagle);
    this._buildTail(pal, isEagle);
    this._buildLegs(pal, isEagle);
    this._buildShield();
  }

  _buildBody(pal, isEagle) {
    const bodyR = this.shape.bodyW * 0.5;
    const profile = isEagle
      ? [
          [0.01, -40], [5, -36], [9, -30], [12, -22], [13, -12], [13, 0],
          [12.5, 12], [11, 22], [9, 30], [6.5, 36], [4, 40], [0.8, 42], [0.01, 42.5],
        ]
      : [
          [0.01, -12], [2.0, -9], [3.6, -5], [4.5, -1], [4.4, 3],
          [4.0, 6], [3.4, 9], [2.6, 11], [0.6, 12.5], [0.01, 12.8],
        ];
    const points = profile.map(([r, z]) => new THREE.Vector2(r, z));
    const geo = new THREE.LatheGeometry(points, isEagle ? 20 : 16);
    geo.rotateX(Math.PI / 2);
    colorize(geo, (c, x, y, z) => {
      const t = clamp(0.5 + y / (bodyR * 2), 0, 1);
      c.copy(pal.bodyBelly).lerp(pal.bodyBack, t);
      // 白头海雕的颈部与头部连成白色，避免棕色身体直接顶一个白球。
      if (isEagle && z > 14) {
        const k = clamp((z - 14) / 18, 0, 1);
        c.lerp(pal.headTop, k * 0.92);
      }
    });
    geo.computeVertexNormals();

    const mat = this._addMat(
      stdMat({
        emissive: pal.bodyGlow,
        emissiveIntensity: 0.24,
        roughness: 0.58,
        metalness: 0.08,
        vertexColors: true,
      })
    );
    this.bodyGroup.add(new THREE.Mesh(geo, mat));
  }

  _buildHead(pal, isEagle) {
    const headR = isEagle ? 14.5 : 5.6;
    const headZ = isEagle ? 40 : 9.5;
    const neckZ = isEagle ? 26 : 5.5;
    const localHeadZ = headZ - neckZ;

    const headGroup = new THREE.Group();
    headGroup.position.set(0, headR * 0.18, neckZ);
    this.headGroup = headGroup;
    this.bodyGroup.add(headGroup);

    // 头部：高分段椭球 + 两道眉脊
    const headGeo = new THREE.SphereGeometry(headR, isEagle ? 20 : 18, isEagle ? 16 : 14);
    headGeo.scale(1, 0.92, 1.12);
    colorize(headGeo, (c, x, y, z) => {
      const t = clamp(0.5 + y / (headR * 1.7), 0, 1);
      c.copy(pal.headLow).lerp(pal.headTop, t);
    });
    headGeo.translate(0, 0, localHeadZ);

    const browGeos = [];
    for (const s of [-1, 1]) {
      const brow = new THREE.BoxGeometry(headR * 0.52, headR * 0.11, headR * 0.44);
      colorize(brow, (c) => c.copy(pal.brow));
      transformGeo(
        brow,
        { x: s * headR * 0.40, y: headR * 0.42, z: localHeadZ + headR * 0.68 },
        { x: 0, y: 0, z: s * 0.18 }
      );
      browGeos.push(brow);
    }
    const headMesh = new THREE.Mesh(
      mergeGeometries([headGeo, ...browGeos]),
      this._addMat(
        stdMat({
          emissive: pal.headGlow,
          emissiveIntensity: 0.2,
          roughness: 0.55,
          metalness: 0.06,
          vertexColors: true,
        })
      )
    );
    headGroup.add(headMesh);

    // 眼睛：深色虹膜 + 顶点色高光
    const eyeR = isEagle ? 2.4 : 0.95;
    const eyeGeos = [];
    for (const s of [-1, 1]) {
      const eye = new THREE.SphereGeometry(eyeR, 10, 8);
      const catchDir = { x: s * 0.35, y: 0.55, z: 0.75 };
      const cl = Math.hypot(catchDir.x, catchDir.y, catchDir.z);
      catchDir.x /= cl;
      catchDir.y /= cl;
      catchDir.z /= cl;
      const outward = { x: s * 0.58, y: 0.18, z: 0.88 };
      const ol = Math.hypot(outward.x, outward.y, outward.z);
      outward.x /= ol;
      outward.y /= ol;
      outward.z /= ol;
      colorize(eye, (c, x, y, z) => {
        const nx = x / eyeR;
        const ny = y / eyeR;
        const nz = z / eyeR;
        const dotCatch = nx * catchDir.x + ny * catchDir.y + nz * catchDir.z;
        const dotOut = nx * outward.x + ny * outward.y + nz * outward.z;
        if (isEagle) {
          // 白头海雕的黄色虹膜 + 黑色瞳孔 + 小高光
          if (dotCatch > 0.965) c.setHex(0xffffff);
          else if (dotOut > 0.9) c.setHex(0x07090c);
          else if (dotOut > 0.45) c.setHex(0xd8a12a);
          else c.setHex(0x2d220c);
        } else {
          if (dotCatch > 0.965) c.setHex(0xffffff);
          else if (dotCatch > 0.86) c.setHex(0x2a343c);
          else c.setHex(0x070b10);
        }
      });
      eye.scale(1, 0.9, 0.65);
      transformGeo(eye, {
        x: s * headR * 0.58,
        y: headR * 0.18,
        z: localHeadZ + headR * 0.88,
      });
      eyeGeos.push(eye);
    }
    headGroup.add(
      new THREE.Mesh(
        mergeGeometries(eyeGeos),
        this._addMat(
          stdMat({
            color: 0xffffff,
            emissive: 0x000000,
            emissiveIntensity: 0,
            roughness: 0.22,
            metalness: 0.15,
            vertexColors: true,
          })
        )
      )
    );

    // 喙：沿折线放样，老鹰带下弯钩
    const beakBaseZ = localHeadZ + headR * 0.70;
    const beakBaseY = -headR * 0.10;
    const length = isEagle ? 15 : 8;
    const stationCount = isEagle ? 7 : 4;

    const upperPath = [];
    const upperRadii = [];
    for (let i = 0; i < stationCount; i++) {
      const t = i / (stationCount - 1);
      const z = t * length;
      const y = isEagle
        ? -2.0 * Math.pow(t, 0.9) - 6.0 * Math.pow(t, 2.2)
        : -1.1 * t;
      upperPath.push({ x: 0, y: y + beakBaseY, z: z + beakBaseZ });
      const base = isEagle ? [6.0, 5.4, 4.4, 3.2, 1.9, 0.75, 0.08] : [2.2, 1.6, 0.9, 0.05];
      upperRadii.push(base[i]);
    }
    const upper = makeTube(upperPath, upperRadii, isEagle ? 8 : 7, (c, x, y, z) => {
      const t = clamp((z - beakBaseZ) / length, 0, 1);
      c.copy(pal.beakBase).lerp(pal.beakTip, Math.pow(t, 0.8));
    });

    let beakGeo = upper;
    if (isEagle) {
      // 下喙，让上喙的钩子和嘴线更清楚
      const lowerPath = [];
      const lowerRadii = [4.2, 3.6, 2.4, 1.0, 0.2];
      for (let i = 0; i < 5; i++) {
        const t = i / 4;
        lowerPath.push({
          x: 0,
          y: beakBaseY - 2.8 - 2.8 * t,
          z: beakBaseZ + 2.5 + t * 9.5,
        });
      }
      const lower = makeTube(lowerPath, lowerRadii, 7, (c, x, y, z) => {
        const t = clamp((z - (beakBaseZ + 2.5)) / 9.5, 0, 1);
        c.copy(pal.beakBase).lerp(pal.beakTip, 0.25 + 0.55 * t);
      });
      beakGeo = mergeGeometries([upper, lower]);
    }

    headGroup.add(
      new THREE.Mesh(
        beakGeo,
        this._addMat(
          stdMat({
            emissive: pal.beakGlow,
            emissiveIntensity: 0.18,
            roughness: 0.34,
            metalness: 0.06,
            vertexColors: true,
          })
        )
      )
    );
  }

  _buildWings(pal, isEagle) {
    const bodyR = this.shape.bodyW * 0.5;
    const span = this.shape.wingSpan * 0.5;
    const chord = this.shape.wingChord;
    const shoulder = { x: bodyR * 0.7, y: bodyR * 0.35, z: -1 };

    const innerStations = [0, 0.16, 0.31, 0.46];
    const outerStations = [0.46, 0.56, 0.68, 0.8, 0.92, 1.0];
    const innerCards = [
      { u: 0.10, len: 0.10, halfWidth: 0.55 },
      { u: 0.22, len: 0.10, halfWidth: 0.55 },
      { u: 0.34, len: 0.09, halfWidth: 0.52 },
    ];
    const outerCards = [
      { u: 0.52, len: 0.15, halfWidth: 0.38 },
      { u: 0.60, len: 0.14, halfWidth: 0.36 },
      { u: 0.68, len: 0.13, halfWidth: 0.34 },
      { u: 0.76, len: 0.11, halfWidth: 0.32 },
      { u: 0.84, len: 0.09, halfWidth: 0.30 },
      { u: 0.91, len: 0.06, halfWidth: 0.28 },
    ];

    const wingColor = (c, u, v) => {
      c.copy(pal.wingDark).lerp(pal.wingLight, clamp(0.15 + u * 0.95, 0, 1));
      if (v > 0.72) c.lerp(pal.accent, 0.12);
      else if (v < 0.2) c.lerp(pal.bodyBack, 0.18);
    };

    const innerMat = this._addMat(
      stdMat({
        emissive: pal.bodyGlow,
        emissiveIntensity: 0.26,
        roughness: 0.72,
        metalness: 0.04,
        side: THREE.DoubleSide,
        vertexColors: true,
      })
    );
    const outerMat = this._addMat(
      stdMat({
        emissive: pal.accent,
        emissiveIntensity: 0.4,
        roughness: 0.68,
        metalness: 0.05,
        side: THREE.DoubleSide,
        vertexColors: true,
      })
    );

    for (const side of [-1, 1]) {
      const root = new THREE.Group();
      root.position.set(side * shoulder.x, shoulder.y, shoulder.z);

      const innerSurface = makeWingSurface(side, span, chord, 0, innerStations, wingColor);
      const innerFeathers = makeWingFeathers(side, span, chord, 0, innerCards, pal);
      const innerMesh = new THREE.Mesh(mergeGeometries([innerSurface, ...innerFeathers]), innerMat);
      root.add(innerMesh);

      const outer = new THREE.Group();
      outer.position.set(side * 0.46 * span, 0, 0);
      const outerSurface = makeWingSurface(side, span, chord, 0.46, outerStations, wingColor);
      const outerFeathers = makeWingFeathers(side, span, chord, 0.46, outerCards, pal);
      const outerMesh = new THREE.Mesh(mergeGeometries([outerSurface, ...outerFeathers]), outerMat);
      outer.add(outerMesh);
      root.add(outer);

      this.bodyGroup.add(root);
      this.wings.push({ root, outer, side });
    }
  }

  _buildTail(pal, isEagle) {
    const group = new THREE.Group();
    group.position.set(0, isEagle ? 0.5 : 0.3, isEagle ? -38 : -10);
    this.tailGroup = group;
    this.bodyGroup.add(group);

    const geos = [];
    if (isEagle) {
      for (let i = 0; i < 7; i++) {
        const rows = [];
        for (let r = 0; r < 4; r++) {
          const t = r / 3;
          const xc = (i - 3) * 6 * (0.4 + 0.6 * t);
          const z = -28 * t;
          const y = -0.8 * Math.sin(Math.PI * t) - 0.3 * t;
          const half = (4.5 * (1 - 0.8 * t) + 0.5) * 0.5;
          const color = (i % 2 === 0 ? pal.tailLight : pal.tailDark)
            .clone()
            .lerp(pal.accent, 0.12 + 0.35 * t);
          rows.push({
            l: { x: xc - half, y, z, c: color },
            r: { x: xc + half, y, z, c: color },
          });
        }
        geos.push(makeStrip(rows, 1));
      }
    } else {
      for (const side of [-1, 1]) {
        const rows = [];
        for (let r = 0; r < 7; r++) {
          const t = r / 6;
          const xc = side * (3.0 + 5.5 * t + 0.6 * Math.sin(Math.PI * 2 * t));
          const z = -14 * t;
          const y = 0.3 + 0.9 * Math.sin(Math.PI * t) - 0.35 * t;
          const half = (2.1 * Math.pow(1 - t, 0.8) + 0.04) * 0.5;
          const color = pal.tailDark.clone().lerp(pal.tailLight, 0.15 + 0.5 * t);
          rows.push({
            l: { x: xc - half, y, z, c: color },
            r: { x: xc + half, y, z, c: color },
          });
        }
        geos.push(makeStrip(rows, side));
      }
    }

    const geo = mergeGeometries(geos);
    const mat = this._addMat(
      stdMat({
        emissive: pal.accent,
        emissiveIntensity: 0.44,
        roughness: 0.68,
        metalness: 0.05,
        side: THREE.DoubleSide,
        vertexColors: true,
      })
    );
    group.add(new THREE.Mesh(geo, mat));
  }

  _buildLegs(pal, isEagle) {
    const geos = [];
    if (!isEagle) {
      for (const s of [-1, 1]) {
        const foot = new THREE.ConeGeometry(0.7, 3.0, 5);
        colorize(foot, (c) => c.copy(pal.legBase));
        transformGeo(foot, { x: s * 1.4, y: -3.2, z: -1.5 }, { x: Math.PI * 0.5 });
        geos.push(foot);
      }
    } else {
      for (const s of [-1, 1]) {
        const tarsus = new THREE.CylinderGeometry(1.4, 1.9, 12, 6);
        colorize(tarsus, (c) => c.copy(pal.legBase));
        transformGeo(tarsus, { x: s * 8, y: -13, z: 12 }, { x: 0.25 });
        geos.push(tarsus);

        for (let k = -1; k <= 1; k++) {
          const toe = new THREE.CylinderGeometry(0.65, 0.35, 7, 5);
          colorize(toe, (c) => c.copy(pal.legBase).lerp(pal.legTip, 0.35));
          transformGeo(toe, { x: s * 8 + k * 2.6, y: -21.5, z: 16.5 }, { x: Math.PI / 2, y: k * 0.18 });
          geos.push(toe);

          const claw = new THREE.ConeGeometry(0.7, 3.0, 5);
          colorize(claw, (c) => c.copy(pal.legTip));
          transformGeo(claw, { x: s * 8 + k * 2.6, y: -22, z: 20.2 }, { x: Math.PI * 0.55, y: k * 0.18 });
          geos.push(claw);
        }

        const rear = new THREE.CylinderGeometry(0.55, 0.3, 5, 5);
        colorize(rear, (c) => c.copy(pal.legBase).lerp(pal.legTip, 0.4));
        transformGeo(rear, { x: s * 8, y: -21.5, z: 9.5 }, { x: -Math.PI / 2 });
        geos.push(rear);

        const rearClaw = new THREE.ConeGeometry(0.55, 2.4, 5);
        colorize(rearClaw, (c) => c.copy(pal.legTip));
        transformGeo(rearClaw, { x: s * 8, y: -22, z: 6.5 }, { x: -Math.PI * 0.55 });
        geos.push(rearClaw);
      }
    }

    const geo = mergeGeometries(geos);
    const mat = this._addMat(
      stdMat({
        emissive: pal.legGlow,
        emissiveIntensity: 0.1,
        roughness: 0.42,
        metalness: 0.08,
        vertexColors: true,
      })
    );
    this.bodyGroup.add(new THREE.Mesh(geo, mat));
  }

  _buildShield() {
    // 设计空间半径；父级 group 的 renderScale 会把它缩到世界空间，这里不要重复乘。
    const radius = this.shape.visualRadius + 6;
    const color = new THREE.Color(this.cfg.color);

    this.shieldMat = new THREE.ShaderMaterial({
      uniforms: {
        uColor: { value: color },
        uOpacity: { value: 0.65 },
      },
      vertexShader: /* glsl */ `
        varying vec3 vN;
        varying vec3 vV;
        void main() {
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vN = normalize(normalMatrix * normal);
          vV = normalize(-mv.xyz);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor;
        uniform float uOpacity;
        varying vec3 vN;
        varying vec3 vV;
        void main() {
          float f = pow(1.0 - abs(dot(normalize(vN), normalize(vV))), 2.0);
          gl_FragColor = vec4(uColor * (0.7 + f), f * uOpacity + 0.03);
        }
      `,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });

    this.shieldGroup = new THREE.Group();
    const sphere = new THREE.Mesh(new THREE.SphereGeometry(radius, 28, 20), this.shieldMat);
    this.shieldGroup.add(sphere);

    const arcMat = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.shieldArcMat = arcMat;
    this.shieldArcs = [];
    const maxCharges = this.cfg.shieldCharges;
    for (let i = 0; i < maxCharges; i++) {
      const arc = new THREE.Mesh(new THREE.TorusGeometry(radius * 0.96, 0.9, 5, 22, 0.75), arcMat);
      const a = (i / maxCharges) * Math.PI * 2;
      arc.rotation.set(Math.PI / 2, a, i * 0.6);
      this.shieldGroup.add(arc);
      this.shieldArcs.push(arc);
    }

    this.shieldGroup.visible = false;
    this.group.add(this.shieldGroup);
  }

  _buildLabel(text, color) {
    const tex = makeLabelTexture(text, color);
    const mat = new THREE.SpriteMaterial({
      map: tex,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      opacity: 0.95,
    });
    const sprite = new THREE.Sprite(mat);
    sprite.scale.set(62, 31, 1);
    sprite.renderOrder = 50;
    this.labelSprite = sprite;
    this._labelBaseY = getWorldVisualRadius(this.role) + 30;
  }

  setPosition(pos) {
    this.group.position.set(pos.x, pos.y, pos.z);
    if (this.labelSprite) {
      this.labelSprite.position.set(pos.x, pos.y + this._labelBaseY, pos.z);
    }
  }

  setAlive(alive) {
    this.alive = alive;
    this.group.visible = alive;
    if (this.labelSprite) this.labelSprite.visible = alive;
  }

  setShield(state, charges) {
    // SHIELD_STATE.ACTIVE === 1
    const active = state === 1 && this.alive;
    this.shieldGroup.visible = active;
    if (active) {
      for (let i = 0; i < this.shieldArcs.length; i++) {
        this.shieldArcs[i].visible = i < charges;
      }
    }
  }

  setOpacity(v) {
    this.opacity = v;
    for (const mat of this.materials) {
      if (!mat.transparent) {
        mat.transparent = true;
        mat.depthWrite = v > 0.98;
      }
      mat.opacity = v;
    }
    this.shieldMat.uniforms.uOpacity.value = 0.65 * v;
    this.shieldArcMat.opacity = 0.9 * v;
    if (this.labelSprite) this.labelSprite.material.opacity = 0.95 * v;
  }

  flash() {
    this.flashValue = 1;
  }

  update(dt, time, opts = {}) {
    this.time += dt;
    const dir = opts.dir;
    const bank = opts.bank || 0;

    if (dir && Number.isFinite(dir.x) && dir.x * dir.x + dir.y * dir.y + dir.z * dir.z > 1e-8) {
      this._lastDir.set(dir.x, dir.y, dir.z).normalize();
      const z = this._lastDir;
      let x = this._xAxis.copy(this._up).cross(z);
      if (x.lengthSq() < 1e-5) x.set(1, 0, 0);
      x.normalize();
      const y = this._yAxis.copy(z).cross(x).normalize();
      this._m.makeBasis(x, y, z);
      this._targetQuat.setFromRotationMatrix(this._m);

      this._bankQuat.setFromAxisAngle(this._bankAxis, bank);
      this._targetQuat.multiply(this._bankQuat);

      if (!this._quatReady) {
        this.group.quaternion.copy(this._targetQuat);
        this._quatReady = true;
      } else {
        this.group.quaternion.slerp(this._targetQuat, 1 - Math.exp(-10 * dt));
      }
    }

    const isEagle = this.role === ROLE.EAGLE;
    const flapHz = this.shape.flapHz;
    const amp = isEagle ? 0.34 : 0.52;
    const dihedral = 0.16;
    const lag = isEagle ? 0.62 : 0.5;
    const theta = this.time * Math.PI * 2 * flapHz + this.phase;
    const flapIn = Math.sin(theta) * amp;
    const flapOut = Math.sin(theta - lag) * amp;

    for (const w of this.wings) {
      w.root.rotation.z = w.side * (flapIn + dihedral);
      w.outer.rotation.z = w.side * clamp(flapOut - flapIn, -0.38, 0.38);
      w.root.rotation.x = 0.018 * Math.cos(theta);
      w.outer.rotation.x = 0.045 * Math.cos(theta - lag) - 0.02;
      w.root.rotation.y = w.side * 0.03 * Math.sin(theta - 0.4);
    }

    this.bodyGroup.position.y = (isEagle ? 1.1 : 0.45) * Math.sin(theta * 0.5 + 0.6);
    this.bodyGroup.rotation.x = (isEagle ? 0.018 : 0.03) * Math.sin(theta * 0.5 + 0.2);

    if (this.headGroup) {
      this.headGroup.rotation.y = clamp(
        -bank * 0.45 + Math.sin(this.time * 1.3 + this.phase) * 0.03,
        -0.22,
        0.22
      );
      this.headGroup.rotation.x = Math.sin(theta * 0.5 + 0.9) * 0.02 - 0.02;
    }

    if (this.tailGroup) {
      const tailSway = isEagle ? 0.03 : 0.05;
      this.tailGroup.rotation.y =
        Math.sin(this.time * 1.9 + this.phase) * tailSway - bank * 0.35;
      this.tailGroup.rotation.x = Math.sin(this.time * 1.3 + this.phase) * 0.035;
    }

    if (this.shieldGroup.visible) {
      this.shieldGroup.rotation.y += dt * 0.7;
      this.shieldGroup.rotation.x = Math.sin(this.time * 0.8) * 0.15;
    }

    if (this.flashValue > 0) {
      this.flashValue = Math.max(0, this.flashValue - dt * 3.6);
      const boost = this.flashValue * 2.4;
      for (const mat of this.materials) {
        if (mat.emissive) mat.emissiveIntensity = (mat.userData.baseEmissive ?? 0.4) + boost;
      }
    }
  }

  dispose() {
    this.group.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
    });
    for (const mat of this.materials) mat.dispose();
    this.shieldMat.dispose();
    this.shieldArcMat.dispose();
    if (this.labelSprite) {
      this.labelSprite.material.map?.dispose();
      this.labelSprite.material.dispose();
    }
  }
}

// ---------------------------------------------------------------------------
// 能量球
// ---------------------------------------------------------------------------

export class BallView {
  constructor(color, radius) {
    this.group = new THREE.Group();
    this.colorHex = color;
    const col = new THREE.Color(color);
    // 核心只掺一点白，保持能量感；不再用纯白核心盖掉阵营色。
    const coreCol = col.clone().lerp(new THREE.Color(0xffffff), 0.32);

    const core = new THREE.Mesh(
      new THREE.SphereGeometry(radius, 16, 12),
      new THREE.MeshBasicMaterial({ color: coreCol, toneMapped: false })
    );
    this.group.add(core);

    const shell = new THREE.Mesh(
      new THREE.SphereGeometry(radius * 1.35, 16, 12),
      new THREE.MeshBasicMaterial({
        color: col,
        transparent: true,
        opacity: 0.7,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        toneMapped: false,
      })
    );
    this.group.add(shell);

    this.glowMat = new THREE.SpriteMaterial({
      map: GLOW_TEX,
      color: col,
      transparent: true,
      opacity: 0.75,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
    this.glow = new THREE.Sprite(this.glowMat);
    this.glow.scale.set(radius * 3.5, radius * 3.5, 1);
    this.group.add(this.glow);

    this.trailMat = new THREE.SpriteMaterial({
      map: GLOW_TEX,
      color: col,
      transparent: true,
      opacity: 0.4,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
    this.trail = new THREE.Sprite(this.trailMat);
    this.trail.scale.set(radius * 2.6, radius * 2.6, 1);
    this.group.add(this.trail);

    this.radius = radius;
    this._tail = new THREE.Vector3();
  }

  update(pos, vel) {
    this.group.position.set(pos.x, pos.y, pos.z);
    const l = Math.hypot(vel.x, vel.y, vel.z) || 1;
    this._tail.set(
      pos.x - (vel.x / l) * this.radius * 2.6,
      pos.y - (vel.y / l) * this.radius * 2.6,
      pos.z - (vel.z / l) * this.radius * 2.6
    );
    this.trail.position.copy(this._tail).sub(this.group.position);
    this.glow.material.rotation += 0.01;
  }

  dispose() {
    this.group.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) o.material.dispose();
    });
  }
}
