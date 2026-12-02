/**
 * 第三人称追尾相机 + 菜单展示相机。
 *
 * 相机是纯渲染层：所有平滑、震动、球壳防穿模都不影响 sim。
 * 玩家贴住球壳时，相机会被挤到离角色很近的位置，这时主循环会把玩家模型淡出。
 */

import * as THREE from 'three';
import { CAMERA } from '../../shared/config.js';

const _p = new THREE.Vector3();
const _back = new THREE.Vector3();
const _forward = new THREE.Vector3();
const _desired = new THREE.Vector3();
const _lookDesired = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _shake = new THREE.Vector3();

export class ChaseCamera {
  constructor(aspect) {
    this.camera = new THREE.PerspectiveCamera(CAMERA.fov, aspect, CAMERA.near, CAMERA.far);
    this.pos = new THREE.Vector3(0, 10, -CAMERA.distBase);
    this.look = new THREE.Vector3(0, 0, 0);
    this.initialized = false;
    this.distance = CAMERA.distBase;
    this.shake = 0;
    this.time = 0;
  }

  setAspect(aspect) {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }

  /**
   * @param {number} dt
   * @param {{x:number,y:number,z:number}} playerPos
   * @param {number} radius 玩家碰撞半径
   * @param {number} yaw
   * @param {number} pitch
   */
  update(dt, playerPos, radius, yaw, pitch) {
    this.time += dt;
    const cp = Math.cos(pitch);
    _forward.set(Math.sin(yaw) * cp, Math.sin(pitch), Math.cos(yaw) * cp);
    _back.copy(_forward).multiplyScalar(-1);
    _p.set(playerPos.x, playerPos.y, playerPos.z);

    const dist = CAMERA.distBase + radius * CAMERA.distPerRadius;
    this.distance = dist;

    // 相机不参与球壳碰撞：玩家贴壳时相机会自然跟到球壳外侧，
    // 角色始终保持在画面下三分之一，而不是被挤到镜头脸上 / 视角卡在边界。
    // 球壳是半透明的，从外侧往里看不会遮挡角色和 AI。
    const height = dist * CAMERA.heightRatio;
    const lookAhead = dist * CAMERA.lookAheadRatio;
    _desired.copy(_p).addScaledVector(_back, dist).addScaledVector(_up, height);
    _lookDesired.copy(_p).addScaledVector(_forward, lookAhead);

    if (!this.initialized) {
      this.pos.copy(_desired);
      this.look.copy(_lookDesired);
      this.initialized = true;
    } else {
      const k = 1 - Math.exp(-CAMERA.smooth * dt);
      this.pos.lerp(_desired, k);
      this.look.lerp(_lookDesired, k);
    }

    // 受击屏幕震动（纯视觉）
    if (this.shake > 0.001) {
      const t = this.time;
      _shake.set(
        Math.sin(t * 71.3) * this.shake,
        Math.sin(t * 53.7 + 1.7) * this.shake,
        Math.sin(t * 31.1 + 3.1) * this.shake
      );
      this.shake *= Math.exp(-9 * dt);
    } else {
      _shake.set(0, 0, 0);
      this.shake = 0;
    }

    this.camera.position.copy(this.pos).add(_shake);
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(this.look);
  }

  addShake(amount) {
    this.shake = Math.min(1.4, this.shake + amount);
  }

  /** 世界点 → NDC，HUD / 自检用 */
  projectPoint(p) {
    const v = new THREE.Vector3(p.x, p.y, p.z).project(this.camera);
    return { x: v.x, y: v.y, z: v.z };
  }

  /** 菜单展示：在球壳外缓慢环绕 */
  updateMenu(dt, time) {
    this.time += dt;
    const a = time * 0.075;
    const r = 1420;
    const y = 360 + Math.sin(time * 0.09) * 180;
    _desired.set(Math.sin(a) * r, y, Math.cos(a) * r);
    _lookDesired.set(0, 0, 0);

    if (!this.initialized) {
      this.pos.copy(_desired);
      this.look.copy(_lookDesired);
      this.initialized = true;
    } else {
      const k = 1 - Math.exp(-2.4 * dt);
      this.pos.lerp(_desired, k);
      this.look.lerp(_lookDesired, k);
    }
    this.camera.position.copy(this.pos);
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(this.look);
  }

  reset() {
    this.initialized = false;
    this.shake = 0;
  }
}
