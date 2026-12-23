// Seated player avatars (public/models/avatars/<id>.glb).
//
// Every avatar is posed the same way, so new characters only need a humanoid skeleton:
//   1. the model's own "SitDown" clip, held on its last frame, gives the seated base pose
//      (if a model has no such clip, its bind pose is used);
//   2. procedural layers go on top each frame: breathing, a lean over the table, the head
//      following the action, and two-bone IK that puts each wrist exactly where the scene
//      asks (resting on the rail, or gripping the cards during the peekCards animation).
// Bones are found through BONE_MAP, which lists the names used by the bundled characters and
// common alternatives (Mixamo, Blender rigify-like), so differently named rigs can be added.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import { findBone, rotateWorld, solveTwoBone } from './ik.js';
import { avatarId } from '/shared/avatars.js';

const STAND_HEIGHT = 1.62; // fallback sizing when a rig has no hips/head bones
export const AV_SCALE = 1.35; // characters (and their chairs) are drawn 1.35x life size
const HIP_TO_HEAD = 0.6 * AV_SCALE; // hips to head joint: an adult sitting at the table
export const SEAT_HIP = new THREE.Vector3(0, 0.6, -0.04).multiplyScalar(AV_SCALE); // seat-local hip position on the chair

const BONE_MAP = {
  hips: [/^hips$/, /mixamorighips$/, /^pelvis$/],
  spine: [/^abdomen$/, /^spine$/, /mixamorigspine$/],
  chest: [/^torso$/, /^chest$/, /mixamorigspine2$/, /^spine2$/, /mixamorigspine1$/],
  neck: [/^neck$/, /mixamorigneck$/],
  head: [/^head$/, /mixamorighead$/],
  upperArmL: [/^upperarml$/, /mixamorigleftarm$/, /^upperarmleft$/, /^leftarm$/],
  lowerArmL: [/^lowerarml$/, /mixamorigleftforearm$/, /^forearml$/, /^leftforearm$/],
  handL: [/^fistl$/, /^handl$/, /mixamoriglefthand$/, /^lefthand$/],
  upperArmR: [/^upperarmr$/, /mixamorigrightarm$/, /^upperarmright$/, /^rightarm$/],
  lowerArmR: [/^lowerarmr$/, /mixamorigrightforearm$/, /^forearmr$/, /^rightforearm$/],
  handR: [/^fistr$/, /^handr$/, /mixamorigrighthand$/, /^righthand$/],
};

const cache = new Map();
function loadGltf(id) {
  if (!cache.has(id)) cache.set(id, new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync(`/models/avatars/${id}.glb`));
  return cache.get(id);
}
export function preloadAvatars(ids) { for (const id of ids) loadGltf(avatarId(id)).catch(() => {}); }

const X = new THREE.Vector3(1, 0, 0);
const Y = new THREE.Vector3(0, 1, 0);

export class Avatar {
  // seat: the seat group (local +z faces the table centre). firstPerson hides the head so the
  // camera can sit inside it.
  constructor(id, seat, { firstPerson = false } = {}) {
    this.id = avatarId(id);
    this.seat = seat;
    this.firstPerson = firstPerson;
    this.root = new THREE.Group();
    seat.add(this.root);
    this.ready = false;
    this.headYaw = 0;
    this.disposed = false;
    this.load().catch((e) => console.warn('avatar failed to load', this.id, e));
  }

  async load() {
    const gltf = await loadGltf(this.id);
    if (this.disposed) return;
    const model = cloneSkinned(gltf.scene);
    model.traverse((o) => {
      if (!o.isMesh) return;
      o.castShadow = true; o.receiveShadow = true;
      o.frustumCulled = false; // skinned bounds don't follow the pose
      const m = o.material;
      if (!m || Array.isArray(m)) return;
      o.material = m.clone(); // per avatar, so fading one character doesn't fade the others
      if ('roughness' in m) { o.material.roughness = Math.max(0.45, m.roughness); o.material.metalness = Math.min(0.2, m.metalness); }
    });
    this.root.add(model);
    this.model = model;

    this.bones = {};
    for (const [k, pats] of Object.entries(BONE_MAP)) this.bones[k] = findBone(model, pats);

    this.mixer = new THREE.AnimationMixer(model);
    const sit = gltf.animations.find((a) => /sit.?down|sitting|seated/i.test(a.name));
    if (sit) {
      const a = this.mixer.clipAction(sit);
      a.setLoop(THREE.LoopOnce, 1);
      a.clampWhenFinished = true;
      a.play();
      a.time = sit.duration;
      a.paused = true;
    }
    this.mixer.update(0);
    model.updateMatrixWorld(true);
    // size from the skeleton (mesh bounds of quantised, skinned models are unreliable)
    if (this.bones.hips && this.bones.head) {
      const d = this.bones.hips.getWorldPosition(new THREE.Vector3()).distanceTo(this.bones.head.getWorldPosition(new THREE.Vector3()));
      if (d > 1e-6) model.scale.multiplyScalar(HIP_TO_HEAD / d);
    } else {
      const box = new THREE.Box3().setFromObject(model, true);
      model.scale.multiplyScalar(STAND_HEIGHT / Math.max(0.01, box.getSize(new THREE.Vector3()).y));
    }
    model.updateMatrixWorld(true);
    // put the hips on the chair
    if (this.bones.hips) {
      const hip = this.root.worldToLocal(this.bones.hips.getWorldPosition(new THREE.Vector3()));
      model.position.add(SEAT_HIP.clone().sub(hip));
      model.updateMatrixWorld(true);
    }
    // snapshot the seated pose: every frame starts again from it, so the procedural layers
    // never accumulate (clips don't key every bone)
    this.allBones = [];
    model.traverse((o) => { if (o.isBone) this.allBones.push(o); });
    this.seated = this.allBones.map((b) => [b.position.clone(), b.quaternion.clone(), b.scale.clone()]);
    this.mixer.stopAllAction();
    this.arms = [];
    for (const s of ['L', 'R']) {
      const upper = this.bones['upperArm' + s], lower = this.bones['lowerArm' + s], hand = this.bones['hand' + s];
      if (!upper || !lower) continue;
      const side = Math.sign(this.root.worldToLocal(upper.getWorldPosition(new THREE.Vector3())).x) || (s === 'L' ? 1 : -1);
      this.arms.push({ side, upper, lower, hand });
    }
    this.ready = true;
  }

  // World position of the head (for looking at people).
  headWorld(out = new THREE.Vector3()) {
    if (!this.ready || !this.bones.head) return this.seat.localToWorld(out.set(0, 1.25 * AV_SCALE, 0));
    return this.bones.head.getWorldPosition(out);
  }

  // pose: { rest: {[side]: Vector3 world}, grip: {[side]: Vector3 world} | null, reach 0..1,
  //         lift 0..1, look: Vector3 world | null, turn: bool }
  update(dt, t, pose) {
    if (!this.ready) return;
    this.allBones.forEach((b, n) => { const [p, q, s] = this.seated[n]; b.position.copy(p); b.quaternion.copy(q); b.scale.copy(s); });
    this.model.updateMatrixWorld(true);
    const sq = this.seat.getWorldQuaternion(new THREE.Quaternion());
    const ax = X.clone().applyQuaternion(sq); // seat right axis: rotating about it leans forward
    const busy = Math.max(pose.reach, pose.lift);
    const breathe = Math.sin(t * 1.5 + this.seat.id) * 0.012;
    // lean in over the table (more while handling the cards, a touch more on your turn)
    const lean = 0.1 + (pose.turn ? 0.05 : 0) + busy * 0.16 + breathe;
    if (this.bones.spine) rotateWorld(this.bones.spine, new THREE.Quaternion().setFromAxisAngle(ax, lean * 0.5));
    if (this.bones.chest) rotateWorld(this.bones.chest, new THREE.Quaternion().setFromAxisAngle(ax, lean * 0.5));
    // head: turn toward whoever is acting, tip down to look at the cards while peeking
    if (this.bones.head) {
      let yaw = Math.sin(t * 0.35 + this.seat.id * 1.7) * 0.25;
      if (pose.look) {
        const l = this.seat.worldToLocal(pose.look.clone());
        yaw = THREE.MathUtils.clamp(Math.atan2(l.x, l.z), -1.0, 1.0);
      }
      yaw *= 1 - pose.lift * 0.85;
      this.headYaw += (yaw - this.headYaw) * (1 - Math.exp(-dt * 3));
      const up = Y.clone().applyQuaternion(sq);
      rotateWorld(this.bones.head, new THREE.Quaternion().setFromAxisAngle(up, this.headYaw));
      rotateWorld(this.bones.head, new THREE.Quaternion().setFromAxisAngle(ax, pose.lift * 0.42 + pose.reach * 0.12));
      if (this.firstPerson) { this.bones.head.scale.setScalar(0.001); this.bones.head.updateMatrixWorld(true); }
    }
    // arms
    for (const arm of this.arms) {
      const rest = pose.rest[arm.side];
      if (!rest) continue;
      const tgt = rest.clone();
      if (pose.grip && pose.grip[arm.side]) tgt.lerp(pose.grip[arm.side], pose.reach);
      // elbows out to the side, down and back
      const pole = this.seat.localToWorld(new THREE.Vector3(arm.side * 0.7, 0.1, -0.5).multiplyScalar(AV_SCALE));
      solveTwoBone(arm.upper, arm.lower, arm.hand, tgt, pole);
    }
  }

  // Fade the whole character (1 = solid). Used on your own character while the third-person
  // camera looks past its head at the cards in its hands.
  setOpacity(a) {
    if (!this.model || a === this.opacity) return;
    this.opacity = a;
    const solid = a >= 0.999;
    this.model.traverse((o) => {
      if (!o.isMesh || !o.material || Array.isArray(o.material)) return;
      const m = o.material;
      if (m.transparent !== !solid) { m.transparent = !solid; m.needsUpdate = true; }
      m.opacity = a;
      m.depthWrite = solid;
      o.castShadow = solid;
    });
  }

  dispose() {
    this.disposed = true;
    this.seat.remove(this.root);
  }
}
