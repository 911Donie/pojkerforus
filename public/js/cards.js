// Playing cards: rounded 3D cards that glide across the table on arched paths,
// Your own two are picked up and turned toward you to be read (see scene.js).
import * as THREE from 'three';
import { cardFace, cardBack, glowTexture } from './textures.js';

export const CW = 0.09;
export const CH = 0.126;
const R = 0.007;

function roundedRectShape(w, h, r) {
  const s = new THREE.Shape();
  s.moveTo(-w / 2 + r, -h / 2);
  s.lineTo(w / 2 - r, -h / 2); s.quadraticCurveTo(w / 2, -h / 2, w / 2, -h / 2 + r);
  s.lineTo(w / 2, h / 2 - r); s.quadraticCurveTo(w / 2, h / 2, w / 2 - r, h / 2);
  s.lineTo(-w / 2 + r, h / 2); s.quadraticCurveTo(-w / 2, h / 2, -w / 2, h / 2 - r);
  s.lineTo(-w / 2, -h / 2 + r); s.quadraticCurveTo(-w / 2, -h / 2, -w / 2 + r, -h / 2);
  return s;
}

function remapUV(geo, w, h) {
  const pos = geo.attributes.position;
  const uv = geo.attributes.uv;
  for (let i = 0; i < pos.count; i++) uv.setXY(i, (pos.getX(i) + w / 2) / w, (pos.getY(i) + h / 2) / h);
  uv.needsUpdate = true;
}

// Face on +y, back on -y (card lying face up, top edge pointing to -z).
const faceGeo = new THREE.ShapeGeometry(roundedRectShape(CW, CH, R), 4);
remapUV(faceGeo, CW, CH);
faceGeo.rotateX(-Math.PI / 2);
const backGeo = faceGeo.clone().rotateX(Math.PI).translate(0, -0.0006, 0);
const edgeGeo = new THREE.BoxGeometry(CW * 0.985, 0.0005, CH * 0.985).translate(0, -0.0003, 0);
const glowGeo = new THREE.PlaneGeometry(CW * 1.9, CH * 1.6).rotateX(-Math.PI / 2).translate(0, -0.0012, 0);

const easeOut = (t) => 1 - (1 - t) ** 3;

export class Card3D {
  constructor(scene) {
    this.scene = scene;
    this.code = null;
    this.group = new THREE.Group();
    this.faceMat = new THREE.MeshStandardMaterial({ map: cardBack(), roughness: 0.42, emissive: new THREE.Color('#ffb000'), emissiveIntensity: 0 });
    this.backMat = new THREE.MeshStandardMaterial({ map: cardBack(), roughness: 0.42 });
    this.face = new THREE.Mesh(faceGeo, this.faceMat);
    this.edge = new THREE.Mesh(edgeGeo, new THREE.MeshStandardMaterial({ color: '#efeadb', roughness: 0.6 }));
    this.group.add(this.face, this.edge);
    this.back = new THREE.Mesh(backGeo, this.backMat);
    this.group.add(this.back);
    this.face.castShadow = this.back.castShadow = true;
    this.glow = new THREE.Mesh(glowGeo, new THREE.MeshBasicMaterial({ map: glowTexture(), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, opacity: 0 }));
    this.glow.visible = false;
    this.group.add(this.glow);
    this.target = { pos: new THREE.Vector3(), quat: new THREE.Quaternion(), scale: 1 };
    this.flight = null;
    this.highlight = false;
    this.dim = false;
    this.faceUp = false;
    scene.add(this.group);
  }

  setCode(code) {
    if (code === this.code) return;
    this.code = code;
    this.faceMat.map = code ? cardFace(code) : cardBack();
    this.faceMat.needsUpdate = true;
  }

  place(pos, quat, scale = 1) {
    this.target.pos.copy(pos); this.target.quat.copy(quat); this.target.scale = scale;
    this.group.position.copy(pos); this.group.quaternion.copy(quat); this.group.scale.setScalar(scale);
    this.flight = null;
  }

  moveTo(pos, quat, scale = this.target.scale) {
    this.target.pos.copy(pos); this.target.quat.copy(quat); this.target.scale = scale;
  }

  // Glide from `from` to the target on an arched path, spinning, then settle with a bounce.
  fly(from, fromQuat, pos, quat, { delay = 0, dur = 650, arc = 0.12, spin = 2 * Math.PI, scale = 1, onLand } = {}) {
    this.moveTo(pos, quat, scale);
    this.group.position.copy(from);
    this.group.quaternion.copy(fromQuat);
    this.group.visible = delay <= 0;
    this.flight = { from: from.clone(), fromQuat: fromQuat.clone(), start: performance.now() + delay, dur, arc, spin, onLand, landed: false };
  }

  update(dt, t, now) {
    const f = this.flight;
    if (f) {
      const p = (now - f.start) / f.dur;
      if (p < 0) { this.group.visible = false; return; }
      this.group.visible = true;
      if (p < 1) {
        const e = easeOut(p);
        this.group.position.lerpVectors(f.from, this.target.pos, e);
        this.group.position.y += Math.sin(Math.PI * Math.min(1, p * 1.15)) * f.arc;
        this.group.quaternion.slerpQuaternions(f.fromQuat, this.target.quat, e);
        this.group.rotateY(f.spin * (1 - e));
        this.group.scale.setScalar(THREE.MathUtils.lerp(1, this.target.scale, e));
      } else {
        if (!f.landed) { f.landed = true; f.onLand?.(); }
        // settle: a little bounce that decays over 220ms
        const s = (now - f.start - f.dur) / 220;
        this.group.position.copy(this.target.pos);
        this.group.quaternion.copy(this.target.quat);
        this.group.scale.setScalar(this.target.scale);
        if (s < 1) this.group.position.y += Math.sin(s * Math.PI * 2) * 0.004 * (1 - s);
        else this.flight = null;
      }
    } else {
      const k = 1 - Math.exp(-dt * 10);
      this.group.position.lerp(this.target.pos, k);
      this.group.quaternion.slerp(this.target.quat, k);
      const sc = THREE.MathUtils.lerp(this.group.scale.x, this.target.scale, k);
      this.group.scale.setScalar(sc);
    }
    if (this.highlight) {
      const pulse = 0.5 + 0.5 * Math.sin(t * 4);
      this.faceMat.emissiveIntensity = 0.12 + 0.18 * pulse;
      this.glow.material.opacity = 0.5 + 0.35 * pulse;
    } else this.faceMat.emissiveIntensity = 0;
    const c = this.dim ? 0.45 : 1;
    this.faceMat.color.setScalar(c);
    this.backMat.color.setScalar(c);
  }

  setHighlight(on) { this.highlight = on; this.glow.visible = on; }

  dispose() {
    this.scene.remove(this.group);
    this.faceMat.dispose(); this.backMat.dispose(); this.glow.material.dispose();
  }
}

export const qFlat = (yaw = 0, down = false) => new THREE.Quaternion().setFromEuler(new THREE.Euler(0, yaw, down ? Math.PI : 0));
// Face down, flipped top-over-bottom (used for the player's own cards).
export const qDownX = (yaw = 0) => new THREE.Quaternion().setFromEuler(new THREE.Euler(Math.PI, yaw, 0, 'YXZ'));
export const qTilt = (tilt, spin = 0) => new THREE.Quaternion().setFromEuler(new THREE.Euler(tilt, spin, 0, 'XYZ'));
