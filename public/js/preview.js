// Lobby preview of the selected character: its own idle animation, turning slowly.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';

export class AvatarPreview {
  constructor(canvas) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.setSize(canvas.clientWidth || 200, canvas.clientHeight || 225, false);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(32, (canvas.clientWidth || 200) / (canvas.clientHeight || 225), 0.1, 20);
    this.camera.position.set(0, 1.0, 3.4);
    this.camera.lookAt(0, 0.85, 0);
    this.scene.add(new THREE.HemisphereLight('#ffe9d0', '#2a1010', 1.6));
    const key = new THREE.DirectionalLight('#fff1dc', 2.4);
    key.position.set(1.5, 3, 2.5);
    const rim = new THREE.DirectionalLight('#ff3b3b', 1.6);
    rim.position.set(-2, 2, -2);
    this.scene.add(key, rim);
    this.clock = new THREE.Clock();
    this.active = true;
    this.id = null;
    this.renderer.setAnimationLoop(() => this.tick());
  }

  async show(id) {
    if (id === this.id) return;
    this.id = id;
    const gltf = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync(`/models/avatars/${id}.glb`).catch(() => null);
    if (!gltf || this.id !== id) return;
    if (this.model) this.scene.remove(this.model);
    const model = gltf.scene;
    const box = new THREE.Box3().setFromObject(model, true); // precise: skinned vertices
    model.scale.multiplyScalar(1.7 / box.getSize(new THREE.Vector3()).y);
    box.setFromObject(model, true);
    model.position.y -= box.min.y;
    this.scene.add(model);
    this.model = model;
    this.mixer = new THREE.AnimationMixer(model);
    const idle = gltf.animations.find((a) => /idle/i.test(a.name)) || gltf.animations[0];
    if (idle) this.mixer.clipAction(idle).play();
  }

  setActive(on) {
    this.active = on;
    this.renderer.setAnimationLoop(on ? () => this.tick() : null);
  }

  tick() {
    const dt = Math.min(this.clock.getDelta(), 0.05);
    this.mixer?.update(dt);
    if (this.model) this.model.rotation.y = Math.sin(this.clock.elapsedTime * 0.5) * 0.6;
    this.renderer.render(this.scene, this.camera);
  }
}
