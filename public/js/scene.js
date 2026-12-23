// Third-person 3D poker room. You sit at the near middle of the rail as your chosen avatar;
// eight more seats wrap around the table and the puppet dealer stands at the far side.
import * as THREE from 'three';
import {
  feltTexture, woodTexture, leatherTexture, carpetTexture, glowTexture, beamTexture,
  CHIP_DENOMS, chipTop, chipSide,
} from './textures.js';
import { Card3D, qFlat, qTilt } from './cards.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { Dealer } from './dealer.js';
import { Avatar, AV_SCALE } from './avatars.js';
import { smooth } from './ik.js';
import { DEAL } from '/shared/timing.js';
import { sfx } from './sound.js';

// Characters and their chairs are drawn AV_SCALE (1.35x) life size; the table top rises with
// them so it stays at the same height relative to a seated player.
const TY = 0.76 + 0.545 * (AV_SCALE - 1); // felt height (m): chair seat + the usual gap
const SIZE = 1.725; // table scale (1.5x the original 1.15)
const FELT_HL = 1.45 * SIZE; // felt half length
const FELT_R = 0.72 * SIZE; // felt half width
const RAIL = 0.17; // padded rail beyond the felt edge
const SEAT_BACK = 0.3 * AV_SCALE; // chair distance behind the rail
const LOOK = new THREE.Vector3(0, TY, -0.32 * SIZE);
const DEALER_POS = new THREE.Vector3(0, 0, -(FELT_R + RAIL + 0.45));

// ---------- seat layout (relative to you: k = 0) ----------
// Every seat sits on a ray from the table centre; its chips, bet and cards are placed along
// that ray measured from the felt edge, so the layout follows the table size.
const SEAT_ANGLES = [0, 42, 78, 113, 146, 214, 247, 282, 318]; // 180° is the dealer
function insideFelt(x, z) { const dx = Math.max(Math.abs(x) - (FELT_HL - FELT_R), 0); return dx * dx + z * z <= FELT_R * FELT_R; }
function edgeAt(deg, inward) {
  const t = (deg * Math.PI) / 180;
  let dx = -FELT_HL * Math.sin(t), dz = FELT_R * Math.cos(t);
  const l = Math.hypot(dx, dz); dx /= l; dz /= l;
  let lo = 0, hi = FELT_HL + 1;
  for (let i = 0; i < 30; i++) { const m = (lo + hi) / 2; if (insideFelt(dx * m, dz * m)) lo = m; else hi = m; }
  const d = lo - inward;
  return [dx * d, dz * d];
}
const LAYOUT = SEAT_ANGLES.map((d, k) => ({
  seat: edgeAt(d, -(RAIL + SEAT_BACK)), cards: edgeAt(d, 0.2), bet: edgeAt(d, 0.44),
  stack: edgeAt(d + (k === 0 ? 14 : 9), 0.17), btn: edgeAt(d - (k === 0 ? 14 : 11), 0.3), deg: d,
}));
const HIP_Y = 0.6 * AV_SCALE; // seated hip height
const EYE_Y = HIP_Y + 0.64 * AV_SCALE; // seated eye height
const EYE = new THREE.Vector3(0, EYE_Y, LAYOUT[0].seat[1] + 0.06 * AV_SCALE); // your character's eyes
// Third-person camera: behind and above your character, looking over its head at the table.
// While you hold your cards up it rises over the head and looks down into your hands, and
// your character fades to see-through (only on your screen) so its head doesn't hide them.
// Over the right shoulder and high enough that your head never covers the board.
const CAM_BACK = new THREE.Vector3(0.5, EYE_Y + 1.55, LAYOUT[0].seat[1] + 1.4);
const CAM_LOOK = new THREE.Vector3(0, TY, -0.08 * SIZE - 0.25); // just beyond the board
const CAM_PEEK = new THREE.Vector3(0.13, EYE_Y + 0.75, LAYOUT[0].seat[1] + 0.14);
const POT_POS = new THREE.Vector3(0, TY, 0.17 * SIZE);
const MUCK_POS = new THREE.Vector3(0.24 * SIZE, TY + 0.002, -0.5 * SIZE);
const BOARD_Z = -0.08 * SIZE;
const MY_CARD_SCALE = 1.3;
const PLATE_Y = HIP_Y + 1.12 * AV_SCALE; // name plates float just above the heads

// ---------- the peekCards animation ----------
// One timeline shared by every client: the pose comes only from the server timestamps of the
// start/end events, so everybody sees the same movement. Stages 1-2 reach for and grip the
// cards, stage 3 lifts and tilts them toward the eyes, stages 4-5 lower, release and return.
export const PEEK = { reach: 450, liftAt: 300, lift: 550, lower: 450, releaseAt: 330, release: 450, min: 900 };
function peekCurve(p, now) {
  if (!p) return { reach: 0, lift: 0, done: true };
  const a = now - p.start;
  let reach = smooth(a / PEEK.reach);
  let lift = smooth((a - PEEK.liftAt) / PEEK.lift);
  let done = false;
  if (p.end != null) {
    const b = now - p.end;
    lift *= 1 - smooth(b / PEEK.lower);
    reach *= 1 - smooth((b - PEEK.releaseAt) / PEEK.release);
    done = b > PEEK.releaseAt + PEEK.release;
  }
  return { reach, lift, done };
}
// Seat-local pose of held cards: low in front of the chest, faces tilted toward the eyes.
const HELD_LOCAL = (() => {
  const center = new THREE.Vector3(0, HIP_Y + 0.43 * AV_SCALE, 0.36 * AV_SCALE);
  const eye = new THREE.Vector3(0, EYE_Y, 0.06 * AV_SCALE);
  const n = eye.clone().sub(center).normalize();
  const up = new THREE.Vector3(0, 1, 0).addScaledVector(n, -n.y).normalize();
  const back = up.clone().negate();
  const base = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(new THREE.Vector3().crossVectors(n, back), n, back));
  return { center, n, base };
})();

const v3 = (x, z, y = TY) => new THREE.Vector3(x, y, z);

function stadium(hl, r, shape = new THREE.Shape()) {
  const s = hl - r;
  shape.moveTo(-s, -r);
  shape.lineTo(s, -r);
  shape.absarc(s, 0, r, -Math.PI / 2, Math.PI / 2, false);
  shape.lineTo(-s, r);
  shape.absarc(-s, 0, r, Math.PI / 2, Math.PI * 1.5, false);
  return shape;
}
function remapUV(geo, minX, maxX, minY, maxY) {
  const pos = geo.attributes.position;
  const uv = geo.attributes.uv;
  for (let i = 0; i < pos.count; i++) uv.setXY(i, (pos.getX(i) - minX) / (maxX - minX), (pos.getY(i) - minY) / (maxY - minY));
  uv.needsUpdate = true;
}

// ---------- chips ----------
const chipGeo = new THREE.CylinderGeometry(0.026, 0.026, 0.0055, 28);
const chipMats = new Map();
function chipMaterial(d) {
  if (!chipMats.has(d.v)) {
    const top = new THREE.MeshStandardMaterial({ map: chipTop(d), roughness: 0.5 });
    const side = new THREE.MeshStandardMaterial({ map: chipSide(d), roughness: 0.5 });
    chipMats.set(d.v, [side, top, top]);
  }
  return chipMats.get(d.v);
}
class ChipStack {
  constructor(scene) {
    this.group = new THREE.Group();
    this.amount = -1;
    this.target = new THREE.Vector3();
    this.hideAt = 0;
    scene.add(this.group);
  }
  setAmount(n) {
    if (n === this.amount) return;
    this.amount = n;
    this.group.clear();
    if (n <= 0) return;
    const cols = [];
    let rest = n;
    for (const d of CHIP_DENOMS) {
      let c = Math.floor(rest / d.v);
      rest -= c * d.v;
      while (c > 0) { const take = Math.min(c, 12); cols.push({ d, n: take }); c -= take; }
    }
    const offs = [[0, 0], [0.056, 0], [0.028, 0.048], [-0.028, 0.048], [-0.056, 0], [-0.028, -0.048], [0.028, -0.048], [0.084, 0.048], [-0.084, 0.048]];
    cols.slice(0, 9).forEach((col, ci) => {
      const [ox, oz] = offs[ci];
      for (let i = 0; i < col.n; i++) {
        const m = new THREE.Mesh(chipGeo, chipMaterial(col.d));
        m.position.set(ox + (Math.random() - 0.5) * 0.002, 0.00275 + i * 0.0056, oz + (Math.random() - 0.5) * 0.002);
        m.rotation.y = Math.random() * Math.PI;
        m.castShadow = m.receiveShadow = true;
        this.group.add(m);
      }
    });
  }
  place(pos, snap = false) { this.target.copy(pos); if (snap) this.group.position.copy(pos); }
  update(dt) {
    this.group.position.lerp(this.target, 1 - Math.exp(-dt * 6));
    if (this.hideAt && performance.now() > this.hideAt) this.group.visible = false;
  }
}

// ---------- players ----------
// A tufted leather casino chair on a chrome swivel base.
const chairLeather = new THREE.MeshStandardMaterial({ color: '#2a0f0d', roughness: 0.42, metalness: 0.05 });
const chairChrome = new THREE.MeshStandardMaterial({ color: '#c9c9cf', roughness: 0.22, metalness: 0.95 });
function buildChair() {
  const g = new THREE.Group();
  chairLeather.map ||= leatherTexture();
  const seat = new THREE.Mesh(new RoundedBoxGeometry(0.54, 0.11, 0.5, 4, 0.045), chairLeather);
  seat.position.set(0, 0.49, -0.04);
  const back = new THREE.Mesh(new RoundedBoxGeometry(0.52, 0.62, 0.1, 4, 0.05), chairLeather);
  back.position.set(0, 0.86, -0.3);
  back.rotation.x = -0.12;
  g.add(seat, back);
  for (const sx of [-1, 1]) {
    const arm = new THREE.Mesh(new RoundedBoxGeometry(0.07, 0.06, 0.42, 3, 0.025), chairLeather);
    arm.position.set(sx * 0.3, 0.66, -0.06);
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.13, 10), chairChrome);
    post.position.set(sx * 0.3, 0.58, 0.08);
    g.add(arm, post);
  }
  const column = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.34, 16), chairChrome);
  column.position.y = 0.26;
  g.add(column);
  for (let n = 0; n < 5; n++) {
    const a = (n / 5) * Math.PI * 2;
    const leg = new THREE.Mesh(new THREE.BoxGeometry(0.035, 0.025, 0.3), chairChrome);
    leg.position.set(Math.sin(a) * 0.15, 0.06, Math.cos(a) * 0.15);
    leg.rotation.y = a;
    g.add(leg);
  }
  g.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  g.scale.setScalar(AV_SCALE);
  return g;
}

// ---------- the scene ----------
export class TableScene {
  constructor(container, overlay) {
    this.container = container;
    this.overlay = overlay;
    this.onRemoveBot = null;
    this.onPeekChange = null;
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#040304');
    this.scene.fog = new THREE.Fog('#070304', 3.5, 9);
    this.camera = new THREE.PerspectiveCamera(70, 1, 0.03, 40);

    this.buildRoom();
    this.buildTable();
    this.dealer = new Dealer(this.scene, { position: DEALER_POS, tableY: TY });
    this.buildSeats();

    this.hole = new Map(); // seatIdx -> { handId, cards: Card3D[], mucked, revealed }
    this.board = [];
    this.potStack = new ChipStack(this.scene);
    this.potStack.place(POT_POS, true);
    this.handId = null;
    this.state = null;
    this.highlightSet = new Set();
    this.look = { yaw: 0, pitch: 0, tyaw: 0, tpitch: 0 };
    this.lean = 0;
    this.peekAmt = 0;
    this.firstPerson = false; // third person by default; see setView()
    this.peeks = new Map(); // seat index -> { seq, start, end } in server time (peekCards)
    this.clockSkew = 0; // server time - local time
    this.mine = null;
    this.timeouts = new Set();
    this.bindInput();

    this.clock = new THREE.Clock();
    this.onResize = () => this.resize();
    addEventListener('resize', this.onResize);
    this.resize();
    this.renderer.setAnimationLoop(() => this.tick());
  }

  later(ms, fn) {
    const t = setTimeout(() => { this.timeouts.delete(t); fn(); }, ms);
    this.timeouts.add(t);
  }

  dispose() {
    this.renderer.setAnimationLoop(null);
    for (const t of this.timeouts) clearTimeout(t);
    removeEventListener('resize', this.onResize);
    removeEventListener('keydown', this.onKey);
    removeEventListener('keyup', this.onKey);
    this.renderer.dispose();
    this.renderer.domElement.remove();
    this.overlay.innerHTML = '';
  }

  // ---------------- build ----------------
  buildRoom() {
    const s = this.scene;
    s.add(new THREE.HemisphereLight('#6d6a7a', '#140405', 0.22));
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(30, 30), new THREE.MeshStandardMaterial({ map: carpetTexture(), roughness: 0.95 }));
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    s.add(floor);
    // pendant lamp over the table
    const lamp = new THREE.Group();
    const shade = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.12, 0.42), new THREE.MeshStandardMaterial({ color: '#0b0b0d', roughness: 0.4, metalness: 0.7 }));
    const panel = new THREE.Mesh(new THREE.PlaneGeometry(2.0, 0.34), new THREE.MeshBasicMaterial({ color: '#ffe9c4' }));
    panel.rotation.x = Math.PI / 2;
    panel.position.y = -0.061;
    const trim = new THREE.Mesh(new THREE.BoxGeometry(2.14, 0.02, 0.46), new THREE.MeshStandardMaterial({ color: '#8a1c1c', metalness: 0.6, roughness: 0.35 }));
    trim.position.y = -0.065;
    lamp.add(shade, trim, panel);
    for (const x of [-0.8, 0.8]) {
      const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.006, 1.2), shade.material);
      rod.position.set(x, 0.6, 0);
      lamp.add(rod);
    }
    lamp.scale.set(SIZE / 1.15, 1, SIZE / 1.15);
    lamp.position.set(0, TY + 1.9, -0.05);
    s.add(lamp);
    const key = new THREE.SpotLight('#ffe6c0', 34, 7, 1.05, 0.6, 1.6);
    key.position.set(0, TY + 1.82, -0.05);
    key.target.position.set(0, TY, -0.05);
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    key.shadow.bias = -0.0004;
    key.shadow.radius = 4;
    s.add(key, key.target);
    // red horror accents: rim light behind the dealer and low red washes at the room edges
    const rim = new THREE.PointLight('#ff1e1e', 6, 3.5, 1.8);
    rim.position.set(0, 1.9, DEALER_POS.z - 0.65);
    const dealerKey = new THREE.SpotLight('#dfe6ff', 11, 5, 0.45, 0.6, 1.5);
    dealerKey.position.set(0, 3.0, DEALER_POS.z + 0.95);
    dealerKey.target.position.set(0, 1.9, DEALER_POS.z);
    s.add(rim, dealerKey, dealerKey.target);
    for (const x of [-4.3, 4.3]) {
      const red = new THREE.PointLight('#a10d12', 1.8, 6, 1.5);
      red.position.set(x, 0.6, -2.0);
      s.add(red);
    }
    // distant bokeh
    const bokeh = new THREE.Group();
    for (let i = 0; i < 40; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = 8 + Math.random() * 3;
      const m = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: ['#ff2a2a', '#ff7a3c', '#8a0f18', '#ffcf6b'][i % 4], transparent: true, opacity: 0.18 + Math.random() * 0.25, blending: THREE.AdditiveBlending, depthWrite: false }));
      m.position.set(Math.cos(a) * r, 0.8 + Math.random() * 2.5, Math.sin(a) * r - 1);
      m.scale.setScalar(0.3 + Math.random() * 0.6);
      bokeh.add(m);
    }
    s.add(bokeh);
    // drifting dust in the lamp light
    const n = 220;
    const pos = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { pos[i * 3] = (Math.random() - 0.5) * 3; pos[i * 3 + 1] = TY + Math.random() * 1.5; pos[i * 3 + 2] = (Math.random() - 0.5) * 2; }
    const dg = new THREE.BufferGeometry();
    dg.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.dust = new THREE.Points(dg, new THREE.PointsMaterial({ size: 0.006, color: '#ffe3b0', transparent: true, opacity: 0.35, depthWrite: false }));
    s.add(this.dust);
  }

  buildTable() {
    const s = this.scene;
    const ext = (shape, depth, bevel) => {
      const g = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: !!bevel, bevelThickness: bevel || 0, bevelSize: bevel || 0, bevelSegments: 8, curveSegments: 72 });
      g.rotateX(-Math.PI / 2);
      return g;
    };
    const HL = FELT_HL, R = FELT_R;
    const darkWood = new THREE.MeshStandardMaterial({ color: '#21110a', map: woodTexture(), roughness: 0.45, metalness: 0.1 });
    const apron = new THREE.Mesh(ext(stadium(HL + 0.16, R + 0.16), 0.1), darkWood);
    apron.position.y = TY - 0.105;
    apron.castShadow = true;
    s.add(apron);
    for (const x of [-0.8 * SIZE / 1.15, 0.8 * SIZE / 1.15]) {
      const ped = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.36, TY - 0.1, 32), new THREE.MeshStandardMaterial({ color: '#0e0e0e', metalness: 0.6, roughness: 0.35 }));
      ped.position.set(x, (TY - 0.1) / 2, 0);
      s.add(ped);
    }
    const feltGeo = new THREE.ShapeGeometry(stadium(HL, R), 72);
    remapUV(feltGeo, -HL, HL, -R, R);
    feltGeo.rotateX(-Math.PI / 2);
    this.felt = new THREE.Mesh(feltGeo, new THREE.MeshStandardMaterial({ map: feltTexture(), roughness: 0.95 }));
    this.felt.position.y = TY;
    this.felt.receiveShadow = true;
    s.add(this.felt);
    const track = stadium(HL + 0.1, R + 0.1);
    track.holes.push(stadium(HL, R, new THREE.Path()));
    const trackGeo = new THREE.ShapeGeometry(track, 72);
    remapUV(trackGeo, -HL - 0.1, HL + 0.1, -R - 0.1, R + 0.1);
    trackGeo.rotateX(-Math.PI / 2);
    const trackMesh = new THREE.Mesh(trackGeo, new THREE.MeshStandardMaterial({ color: '#5a2a18', map: woodTexture(), roughness: 0.25, metalness: 0.15 }));
    trackMesh.position.y = TY + 0.003;
    trackMesh.receiveShadow = true;
    s.add(trackMesh);
    const stripe = stadium(HL + 0.012, R + 0.012);
    stripe.holes.push(stadium(HL + 0.004, R + 0.004, new THREE.Path()));
    const stripeGeo = new THREE.ShapeGeometry(stripe, 72);
    stripeGeo.rotateX(-Math.PI / 2);
    const stripeMesh = new THREE.Mesh(stripeGeo, new THREE.MeshStandardMaterial({ color: '#b8202a', metalness: 0.7, roughness: 0.3, emissive: '#3a0508' }));
    stripeMesh.position.y = TY + 0.004;
    s.add(stripeMesh);
    const railShape = stadium(HL + 0.13, R + 0.13);
    railShape.holes.push(stadium(HL + 0.1, R + 0.1, new THREE.Path()));
    const railMesh = new THREE.Mesh(ext(railShape, 0.035, 0.04), new THREE.MeshStandardMaterial({ color: '#120b0a', map: leatherTexture(), roughness: 0.5, metalness: 0.05 }));
    railMesh.position.y = TY + 0.04;
    railMesh.castShadow = railMesh.receiveShadow = true;
    s.add(railMesh);
    // dealer button
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const x = c.getContext('2d');
    x.fillStyle = '#f5f2ea'; x.beginPath(); x.arc(64, 64, 64, 0, 7); x.fill();
    x.strokeStyle = '#a3141c'; x.lineWidth = 6; x.beginPath(); x.arc(64, 64, 54, 0, 7); x.stroke();
    x.fillStyle = '#111'; x.font = '800 60px Georgia'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText('D', 64, 68);
    const btnTex = new THREE.CanvasTexture(c);
    btnTex.colorSpace = THREE.SRGBColorSpace;
    const btnTop = new THREE.MeshStandardMaterial({ map: btnTex, roughness: 0.4 });
    this.dealerBtn = new THREE.Mesh(new THREE.CylinderGeometry(0.034, 0.034, 0.012, 32), [new THREE.MeshStandardMaterial({ color: '#e9e4d6' }), btnTop, btnTop]);
    this.dealerBtn.castShadow = true;
    this.dealerBtn.visible = false;
    this.dealerBtn.userData.target = new THREE.Vector3();
    s.add(this.dealerBtn);
  }

  buildSeats() {
    this.seatObjs = LAYOUT.map((lay, k) => {
      const [x, z] = lay.seat;
      const root = new THREE.Group();
      root.position.set(x, 0, z);
      root.lookAt(0, 0, 0);
      root.add(buildChair());
      this.scene.add(root);
      // a small spot per seat, from above the table edge, so every avatar is lit; it brightens
      // into the turn spotlight when that player acts
      const spot = new THREE.SpotLight('#fff0d0', 0, 5.5, k === 0 ? 0.5 : 0.42, 0.6, 1.3);
      if (k === 0) { spot.position.set(0, EYE_Y + 1.35, EYE.z - 0.5); spot.target.position.set(0, TY, LAYOUT[0].cards[1]); }
      else { spot.position.set(x * 0.72, EYE_Y + 1.25, z * 0.72); spot.target.position.set(x, HIP_Y + 0.35, z); }
      this.scene.add(spot, spot.target);
      if (k === 0) {
        // the camera sits behind you: a soft light from behind so your character isn't a silhouette
        const fill = new THREE.PointLight('#ffe0b8', 2.6, 3.2, 1.6);
        fill.position.set(0, EYE_Y + 0.75, z + 0.95);
        this.scene.add(fill);
      }
      let beam = null;
      if (k !== 0) {
        beam = new THREE.Mesh(
          new THREE.ConeGeometry(0.62, 2.7, 40, 1, true),
          new THREE.MeshBasicMaterial({ map: beamTexture(), color: '#fff0cc', transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }),
        );
        beam.position.set(x * 0.97, 2.15, z * 0.97);
        this.scene.add(beam);
        const pool = new THREE.Mesh(new THREE.CircleGeometry(0.55, 40).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ map: glowTexture(), transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false }));
        pool.position.set(x * 0.97, 0.01, z * 0.97);
        this.scene.add(pool);
        beam.userData.pool = pool;
      }
      const plate = document.createElement('div');
      plate.className = 'plate hidden';
      const bet = document.createElement('div');
      bet.className = 'bet-label hidden';
      this.overlay.append(plate, bet);
      return { k, root, spot, beam, avatar: null, avatarKey: '', plate, bet, active: 0, seatIndex: null, stack: new ChipStack(this.scene), betStack: new ChipStack(this.scene) };
    });
    this.potLabel = document.createElement('div');
    this.potLabel.className = 'pot-label hidden';
    this.overlay.append(this.potLabel);
    this.overlay.addEventListener('click', (e) => {
      const b = e.target.closest('[data-remove-bot]');
      if (b && this.onRemoveBot) this.onRemoveBot(Number(b.dataset.removeBot));
    });
  }

  // ---------------- input: drag to look, hold on your cards to peek ----------------
  bindInput() {
    const el = this.renderer.domElement;
    const ray = new THREE.Raycaster();
    let drag = null;
    el.addEventListener('pointerdown', (e) => {
      el.setPointerCapture(e.pointerId);
      const r = el.getBoundingClientRect();
      ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), this.camera);
      const targets = [...(this.mine?.cards.map((c) => c.group) || []), ...(this.seatObjs[0].avatar ? [this.seatObjs[0].avatar.root] : [])];
      if (this.canPeek() && ray.intersectObjects(targets, true).length) { this.setPeek(true); return; }
      drag = { x: e.clientX, y: e.clientY, yaw: this.look.tyaw, pitch: this.look.tpitch };
    });
    el.addEventListener('pointermove', (e) => {
      if (!drag) return;
      this.look.tyaw = THREE.MathUtils.clamp(drag.yaw + (e.clientX - drag.x) * 0.0035, -1.0, 1.0);
      this.look.tpitch = THREE.MathUtils.clamp(drag.pitch + (e.clientY - drag.y) * 0.0025, -0.35, 0.3);
    });
    const end = () => { drag = null; if (this.peeking) this.setPeek(false); };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    el.addEventListener('dblclick', () => { this.look.tyaw = 0; this.look.tpitch = 0; });
    this.onKey = (e) => {
      if (e.code !== 'Space' || e.target.tagName === 'INPUT') return;
      e.preventDefault();
      if (e.type === 'keydown' && !e.repeat && this.canPeek()) this.setPeek(true);
      if (e.type === 'keyup') this.setPeek(false);
    };
    addEventListener('keydown', this.onKey);
    addEventListener('keyup', this.onKey);
  }

  canPeek() { return !!this.mine && this.mine.mode === 'cover'; }

  serverNow() { return Date.now() + this.clockSkew; }

  // 'fpp' (through your character's eyes) or 'tpp' (behind your character).
  get view() { return this.firstPerson ? 'fpp' : 'tpp'; }
  setView(v) {
    this.firstPerson = v === 'fpp';
    this.look.tyaw = this.look.tpitch = 0;
    if (this.state) this.syncAvatars(this.state); // rebuild your own character with or without its head
  }

  // One character per occupied seat; rebuilt when its character or the view changes.
  syncAvatars(st) {
    for (let i = 0; i < st.size; i++) {
      const s = st.seats[i];
      const so = this.seatObjs[this.rel(i)];
      const firstPerson = this.firstPerson && so.k === 0 && st.mySeat >= 0; // first person hides your own head
      const key = s ? `${s.avatar}|${firstPerson}` : '';
      if (so.avatarKey === key) continue;
      so.avatar?.dispose();
      so.avatar = s ? new Avatar(s.avatar, so.root, { firstPerson }) : null;
      so.avatarKey = key;
    }
  }

  // Is your own avatar holding its cards up right now?
  get peeking() {
    const me = this.state?.mySeat;
    const p = me >= 0 ? this.peeks.get(me) : null;
    return !!p && p.end == null;
  }

  // Look at your cards (on) or put them back (off). The animation starts locally at once and
  // the server broadcasts it to everyone at the table. A quick tap keeps the cards up for a
  // moment; press-and-hold keeps them up until you let go.
  setPeek(on, force = false) {
    on = on && this.canPeek();
    clearTimeout(this.peekTimer);
    const me = this.state?.mySeat;
    if (me == null || me < 0) return;
    const cur = this.peeks.get(me);
    const active = !!cur && cur.end == null;
    if (!on && !force && active && performance.now() - this.peekSince < 260) {
      this.peekTimer = setTimeout(() => this.setPeek(false), 1800);
      return;
    }
    if (on) this.peekSince = performance.now();
    if (on === active) return;
    if (on) {
      // a fresh peek may only start once the last one has finished
      if (cur && !peekCurve(cur, this.serverNow()).done) return;
      this.peeks.set(me, { seq: cur?.seq ?? 0, start: this.serverNow(), end: null, local: true });
    } else {
      cur.end = Math.max(this.serverNow(), cur.start + PEEK.min);
    }
    sfx.peek();
    this.onPeekChange?.(on);
  }

  // PEEK_CARDS_START / PEEK_CARDS_END from the server (no card data in them).
  onPeekEvent(ev) {
    if (!this.state || ev.tableId !== this.state.id) return;
    const cur = this.peeks.get(ev.seat);
    const mine = ev.seat === this.state.mySeat;
    if (ev.type === 'PEEK_CARDS_START') {
      if (cur?.local) { cur.seq = ev.sequenceId; cur.local = false; return; } // our own, already playing
      if (cur && ev.sequenceId <= cur.seq) return; // duplicate or stale
      this.peeks.set(ev.seat, { seq: ev.sequenceId, start: ev.serverTimestamp, end: null });
    } else if (ev.type === 'PEEK_CARDS_END') {
      if (!cur) return;
      if (cur.local) { cur.seq = ev.sequenceId; cur.local = false; } else if (cur.seq !== ev.sequenceId) return;
      if (cur.end == null) {
        cur.end = Math.max(ev.serverTimestamp, cur.start + PEEK.min);
        if (mine) this.onPeekUi?.(false); // the server put them down (fold, timeout...)
      }
    }
  }

  // Bring peek states in line with a full table view (late join, reconnect, missed events).
  syncPeeks(st) {
    const now = this.serverNow();
    for (let i = 0; i < st.size; i++) {
      const sp = st.seats[i]?.peek;
      const cur = this.peeks.get(i);
      if (!st.seats[i]) { this.peeks.delete(i); continue; }
      if (cur?.local) continue;
      if (sp && (!cur || sp.seq > cur.seq)) this.peeks.set(i, { ...sp });
      else if (sp && cur && sp.seq === cur.seq && sp.end != null && cur.end == null) cur.end = sp.end;
      else if (!sp && cur && cur.end == null) cur.end = Math.max(now, cur.start + PEEK.min);
    }
  }

  resize() {
    const w = this.container.clientWidth || innerWidth;
    const h = this.container.clientHeight || innerHeight;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    const vfov = 2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(52)) / this.camera.aspect);
    this.camera.fov = THREE.MathUtils.clamp(THREE.MathUtils.radToDeg(vfov), 58, 95);
    this.camera.updateProjectionMatrix();
  }

  rel(i) {
    const st = this.state;
    const me = st.mySeat >= 0 ? st.mySeat : 0;
    return (i - me + st.size) % st.size;
  }

  seatWorld(i, key, y = TY) {
    const lay = LAYOUT[this.rel(i)];
    return v3(lay[key][0], lay[key][1], y);
  }

  // ---------------- state sync ----------------
  setState(st) {
    const prev = this.state;
    this.state = st;
    const newHand = st.handId !== this.handId;
    const animateDeal = newHand && prev && st.dealing;
    if (newHand) {
      this.collectAll();
      this.handId = st.handId;
      if (animateDeal) this.dealAnimation(st);
    }

    this.syncAvatars(st); // you are seat k = 0 when seated; as a spectator that chair shows whoever sits there
    for (let i = 0; i < st.size; i++) {
      const s = st.seats[i];
      const so = this.seatObjs[this.rel(i)];
      so.seatIndex = i;
      const lay = LAYOUT[so.k];
      so.stack.setAmount(s ? s.stack : 0);
      so.stack.place(v3(lay.stack[0], lay.stack[1]), !prev);
      if (s && prev?.seats[i] && s.bet > (prev.seats[i].bet || 0)) sfx.chips();
      so.betStack.setAmount(s ? s.bet : 0);
      so.betStack.place(v3(lay.bet[0], lay.bet[1]), true);
      if (!animateDeal) this.syncHole(i, s, so);
    }
    this.syncBoard(st, prev);
    this.syncPeeks(st);

    // pot (slides to the winner at showdown)
    this.potStack.setAmount(st.pot);
    const res = st.result;
    if (st.phase === 'showdown' && res && res.winners.length) {
      this.potStack.place(this.seatWorld(res.winners[0].seat, 'stack', TY + 0.01));
      if (!this.potStack.hideAt) this.potStack.hideAt = performance.now() + 1100;
    } else {
      this.potStack.hideAt = 0;
      this.potStack.group.visible = true;
      this.potStack.place(POT_POS, prev?.phase === 'showdown');
    }

    if (st.dealer >= 0 && st.seats[st.dealer]) {
      this.dealerBtn.visible = true;
      this.dealerBtn.userData.target.copy(this.seatWorld(st.dealer, 'btn', TY + 0.006));
      if (!prev) this.dealerBtn.position.copy(this.dealerBtn.userData.target);
    }
    this.updatePlates();
  }

  // Sweep every card on the table back to the dealer.
  collectAll() {
    const home = this.dealer.dealPoint();
    const sweep = (c) => { c.flight = null; c.moveTo(home, qFlat(0, true), 1); this.later(500, () => c.dispose()); };
    for (const h of this.hole.values()) h.cards.forEach(sweep);
    this.hole.clear();
    if (this.mine) { this.mine.cards.forEach(sweep); this.mine = null; }
    this.peeks.clear();
    this.board.forEach(sweep);
    this.board = [];
  }

  // Shuffle, then send each card gliding from the dealer: one card to everyone, then a second.
  dealAnimation(st) {
    const order = st.seats.flatMap((s, i) => (s && s.inHand ? [i] : []))
      .sort((a, b) => ((a - st.sbSeat + st.size) % st.size) - ((b - st.sbSeat + st.size) % st.size));
    const n = order.length;
    this.dealer.shuffle(DEAL.shuffle);
    sfx.shuffle();
    this.later(DEAL.shuffle, () => this.dealer.deal(n * 2 * DEAL.interval + DEAL.flight));
    const from = this.dealer.dealPoint();
    for (const i of order) {
      const s = st.seats[i];
      const so = this.seatObjs[this.rel(i)];
      const isMe = so.k === 0;
      const cards = [0, 1].map((r) => {
        const c = new Card3D(this.scene);
        const delay = DEAL.shuffle + (r * n + order.indexOf(i)) * DEAL.interval;
        const tgt = isMe ? this.myCardTarget(r) : this.holeTargets(i, so.k, s)[r];
        c.fly(from, qFlat(0, true), tgt.pos, tgt.quat, {
          delay, dur: DEAL.flight, scale: tgt.scale || 1, arc: 0.06 + Math.hypot(tgt.pos.x - from.x, tgt.pos.z - from.z) * 0.06,
          onLand: () => sfx.land(),
        });
        this.later(delay, () => sfx.glide());
        if (isMe) c.setCode(s.cards[r]);
        return c;
      });
      if (isMe) {
        this.mine = { handId: st.handId, cards, mode: 'dealing' };
        const landed = DEAL.shuffle + (n + order.indexOf(i)) * DEAL.interval + DEAL.flight + 150;
        this.later(landed, () => { if (this.mine?.cards === cards && this.mine.mode === 'dealing') this.mine.mode = 'cover'; this.syncMine(); });
      } else {
        this.hole.set(i, { handId: st.handId, cards, mucked: false, revealed: false });
      }
    }
  }

  // Your cards: face down on the felt in front of you, slightly fanned.
  myCardTarget(r) {
    const pos = v3(r === 0 ? -0.036 : 0.036, LAYOUT[0].cards[1], TY + 0.0012 + r * 0.0016);
    return { pos, quat: qFlat(r === 0 ? 0.07 : -0.07, true), scale: MY_CARD_SCALE };
  }

  holeTargets(i, k, s) {
    const lay = LAYOUT[k];
    const [cx, cz] = lay.cards;
    if (s && s.cards.some(Boolean)) {
      const res = this.state.result;
      const lift = res && res.winners.some((w) => w.seat === i) ? 0.035 : 0.015;
      return [0, 1].map((n) => ({ pos: v3(cx - 0.065 + n * 0.13, cz + 0.05, TY + lift + 0.02), quat: qTilt(0.75), scale: 1.35 }));
    }
    const yaw = Math.atan2(lay.seat[0], lay.seat[1]);
    const px = Math.cos(yaw), pz = -Math.sin(yaw);
    return [0, 1].map((n) => {
      const o = (n - 0.5) * 0.05;
      return { pos: v3(cx + px * o, cz + pz * o, TY + 0.002 + n * 0.001), quat: qFlat(yaw + (n - 0.5) * 0.18, true), scale: 1 };
    });
  }

  syncHole(i, s, so) {
    if (so.k === 0) return this.syncMine();
    let h = this.hole.get(i);
    const has = s && s.inHand && s.cards.length;
    if (h && !has) { h.cards.forEach((c) => c.dispose()); this.hole.delete(i); return; }
    if (!has) return;
    if (!h) {
      // joined mid-hand: place without animation
      h = { handId: this.handId, cards: [0, 1].map(() => new Card3D(this.scene)), mucked: false };
      this.holeTargets(i, so.k, s).forEach((t, n) => h.cards[n].place(t.pos, t.quat, t.scale));
      this.hole.set(i, h);
    }
    if (s.folded) {
      if (!h.mucked) {
        h.mucked = true;
        const muck = MUCK_POS;
        h.cards.forEach((c, n) => c.fly(c.group.position.clone(), c.group.quaternion.clone(), muck.clone().setY(TY + 0.002 + n * 0.001), qFlat(Math.random() * 3, true), { dur: 520, arc: 0.05, spin: 1 }));
        sfx.glide();
        this.later(900, () => { if (this.hole.get(i) === h) { h.cards.forEach((c) => c.dispose()); this.hole.delete(i); } });
      }
      return;
    }
    const targets = this.holeTargets(i, so.k, s);
    h.cards.forEach((c, n) => {
      if (c.flight) return; // still being dealt
      if (s.cards[n] && !c.code) sfx.flip();
      c.setCode(s.cards[n]);
      c.moveTo(targets[n].pos, targets[n].quat, targets[n].scale);
    });
  }

  syncMine() {
    const st = this.state;
    if (!st) return;
    const s = st.mySeat >= 0 ? st.seats[st.mySeat] : null;
    const has = s && s.inHand && s.cards.length;
    if (!has) {
      if (this.mine) { this.mine.cards.forEach((c) => c.dispose()); this.mine = null; }
      return;
    }
    const reveal = (m) => {
      // you chose to show: turn your cards face up, tilted toward the table
      m.mode = 'revealed';
      this.setPeek(false, true);
      m.cards.forEach((c, n) => {
        c.setCode(s.cards[n]);
        c.flight = null;
        c.moveTo(v3(-0.075 + n * 0.15, LAYOUT[0].cards[1] + 0.03, TY + 0.03), qTilt(0.8), MY_CARD_SCALE);
      });
      sfx.flip();
    };
    if (s.folded && !s.shown) {
      // push the cards forward into the muck, still face down (once)
      const m = this.mine;
      if (!m || m.mode === 'folded' || m.mode === 'dealing') return;
      m.mode = 'folded';
      this.setPeek(false, true);
      m.cards.forEach((c, n) => this.later(180, () => c.fly(c.group.position.clone(), c.group.quaternion.clone(), MUCK_POS.clone().setY(TY + 0.004 + n * 0.001), qFlat(1.2, true), { dur: 600, arc: 0.04, spin: 0.6, scale: 1 })));
      sfx.glide();
      this.later(1000, () => { if (this.mine === m) { m.cards.forEach((c) => c.dispose()); m.cards = []; } });
      return;
    }
    if (!this.mine || !this.mine.cards.length) {
      const cards = [0, 1].map((r) => {
        const c = new Card3D(this.scene);
        const t = s.folded ? { pos: MUCK_POS.clone().setY(TY + 0.004 + r * 0.001), quat: qFlat(1.2, true), scale: 1 } : this.myCardTarget(r);
        c.place(t.pos, t.quat, t.scale);
        c.setCode(s.cards[r]);
        return c;
      });
      this.mine = { handId: this.handId, cards, mode: 'cover' };
    }
    const m = this.mine;
    if (m.mode === 'dealing') return;
    if (s.shown && m.mode !== 'revealed') reveal(m);
  }

  syncBoard(st, prev) {
    if (st.board.length < this.board.length) { this.board.forEach((c) => c.dispose()); this.board = []; }
    const from = this.dealer.dealPoint();
    const firstNew = this.board.length;
    st.board.forEach((code, n) => {
      if (this.board[n]) return;
      const c = new Card3D(this.scene);
      const pos = v3(-0.28 + n * 0.14, BOARD_Z, TY + 0.002);
      this.board[n] = c;
      if (!prev) { c.setCode(code); c.place(pos, qFlat(0, false), 1.4); return; }
      // glide out face down, land, then turn face up
      const delay = (n - firstNew) * DEAL.interval;
      this.later(delay, () => { sfx.glide(); this.dealer.deal(DEAL.interval + 200); });
      c.fly(from, qFlat(0, true), pos, qFlat(0, true), {
        delay, dur: DEAL.flight, scale: 1.4, arc: 0.07,
        onLand: () => {
          sfx.land();
          c.setCode(code);
          this.later(120, () => { c.moveTo(pos.clone().setY(TY + 0.002), qFlat(0, false), 1.4); sfx.flip(); });
        },
      });
    });
  }

  setHighlight(codes) { this.highlightSet = new Set(codes || []); }

  // ---------------- overlays ----------------
  updatePlates() {
    const st = this.state;
    if (!st) return;
    const now = Date.now() + (this.clockSkew || 0);
    const winners = new Map((st.result?.winners || []).map((w) => [w.seat, w]));
    const hands = new Map((st.result?.hands || []).map((h) => [h.seat, h]));
    for (const so of this.seatObjs) {
      const i = so.seatIndex;
      const s = i == null ? null : st.seats[i];
      if (!s || so.k === 0) so.plate.classList.add('hidden');
      else {
        so.plate.classList.remove('hidden');
        const active = st.toAct === i;
        const w = winners.get(i);
        const h = hands.get(i);
        const status = seatStatus(st, s, i);
        const tags = [st.dealer === i && 'D', st.sbSeat === i && s.inHand && 'SB', st.bbSeat === i && s.inHand && 'BB'].filter(Boolean);
        const remain = active && st.deadline > 0 ? Math.max(0, st.deadline - now) : 0;
        const secs = Math.ceil(remain / 1000);
        const frac = active ? remain / st.turnMs : 0;
        so.plate.className = `plate${active ? ' active' : ''}${s.folded ? ' folded' : ''}${w ? ' winner' : ''}${active && secs <= 5 ? ' warn' : ''}`;
        so.plate.innerHTML = `
          ${active && !s.isBot ? ring(frac, secs) : ''}
          <div class="plate-name">${tags.map((t) => `<span class="pos pos-${t}">${t}</span>`).join('')}${esc(s.name)}${s.isBot ? ' <span class="tag">BOT</span>' : ''}
            ${s.isBot && st.mySeat >= 0 ? `<button class="x" title="Kick this bot from the table" data-remove-bot="${i}">KICK</button>` : ''}</div>
          <div class="plate-stack">${fmt(s.stack)}${s.bet ? `<span class="plate-bet">bet ${fmt(s.bet)}</span>` : ''}</div>
          ${w ? `<div class="plate-win">+${fmt(w.amount)}${w.desc ? ' · ' + esc(w.desc) : ''}</div>`
            : h ? `<div class="plate-action">${esc(h.desc)}</div>`
            : `<div class="plate-status st-${status.key}">${esc(status.label)}</div>`}`;
      }
      if (s && s.bet > 0) { so.bet.classList.remove('hidden'); so.bet.textContent = fmt(s.bet); } else so.bet.classList.add('hidden');
    }
    if (st.pot > 0 && st.phase !== 'showdown') { this.potLabel.classList.remove('hidden'); this.potLabel.textContent = 'Pot ' + fmt(st.pot); }
    else this.potLabel.classList.add('hidden');
  }

  // Name plates: project every one, then push overlapping plates apart so their text stays readable.
  layoutPlates(items, clamp) {
    const w = this.renderer.domElement.clientWidth, h = this.renderer.domElement.clientHeight;
    const boxes = items.map(({ el, pos }) => {
      const p = pos.clone().project(this.camera);
      const behind = p.z > 1;
      let x = ((p.x + 1) / 2) * w, y = ((1 - p.y) / 2) * h;
      if (behind) x = x < w / 2 ? w - clamp.side : clamp.side;
      el.classList.toggle('edge', behind || p.x < -1 || p.x > 1);
      return { el, x, y, hw: el.offsetWidth / 2 + 3, hh: el.offsetHeight / 2 + 3 };
    });
    const fit = (b) => {
      b.x = THREE.MathUtils.clamp(b.x, clamp.side + b.hw, w - clamp.side - b.hw);
      b.y = THREE.MathUtils.clamp(b.y, clamp.top + b.hh, h - clamp.bottom - b.hh);
    };
    boxes.forEach(fit);
    for (let pass = 0; pass < 8; pass++) {
      let moved = false;
      for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i], b = boxes[j];
        const ox = a.hw + b.hw - Math.abs(a.x - b.x), oy = a.hh + b.hh - Math.abs(a.y - b.y);
        if (ox <= 0 || oy <= 0) continue;
        moved = true;
        // separate along the cheaper axis: sideways if they mostly sit side by side, else up/down
        if (ox < oy) { const d = ox / 2 * (a.x < b.x ? -1 : 1); a.x += d; b.x -= d; }
        else { const d = oy / 2 * (a.y < b.y ? -1 : 1); a.y += d; b.y -= d; }
        fit(a); fit(b);
      }
      if (!moved) break;
    }
    for (const b of boxes) {
      // ease toward the new spot so plates don't jitter as the camera moves
      const s = b.el._pos || (b.el._pos = { x: b.x, y: b.y });
      s.x += (b.x - s.x) * 0.35; s.y += (b.y - s.y) * 0.35;
      b.el.style.transform = `translate(-50%, -50%) translate(${s.x}px, ${s.y}px)`;
    }
  }

  project(el, pos, yOff = 0, clamp = null) {
    const p = pos.clone().project(this.camera);
    const w = this.renderer.domElement.clientWidth;
    const h = this.renderer.domElement.clientHeight;
    let x = ((p.x + 1) / 2) * w;
    let y = ((1 - p.y) / 2) * h + yOff;
    const behind = p.z > 1;
    if (clamp) {
      if (behind) { x = x < w / 2 ? w - clamp.side : clamp.side; }
      const ew = el.offsetWidth / 2, eh = el.offsetHeight / 2;
      x = THREE.MathUtils.clamp(x, clamp.side + ew, w - clamp.side - ew);
      y = THREE.MathUtils.clamp(y, clamp.top + eh, h - clamp.bottom - eh);
      el.classList.toggle('edge', behind || p.x < -1 || p.x > 1);
    } else el.style.visibility = behind ? 'hidden' : '';
    el.style.transform = `translate(-50%, -50%) translate(${x}px, ${y}px)`;
  }

  // ---------------- per frame ----------------
  tick() {
    const dt = Math.min(this.clock.getDelta(), 0.05);
    const t = this.clock.elapsedTime;
    const now = performance.now();
    const st = this.state;

    // camera: third person behind your character; edge in on your turn, move over the
    // shoulder to your cards while holding them up (the board stays in view above them)
    const myTurn = st && st.mySeat >= 0 && st.toAct === st.mySeat;
    this.lean += ((myTurn ? 1 : 0) - this.lean) * (1 - Math.exp(-dt * 3));
    const mineCurve = st && st.mySeat >= 0 ? peekCurve(this.peeks.get(st.mySeat), this.serverNow()) : null;
    this.peekAmt = mineCurve ? mineCurve.lift : 0;
    this.look.yaw += (this.look.tyaw - this.look.yaw) * (1 - Math.exp(-dt * 8));
    this.look.pitch += (this.look.tpitch - this.look.pitch) * (1 - Math.exp(-dt * 8));
    const pk = this.peekAmt;
    const ps = smooth(pk);
    const heldAt = this.seatObjs[0].root.localToWorld(HELD_LOCAL.center.clone());
    if (this.firstPerson) {
      // your character's eyes; glance down at the cards (the board stays in view above them)
      this.camera.position.set(Math.sin(t * 0.4) * 0.006, EYE.y + Math.sin(t * 0.9) * 0.004 - this.lean * 0.04 - ps * 0.07, EYE.z - this.lean * 0.08 - ps * 0.08);
      this.camera.lookAt(LOOK.clone().lerp(heldAt, ps * 0.5));
      this.seatObjs[0].avatar?.setOpacity(1);
    } else {
      this.camera.position.copy(CAM_BACK).lerp(CAM_PEEK, ps);
      this.camera.position.x += Math.sin(t * 0.4) * 0.006;
      this.camera.position.y += Math.sin(t * 0.9) * 0.004 - this.lean * 0.05;
      this.camera.position.z -= this.lean * 0.15;
      this.camera.lookAt(CAM_LOOK.clone().lerp(heldAt, ps * 0.82));
      // your own character turns see-through while you read your cards, so its head doesn't hide them
      this.seatObjs[0].avatar?.setOpacity(st && st.mySeat >= 0 ? 1 - 0.82 * ps : 1);
    }
    this.camera.rotateOnWorldAxis(new THREE.Vector3(0, 1, 0), -this.look.yaw * (1 - pk));
    this.camera.rotateX(-this.look.pitch * (1 - pk));
    if (this.debugCam) { this.camera.position.copy(this.debugCam.pos); this.camera.lookAt(this.debugCam.look); }

    // spotlights and idle motion
    for (const so of this.seatObjs) {
      const occupied = st && so.seatIndex != null && st.seats[so.seatIndex];
      const active = st && so.seatIndex != null && st.toAct === so.seatIndex;
      const winner = st?.phase === 'showdown' && st.result?.winners?.some((w) => w.seat === so.seatIndex);
      so.active += ((active || winner ? 1 : 0) - so.active) * (1 - Math.exp(-dt * 6));
      const flicker = 1 + Math.sin(t * 7 + so.k) * 0.03;
      so.spot.intensity = (occupied ? (so.k === 0 ? 2 : 7) : 0) + so.active * (so.k === 0 ? 24 : 50) * flicker;
      so.spot.color.set(winner ? '#ffd36b' : '#fff0d0');
      if (so.beam) {
        so.beam.material.opacity = so.active * 0.3 * flicker;
        so.beam.material.color.set(winner ? '#ffcf5a' : '#fff0cc');
        so.beam.userData.pool.material.opacity = so.active * 0.35;
        so.beam.visible = so.active > 0.01;
      }
      so.stack.update(dt);
      so.betStack.update(dt);
    }

    // the dealer watches whoever is acting (or you)
    if (st) {
      const tgt = st.toAct >= 0 ? this.seatWorld(st.toAct, 'seat', EYE_Y) : EYE;
      this.dealer.lookAt(tgt);
    }
    this.dealer.update(dt, t);

    // players: peekCards animation, avatars, their cards
    this.updatePlayers(dt, t, now);
    for (const c of this.board) { c.setHighlight(!!c.code && this.highlightSet.has(c.code) && !c.flight); c.update(dt, t, now); }
    this.potStack.update(dt);
    if (this.dealerBtn.visible) this.dealerBtn.position.lerp(this.dealerBtn.userData.target, 1 - Math.exp(-dt * 5));
    this.dust.rotation.y += dt * 0.01;

    if (st) {
      const top = 100, bottom = innerWidth < 760 ? 150 : 200; // clear of the table panel and buttons
      const plates = [];
      for (const so of this.seatObjs) {
        const lay = LAYOUT[so.k];
        if (so.k !== 0 && !so.plate.classList.contains('hidden')) plates.push({ el: so.plate, pos: new THREE.Vector3(lay.seat[0], PLATE_Y, lay.seat[1]) });
        this.project(so.bet, v3(lay.bet[0], lay.bet[1], TY + 0.02), 20);
      }
      this.layoutPlates(plates, { side: 8, top, bottom });
      this.project(this.potLabel, POT_POS, 24);
      this.potLabel.style.opacity = this.peekAmt > 0.2 ? '0' : ''; // keep it off your cards while you read them
      if ((this.plateTick = (this.plateTick || 0) + 1) % 6 === 0) this.updatePlates();
    }
    this.renderer.render(this.scene, this.camera);
  }

  // World pose of seat so's card n while held up (card 0 in the holder's left hand).
  heldTarget(so, n) {
    const side = n === 0 ? 1 : -1;
    const local = HELD_LOCAL.center.clone().add(new THREE.Vector3(side * 0.036, n === 0 ? 0.004 : -0.002, 0)).addScaledVector(HELD_LOCAL.n, n * 0.003);
    const q = new THREE.Quaternion().setFromAxisAngle(HELD_LOCAL.n, -side * 0.1).multiply(HELD_LOCAL.base);
    return { pos: so.root.localToWorld(local), quat: so.root.getWorldQuaternion(new THREE.Quaternion()).multiply(q) };
  }

  // Each seated player: run the peekCards timeline, move that seat's two cards between the
  // felt and the avatar's hands, and pose the avatar (rest, reach, lift, look).
  updatePlayers(dt, t, now) {
    const st = this.state;
    const snow = this.serverNow();
    const mineMode = this.mine?.mode;
    for (const so of this.seatObjs) {
      const i = so.seatIndex;
      const s = st && i != null ? st.seats[i] : null;
      const isMe = !!st && st.mySeat >= 0 && i === st.mySeat;
      const cards = isMe ? this.mine?.cards : this.hole.get(i)?.cards;
      // cards may be picked up only while face down in front of their owner
      const holdable = !!cards && !!s && !s.folded && (isMe ? mineMode === 'cover' : !this.hole.get(i).mucked && !s.cards.some(Boolean));
      let curve = peekCurve(this.peeks.get(i), snow);
      if (curve.done) { if (this.peeks.get(i)?.end != null) this.peeks.delete(i); curve = { reach: 0, lift: 0 }; }
      if (!holdable) curve = { reach: 0, lift: 0 };
      if (cards) {
        cards.forEach((c, n) => {
          if (holdable && !c.flight && (curve.reach > 0 || curve.lift > 0)) {
            const rest = isMe ? this.myCardTarget(n) : this.holeTargets(i, so.k, s)[n];
            const held = this.heldTarget(so, n);
            const e = curve.lift;
            const pos = rest.pos.clone().lerp(held.pos, e);
            pos.y += Math.sin(Math.PI * e) * 0.04; // clear the felt on the way up and down
            c.target.pos.copy(pos);
            c.target.quat.copy(rest.quat).slerp(held.quat, e);
            c.target.scale = rest.scale;
          }
          c.setHighlight(isMe && !!c.code && this.highlightSet.has(c.code) && mineMode !== 'dealing' && !c.flight);
          c.update(dt, t, now);
        });
      }
      const av = so.avatar;
      if (!av) continue;
      so.root.updateMatrixWorld();
      const rest = {}, grip = {};
      const right = new THREE.Vector3(1, 0, 0).applyQuaternion(so.root.quaternion); // seat +x = holder's left
      for (const side of [1, -1]) {
        // at rest the forearms lie on the rail, wide apart (out of your own line of sight)
        const wide = (so.k === 0 && this.firstPerson ? 0.34 : 0.22) * AV_SCALE;
        rest[side] = so.root.localToWorld(new THREE.Vector3(side * wide, TY + 0.13 + Math.sin(t * 1.3 + side + so.k) * 0.004, RAIL + SEAT_BACK - 0.1));
        const c = cards?.[side === 1 ? 0 : 1];
        if (c) {
          // grip the card by its outer bottom corner, from behind: on the felt the fist sits on
          // the card's near edge; held up, it stays behind the card, below the index
          const q = c.group.quaternion, sc = c.group.scale.x;
          const normal = new THREE.Vector3(0, 1, 0).applyQuaternion(q);
          const bottom = new THREE.Vector3(0, 0, 1).applyQuaternion(q);
          grip[side] = c.group.position.clone().addScaledVector(right, side * 0.075 * sc).addScaledVector(bottom, 0.075 * sc).addScaledVector(normal, -0.045);
        }
      }
      let look = null;
      if (st && st.toAct >= 0 && st.toAct !== i) { const a = this.seatObjs[this.rel(st.toAct)]; look = a.avatar ? a.avatar.headWorld() : a.root.position.clone().setY(1.3); }
      else if (st && st.toAct < 0) look = new THREE.Vector3(0, 1.5, DEALER_POS.z);
      av.update(dt, t, { rest, grip: cards ? grip : null, reach: curve.reach, lift: curve.lift, look, turn: st?.toAct === i });
    }
  }
}

function seatStatus(st, s, i) {
  if (s.sitOut) return { key: 'wait', label: 'SITTING OUT' };
  if (!s.connected) return { key: 'wait', label: 'AWAY' };
  if (!s.inHand || st.phase === 'waiting') return { key: 'wait', label: 'WAITING' };
  if (s.folded) return { key: 'fold', label: 'FOLDED' };
  if (s.allIn) return { key: 'allin', label: 'ALL-IN' };
  if (st.toAct === i) return { key: 'active', label: 'ACTIVE' };
  return { key: 'in', label: s.lastAction ? s.lastAction.toUpperCase() : 'IN HAND' };
}

function ring(frac, secs) {
  const c = 2 * Math.PI * 15;
  return `<svg class="ring" viewBox="0 0 36 36"><circle cx="18" cy="18" r="15" class="ring-bg"/><circle cx="18" cy="18" r="15" class="ring-fg" stroke-dasharray="${c}" stroke-dashoffset="${c * (1 - frac)}"/><text x="18" y="22.5">${secs}</text></svg>`;
}

export function fmt(n) { return Number(n || 0).toLocaleString('en-US'); }
function esc(s) { return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
