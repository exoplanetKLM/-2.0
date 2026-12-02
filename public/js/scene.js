/**
 * 3D 场景：渲染器、灯光、球壳、星空背景。
 * 球壳是唯一的地标——玩家在里面，AI 在外面，网格 + Fresnel 边缘让空间感清晰。
 */

import * as THREE from 'three';
import { SHELL, WORLD_PLANE_Y } from '../../shared/config.js';

const _fillDir = new THREE.Vector3();

function makeGlowTexture() {
  const size = 64;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  const grd = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  grd.addColorStop(0, 'rgba(255,255,255,1)');
  grd.addColorStop(0.35, 'rgba(200,225,255,0.8)');
  grd.addColorStop(1, 'rgba(160,200,255,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** 球壳经纬线：一组线段，用加法混合，内外都看得见 */
function buildShellGrid() {
  const pts = [];
  const R = SHELL.radius;
  const latSeg = SHELL.gridRings;
  const lonSeg = SHELL.gridSeg;

  // 经线
  for (let m = 0; m < lonSeg; m++) {
    const a = (m / lonSeg) * Math.PI * 2;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    let prev = null;
    for (let i = 0; i <= latSeg * 2; i++) {
      const lat = -Math.PI / 2 + (i / (latSeg * 2)) * Math.PI;
      const cl = Math.cos(lat);
      const p = new THREE.Vector3(R * cl * ca, R * Math.sin(lat), R * cl * sa);
      if (prev) pts.push(prev.x, prev.y, prev.z, p.x, p.y, p.z);
      prev = p;
    }
  }

  // 纬线
  for (let k = 1; k < latSeg; k++) {
    const lat = -Math.PI / 2 + (k / latSeg) * Math.PI;
    const cl = Math.cos(lat);
    const y = R * Math.sin(lat);
    const steps = lonSeg * 2;
    let prev = null;
    for (let i = 0; i <= steps; i++) {
      const a = (i / steps) * Math.PI * 2;
      const p = new THREE.Vector3(R * cl * Math.cos(a), y, R * cl * Math.sin(a));
      if (prev) pts.push(prev.x, prev.y, prev.z, p.x, p.y, p.z);
      prev = p;
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  const mat = new THREE.LineBasicMaterial({
    color: 0x6fb8ff,
    transparent: true,
    opacity: 0.23,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  return new THREE.LineSegments(geo, mat);
}

const SHELL_VERT = /* glsl */ `
  varying vec3 vN;
  varying vec3 vV;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vN = normalize(normalMatrix * normal);
    vV = normalize(-mv.xyz);
    gl_Position = projectionMatrix * mv;
  }
`;

const SHELL_FRAG = /* glsl */ `
  uniform vec3 uColor;
  uniform float uOpacity;
  varying vec3 vN;
  varying vec3 vV;
  void main() {
    float f = pow(1.0 - abs(dot(normalize(vN), normalize(vV))), 2.6);
    float a = f * uOpacity + 0.008;
    gl_FragColor = vec4(uColor * (0.45 + f * 1.4), a);
  }
`;

export class WorldScene {
  constructor(canvas) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setClearColor(0x03050d, 1);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x03050d);

    this._buildLights();
    this._buildBackground();
    this._buildShell();
    this._buildPlaneGrid();

    this.resize();
  }

  _buildLights() {
    // 只影响使用 StandardMaterial 的鸟；壳/球/网格都是不受光的霓虹材质。
    const amb = new THREE.AmbientLight(0x6b7fb8, 0.5);
    const hemi = new THREE.HemisphereLight(0x9fc8ff, 0x1a0f24, 0.55);
    const key = new THREE.DirectionalLight(0xffffff, 2.6);
    key.position.set(600, 900, 300);
    const rim = new THREE.DirectionalLight(0x62a8ff, 1.4);
    rim.position.set(-700, -260, -500);
    const center = new THREE.PointLight(0x77baff, 0.4, 2400, 1.6);
    center.position.set(0, 0, 0);

    // 跟随相机的弱补光：让玩家背面和远处的 AI 正面都能读出形体。
    this.fill = new THREE.DirectionalLight(0xdfeaff, 0.3);
    this.scene.add(amb, hemi, key, rim, center, this.fill, this.fill.target);
  }

  _buildBackground() {
    // 渐变天幕
    const bgGeo = new THREE.SphereGeometry(4200, 24, 16);
    const bgMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        top: { value: new THREE.Color(0x02040a) },
        bottom: { value: new THREE.Color(0x0a1830) },
      },
      vertexShader: /* glsl */ `
        varying float vY;
        void main() {
          vY = normalize(position).y;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 top;
        uniform vec3 bottom;
        varying float vY;
        void main() {
          float t = smoothstep(-0.65, 0.75, vY);
          gl_FragColor = vec4(mix(bottom, top, t), 1.0);
        }
      `,
    });
    this.scene.add(new THREE.Mesh(bgGeo, bgMat));

    // 两层星点
    const tex = makeGlowTexture();
    const makeStars = (count, radiusMin, radiusMax, size, color, opacity) => {
      const pos = new Float32Array(count * 3);
      for (let i = 0; i < count; i++) {
        const v = new THREE.Vector3(
          Math.random() * 2 - 1,
          Math.random() * 2 - 1,
          Math.random() * 2 - 1
        );
        if (v.lengthSq() < 1e-4) v.set(0, 0, 1);
        v.normalize().multiplyScalar(radiusMin + Math.random() * (radiusMax - radiusMin));
        pos[i * 3] = v.x;
        pos[i * 3 + 1] = v.y;
        pos[i * 3 + 2] = v.z;
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      const mat = new THREE.PointsMaterial({
        size,
        map: tex,
        color,
        transparent: true,
        opacity,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        sizeAttenuation: true,
      });
      return new THREE.Points(geo, mat);
    };

    this.starsFar = makeStars(1600, 2200, 3600, 14, 0x8fb8ff, 0.55);
    this.starsNear = makeStars(300, 1700, 2400, 26, 0xbfe0ff, 0.75);
    this.scene.add(this.starsFar, this.starsNear);
  }

  _buildShell() {
    this.shellGroup = new THREE.Group();

    this.grid = buildShellGrid();
    this.shellGroup.add(this.grid);

    const sphereGeo = new THREE.SphereGeometry(SHELL.radius * 0.998, 64, 48);
    this.shellMat = new THREE.ShaderMaterial({
      uniforms: {
        uColor: { value: new THREE.Color(0x3f8fe0) },
        uOpacity: { value: 0.5 },
      },
      vertexShader: SHELL_VERT,
      fragmentShader: SHELL_FRAG,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });
    this.shellMesh = new THREE.Mesh(sphereGeo, this.shellMat);
    this.shellGroup.add(this.shellMesh);

    // 极淡的内层玻璃感（不遮挡外部 AI）
    const glassGeo = new THREE.SphereGeometry(SHELL.radius * 0.97, 48, 32);
    const glassMat = new THREE.MeshBasicMaterial({
      color: 0x0a2a55,
      transparent: true,
      opacity: 0.05,
      depthWrite: false,
      side: THREE.BackSide,
    });
    this.glass = new THREE.Mesh(glassGeo, glassMat);
    this.shellGroup.add(this.glass);

    this.scene.add(this.shellGroup);
  }

  /** 水平面上的极坐标网格：让「所有角色在同一水平面移动」一眼可见 */
  _buildPlaneGrid() {
    const pts = [];
    const y = WORLD_PLANE_Y;
    const radii = [120, 240, 360, 480, SHELL.radius, 800, 1000];
    for (const R of radii) {
      const seg = R >= 500 ? 96 : 64;
      for (let i = 0; i < seg; i++) {
        const a0 = (i / seg) * Math.PI * 2;
        const a1 = ((i + 1) / seg) * Math.PI * 2;
        pts.push(
          R * Math.cos(a0), y, R * Math.sin(a0),
          R * Math.cos(a1), y, R * Math.sin(a1)
        );
      }
    }
    const spokes = 24;
    for (let i = 0; i < spokes; i++) {
      const a = (i / spokes) * Math.PI * 2;
      pts.push(
        80 * Math.cos(a), y, 80 * Math.sin(a),
        1100 * Math.cos(a), y, 1100 * Math.sin(a)
      );
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    const mat = new THREE.LineBasicMaterial({
      color: 0x4f8fd8,
      transparent: true,
      opacity: 0.1,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.planeGrid = new THREE.LineSegments(geo, mat);
    this.scene.add(this.planeGrid);
  }

  resize() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(w, h, false);
  }

  render(camera, dt, time) {
    if (this.starsFar) this.starsFar.rotation.y += dt * 0.004;
    if (this.starsNear) this.starsNear.rotation.y -= dt * 0.007;
    if (this.grid) this.grid.rotation.y += dt * 0.006;

    if (this.fill) {
      camera.getWorldDirection(_fillDir);
      this.fill.position.copy(camera.position);
      this.fill.target.position.copy(camera.position).addScaledVector(_fillDir, 1200);
      this.fill.target.updateMatrixWorld();
    }

    this.renderer.render(this.scene, camera);
  }
}
