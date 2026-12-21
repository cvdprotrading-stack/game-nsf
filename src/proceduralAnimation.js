import * as THREE from 'three';

/**
 * Procedural, mocap-style locomotion for the Mixamo-rigged character.
 *
 * The source FBX (FBX 6100, converted to character.glb) contains a single
 * T-pose and no usable animation take, so every pose here is synthesised
 * per-frame on the skeleton itself:
 *
 *  - Idle breathing / weight shift
 *  - Walk & run gait (phase-locked pelvis, counter-rotating torso, arm swing)
 *  - Crouch / crouch-walk
 *  - Jump rise, fall, landing absorption
 *  - Turn / strafe lean, head stabilisation & look-at
 *
 * Technique: for each bone we compute a desired *absolute* orientation in
 * character space (rotations about the character's Right / Forward / Up
 * axes), then solve the bone's local quaternion against its parent's
 * current world quaternion. This makes joint swings anatomically correct
 * no matter how Mixamo oriented each bone's local axes.
 */

export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export const lerp = (a, b, t) => a + (b - a) * t;
export const smoothstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
export const damp = (current, target, lambda, dt) =>
  lerp(current, target, 1 - Math.exp(-lambda * dt));
export const D2R = Math.PI / 180;

/** Steps-per-second a human would use at a given speed (m/s). */
export function cadenceForSpeed(speed) {
  return clamp(speed * (1.15 - 0.07 * speed), 1.15, 3.2);
}

function cleanName(name) {
  return String(name).replace(/^mixamorig:?/i, '');
}

/** Wrap an angle difference to [-PI, PI]. */
function angDiff(a, b) {
  let d = (a - b) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

/** Smooth bell centred on `centre`, width `width` (radians), periodic. */
function bell(phase, centre, width) {
  const d = angDiff(phase, centre) / width;
  return Math.exp(-d * d);
}

/**
 * Thigh trajectory waveform over one leg cycle (lp = 0 at heel strike).
 * Events: strike(+1) -> passing(0) -> toe-off(-1) -> swing-passing(0) -> strike.
 * Walk uses ~60% stance, run ~37% stance (flight). Cosine-interpolated.
 */
export function gaitWave(lp, runT) {
  const TAU = Math.PI * 2;
  const x = ((lp % TAU) + TAU) % TAU;
  const pass = lerp(1.85, 1.05, runT);
  const toeOff = lerp(3.65, 2.35, runT);
  const swingPass = lerp(5.45, 4.75, runT);
  const pts = [[0, 1], [pass, 0], [toeOff, -1], [swingPass, 0], [TAU, 1]];
  for (let i = 0; i < pts.length - 1; i++) {
    const [x0, v0] = pts[i];
    const [x1, v1] = pts[i + 1];
    if (x >= x0 && x <= x1) {
      const u = (x - x0) / Math.max(1e-6, x1 - x0);
      return v0 + (v1 - v0) * (0.5 - 0.5 * Math.cos(Math.PI * u));
    }
  }
  return 1;
}

const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _q1 = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _q3 = new THREE.Quaternion();
const _m1 = new THREE.Matrix4();

export function createRig(model) {
  model.updateMatrixWorld(true);

  const bones = new Map();
  const boneList = [];
  model.traverse((o) => {
    if (o.isBone) {
      const name = cleanName(o.name);
      bones.set(name, o);
      boneList.push(o);
    }
  });
  if (!bones.has('Hips')) throw new Error('createRig: mixamorig:Hips bone not found');

  const getW = (name, target = new THREE.Vector3()) =>
    bones.get(name).getWorldPosition(target);

  // ---- character axes in model space (model must be unrotated here) ----
  const hipsPos = getW('Hips');
  const spinePos = getW('Spine');
  const up = spinePos.clone().sub(hipsPos).normalize(); // ~ +Y

  const toeDirL = getW('LeftToeBase').sub(getW('LeftFoot'));
  const toeDirR = getW('RightToeBase').sub(getW('RightFoot'));
  const toeDir = toeDirL.add(toeDirR).normalize();
  // Forward = toe direction projected onto the horizontal plane.
  const forward = toeDir
    .clone()
    .sub(_v1.copy(up).multiplyScalar(toeDir.dot(up)))
    .normalize();
  const right = new THREE.Vector3().crossVectors(forward, up).normalize(); // F x U = character's right
  const trueUp = new THREE.Vector3().crossVectors(right, forward).normalize();

  const axes = { R: right, F: forward, U: trueUp };

  // ---- measurements (metres, bind pose) ----
  const groundY = Math.min(getW('LeftToeBase').y, getW('RightToeBase').y);
  const ankleY = (getW('LeftFoot').y + getW('RightFoot').y) / 2;
  const hipJointY = (getW('LeftUpLeg').y + getW('RightUpLeg').y) / 2;
  const upperLen = getW('LeftUpLeg').distanceTo(getW('LeftLeg'));
  const lowerLen = getW('LeftLeg').distanceTo(getW('LeftFoot'));
  const height = getW('HeadTop_End').y - groundY;
  // Bind-pose segment pitch offsets (shin tilts slightly at rest) so the
  // pelvis-height solver's reach model matches the real skeleton.
  const segPitch = (fromName, toName) => {
    const d = getW(toName).sub(getW(fromName));
    return Math.atan2(d.dot(forward), -d.dot(trueUp));
  };
  const thighBindPitch = (segPitch('LeftUpLeg', 'LeftLeg') + segPitch('RightUpLeg', 'RightLeg')) / 2;
  const shinBindPitch = (segPitch('LeftLeg', 'LeftFoot') + segPitch('RightLeg', 'RightFoot')) / 2;
  const toeFwdOffset =
    (getW('LeftToeBase').sub(getW('LeftFoot')).dot(forward) +
      getW('RightToeBase').sub(getW('RightFoot')).dot(forward)) / 2;
  const standingReach =
    upperLen * Math.cos(thighBindPitch) * Math.cos(0.055) +
    lowerLen * Math.cos(-0.06 + shinBindPitch) * Math.cos(0.055 * 0.8);

  const hips = bones.get('Hips');
  const hipsParentQuat = new THREE.Quaternion();
  if (hips.parent) hips.parent.getWorldQuaternion(hipsParentQuat);

  // ---- per-bone rest state ----
  const rest = new Map();
  for (const bone of boneList) {
    const name = cleanName(bone.name);
    bone.updateWorldMatrix(true, false);
    const worldQuat = bone.getWorldQuaternion(new THREE.Quaternion());
    const worldPos = bone.getWorldPosition(new THREE.Vector3());
    // depth = number of bone ancestors (parents are posed first)
    let depth = 0;
    let p = bone.parent;
    while (p) {
      if (p.isBone) depth++;
      p = p.parent;
    }
    rest.set(name, {
      bone,
      name,
      depth,
      restLocalPos: bone.position.clone(),
      restLocalQuat: bone.quaternion.clone(),
      restWorldQuat: worldQuat,
      restWorldPos: worldPos,
    });
  }
  const sorted = [...rest.values()].sort((a, b) => a.depth - b.depth);

  // rest segment direction (bone -> first child bone) in model space, for twists
  const restDir = new Map();
  for (const r of rest.values()) {
    const child = r.bone.children.find((c) => c.isBone);
    if (child) {
      restDir.set(
        r.name,
        child.getWorldPosition(new THREE.Vector3()).sub(r.restWorldPos).normalize()
      );
    }
  }

  const rig = {
    model,
    bones,
    sorted,
    rest,
    restDir,
    axes,
    hips,
    hipsRestLocalPos: hips.position.clone(),
    hipsParentInvQuat: hipsParentQuat.clone().invert(),
    anchorQuat: new THREE.Quaternion(),
    groundY,
    ankleHeight: ankleY - groundY,
    legLength: hipJointY - ankleY,
    upperLegLength: upperLen,
    lowerLegLength: lowerLen,
    thighBindPitch,
    shinBindPitch,
    standingReach,
    toeFwdOffset,
    height,
    deltaPool: new Map(),
    _deltas: new Map(),
    lastPhase: 0,
    footStrikes: [], // filled by poseCharacter: 'L' | 'R'
  };
  for (const r of rest.values()) rig.deltaPool.set(r.name, new THREE.Quaternion());
  return rig;
}

function deltaFor(rig, name) {
  let q = rig.deltaPool.get(name);
  if (!q) {
    q = new THREE.Quaternion();
    rig.deltaPool.set(name, q);
  }
  rig._deltas.set(name, q);
  return q;
}

/**
 * Reset a bone's delta to identity, then apply rotations (in order given,
 * each about a character-space axis) on top of it.
 * entries: [ [axisKeyOrVector, angleRad], ... ]  axisKey: 'R' | 'F' | 'U'
 */
function setDelta(rig, name, entries) {
  const q = deltaFor(rig, name);
  q.identity();
  for (const [axisKey, angle] of entries) {
    if (!angle) continue;
    const axis =
      typeof axisKey === 'string'
        ? rig.axes[axisKey]
        : axisKey === 'DIR'
          ? rig.restDir.get(name)
          : axisKey;
    if (!axis) continue;
    _q1.setFromAxisAngle(axis, angle);
    q.premultiply(_q1); // later entries rotate the result of earlier ones
  }
  return q;
}

const FINGERS = ['Thumb', 'Index', 'Middle', 'Ring', 'Pinky'];

/**
 * Pose the whole skeleton for one frame.
 *
 * params:
 *   time        seconds (breathing / idle clocks)
 *   speed       horizontal speed m/s
 *   phase       gait phase in radians (advanced by the controller)
 *   moveW       0 idle .. 1 fully walking (smoothed)
 *   runW        derived from speed internally, may be overridden
 *   crouchW     0..1
 *   airW        0 grounded .. 1 airborne (smoothed)
 *   vy          vertical velocity m/s
 *   turnLean    radians of torso roll into a turn
 *   strafeLean  radians of torso roll while strafing
 *   strafe      -1..1 local lateral movement (for leg abduction)
 *   lookYaw     head look yaw relative to body (rad, clamped inside)
 *   lookPitch   head look pitch relative to body (rad, + = look up)
 *   landPulse   0..1 landing absorption impulse (decays in controller)
 */
export function poseCharacter(rig, params = {}) {
  const {
    time = 0,
    speed = 0,
    phase = 0,
    crouchW = 0,
    airW = 0,
    vy = 0,
    turnLean = 0,
    strafeLean = 0,
    strafe = 0,
    lookYaw = 0,
    lookPitch = 0,
    landPulse = 0,
  } = params;
  const moveW = params.moveW !== undefined ? params.moveW : smoothstep(0.05, 0.7, speed);
  const runT = clamp((speed - 1.7) / (6.0 - 1.7), 0, 1);
  const runW = params.runW !== undefined ? params.runW : runT * moveW;

  rig._deltas.clear();
  rig.footStrikes.length = 0;

  // foot-strike events (phase crossings) for footsteps / camera bob
  {
    const prev = rig.lastPhase;
    const crossed = (mark) => {
      if (phase < prev) return false;
      const TAU = Math.PI * 2;
      return Math.floor((phase - mark) / TAU) > Math.floor((prev - mark) / TAU);
    };
    if (moveW > 0.25 && airW < 0.4) {
      if (crossed(0)) rig.footStrikes.push('L'); // left heel strike at phase 0
      if (crossed(Math.PI)) rig.footStrikes.push('R');
    }
    rig.lastPhase = phase;
  }

  // ---------- gait parameters (walk -> run blends) ----------
  const thighAmpF = lerp(0.50, 0.68, runT) * moveW; // forward reach
  const thighAmpB = lerp(0.38, 0.55, runT) * moveW; // backward reach
  const kneeSwingAmp = lerp(0.88, 1.50, runT); // peak knee flexion in swing
  const kneeSwingWidth = lerp(0.70, 0.75, runT);
  const kneeSwingCentre = lerp(5.0, 4.55, runT);
  const passEvent = lerp(1.85, 1.05, runT);
  const toeOffEvent = lerp(3.65, 2.35, runT);
  const armAmp = lerp(0.34, 0.62, runT) * moveW;
  const elbowBase = lerp(0.30, 1.45, runT);
  const bobAmp = lerp(0.020, 0.075, runT) * moveW;
  const torsoLeanBase = lerp(0.055, 0.26, runT) * moveW;
  const pelvisYawAmp = lerp(0.075, 0.11, runT) * moveW;
  const pelvisRollAmp = lerp(0.055, 0.085, runT) * moveW;

  const breath = Math.sin(time * 1.35); // ~0.21 Hz breathing
  const idleW = 1 - moveW;

  const fallW = airW * smoothstep(0.5, -2.5, vy); // falling pose amount
  const riseW = airW * smoothstep(-0.5, 2.5, vy);

  // Joint angles for one leg (side +1 = character Left). Computed before the
  // pelvis height is solved, so the pelvis can follow the stance leg's reach.
  const legAngles = (side) => {
    const lp = side > 0 ? phase : phase + Math.PI;
    const wave = gaitWave(lp, runT);
    // Crouch-walking is a short-step, flat-foot shuffle: scale the stride down.
    const ampScale = 1 - crouchW * 0.55;
    const thighSwing = (wave >= 0 ? wave * thighAmpF : wave * thighAmpB) * ampScale;
    const stanceBend = lerp(0.13, 0.34, runT) * bell(lp, passEvent, lerp(0.95, 0.75, runT)) * moveW;
    const swingBend = kneeSwingAmp * bell(lp, kneeSwingCentre, kneeSwingWidth) * moveW;
    let kneeBend =
      0.06 + stanceBend + swingBend * (1 - crouchW * 0.25) +
      crouchW * lerp(1.38, 0.85, moveW) +
      landPulse * 0.55;
    kneeBend += airW * (riseW * 0.85 - fallW * 0.25);
    kneeBend = Math.max(0.03, kneeBend - fallW * 0.1);

    const thighPitch =
      thighSwing +
      crouchW * lerp(1.02, 0.58, moveW) +
      landPulse * 0.35 +
      airW * (riseW * 0.38 - fallW * 0.05) -
      0.02;

    const abduct =
      side * (0.055 + crouchW * 0.10 + Math.abs(strafe) * 0.10 * moveW) +
      (side > 0 ? -1 : 1) * strafe * 0.05 * moveW;

    const shinPitch = thighPitch - kneeBend;

    // Ankle pitch is ABSOLUTE (foot orientation in character space):
    // heel strike dorsiflexed, stance flat, push-off plantarflexed, swing toe-down.
    const dorsi = bell(lp, 0.1, 0.6) * 0.30 * moveW * (1 - crouchW * 0.3);
    const pushOff = bell(lp, toeOffEvent, 0.55) * moveW * lerp(0.55, 0.95, runT) * (1 - crouchW * 0.8);
    const swingDrop = bell(lp, kneeSwingCentre, kneeSwingWidth) * 0.32 * moveW * (1 - crouchW * 0.45);
    let anklePitch = dorsi - pushOff - swingDrop;
    anklePitch += airW * (riseW * -0.25 - fallW * 0.50);
    anklePitch += landPulse * 0.20;
    anklePitch += crouchW * 0.05;
    // toe segment stays planted (flat) through push-off while the foot rotates
    const toePitch = anklePitch + pushOff * 0.92;
    const footYaw = -side * 0.07 - strafe * 0.04 * side;
    // vertical reach hip-joint -> ankle for this leg's angles
    const reach =
      rig.upperLegLength * Math.cos(thighPitch + rig.thighBindPitch) * Math.cos(abduct) +
      rig.lowerLegLength * Math.cos(shinPitch + rig.shinBindPitch) * Math.cos(abduct * 0.8);
    return { lp, wave, thighPitch, kneeBend, shinPitch, abduct, anklePitch, toePitch, footYaw, reach };
  };

  // ---------- pelvis ----------
  const p = phase;
  // Pelvis height solved from the stance leg's reach (IK-lite): the pelvis
  // sits so the stance ankle stays planted, which yields the natural rise/
  // fall of the COM over a stride, correct crouch depth, and landing dip.
  const legL = legAngles(+1);
  const legR = legAngles(-1);
  const stanceW = (lp) => bell(lp, passEvent, lerp(1.7, 1.4, runT)) + 0.05;
  const wL = stanceW(legL.lp);
  const wR = stanceW(legR.lp);
  // Ground reach = ankle reach + how far the planted point (toe/heel) sits
  // below the ankle at the current foot pitch. This keeps the toe planted
  // through push-off (heel raised) instead of letting it sink.
  const groundReach = (a) =>
    a.reach +
    clamp(
      rig.ankleHeight * Math.cos(a.anklePitch) - rig.toeFwdOffset * Math.sin(a.anklePitch),
      0,
      0.14
    );
  const weightedReach = (wL * groundReach(legL) + wR * groundReach(legR)) / (wL + wR);
  const flightW = clamp(1 - Math.max(wL, wR), 0, 1) * runT * (1 - airW);
  const dropFromReach = rig.standingReach + rig.ankleHeight - weightedReach;
  const bobY =
    -dropFromReach * (1 - airW * 0.85) * (1 - flightW * 0.85) +
    flightW * 0.09 +
    bobAmp * 0.30 * Math.cos(2 * (p - passEvent)) -
    0.015 * landPulse +
    0.010 * (1 - airW) +
    0.012 * Math.sin(time * 0.5) * idleW;
  const pelvisSide =
    0.03 * Math.sin(p) * moveW +           // lateral sway over stance leg
    0.016 * Math.sin(time * 0.42) * idleW + // idle weight shift
    0.02 * strafe * moveW;
  const pelvisFwd = crouchW * -0.06 + landPulse * -0.03;

  const pelvisPitch =
    0.035 * Math.sin(2 * p + 0.6) * moveW - 0.10 * crouchW + 0.015 * breath * idleW - 0.04 * landPulse;
  const pelvisYaw = -pelvisYawAmp * Math.cos(p) * moveW + 0.01 * Math.sin(time * 0.3) * idleW;
  const pelvisRoll =
    -pelvisRollAmp * Math.cos(p) * moveW +
    0.018 * Math.sin(time * 0.42 + 1.1) * idleW +
    turnLean * 0.35 +
    strafeLean * 0.5;

  // hips position offset (character space: right, up, forward)
  _v1
    .copy(rig.axes.R).multiplyScalar(pelvisSide)
    .addScaledVector(rig.axes.U, bobY)
    .addScaledVector(rig.axes.F, pelvisFwd);
  _v1.applyQuaternion(rig.hipsParentInvQuat);
  rig.hips.position.copy(rig.hipsRestLocalPos).add(_v1);

  // order: roll (F) first, then yaw (U), then pitch (R) outermost
  // NOTE on signs: for DOWN-pointing segments (legs/arms) a positive
  // rotation about R swings them forward, but for UP-pointing segments
  // (pelvis/spine/head) leaning forward is a NEGATIVE rotation about R.
  setDelta(rig, 'Hips', [
    ['F', pelvisRoll],
    ['U', pelvisYaw],
    ['R', -pelvisPitch],
  ]);

  // ---------- torso / spine chain ----------
  const torsoPitch =
    torsoLeanBase +
    0.45 * crouchW +
    0.02 * breath * idleW +
    0.012 * Math.sin(2 * p) * moveW * (0.4 + runT) +
    0.20 * landPulse +
    0.10 * airW +
    pelvisPitch * 0.7;
  const torsoYaw =
    -pelvisYaw * 0.55 +
    lerp(0.09, 0.16, runT) * Math.cos(p) * moveW +
    lookYaw * 0.28;
  const torsoRoll =
    -pelvisRoll * 0.55 +
    turnLean * 0.65 +
    strafeLean +
    0.01 * Math.sin(time * 0.6) * idleW;

  const spineFrac = { Spine: 0.22, Spine1: 0.48, Spine2: 0.72 };
  for (const [name, f] of Object.entries(spineFrac)) {
    setDelta(rig, name, [
      ['F', torsoRoll * f],
      ['U', torsoYaw * f],
      ['R', -torsoPitch * f],
    ]);
  }
  // neck + head: look at target, with partial stabilisation against torso
  const lookYawC = clamp(lookYaw, -0.95, 0.95);
  const lookPitchC = clamp(lookPitch, -0.55, 0.65);
  // Forward-pitch amounts (positive = leaning/looking forward/down);
  // applied as negative R rotations. lookPitchC positive = looking UP,
  // which reduces the forward pitch of neck/head.
  const neckForward = torsoPitch * 0.78 - lookPitchC * 0.55 - torsoPitch * 0.25 * idleW;
  const neckYaw = torsoYaw * 0.7 + lookYawC * 0.6;
  const neckRoll = torsoRoll * 0.7;
  setDelta(rig, 'Neck', [
    ['F', neckRoll],
    ['U', neckYaw],
    ['R', -neckForward],
  ]);
  const headForward = torsoPitch * 0.5 - lookPitchC - torsoPitch * 0.45 * runT * moveW;
  const headYaw = torsoYaw * 0.45 + lookYawC;
  const headRoll = torsoRoll * 0.45 + 0.02 * Math.sin(time * 0.7 + 2.0) * idleW;
  const headBob = 0.008 * breath * idleW;
  setDelta(rig, 'Head', [
    ['F', headRoll],
    ['U', headYaw],
    ['R', -headForward + headBob],
  ]);

  // ---------- legs (apply the precomputed angles) ----------
  const poseLeg = (side, jointNames, a) => {
    const { UpLeg, Leg, Foot, ToeBase } = jointNames;
    setDelta(rig, UpLeg, [
      ['U', side * 0.02],
      ['F', a.abduct],
      ['R', a.thighPitch],
    ]);
    setDelta(rig, Leg, [
      ['F', a.abduct * 0.8],
      ['R', a.thighPitch - a.kneeBend],
    ]);
    setDelta(rig, Foot, [
      ['U', a.footYaw],
      ['F', a.abduct * 0.5],
      ['R', a.anklePitch],
    ]);
    setDelta(rig, ToeBase, [
      ['U', a.footYaw],
      ['R', a.toePitch],
    ]);
  };
  poseLeg(+1, { UpLeg: 'LeftUpLeg', Leg: 'LeftLeg', Foot: 'LeftFoot', ToeBase: 'LeftToeBase' }, legL);
  poseLeg(-1, { UpLeg: 'RightUpLeg', Leg: 'RightLeg', Foot: 'RightFoot', ToeBase: 'RightToeBase' }, legR);

  // ---------- arms ----------
  const poseArm = (side, names) => {
    const { Shoulder, Arm, ForeArm, Hand } = names;
    const lp = side > 0 ? p : p + Math.PI;
    // arm swings opposite to the same-side leg
    const wave = gaitWave(lp, runT);
    let swing = -armAmp * wave * (1 - crouchW * 0.4);
    swing += torsoLeanBase * 0.55 + crouchW * 0.55 + landPulse * 0.45;
    swing += airW * (riseW * 0.55 + fallW * 0.15);
    swing += idleW * 0.035 * Math.sin(time * 1.35 + (side > 0 ? 0 : 0.7));

    let elbow = lerp(0.16, elbowBase, Math.max(moveW, crouchW * 0.7, airW * 0.55));
    elbow += 0.24 * Math.max(0, -wave) * moveW;
    elbow += runT * 0.15 * Math.max(0, wave) * moveW;
    elbow += landPulse * 0.4;
    elbow += airW * fallW * 0.35;

    // Adduction about Forward brings the T-pose arm down to the body.
    // Left arm (+side) points along -R; rotating it DOWN about +F needs a
    // NEGATIVE angle, the right arm a positive one: signed = -side * mag.
    let adductMag = 86 * D2R - 0.055 - crouchW * 0.02 - runT * moveW * 0.03;
    adductMag *= 1 - airW * (0.30 + fallW * 0.18); // arms drift out in the air
    let adduct = -side * adductMag + (-side) * strafeLean * 0.4;

    const forearmPitch = swing + elbow;
    const inwardYaw = -side * (0.06 + runT * moveW * 0.30 + airW * 0.10);
    const pronate = -side * (0.25 + runT * moveW * 0.5);

    setDelta(rig, Shoulder, [
      ['F', adduct * 0.10],
      ['R', swing * 0.18],
    ]);
    setDelta(rig, Arm, [
      ['F', adduct],
      ['R', swing + torsoPitch * 0.35],
    ]);
    setDelta(rig, ForeArm, [
      ['DIR', pronate],
      ['F', adduct],
      ['U', inwardYaw],
      ['R', forearmPitch + torsoPitch * 0.35],
    ]);
    const wrist = -0.12 * runT * moveW + 0.10 * landPulse;
    setDelta(rig, Hand, [
      ['DIR', pronate],
      ['F', adduct],
      ['U', inwardYaw],
      ['R', forearmPitch + wrist + torsoPitch * 0.35],
    ]);

    // fingers: relaxed curl (cumulative per joint), following the hand
    const sName = side > 0 ? 'Left' : 'Right';
    const curlBase = 0.16 + crouchW * 0.12 + airW * 0.18;
    for (const finger of FINGERS) {
      const isThumb = finger === 'Thumb';
      let cum = 0;
      for (let j = 1; j <= 4; j++) {
        const boneName = `${sName}Hand${finger}${j}`;
        if (!rig.bones.has(boneName)) continue;
        const jointCurl = isThumb ? curlBase * 0.35 : curlBase * (j === 1 ? 1.15 : j === 2 ? 1.25 : 0.8);
        cum += jointCurl;
        setDelta(rig, boneName, [
          ['DIR', pronate * (isThumb ? 0.4 : 1)],
          ['F', adduct - side * cum],
          ['U', inwardYaw],
          ['R', forearmPitch + wrist + torsoPitch * 0.35],
        ]);
      }
    }
  };
  poseArm(+1, { Shoulder: 'LeftShoulder', Arm: 'LeftArm', ForeArm: 'LeftForeArm', Hand: 'LeftHand' });
  poseArm(-1, { Shoulder: 'RightShoulder', Arm: 'RightArm', ForeArm: 'RightForeArm', Hand: 'RightHand' });

  // ---------- solve absolute -> local, parents first ----------
  rig.model.getWorldQuaternion(rig.anchorQuat);
  for (const r of rig.sorted) {
    const bone = r.bone;
    const delta = rig._deltas.get(r.name) || rig.deltaPool.get(r.name).identity();

    // desired world orientation = anchor * delta * restWorld
    _q1.copy(rig.anchorQuat).multiply(delta).multiply(r.restWorldQuat);

    bone.updateWorldMatrix(true, false);
    if (bone.parent) bone.parent.getWorldQuaternion(_q2);
    else _q2.identity();
    _q2.invert().multiply(_q1);
    bone.quaternion.copy(_q2).normalize();
  }
  rig.model.updateMatrixWorld(true);
  return rig;
}
