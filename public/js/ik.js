// Small skeletal-animation helpers shared by the dealer and the player avatars.
import * as THREE from 'three';

// Find a bone whose name (lower-cased, punctuation stripped: "UpperArm.L" -> "upperarml")
// matches any of the given patterns.
export function findBone(model, patterns) {
  const list = Array.isArray(patterns) ? patterns : [patterns];
  const bones = [];
  model.traverse((o) => { if (o.isBone) bones.push(o); });
  for (const re of list) {
    const hit = bones.find((b) => re.test(b.name.replace(/[^a-z0-9]/gi, '').toLowerCase()));
    if (hit) return hit;
  }
  return null;
}

// Rotate a bone by a world-space rotation.
export function rotateWorld(bone, q) {
  const pw = bone.parent.getWorldQuaternion(new THREE.Quaternion());
  const w = pw.clone().multiply(bone.quaternion).premultiply(q);
  bone.quaternion.copy(pw.invert().multiply(w));
  bone.updateMatrixWorld(true);
}

// Give a bone a world-space orientation.
export function setWorldQuat(bone, q) {
  const pw = bone.parent.getWorldQuaternion(new THREE.Quaternion());
  bone.quaternion.copy(pw.invert().multiply(q));
  bone.updateMatrixWorld(true);
}

// Analytic two-bone IK: put the end bone (wrist) on target, bending the middle joint toward pole.
const _s = new THREE.Vector3(), _e = new THREE.Vector3(), _h = new THREE.Vector3();
export function solveTwoBone(upper, lower, end, target, pole) {
  upper.getWorldPosition(_s); lower.getWorldPosition(_e); (end || lower).getWorldPosition(_h);
  const a = _s.distanceTo(_e), b = _e.distanceTo(_h);
  if (a < 1e-6 || b < 1e-6) return;
  const toT = target.clone().sub(_s);
  const dist = THREE.MathUtils.clamp(toT.length(), Math.abs(a - b) + 1e-4, a + b - 1e-4);
  const dir = toT.normalize();
  const cosA = (a * a + dist * dist - b * b) / (2 * a * dist);
  const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));
  const pv = pole.clone().sub(_s);
  const pn = pv.sub(dir.clone().multiplyScalar(pv.dot(dir))).normalize();
  const elbow = _s.clone().addScaledVector(dir, a * cosA).addScaledVector(pn, a * sinA);
  rotateWorld(upper, new THREE.Quaternion().setFromUnitVectors(_e.clone().sub(_s).normalize(), elbow.clone().sub(_s).normalize()));
  lower.getWorldPosition(_e); (end || lower).getWorldPosition(_h);
  const want = _s.clone().addScaledVector(dir, dist);
  rotateWorld(lower, new THREE.Quaternion().setFromUnitVectors(_h.clone().sub(_e).normalize(), want.sub(_e).normalize()));
}

export const smooth = (x) => { const t = Math.min(1, Math.max(0, x)); return t * t * (3 - 2 * t); };
