// The dealer. He never holds cards of his own — he only shuffles and deals.
// public/models/dealer.glb (a rigged porcelain marionette) is loaded when present, posed every
// frame with IK so his hands stay on the deck; otherwise a procedural puppet in a chair is used.
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { cardBack } from './textures.js';
import { findBone, rotateWorld, solveTwoBone } from './ik.js';

function faceTexture() {
  const c = document.createElement('canvas');
  c.width = 1024; c.height = 512;
  const x = c.getContext('2d');
  // ivory mask with grime
  x.fillStyle = '#e8e1d0';
  x.fillRect(0, 0, 1024, 512);
  const img = x.getImageData(0, 0, 1024, 512);
  for (let i = 0; i < img.data.length; i += 4) {
    const n = (Math.random() - 0.5) * 16;
    img.data[i] += n; img.data[i + 1] += n; img.data[i + 2] += n - 2;
  }
  x.putImageData(img, 0, 0);
  const cx = 256; // u = 0.25 faces +z (front)
  // subtle shading around the face edges
  const shade = x.createRadialGradient(cx, 270, 40, cx, 270, 190);
  shade.addColorStop(0, 'rgba(0,0,0,0)');
  shade.addColorStop(1, 'rgba(70,55,40,0.35)');
  x.fillStyle = shade;
  x.fillRect(0, 0, 1024, 512);
  // brow creases
  x.strokeStyle = 'rgba(90,70,55,0.45)';
  x.lineWidth = 3;
  for (const s of [-1, 1]) {
    x.beginPath(); x.moveTo(cx + s * 12, 200); x.quadraticCurveTo(cx + s * 40, 180, cx + s * 70, 196); x.stroke();
  }
  // deep dark eye sockets
  for (const s of [-1, 1]) {
    const g = x.createRadialGradient(cx + s * 40, 232, 4, cx + s * 40, 232, 30);
    g.addColorStop(0, '#050202'); g.addColorStop(0.6, '#1a0c0a'); g.addColorStop(1, 'rgba(60,30,25,0)');
    x.fillStyle = g;
    x.beginPath(); x.ellipse(cx + s * 40, 232, 30, 22, 0, 0, Math.PI * 2); x.fill();
  }
  // red spiral cheeks
  for (const s of [-1, 1]) {
    const ox = cx + s * 72, oy = 288;
    x.fillStyle = '#f3ede2';
    x.beginPath(); x.arc(ox, oy, 26, 0, Math.PI * 2); x.fill();
    x.strokeStyle = '#b3121f';
    x.lineWidth = 5;
    x.beginPath();
    for (let a = 0; a < Math.PI * 7; a += 0.08) {
      const r = 1.5 + a * 1.15;
      const px = ox + Math.cos(a * s) * r, py = oy + Math.sin(a * s) * r;
      if (a === 0) x.moveTo(px, py); else x.lineTo(px, py);
    }
    x.stroke();
  }
  // thin red lips with a sinister curl
  x.strokeStyle = '#a5101c';
  x.lineWidth = 7;
  x.lineCap = 'round';
  x.beginPath(); x.moveTo(cx - 34, 330); x.quadraticCurveTo(cx, 340, cx + 34, 330); x.stroke();
  x.lineWidth = 4;
  x.beginPath(); x.moveTo(cx - 34, 330); x.lineTo(cx - 42, 322); x.moveTo(cx + 34, 330); x.lineTo(cx + 42, 322); x.stroke();
  // puppet jaw lines running down from the mouth
  x.strokeStyle = '#2a1410';
  x.lineWidth = 4;
  for (const s of [-1, 1]) { x.beginPath(); x.moveTo(cx + s * 30, 338); x.lineTo(cx + s * 26, 400); x.stroke(); }
  // a little blood-red drip from the mouth corner
  x.strokeStyle = 'rgba(140,10,20,0.8)'; x.lineWidth = 3;
  x.beginPath(); x.moveTo(cx + 26, 340); x.lineTo(cx + 24, 372); x.stroke();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function mat(color, rough = 0.6, metal = 0) { return new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: metal }); }

export class Dealer {
  constructor(scene, { position, tableY }) {
    this.scene = scene;
    this.root = new THREE.Group();
    this.root.position.copy(position);
    scene.add(this.root);
    this.tableY = tableY;
    this.lookTarget = new THREE.Vector3(0, 1.2, 1.5);
    this.dealUntil = 0;
    this.shuffleUntil = 0;
    this.buildChair();
    this.buildPuppet();
    this.buildDeck();
    this.tryLoadModel();
  }

  buildChair() {
    const leather = new THREE.MeshStandardMaterial({ color: '#0c0c0e', roughness: 0.35, metalness: 0.1 });
    const back = new THREE.Mesh(new RoundedBoxGeometry(0.6, 0.85, 0.1, 4, 0.04), leather);
    back.position.set(0, 1.0, -0.3);
    back.rotation.x = -0.08;
    const seat = new THREE.Mesh(new RoundedBoxGeometry(0.6, 0.1, 0.55, 4, 0.04), leather);
    seat.position.set(0, 0.5, -0.02);
    const g = new THREE.Group();
    g.add(back, seat);
    for (const s of [-1, 1]) {
      const arm = new THREE.Mesh(new THREE.TorusGeometry(0.17, 0.022, 10, 24, Math.PI), leather);
      arm.position.set(s * 0.32, 0.6, -0.02);
      arm.rotation.y = Math.PI / 2;
      g.add(arm);
    }
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.4), mat('#222', 0.3, 0.8));
    post.position.y = 0.25;
    g.add(post);
    g.traverse((o) => { if (o.isMesh) o.castShadow = true; });
    this.root.add(g);
  }

  buildPuppet() {
    const shirt = mat('#ebe6db', 0.8);
    const vest = mat('#0c0c0f', 0.42, 0.15);
    const trousers = mat('#0a0a0c', 0.7);
    const glove = mat('#f4f2ec', 0.65);
    this.mats = { shirt, glove };
    const p = new THREE.Group();
    this.puppet = p;
    this.root.add(p);

    // legs (mostly hidden behind the table) and brown shoes
    for (const s of [-1, 1]) {
      p.add(limb(new THREE.Vector3(s * 0.11, 0.6, -0.08), new THREE.Vector3(s * 0.12, 0.58, 0.3), 0.075, trousers));
      p.add(limb(new THREE.Vector3(s * 0.12, 0.58, 0.3), new THREE.Vector3(s * 0.12, 0.1, 0.36), 0.06, trousers));
      const shoe = new THREE.Mesh(new RoundedBoxGeometry(0.11, 0.08, 0.26, 3, 0.035), mat('#5a3418', 0.35, 0.2));
      shoe.position.set(s * 0.12, 0.05, 0.42);
      p.add(shoe);
    }

    // torso: a lathed body (waist -> chest -> shoulders -> neck) in white shirt,
    // with a black waistcoat shell over it and the shirt showing in a V at the front
    this.torso = new THREE.Group();
    this.torso.position.set(0, 0.55, -0.06);
    p.add(this.torso);
    const prof = [[0.0, 0.0], [0.15, 0.0], [0.165, 0.12], [0.18, 0.3], [0.195, 0.45], [0.2, 0.52], [0.17, 0.58], [0.1, 0.62], [0.055, 0.64], [0.0, 0.645]];
    const body = new THREE.Mesh(new THREE.LatheGeometry(prof.map(([r, y]) => new THREE.Vector2(r, y)), 40), shirt);
    body.scale.z = 0.62;
    const vestProf = prof.slice(0, 7).map(([r, y]) => new THREE.Vector2(r + 0.006, y));
    const vestMesh = new THREE.Mesh(new THREE.LatheGeometry(vestProf, 40), vest);
    vestMesh.scale.z = 0.64;
    // white shirt front V between the waistcoat lapels
    const v = new THREE.Shape();
    v.moveTo(-0.075, 0.6); v.lineTo(0.075, 0.6); v.lineTo(0.0, 0.3); v.closePath();
    const vMesh = new THREE.Mesh(new THREE.ShapeGeometry(v), shirt);
    vMesh.position.z = 0.134;
    vMesh.rotation.x = -0.08;
    // satin red trim along the waistcoat edge (like the reference)
    const trimMat = mat('#7d0f15', 0.4);
    for (const sd of [-1, 1]) {
      const edge = limb(new THREE.Vector3(sd * 0.075, 0.6, 0.134), new THREE.Vector3(0, 0.3, 0.138), 0.006, trimMat);
      this.torso.add(edge);
    }
    for (let i = 0; i < 4; i++) {
      const b = new THREE.Mesh(new THREE.SphereGeometry(0.008, 8, 6), mat('#151515', 0.3, 0.6));
      b.position.set(0, 0.07 + i * 0.055, 0.124);
      this.torso.add(b);
    }
    const badge = new THREE.Mesh(new RoundedBoxGeometry(0.07, 0.022, 0.005, 2, 0.002), mat('#b08d4a', 0.3, 0.9));
    badge.position.set(0.1, 0.36, 0.112);
    badge.rotation.y = 0.3;
    // red bow tie
    const tie = new THREE.Group();
    const tieMat = mat('#c0141e', 0.45);
    for (const sd of [-1, 1]) {
      const wing = new THREE.Mesh(new THREE.ConeGeometry(0.03, 0.065, 4), tieMat);
      wing.rotation.z = sd * Math.PI / 2;
      wing.scale.z = 0.45;
      wing.position.x = sd * 0.032;
      tie.add(wing);
    }
    tie.add(new THREE.Mesh(new THREE.SphereGeometry(0.014, 10, 8), tieMat));
    tie.position.set(0, 0.6, 0.075);
    const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.052, 0.068, 0.06, 18), shirt);
    collar.position.y = 0.64;
    this.torso.add(body, vestMesh, vMesh, badge, tie, collar);

    // arms: rebuilt every frame between shoulder, elbow and the gloved hands on the felt
    this.armParts = [-1, 1].map((sd) => {
      const upper = limb(new THREE.Vector3(), new THREE.Vector3(0, 1, 0), 0.055, shirt);
      const fore = limb(new THREE.Vector3(), new THREE.Vector3(0, 1, 0), 0.048, shirt);
      const band = new THREE.Mesh(new THREE.TorusGeometry(0.057, 0.011, 6, 18), mat('#08080a', 0.4));
      const handG = new THREE.Group();
      const palm = new THREE.Mesh(new RoundedBoxGeometry(0.075, 0.045, 0.1, 3, 0.02), glove);
      handG.add(palm);
      for (let i = 0; i < 4; i++) {
        const f = new THREE.Mesh(new THREE.CapsuleGeometry(0.011, 0.055, 4, 8).rotateX(Math.PI / 2), glove);
        f.position.set(-sd * (0.03 - i * 0.02) * 0.9, 0.005 - i * 0.003, 0.07 - Math.abs(i - 1.5) * 0.008);
        f.rotation.y = -sd * 0.9;
        handG.add(f);
      }
      const thumb = new THREE.Mesh(new THREE.CapsuleGeometry(0.012, 0.04, 4, 8).rotateX(Math.PI / 2), glove);
      thumb.position.set(sd * 0.035, 0.02, 0.04);
      thumb.rotation.y = sd * 0.5;
      handG.add(thumb);
      p.add(upper, fore, band, handG);
      return { sd, upper, fore, band, handG };
    });

    // head
    this.neck = new THREE.Group();
    this.neck.position.set(0, 0.66, 0);
    this.torso.add(this.neck);
    const neckMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.042, 0.048, 0.08, 12), mat('#d8d0bf'));
    neckMesh.position.y = 0.03;
    this.neck.add(neckMesh);
    this.head = new THREE.Group();
    this.head.position.y = 0.17;
    this.neck.add(this.head);
    const maskMat = new THREE.MeshStandardMaterial({ map: faceTexture(), roughness: 0.38 });
    const skull = new THREE.Mesh(new THREE.SphereGeometry(0.12, 48, 32), maskMat);
    skull.scale.set(0.84, 1.2, 0.9);
    this.head.add(skull);
    const plain = mat('#e6dfcd', 0.4);
    // long hooked nose, cheekbones and brow ridge give the mask its gaunt shape
    const nose = limb(new THREE.Vector3(0, 0.035, 0.1), new THREE.Vector3(0, -0.035, 0.135), 0.016, plain);
    this.head.add(nose);
    for (const sd of [-1, 1]) {
      const cheek = new THREE.Mesh(new THREE.SphereGeometry(0.035, 16, 12), new THREE.MeshStandardMaterial({ map: maskMat.map, roughness: 0.4 }));
      cheek.scale.set(1, 0.85, 0.5);
      cheek.position.set(sd * 0.058, -0.03, 0.075);
      cheek.visible = false;
      const brow = new THREE.Mesh(new THREE.SphereGeometry(0.03, 12, 8), plain);
      brow.scale.set(1.3, 0.4, 0.6);
      brow.position.set(sd * 0.034, 0.055, 0.093);
      const eye = new THREE.Mesh(new THREE.SphereGeometry(0.008, 10, 8), new THREE.MeshStandardMaterial({ color: '#300', emissive: '#ff1a1a', emissiveIntensity: 2.4 }));
      eye.position.set(sd * 0.034, 0.022, 0.097);
      this.head.add(cheek, brow, eye);
    }
    // hinged puppet jaw, flush with the face
    this.jaw = new THREE.Group();
    this.jaw.position.set(0, -0.075, 0.06);
    const jawMesh = new THREE.Mesh(new RoundedBoxGeometry(0.05, 0.05, 0.04, 3, 0.016), plain);
    jawMesh.position.set(0, -0.03, 0.012);
    this.jaw.add(jawMesh);
    this.head.add(this.jaw);
    // messy, shoulder-length black hair: a cap plus jagged sheets around the back and sides
    const hairMat = new THREE.MeshStandardMaterial({ color: '#0a0909', roughness: 0.7, side: THREE.DoubleSide });
    const cap = new THREE.Mesh(new THREE.SphereGeometry(0.124, 32, 16, 0, Math.PI * 2, 0, Math.PI * 0.52), hairMat);
    cap.scale.set(0.9, 1.08, 0.98);
    cap.position.set(0, 0.035, -0.018);
    cap.rotation.x = -0.42;
    this.head.add(cap);
    const rnd = mulberry(11);
    for (let layer = 0; layer < 3; layer++) {
      const rad = 0.112 + layer * 0.01;
      const g = new THREE.CylinderGeometry(rad * 0.95, rad * 1.25, 0.27 - layer * 0.03, 48, 6, true, Math.PI * 0.27, Math.PI * 1.46);
      const pos = g.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        const y = pos.getY(i);
        const bottom = y < -0.1;
        const jitter = (rnd() - 0.5) * 0.014;
        const sc = 1 + jitter / rad;
        pos.setX(i, pos.getX(i) * sc);
        pos.setZ(i, pos.getZ(i) * sc);
        if (bottom) pos.setY(i, y - rnd() * 0.05);
      }
      g.computeVertexNormals();
      const sheet = new THREE.Mesh(g, hairMat);
      sheet.position.set(0, -0.04 - layer * 0.01, -0.012);
      sheet.rotation.y = (rnd() - 0.5) * 0.15;
      this.head.add(sheet);
    }
    p.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
    this.updateArms(0, false);
  }

  // Place shoulder -> elbow -> hand; hands rest clasped on the felt in front of him.
  updateArms(t, dealing) {
    const tableLocalY = this.tableY + 0.03;
    for (const a of this.armParts) {
      const sd = a.sd;
      const shoulder = new THREE.Vector3(sd * 0.19, 0.55 + 0.56, -0.06);
      let hand = new THREE.Vector3(sd * 0.055, tableLocalY, 0.5);
      if (dealing && sd > 0) {
        // right hand flicks cards off the deck
        const f = Math.max(0, Math.sin(t * 30));
        hand = new THREE.Vector3(0.09 + f * 0.05, tableLocalY + 0.01 + f * 0.02, 0.6 + f * 0.04);
      } else {
        hand.y += Math.sin(t * 0.8 + sd) * 0.003;
      }
      const elbow = new THREE.Vector3(sd * 0.25, 0.86, 0.1);
      setLimb(a.upper, shoulder, elbow);
      setLimb(a.fore, elbow, hand);
      a.band.position.lerpVectors(shoulder, elbow, 0.35);
      a.band.quaternion.copy(a.upper.quaternion).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2));
      a.handG.position.copy(hand);
      a.handG.rotation.set(0.15, -sd * 0.35, 0);
    }
  }

  // A deck in front of him that splits and riffles when he shuffles.
  buildDeck() {
    const deckMat = [mat('#efeadb'), mat('#efeadb'), new THREE.MeshStandardMaterial({ map: cardBack(), roughness: 0.4 }), mat('#efeadb'), mat('#efeadb'), mat('#efeadb')];
    this.halves = [0, 1].map(() => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.008, 0.126), deckMat);
      m.castShadow = true;
      this.scene.add(m);
      return m;
    });
    this.deckPos = new THREE.Vector3(0.0, this.tableY, this.root.position.z + 0.74);
  }

  // World position cards are dealt from.
  dealPoint(out = new THREE.Vector3()) { return out.copy(this.deckPos).setY(this.tableY + 0.02); }

  shuffle(ms) { this.shuffleStart = performance.now(); this.shuffleUntil = this.shuffleStart + ms; }
  deal(ms) { this.dealUntil = performance.now() + ms; }
  lookAt(v) { this.lookTarget.copy(v); }

  async tryLoadModel() {
    try {
      const assets = await (await fetch('/api/assets')).json();
      if (!assets.dealerModel) return;
      const [{ GLTFLoader }, { MeshoptDecoder }] = await Promise.all([
        import('three/addons/loaders/GLTFLoader.js'),
        import('three/addons/libs/meshopt_decoder.module.js'),
      ]);
      const gltf = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync('/models/dealer.glb');
      const model = gltf.scene;
      model.traverse((o) => {
        if (!o.isMesh) return;
        o.castShadow = true; o.receiveShadow = true;
        if (o.isSkinnedMesh) o.frustumCulled = false; // skinned bounds don't follow the pose
        o.material = restyle(o.material);
      });
      const box = new THREE.Box3().setFromObject(model);
      const s = MODEL_HEIGHT / box.getSize(new THREE.Vector3()).y;
      model.scale.setScalar(s);
      box.setFromObject(model);
      model.position.y -= box.min.y;
      model.position.z += MODEL_FORWARD; // stands right up against the rail
      this.root.clear(); // drop the procedural puppet and chair
      this.root.add(model);
      this.model = model;
      this.rig = buildRig(model);
      if (gltf.animations?.length) {
        this.mixer = new THREE.AnimationMixer(model);
        this.mixer.clipAction(gltf.animations[0]).play();
      }
    } catch (e) { console.warn('dealer.glb could not be loaded; using the built-in dealer', e); }
  }

  // Pose the imported marionette every frame: lean over the felt, watch the acting seat,
  // keep both hands at the deck, riffle while shuffling and flick cards while dealing.
  poseRig(dt, t, now) {
    const r = this.rig;
    if (!r) return;
    r.reset();
    const leanQ = new THREE.Quaternion().setFromAxisAngle(X_AXIS, 0.16 + Math.sin(t * 1.6) * 0.008);
    if (r.spine) rotateWorld(r.spine, leanQ);
    // head follows whoever is acting, with a slow puppet-like tilt
    const local = this.root.worldToLocal(this.lookTarget.clone());
    const yaw = THREE.MathUtils.clamp(Math.atan2(local.x, local.z - MODEL_FORWARD), -0.8, 0.8);
    this.headYaw = (this.headYaw ?? 0) + (yaw - (this.headYaw ?? 0)) * (1 - Math.exp(-dt * 2.5));
    if (r.head) {
      rotateWorld(r.head, new THREE.Quaternion().setFromEuler(new THREE.Euler(0.12 + Math.sin(t * 0.7) * 0.03, this.headYaw, Math.sin(t * 0.45) * 0.1, 'YXZ')));
    }
    this.model.updateMatrixWorld(true);
    // wrist targets
    const d = this.deckPos;
    const shuffling = now < this.shuffleUntil;
    const dealing = now < this.dealUntil;
    let riffle = 0;
    if (shuffling) riffle = Math.sin((((now - this.shuffleStart) / (this.shuffleUntil - this.shuffleStart)) * 3 % 1) * Math.PI);
    for (const arm of r.arms) {
      const sd = arm.side; // +1 = on the player's right (his dealing hand)
      const tgt = new THREE.Vector3(d.x + sd * 0.16, this.tableY + 0.05, d.z - 0.14);
      if (shuffling) {
        tgt.set(d.x + sd * (0.1 + riffle * 0.05), this.tableY + 0.05 + riffle * 0.05, d.z - 0.1);
      } else if (dealing && sd > 0) {
        const f = Math.max(0, Math.sin(t * 30));
        tgt.set(d.x + 0.1 + f * 0.05, this.tableY + 0.06 + f * 0.03, d.z - 0.1 + f * 0.06);
      } else {
        tgt.y += Math.sin(t * 0.8 + sd) * 0.004;
      }
      const pole = arm.upper.getWorldPosition(new THREE.Vector3()).add(new THREE.Vector3(sd * 0.6, -0.5, -0.4));
      solveTwoBone(arm.upper, arm.fore, arm.hand, tgt, pole);
      // palm down, fingers toward the deck
      if (arm.hand) {
        const pw = arm.hand.parent.getWorldQuaternion(new THREE.Quaternion());
        const want = arm.palmDown.clone();
        if (dealing && sd > 0) want.premultiply(new THREE.Quaternion().setFromAxisAngle(X_AXIS, -Math.max(0, Math.sin(t * 30)) * 0.5));
        arm.hand.quaternion.copy(pw.invert().multiply(want));
        arm.hand.updateMatrixWorld(true);
      }
    }
  }

  update(dt, t) {
    const now = performance.now();
    if (this.mixer) this.mixer.update(dt);
    if (this.rig) {
      this.poseRig(dt, t, now);
    } else if (this.model) {
      // generic idle for an imported model without a recognised rig
      this.model.rotation.y = Math.sin(t * 0.3) * 0.04;
    } else {
      // breathing
      this.torso.scale.set(1 + Math.sin(t * 1.6) * 0.006, 1 + Math.sin(t * 1.6) * 0.01, 1);
      // head turns toward whoever is acting, with a slow eerie tilt
      const local = this.root.worldToLocal(this.lookTarget.clone());
      const yaw = Math.atan2(local.x, local.z);
      this.neck.rotation.y += (THREE.MathUtils.clamp(yaw, -0.9, 0.9) - this.neck.rotation.y) * (1 - Math.exp(-dt * 2.5));
      this.head.rotation.z = Math.sin(t * 0.45) * 0.09;
      this.head.rotation.x = Math.sin(t * 0.7) * 0.03 + 0.08;
      // occasional jaw clack
      const clack = Math.max(0, Math.sin(t * 0.9) - 0.93) * 6;
      this.jaw.rotation.x = clack * 0.5;
      this.updateArms(t, now < this.dealUntil);
    }
    // deck halves: riffle while shuffling, otherwise a neat stack
    const base = this.deckPos;
    let sep = 0, lift = 0;
    if (now < this.shuffleUntil) {
      const p = (now - this.shuffleStart) / (this.shuffleUntil - this.shuffleStart);
      const cycle = (p * 3) % 1; // three riffles
      sep = Math.sin(Math.min(1, cycle * 1.6) * Math.PI) * 0.06;
      lift = Math.sin(cycle * Math.PI) * 0.35;
    }
    this.halves.forEach((h, i) => {
      const s = i ? 1 : -1;
      h.position.set(base.x + s * (0.002 + sep), base.y + 0.004 + i * 0.0085 * (sep < 0.005 ? 1 : 0), base.z);
      h.rotation.set(0, 0, -s * lift);
    });
  }
}

// ---- imported marionette (public/models/dealer.glb) ----
const MODEL_HEIGHT = 1.78 * 1.35; // standing, like a croupier (same 1.35x scale as the players)
const MODEL_FORWARD = 0.24; // from the dealer anchor toward the table
const X_AXIS = new THREE.Vector3(1, 0, 0);
const Z_AXIS = new THREE.Vector3(0, 0, 1);

// The model's colours were procedural in the authoring tool and did not survive export, so
// every material arrives white. Repaint them by name.
const PALETTE = {
  AV_BurgundyVelvet: { color: '#3d0812', roughness: 0.85, sheen: 1, sheenColor: '#9c2a40', sheenRoughness: 0.4 },
  AV_Porcelain: { color: '#e9e2d6', roughness: 0.3, clearcoat: 0.35 },
  AV_FacePorcelain: { color: '#ece5d9', roughness: 0.32, clearcoat: 0.35, face: true },
  AV_ClockworkGoldTarnished: { color: '#7d5f2a', roughness: 0.45, metalness: 0.7 },
  AV_ClockworkGold: { color: '#c89b3c', roughness: 0.28, metalness: 0.9 },
  AV_EyeGlassClouded: { color: '#cdd4d2', roughness: 0.08, clearcoat: 0.8, transparent: true, opacity: 0.45 },
  AV_LidPaint: { color: '#2a1a1c', roughness: 0.4, clearcoat: 0.4 },
  AV_CrimsonPaint: { color: '#8c0a16', roughness: 0.35, clearcoat: 0.5 },
  AV_HairLacquer: { color: '#0e0b0c', roughness: 0.25, clearcoat: 0.6 },
  AV_HairSilverStreak: { color: '#a9a9ae', roughness: 0.3, clearcoat: 0.4 },
  AV_AgedBrass: { color: '#8a6b38', roughness: 0.45, metalness: 0.8 },
  AV_BowMidnightSilk: { color: '#5e0a14', roughness: 0.4, sheen: 1, sheenColor: '#c23a4c', sheenRoughness: 0.5 },
  AV_ShirtLinen: { color: '#d8d0bf', roughness: 0.85 },
  AV_PuppetWood: { color: '#5e3f25', roughness: 0.65 },
  AV_LapelSatin: { color: '#16040a', roughness: 0.35, sheen: 1, sheenColor: '#6a1c2c', sheenRoughness: 0.35 },
  AV_PatentLeather: { color: '#0a0909', roughness: 0.2, clearcoat: 1 },
  AV_TrouserWool: { color: '#121014', roughness: 0.9, sheen: 0.4, sheenColor: '#3a3440', sheenRoughness: 0.6 },
};

function restyle(m) {
  const spec = PALETTE[m.name];
  if (!spec) return m;
  const out = new THREE.MeshPhysicalMaterial({
    name: m.name, color: spec.color, roughness: spec.roughness ?? 0.6, metalness: spec.metalness ?? 0,
    clearcoat: spec.clearcoat ?? 0, clearcoatRoughness: 0.15, sheen: spec.sheen ?? 0,
    sheenColor: spec.sheenColor ?? '#000', sheenRoughness: spec.sheenRoughness ?? 1,
    transparent: !!spec.transparent, opacity: spec.opacity ?? 1, side: THREE.DoubleSide,
  });
  if (spec.face && m.map) {
    // the face texture is a packed mask: G = hairline cracks, R = tear streaks below the eyes
    out.map = m.map;
    out.onBeforeCompile = (sh) => {
      sh.fragmentShader = sh.fragmentShader.replace('#include <map_fragment>', `
        vec4 fmask = texture2D( map, vMapUv );
        float crack = smoothstep( 0.25, 0.6, fmask.g );
        float tear = smoothstep( 0.2, 0.55, fmask.r );
        diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.05, 0.035, 0.03 ), crack * 0.9 );
        diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.32, 0.01, 0.025 ), tear * 0.85 );`);
    };
  }
  m.dispose();
  return out;
}

function buildRig(model) {
  model.updateMatrixWorld(true);
  const bones = [];
  model.traverse((o) => { if (o.isBone) bones.push(o); });
  if (!bones.length) return null;
  const rest = bones.map((b) => b.quaternion.clone());
  const arms = [];
  for (const s of ['l', 'r']) {
    const upper = findBone(model, new RegExp(`^upperarm${s}$`));
    const fore = findBone(model, new RegExp(`^forearm${s}$`));
    const hand = findBone(model, new RegExp(`^hand${s}$`));
    if (!upper || !fore) continue;
    const local = model.worldToLocal(upper.getWorldPosition(new THREE.Vector3()));
    const side = Math.sign(local.x) || 1;
    // palm down, fingers pointing across the felt, derived from the hanging rest pose
    const palmDown = hand ? hand.getWorldQuaternion(new THREE.Quaternion())
      .premultiply(new THREE.Quaternion().setFromAxisAngle(X_AXIS, -Math.PI / 2))
      .premultiply(new THREE.Quaternion().setFromAxisAngle(Z_AXIS, side * Math.PI / 2)) : null;
    arms.push({ side, upper, fore, hand, palmDown });
  }
  if (arms.length < 2) return null;
  return {
    arms,
    spine: findBone(model, /^spine$/),
    head: findBone(model, /^head$/),
    reset() { bones.forEach((b, i) => b.quaternion.copy(rest[i])); model.updateMatrixWorld(true); },
  };
}

function mulberry(a) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// A capsule running from a to b.
function limb(a, b, r, material) {
  const m = new THREE.Mesh(new THREE.CapsuleGeometry(r, 1, 6, 14), material);
  m.userData.r = r;
  setLimb(m, a, b);
  return m;
}
function setLimb(m, a, b) {
  const d = new THREE.Vector3().subVectors(b, a);
  const len = d.length();
  m.position.lerpVectors(a, b, 0.5);
  m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize());
  // capsule is 1 + 2r tall; stretch it so its ends land on a and b
  m.scale.set(1, Math.max(0.01, len) / (1 + 2 * m.userData.r), 1);
}
