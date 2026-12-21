import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { Sky } from 'three/examples/jsm/objects/Sky.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import {
  createRig,
  poseCharacter,
  cadenceForSpeed,
  clamp,
  lerp,
  smoothstep,
  damp,
} from './proceduralAnimation.js';

/* ================================================================
 * Blank-map third-person locomotion test.
 * The character (character.fbx -> assets/character.glb, Mixamo rig,
 * T-pose, no baked animation) is animated entirely in code by
 * proceduralAnimation.js: idle, walk, run, crouch-walk, sprint,
 * jump/fall/land, turns and strafing.
 * ================================================================ */

const app = document.getElementById('app');
const loadingEl = document.getElementById('loading');
const loadingText = document.getElementById('loading-text');
const errorEl = document.getElementById('error');
const errorDetail = document.getElementById('error-detail');
const stateText = document.getElementById('state-text');
const stateSpeed = document.getElementById('state-speed');
const stateDot = document.getElementById('state-dot');
const crosshairEl = document.getElementById('crosshair');
const lockHintEl = document.getElementById('lock-hint');
const btnDemo = document.getElementById('btn-demo');
const btnSound = document.getElementById('btn-sound');
const btnReset = document.getElementById('btn-reset');

const isTouch = window.matchMedia('(pointer: coarse)').matches;
if (isTouch) document.getElementById('touch-ui').classList.remove('hidden');

/* ---------------- renderer / scene ---------------- */
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.62;
renderer.outputColorSpace = THREE.SRGBColorSpace;
app.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.fog = new THREE.Fog(0xd7e5f0, 55, 210);

const camera = new THREE.PerspectiveCamera(58, window.innerWidth / window.innerHeight, 0.1, 600);
camera.position.set(0, 2.2, 6);

const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
scene.environmentIntensity = 0.32;

/* sky + sun */
const sky = new Sky();
sky.scale.setScalar(450); // within camera far plane (600)
scene.add(sky);
const sunDir = new THREE.Vector3();
const elevation = 34;
const azimuth = 128;
sunDir.setFromSphericalCoords(1, THREE.MathUtils.degToRad(90 - elevation), THREE.MathUtils.degToRad(azimuth));
sky.material.uniforms.sunPosition.value.copy(sunDir);
sky.material.uniforms.turbidity.value = 6;
sky.material.uniforms.rayleigh.value = 1.8;
sky.material.uniforms.mieCoefficient.value = 0.004;
sky.material.uniforms.mieDirectionalG.value = 0.85;

const sun = new THREE.DirectionalLight(0xfff2dd, 3.2);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.camera.left = -15;
sun.shadow.camera.right = 15;
sun.shadow.camera.top = 15;
sun.shadow.camera.bottom = -15;
sun.shadow.camera.near = 5;
sun.shadow.camera.far = 95;
sun.shadow.bias = -0.0002;
sun.shadow.normalBias = 0.025;
sun.shadow.radius = 4;
scene.add(sun, sun.target);

const hemi = new THREE.HemisphereLight(0xbdd7ee, 0x8a8578, 0.55);
scene.add(hemi);

/* ---------------- blank map (calibration stage) ---------------- */
function makeGroundTexture() {
  const S = 1024; // one tile = 10 m
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const ctx = c.getContext('2d');
  let seed = 1234567;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  ctx.fillStyle = '#b6b4ae';
  ctx.fillRect(0, 0, S, S);
  // concrete speckle
  for (let i = 0; i < 26000; i++) {
    const g = 150 + Math.floor(rnd() * 70);
    ctx.fillStyle = `rgba(${g},${g - 2},${g - 8},${0.05 + rnd() * 0.10})`;
    ctx.fillRect(rnd() * S, rnd() * S, 1 + rnd() * 2.2, 1 + rnd() * 2.2);
  }
  // soft stains
  for (let i = 0; i < 26; i++) {
    const x = rnd() * S, y = rnd() * S, r = 40 + rnd() * 150;
    const grad = ctx.createRadialGradient(x, y, 0, x, y, r);
    const dark = rnd() > 0.5;
    grad.addColorStop(0, dark ? 'rgba(70,68,62,0.07)' : 'rgba(235,233,226,0.07)');
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }
  // 1 m grid
  const px = S / 10;
  ctx.strokeStyle = 'rgba(40,42,44,0.10)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let i = 0; i <= 10; i++) {
    ctx.moveTo(i * px + 0.5, 0); ctx.lineTo(i * px + 0.5, S);
    ctx.moveTo(0, i * px + 0.5); ctx.lineTo(S, i * px + 0.5);
  }
  ctx.stroke();
  // 10 m tile border (stronger)
  ctx.strokeStyle = 'rgba(40,42,44,0.28)';
  ctx.lineWidth = 3;
  ctx.strokeRect(1.5, 1.5, S - 3, S - 3);

  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(16, 16); // 160 m plane, 10 m tiles
  tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

const groundTex = makeGroundTexture();
const ground = new THREE.Mesh(
  new THREE.PlaneGeometry(160, 160),
  new THREE.MeshStandardMaterial({
    map: groundTex,
    bumpMap: groundTex,
    bumpScale: 0.15,
    roughness: 0.96,
    metalness: 0.0,
    envMapIntensity: 0.35,
  })
);
ground.rotation.x = -Math.PI / 2;
ground.receiveShadow = true;
scene.add(ground);

/* stage markings: concentric range rings + crosshair axes at the centre */
const stage = new THREE.Group();
const markingMat = new THREE.MeshStandardMaterial({
  color: 0x33373b, roughness: 0.9, metalness: 0,
  polygonOffset: true, polygonOffsetFactor: -2,
});
for (const r of [1, 2, 3, 5, 8, 12, 20]) {
  const ring = new THREE.Mesh(new THREE.RingGeometry(r - 0.035, r + 0.035, 96), markingMat);
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.012;
  ring.receiveShadow = true;
  stage.add(ring);
}
for (const rot of [0, Math.PI / 2]) {
  const bar = new THREE.Mesh(new THREE.BoxGeometry(24, 0.004, 0.07), markingMat);
  bar.rotation.y = rot;
  bar.position.y = 0.012;
  bar.receiveShadow = true;
  stage.add(bar);
}
const pad = new THREE.Mesh(
  new THREE.CircleGeometry(1.15, 48),
  new THREE.MeshStandardMaterial({ color: 0x9d9a93, roughness: 1, polygonOffset: true, polygonOffsetFactor: -1 })
);
pad.rotation.x = -Math.PI / 2;
pad.position.y = 0.008;
pad.receiveShadow = true;
stage.add(pad);
/* boundary ring at the walkable limit (45 m) */
const boundary = new THREE.Mesh(
  new THREE.RingGeometry(44.8, 45.2, 128),
  new THREE.MeshBasicMaterial({ color: 0xc8402e, transparent: true, opacity: 0.55 })
);
boundary.rotation.x = -Math.PI / 2;
boundary.position.y = 0.02;
stage.add(boundary);
scene.add(stage);

/* drifting dust motes in the sunlight (atmosphere) */
{
  const N = 260;
  const pos = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) {
    pos[i * 3] = (Math.random() - 0.5) * 40;
    pos[i * 3 + 1] = Math.random() * 6 + 0.2;
    pos[i * 3 + 2] = (Math.random() - 0.5) * 40;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const m = new THREE.PointsMaterial({
    color: 0xfff4dd, size: 0.035, transparent: true, opacity: 0.55,
    depthWrite: false, sizeAttenuation: true,
  });
  const dust = new THREE.Points(g, m);
  dust.name = 'dust';
  scene.add(dust);
}

/* ---------------- audio (synthesised footsteps) ---------------- */
let audioCtx = null;
let soundOn = true;
function ensureAudio() {
  if (!audioCtx) {
    try { audioCtx = new (window.AudioContext || window.webkitAudioContext)(); } catch { audioCtx = null; }
  }
  if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();
}
function noiseBurst({ freq = 480, q = 0.9, dur = 0.09, gain = 0.16, type = 'bandpass' }) {
  if (!soundOn || !audioCtx) return;
  const t = audioCtx.currentTime;
  const len = Math.floor(audioCtx.sampleRate * dur);
  const buf = audioCtx.createBuffer(1, len, audioCtx.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
  const src = audioCtx.createBufferSource();
  src.buffer = buf;
  const filter = audioCtx.createBiquadFilter();
  filter.type = type; filter.frequency.value = freq; filter.Q.value = q;
  const g = audioCtx.createGain();
  g.gain.setValueAtTime(gain, t);
  g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  src.connect(filter).connect(g).connect(audioCtx.destination);
  src.start();
}
const footstepSound = (run) =>
  noiseBurst({ freq: 320 + Math.random() * 260, dur: 0.085, gain: run ? 0.20 : 0.12 });
const landSound = () => noiseBurst({ freq: 150, q: 0.6, dur: 0.16, gain: 0.32, type: 'lowpass' });

btnSound.addEventListener('click', () => {
  soundOn = !soundOn;
  btnSound.classList.toggle('active', soundOn);
  if (soundOn) ensureAudio();
});

/* ---------------- character ---------------- */
const characterGroup = new THREE.Group();
scene.add(characterGroup);

let rig = null;

function upgradeMaterials(model) {
  model.traverse((o) => {
    if (!o.isMesh) return;
    o.castShadow = true;
    o.receiveShadow = false;
    o.frustumCulled = false; // skinned bounds move with pose
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    const upgraded = mats.map((m) => {
      const isJoints = /joint/i.test(m.name || '');
      const mat = new THREE.MeshPhysicalMaterial({
        color: m.color ? m.color.clone() : 0xffffff,
        roughness: isJoints ? 0.42 : 0.52,
        metalness: isJoints ? 0.35 : 0.18,
        clearcoat: isJoints ? 0.25 : 0.08,
        clearcoatRoughness: 0.5,
        envMapIntensity: 0.75,
      });
      mat.name = m.name;
      return mat;
    });
    o.material = Array.isArray(o.material) ? upgraded : upgraded[0];
  });
}

async function loadCharacter() {
  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder); // character.glb is meshopt-compressed (260 KB)
  const gltf = await loader.loadAsync('./assets/character.glb', (e) => {
    if (loadingText && e.total > 0) {
      loadingText.textContent = `Loading character… ${Math.round((e.loaded / e.total) * 100)}%`;
    }
  });
  if (loadingText) loadingText.textContent = 'Building skeleton…';
  const model = gltf.scene;
  upgradeMaterials(model);

  // normalise height to 1.80 m if needed
  model.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(model);
  const h = box.max.y - box.min.y;
  const s = 1.8 / h;
  if (Math.abs(s - 1) > 0.01) model.scale.setScalar(s);

  characterGroup.add(model);
  characterGroup.updateMatrixWorld(true);
  rig = createRig(model); // must be built while the group is unrotated
  loadingEl.classList.add('hidden');
}

loadCharacter().catch((err) => {
  console.error(err);
  loadingEl.classList.add('hidden');
  errorDetail.textContent = String(err && err.message ? err.message : err);
  errorEl.classList.remove('hidden');
});

/* ---------------- controller state ---------------- */
const SPAWN = new THREE.Vector3(0, 0, 8);
const BOUND_RADIUS = 45;
const GRAVITY = -12.5;
const WALK_SPEED = 3.4;
const SPRINT_SPEED = 6.6;
const CROUCH_SPEED = 1.9;

const ctrl = {
  pos: SPAWN.clone(),
  vel: new THREE.Vector3(),
  vy: 0,
  grounded: true,
  yaw: Math.PI,           // facing -Z (toward stage centre)
  yawVel: 0,
  phase: 0,
  moveW: 0,
  crouchW: 0,
  crouchTarget: 0,
  crouchToggle: false,
  airW: 0,
  landPulse: 0,
  coyote: 0,
  jumpBuffer: 0,
  lookYaw: 0,
  lookPitch: 0,
  turnStepW: 0,
};

const cam = {
  yaw: 0,        // 0 = camera south of character (+Z offset)
  pitch: 0.34,   // elevation angle
  dist: 4.4,
  minDist: 2.1,
  maxDist: 9.5,
};

function resetCharacter() {
  ctrl.pos.copy(SPAWN);
  ctrl.vel.set(0, 0, 0);
  ctrl.vy = 0;
  ctrl.grounded = true;
  ctrl.yaw = Math.PI;
  ctrl.phase = 0;
  ctrl.landPulse = 0;
  cam.yaw = 0;
  cam.pitch = 0.34;
}
btnReset.addEventListener('click', () => { resetCharacter(); ensureAudio(); });

function doJump() {
  if (!ctrl.grounded || ctrl.crouchW > 0.6) return;
  ctrl.vy = ctrl.crouchW > 0.3 ? 3.4 : 4.1;
  ctrl.grounded = false;
  ctrl.coyote = 0;
}

/* ---------------- demo mode ---------------- */
const demo = {
  enabled: true,
  circleAngle: Math.PI / 2,
  jumpedThisCycle: false,
  lastCycle: -1,
};
const DEMO_CYCLE = 26;
function setDemo(on) {
  demo.enabled = on;
  btnDemo.classList.toggle('active', on);
  btnDemo.textContent = on ? '▶ Demo' : 'Demo';
  if (on) {
    demo.circleAngle = Math.atan2(ctrl.pos.z, ctrl.pos.x);
    demo.jumpedThisCycle = false;
  }
}
btnDemo.addEventListener('click', () => { ensureAudio(); setDemo(!demo.enabled); });

/* synthetic input produced by the demo */
const demoInput = { moveDir: new THREE.Vector3(), speed: 0, crouch: 0, lookYaw: 0, lookPitch: 0 };

function updateDemo(dt, t) {
  const ct = t % DEMO_CYCLE;
  const cycleIdx = Math.floor(t / DEMO_CYCLE);
  if (cycleIdx !== demo.lastCycle) { demo.lastCycle = cycleIdx; demo.jumpedThisCycle = false; }

  let speed = 0;
  let crouch = 0;
  demoInput.lookYaw = Math.sin(t * 0.45) * 0.55;
  demoInput.lookPitch = Math.sin(t * 0.31 + 1.2) * 0.12;

  if (ct < 3) {
    speed = 0; // idle, look around
  } else if (ct < 9) {
    speed = 1.9; // walk the circle
  } else if (ct < 10.2) {
    speed = 0; // pause & turn
  } else if (ct < 16.5) {
    speed = 6.2; // run the circle
  } else if (ct < 19) {
    speed = 6.2;
    if (!demo.jumpedThisCycle && ct > 17.0) {
      demo.jumpedThisCycle = true;
      doJump();
    }
  } else if (ct < 22.5) {
    speed = 1.7; crouch = 1; // crouch-walk
  } else {
    speed = 0;
  }

  demoInput.speed = speed;
  demoInput.crouch = crouch;

  if (speed > 0) {
    demo.circleAngle += (dt * speed) / 12; // advance target around r=12 circle
    const target = _v.set(Math.cos(demo.circleAngle) * 12, 0, Math.sin(demo.circleAngle) * 12);
    _v2.copy(target).sub(ctrl.pos);
    const d = _v2.length();
    _v2.normalize();
    const arrive = clamp(d * 0.8, 0.3, 1);
    demoInput.moveDir.copy(_v2).multiplyScalar(speed * arrive);
  } else {
    demoInput.moveDir.set(0, 0, 0);
  }
}

/* ---------------- input ---------------- */
const keys = new Set();
const joy = { x: 0, y: 0, active: false };
let touchSprint = false;
let touchCrouch = false;

function cancelDemo() {
  if (demo.enabled) setDemo(false);
}

window.addEventListener('keydown', (e) => {
  if (e.code === 'Space') e.preventDefault();
  ensureAudio();
  if (['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) cancelDemo();
  if (e.repeat) return;
  keys.add(e.code);
  if (e.code === 'Space') ctrl.jumpBuffer = 0.16;
  if (e.code === 'KeyC') ctrl.crouchToggle = !ctrl.crouchToggle;
  if (e.code === 'KeyR') resetCharacter();
  if (e.code === 'KeyM') btnSound.click();
});
window.addEventListener('keyup', (e) => keys.delete(e.code));
window.addEventListener('blur', () => keys.clear());

/* pointer-lock mouse look */
let pointerLocked = false;
let lastDragEnd = 0;
let dragMoved = false;
renderer.domElement.addEventListener('click', () => {
  ensureAudio();
  if (performance.now() - lastDragEnd < 250 || dragMoved) { dragMoved = false; return; }
  if (!isTouch && !pointerLocked) {
    cancelDemo();
    try {
      const r = renderer.domElement.requestPointerLock?.();
      if (r && r.catch) r.catch(() => { try { renderer.domElement.requestPointerLock(); } catch {} });
    } catch {}
  }
  lockHintEl.classList.add('hidden');
});
document.addEventListener('pointerlockchange', () => {
  pointerLocked = document.pointerLockElement === renderer.domElement;
  crosshairEl.classList.toggle('hidden', !pointerLocked);
  lockHintEl.classList.toggle('hidden', pointerLocked || isTouch);
});
window.addEventListener('mousemove', (e) => {
  if (!pointerLocked) return;
  cam.yaw -= e.movementX * 0.0023;
  cam.pitch = clamp(cam.pitch + e.movementY * 0.0021, -0.12, 1.25);
});
window.addEventListener('wheel', (e) => {
  cam.dist = clamp(cam.dist + e.deltaY * 0.006, cam.minDist, cam.maxDist);
}, { passive: true });

/* drag look (mouse without lock / touch on right side) */
let dragLook = null;
renderer.domElement.addEventListener('pointerdown', (e) => {
  if (pointerLocked) return;
  dragLook = { id: e.pointerId, x: e.clientX, y: e.clientY };
  dragMoved = false;
  cancelDemo();
  ensureAudio();
});
window.addEventListener('pointermove', (e) => {
  if (!dragLook || e.pointerId !== dragLook.id || pointerLocked) return;
  if (Math.abs(e.clientX - dragLook.x) + Math.abs(e.clientY - dragLook.y) > 2) dragMoved = true;
  cam.yaw -= (e.clientX - dragLook.x) * 0.005;
  cam.pitch = clamp(cam.pitch + (e.clientY - dragLook.y) * 0.004, -0.12, 1.25);
  dragLook.x = e.clientX;
  dragLook.y = e.clientY;
});
window.addEventListener('pointerup', (e) => {
  if (dragLook && e.pointerId === dragLook.id) { dragLook = null; lastDragEnd = performance.now(); }
});
window.addEventListener('pointercancel', () => { dragLook = null; });

/* touch joystick + buttons */
if (isTouch) {
  const joyEl = document.getElementById('joystick');
  const knob = document.getElementById('joystick-knob');
  let joyId = null;
  const setKnob = (dx, dy) => { knob.style.transform = `translate(${dx}px, ${dy}px)`; };
  joyEl.addEventListener('pointerdown', (e) => {
    joyId = e.pointerId;
    joy.active = true;
    cancelDemo();
    ensureAudio();
    joyEl.setPointerCapture(e.pointerId);
  });
  joyEl.addEventListener('pointermove', (e) => {
    if (e.pointerId !== joyId) return;
    const r = joyEl.getBoundingClientRect();
    let dx = (e.clientX - (r.left + r.width / 2)) / (r.width / 2);
    let dy = (e.clientY - (r.top + r.height / 2)) / (r.height / 2);
    const len = Math.hypot(dx, dy);
    if (len > 1) { dx /= len; dy /= len; }
    joy.x = dx; joy.y = dy;
    setKnob(dx * 34, dy * 34);
  });
  const joyEnd = (e) => {
    if (e.pointerId !== joyId) return;
    joyId = null; joy.active = false; joy.x = joy.y = 0;
    setKnob(0, 0);
  };
  joyEl.addEventListener('pointerup', joyEnd);
  joyEl.addEventListener('pointercancel', joyEnd);

  const btnJump = document.getElementById('btn-jump');
  const btnRun = document.getElementById('btn-run');
  const btnCrouch = document.getElementById('btn-crouch');
  btnJump.addEventListener('pointerdown', (e) => { e.preventDefault(); ensureAudio(); cancelDemo(); ctrl.jumpBuffer = 0.16; });
  btnRun.addEventListener('pointerdown', (e) => { e.preventDefault(); touchSprint = !touchSprint; btnRun.classList.toggle('on', touchSprint); cancelDemo(); ensureAudio(); });
  btnCrouch.addEventListener('pointerdown', (e) => { e.preventDefault(); touchCrouch = !touchCrouch; btnCrouch.classList.toggle('on', touchCrouch); cancelDemo(); ensureAudio(); });
}

/* ---------------- helpers ---------------- */
const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();

function wrapAngle(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function readMoveInput() {
  _v3.set(0, 0, 0);
  let mag = 0;
  if (demo.enabled) {
    _v3.copy(demoInput.moveDir); // already scaled to a desired velocity
    mag = _v3.length();
    if (mag > 0.001) _v3.divideScalar(mag);
    return { dir: _v3, mag, sprint: false };
  }
  let ix = 0, iy = 0;
  if (keys.has('KeyW') || keys.has('ArrowUp')) iy += 1;
  if (keys.has('KeyS') || keys.has('ArrowDown')) iy -= 1;
  if (keys.has('KeyD') || keys.has('ArrowRight')) ix += 1;
  if (keys.has('KeyA') || keys.has('ArrowLeft')) ix -= 1;
  if (joy.active) { ix = joy.x; iy = -joy.y; }
  const ilen = Math.hypot(ix, iy);
  if (ilen > 0.001) {
    mag = clamp(ilen, 0, 1);
    ix /= ilen; iy /= ilen;
    const sin = Math.sin(cam.yaw), cos = Math.cos(cam.yaw);
    // camera forward / right on the ground
    const fx = -sin, fz = -cos;
    const rx = cos, rz = -sin;
    _v3.set(fx * iy + rx * ix, 0, fz * iy + rz * ix).normalize();
  }
  const sprint = keys.has('ShiftLeft') || keys.has('ShiftRight') || touchSprint;
  return { dir: _v3, mag, sprint };
}

/* ---------------- per-frame update ---------------- */
const clock = new THREE.Clock();
let hudTimer = 0;
const dust = scene.getObjectByName('dust');

function update(dt, t) {
  if (demo.enabled) updateDemo(dt, t);

  const input = readMoveInput();
  const crouchHeld = keys.has('ControlLeft') || keys.has('ControlRight') || touchCrouch;
  const crouchTarget = demo.enabled
    ? demoInput.crouch
    : (ctrl.crouchToggle || crouchHeld ? 1 : 0);
  ctrl.crouchW = damp(ctrl.crouchW, crouchTarget, 9, dt);

  const maxSpeed = ctrl.crouchW > 0.4
    ? CROUCH_SPEED
    : input.sprint ? SPRINT_SPEED : WALK_SPEED;
  const targetSpeed = demo.enabled ? input.mag : input.mag * maxSpeed;

  _v.copy(input.dir).multiplyScalar(targetSpeed);
  const accelLambda = ctrl.grounded ? 9 : 3.2;
  ctrl.vel.x = damp(ctrl.vel.x, _v.x, accelLambda, dt);
  ctrl.vel.z = damp(ctrl.vel.z, _v.z, accelLambda, dt);

  // integrate horizontal
  ctrl.pos.x += ctrl.vel.x * dt;
  ctrl.pos.z += ctrl.vel.z * dt;
  const rad = Math.hypot(ctrl.pos.x, ctrl.pos.z);
  if (rad > BOUND_RADIUS) {
    ctrl.pos.x *= BOUND_RADIUS / rad;
    ctrl.pos.z *= BOUND_RADIUS / rad;
  }

  const hSpeed = Math.hypot(ctrl.vel.x, ctrl.vel.z);

  // facing: turn toward velocity
  let turnStepTarget = 0;
  if (hSpeed > 0.25) {
    const targetYaw = Math.atan2(ctrl.vel.x, ctrl.vel.z);
    const delta = wrapAngle(targetYaw - ctrl.yaw);
    const lambda = clamp(3.5 + hSpeed * 1.1, 4, 11);
    const step = delta * (1 - Math.exp(-lambda * dt));
    ctrl.yaw += step;
    ctrl.yawVel = damp(ctrl.yawVel, dt > 0 ? step / dt : 0, 8, dt);
  } else {
    ctrl.yawVel = damp(ctrl.yawVel, 0, 8, dt);
    if (demo.enabled && input.mag === 0) {
      // idle demo: slowly turn to a pleasing angle / look around
      const idleYaw = Math.PI + Math.sin(t * 0.22) * 0.5;
      ctrl.yaw += wrapAngle(idleYaw - ctrl.yaw) * (1 - Math.exp(-1.6 * dt));
      if (Math.abs(wrapAngle(idleYaw - ctrl.yaw)) > 0.15 && Math.abs(ctrl.yawVel) < 0.4) {
        turnStepTarget = 0.6;
      }
    }
  }
  ctrl.turnStepW = damp(ctrl.turnStepW, turnStepTarget, 6, dt);

  // vertical
  ctrl.jumpBuffer = Math.max(0, ctrl.jumpBuffer - dt);
  if (ctrl.grounded) {
    ctrl.coyote = 0.12;
    if (ctrl.jumpBuffer > 0 && ctrl.crouchW < 0.6) {
      ctrl.jumpBuffer = 0;
      doJump();
    }
  } else {
    ctrl.coyote -= dt;
    if (ctrl.jumpBuffer > 0 && ctrl.coyote > 0) {
      ctrl.jumpBuffer = 0;
      ctrl.grounded = true; // allow doJump guard
      doJump();
    }
  }
  if (!ctrl.grounded) {
    ctrl.vy += GRAVITY * dt;
    ctrl.pos.y += ctrl.vy * dt;
    if (ctrl.pos.y <= 0) {
      ctrl.pos.y = 0;
      const impact = Math.abs(ctrl.vy);
      ctrl.vy = 0;
      ctrl.grounded = true;
      ctrl.landPulse = clamp(impact / 7.5, 0.35, 1);
      landSound();
    }
  } else {
    ctrl.pos.y = 0;
  }
  ctrl.landPulse *= Math.exp(-5.5 * dt);
  ctrl.airW = damp(ctrl.airW, ctrl.grounded ? 0 : 1, 14, dt);

  // gait phase (cadence from speed; faster steps when crouch-shuffling)
  const cadence = cadenceForSpeed(hSpeed);
  if (ctrl.grounded) {
    ctrl.phase += dt * cadence * Math.PI * (1 + ctrl.crouchW * 0.18) * (hSpeed > 0.1 ? 1 : 0);
    if (ctrl.turnStepW > 0.05 && hSpeed <= 0.25) {
      ctrl.phase += dt * Math.abs(ctrl.yawVel) * 2.4;
    }
    if (hSpeed <= 0.02 && ctrl.turnStepW < 0.1) {
      // standing still: ease phase toward a neutral pose to avoid frozen mid-step
      const target = Math.round(ctrl.phase / Math.PI) * Math.PI;
      ctrl.phase = damp(ctrl.phase, target, 7, dt);
    }
  }

  const moveWTarget = Math.max(smoothstep(0.06, 0.85, hSpeed), ctrl.turnStepW);
  ctrl.moveW = damp(ctrl.moveW, moveWTarget, 10, dt);

  // leans
  const fwdX = Math.sin(ctrl.yaw), fwdZ = Math.cos(ctrl.yaw);
  const rightX = -Math.cos(ctrl.yaw), rightZ = Math.sin(ctrl.yaw); // character right (F x U)
  const localRightSpeed = ctrl.vel.x * rightX + ctrl.vel.z * rightZ;
  const localFwdSpeed = ctrl.vel.x * fwdX + ctrl.vel.z * fwdZ;
  const strafeNorm = hSpeed > 0.2 ? clamp(localRightSpeed / hSpeed, -1, 1) : 0;
  const turnLean = clamp(-ctrl.yawVel * clamp(hSpeed, 0, 6) * 0.016, -0.18, 0.18);
  const strafeLean = clamp(localRightSpeed * 0.035, -0.16, 0.16) * (ctrl.grounded ? 1 : 0.4);

  // head look: toward camera forward when slow, straight ahead at speed
  const runT = clamp((hSpeed - 1.7) / (6.0 - 1.7), 0, 1);
  let lookYawT = 0;
  let lookPitchT = 0;
  if (demo.enabled && input.mag === 0) {
    lookYawT = demoInput.lookYaw;
    lookPitchT = demoInput.lookPitch;
  } else {
    const camFwdYaw = Math.atan2(-Math.sin(cam.yaw), -Math.cos(cam.yaw));
    lookYawT = wrapAngle(camFwdYaw - ctrl.yaw) * (1 - runT * 0.85);
    lookPitchT = clamp((cam.pitch - 0.32) * 0.55, -0.25, 0.45) * (1 - runT * 0.7);
    lookYawT = clamp(lookYawT, -0.95, 0.95);
  }
  // idle demo/manual: gentle wandering gaze when standing still
  if (hSpeed < 0.2 && ctrl.grounded) {
    lookYawT += Math.sin(t * 0.4) * 0.18 * (1 - runT);
  }
  ctrl.lookYaw = damp(ctrl.lookYaw, clamp(lookYawT, -0.95, 0.95), 6, dt);
  ctrl.lookPitch = damp(ctrl.lookPitch, clamp(lookPitchT, -0.4, 0.55), 6, dt);

  return { hSpeed, runT, strafeNorm, turnLean, strafeLean, localFwdSpeed };
}

function updateCamera(dt, t, frame) {
  if (demo.enabled && !pointerLocked && !dragLook && !joy.active) {
    cam.yaw += dt * 0.1;
    cam.pitch = damp(cam.pitch, 0.34 + Math.sin(t * 0.07) * 0.05, 1.5, dt);
  }
  const crouchDrop = ctrl.crouchW * 0.32;
  const bobY = Math.sin(ctrl.phase * 2) * 0.018 * ctrl.moveW * (0.4 + frame.runT * 0.8) * (ctrl.grounded ? 1 : 0);
  const target = _v3.set(
    ctrl.pos.x,
    ctrl.pos.y + 1.38 - crouchDrop + bobY - ctrl.landPulse * 0.05,
    ctrl.pos.z
  );
  const cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch);
  camera.position.set(
    target.x + Math.sin(cam.yaw) * cp * cam.dist,
    Math.max(0.3, target.y + sp * cam.dist),
    target.z + Math.cos(cam.yaw) * cp * cam.dist
  );
  camera.lookAt(target);

  // sun shadow follows the character
  sun.target.position.set(ctrl.pos.x, 0, ctrl.pos.z);
  sun.position.set(
    ctrl.pos.x + sunDir.x * 45,
    sunDir.y * 45,
    ctrl.pos.z + sunDir.z * 45
  );

  if (dust) {
    dust.position.set(ctrl.pos.x, 0, ctrl.pos.z);
    dust.rotation.y = t * 0.012;
  }
}

function updateHud(frame, dt) {
  hudTimer -= dt;
  if (hudTimer > 0) return;
  hudTimer = 0.12;
  let label = 'Idle';
  let color = '#7dd87d';
  if (!ctrl.grounded) { label = ctrl.vy > 0 ? 'Jumping' : 'Falling'; color = '#ffb340'; }
  else if (ctrl.crouchW > 0.5) { label = frame.hSpeed > 0.3 ? 'Crouch-walk' : 'Crouching'; color = '#6cc7ff'; }
  else if (frame.hSpeed > 5.2) { label = 'Sprinting'; color = '#ff6c6c'; }
  else if (frame.hSpeed > 3.6) { label = 'Running'; color = '#ff9d5c'; }
  else if (frame.hSpeed > 0.35) { label = 'Walking'; color = '#ffd76c'; }
  stateText.textContent = (demo.enabled ? 'Demo · ' : '') + label;
  stateSpeed.textContent = `${(frame.hSpeed * 3.6).toFixed(1)} km/h`;
  stateDot.style.background = color;
  stateDot.style.boxShadow = `0 0 8px ${color}88`;
}

function animate() {
  requestAnimationFrame(animate);
  const dt = Math.min(clock.getDelta(), 0.05);
  const t = clock.elapsedTime;

  const frame = update(dt, t);

  characterGroup.position.set(ctrl.pos.x, ctrl.pos.y, ctrl.pos.z);
  characterGroup.rotation.y = ctrl.yaw;

  if (rig) {
    poseCharacter(rig, {
      time: t,
      speed: frame.hSpeed,
      phase: ctrl.phase,
      moveW: ctrl.moveW,
      crouchW: ctrl.crouchW,
      airW: ctrl.airW,
      vy: ctrl.vy,
      turnLean: frame.turnLean,
      strafeLean: frame.strafeLean,
      strafe: frame.strafeNorm,
      lookYaw: ctrl.lookYaw,
      lookPitch: ctrl.lookPitch,
      landPulse: ctrl.landPulse,
    });
    for (const side of rig.footStrikes) {
      if (ctrl.grounded && frame.hSpeed > 0.5) footstepSound(frame.runT > 0.5);
    }
  }

  updateCamera(dt, t, frame);
  updateHud(frame, dt);
  renderer.render(scene, camera);
}
animate();

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

if (!isTouch) lockHintEl.classList.remove('hidden');
