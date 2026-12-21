import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import fs from 'fs';
import { createRig, poseCharacter, clamp } from '../src/proceduralAnimation.js';

const buf = fs.readFileSync('public/assets/character.glb');
const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset+buf.byteLength);
const gltf = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).parseAsync(ab, '');
const model = gltf.scene;
const group = new THREE.Group(); group.add(model);
const rig = createRig(model);
console.log('axes R', rig.axes.R.toArray().map(v=>v.toFixed(2)), 'F', rig.axes.F.toArray().map(v=>v.toFixed(2)), 'U', rig.axes.U.toArray().map(v=>v.toFixed(2)));
console.log('height', rig.height.toFixed(3), 'legLen', rig.legLength.toFixed(3), 'ankleH', rig.ankleHeight.toFixed(3), 'upper', rig.upperLegLength.toFixed(3), 'lower', rig.lowerLegLength.toFixed(3));
const B = (n)=>rig.bones.get(n);
const wp = (n)=>B(n).getWorldPosition(new THREE.Vector3());
const fmt = v=>'('+v.toArray().map(x=>x.toFixed(2)).join(',')+')';

function palmNormal(sideName){
  const hand=wp(sideName+'Hand');
  const idx=wp(sideName+'HandIndex1'), pinky=wp(sideName+'HandPinky1'), mid=wp(sideName+'HandMiddle1');
  const spread=pinky.clone().sub(idx).normalize();
  const finger=mid.clone().sub(hand).normalize();
  return new THREE.Vector3().crossVectors(spread,finger).normalize();
}

function report(label){
  const shL=wp('LeftArm'), hL=wp('LeftHand'), shR=wp('RightArm'), hR=wp('RightHand');
  const hipL=wp('LeftUpLeg'), kneeL=wp('LeftLeg'), ftL=wp('LeftFoot'), toeL=wp('LeftToeBase');
  const hipR=wp('RightUpLeg'), kneeR=wp('RightLeg'), ftR=wp('RightFoot'), toeR=wp('RightToeBase');
  console.log(`\n== ${label} ==`);
  console.log(' hips', fmt(wp('Hips')), 'head', fmt(wp('Head')), 'headTop', fmt(wp('HeadTop_End')));
  console.log(' L hand rel shoulder', fmt(hL.clone().sub(shL)), ' palmN', fmt(palmNormal('Left')));
  console.log(' R hand rel shoulder', fmt(hR.clone().sub(shR)), ' palmN', fmt(palmNormal('Right')));
  console.log(' L leg hip',fmt(hipL),'knee',fmt(kneeL),'foot',fmt(ftL),'toe',fmt(toeL));
  console.log(' R leg hip',fmt(hipR),'knee',fmt(kneeR),'foot',fmt(ftR),'toe',fmt(toeR));
  console.log(' toeDirs L', fmt(toeL.clone().sub(ftL).normalize()), 'R', fmt(toeR.clone().sub(ftR).normalize()));
}

// IDLE
poseCharacter(rig,{time:1.0,speed:0,phase:0,moveW:0});
report('IDLE t=1');
// WALK phases
for(const ph of [0, Math.PI/2, Math.PI, Math.PI*1.5]){
  poseCharacter(rig,{time:2,speed:1.9,phase:ph,moveW:1});
  report(`WALK ph=${(ph*57.3).toFixed(0)}deg`);
}
// RUN phases
for(const ph of [Math.PI/2, Math.PI]){
  poseCharacter(rig,{time:3,speed:6.2,phase:ph,moveW:1});
  report(`RUN ph=${(ph*57.3).toFixed(0)}deg`);
}
// CROUCH idle + crouch walk
poseCharacter(rig,{time:4,speed:0,phase:0,moveW:0,crouchW:1}); report('CROUCH idle');
poseCharacter(rig,{time:4,speed:1.8,phase:Math.PI/2,moveW:1,crouchW:1}); report('CROUCH walk');
// AIR
poseCharacter(rig,{time:5,speed:3,phase:1,moveW:1,airW:1,vy:3}); report('AIR rising');
poseCharacter(rig,{time:5,speed:3,phase:1,moveW:1,airW:1,vy:-5}); report('AIR falling');
// LAND
poseCharacter(rig,{time:5,speed:2,phase:1,moveW:1,landPulse:1}); report('LAND pulse');
// sweep walk & run: toe min y
function sweep(label, speed){
  let minToe=1e9, maxToe=-1e9, minFoot=1e9;
  for(let i=0;i<=72;i++){
    const ph=i/72*Math.PI*2;
    poseCharacter(rig,{time:i*0.05,speed,phase:ph,moveW:1});
    for(const n of ['LeftToeBase','RightToeBase']){ const y=wp(n).y; minToe=Math.min(minToe,y); maxToe=Math.max(maxToe,y); }
    for(const n of ['LeftFoot','RightFoot']) minFoot=Math.min(minFoot,wp(n).y);
  }
  console.log(`\nSWEEP ${label} speed=${speed}: toeY min=${minToe.toFixed(3)} max=${maxToe.toFixed(3)} footYmin=${minFoot.toFixed(3)}`);
}
sweep('walk',1.9); sweep('run',6.2); sweep('jog',3.5);

console.log('\n--- TRACE toeY/footZ by left-leg phase ---');
for(const [label,speed] of [['walk',1.9],['run',6.2]]){
  console.log(label);
  for(let i=0;i<12;i++){
    const ph=i/12*Math.PI*2;
    poseCharacter(rig,{time:1,speed,phase:ph,moveW:1});
    const toe=wp('LeftToeBase'), ft=wp('LeftFoot'), kn=wp('LeftLeg');
    console.log(` lp=${(ph*57.3).toFixed(0).padStart(3)} toeY=${toe.y.toFixed(2)} toeZ=${toe.z.toFixed(2)} ftY=${ft.y.toFixed(2)} kneeZ=${kn.z.toFixed(2)} hipsY=${wp('Hips').y.toFixed(2)}`);
  }
}
for(const [label,params] of [['crouchIdle',{speed:0,moveW:0,crouchW:1}],['crouchWalk',{speed:1.8,moveW:1,crouchW:1}]]){
  let mn=9,mx=-9;
  for(let i=0;i<=48;i++){ poseCharacter(rig,{time:1,phase:i/48*Math.PI*2,...params}); mn=Math.min(mn,wp('LeftToeBase').y,wp('RightToeBase').y); mx=Math.max(mx,wp('LeftToeBase').y,wp('RightToeBase').y);}
  console.log(`SWEEP ${label}: toeY min=${mn.toFixed(3)} max=${mx.toFixed(3)}`);
}

console.log('\n--- SOAK: transitions + rotated group ---');
{
  let failures = 0;
  const group2 = group;
  const toLocal = (w, yaw) => {
    const v = w.clone();
    v.x -= group2.position.x; v.z -= group2.position.z;
    return v.applyAxisAngle(new THREE.Vector3(0,1,0), -yaw);
  };
  // rotated group: posing must still produce forward steps in character space
  group2.rotation.y = 1.2;
  group2.position.set(3, 0, -2);
  poseCharacter(rig, { time: 6, speed: 1.9, phase: 0, moveW: 1 });
  const toeL = toLocal(wp('LeftToeBase'), 1.2);
  const handL = toLocal(wp('LeftHand'), 1.2);
  const shL = toLocal(wp('LeftArm'), 1.2);
  console.log(`rotated: left toe local ${fmt(toeL)} handBelowShoulder=${(handL.y < shL.y)}`);
  if (!(toeL.z > 0.3 && toeL.y > -0.05 && handL.y < shL.y - 0.3)) failures++;
  group2.rotation.y = -2.4;
  poseCharacter(rig, { time: 7, speed: 6.2, phase: Math.PI, moveW: 1 });
  const toeR = toLocal(wp('RightToeBase'), -2.4);
  console.log(`rotated2: right toe local ${fmt(toeR)}`);
  if (!(toeR.z > 0.3 && toeR.y > -0.05)) failures++;
  group2.rotation.y = 0; group2.position.set(0,0,0);

  // simulated controller soak: speed ramps, crouch toggles, a jump+land
  let phase = 0, crouchW = 0, airW = 0, landPulse = 0, vy = 0, airY = 0;
  const cad = (s) => Math.min(3.2, Math.max(1.15, s * (1.15 - 0.07 * s)));
  const profile = (t) => {
    // [speed, crouch]
    if (t < 3) return [0, 0];
    if (t < 9) return [1.9, 0];
    if (t < 12) return [1.9, 1];
    if (t < 17) return [6.2, 0];
    if (t < 20) return [3.5, 0];
    return [0, 0];
  };
  let minToeGrounded = 1e9;
  for (let i = 0; i < 60 * 24; i++) {
    const t = i / 60;
    const [spd, cr] = profile(t);
    crouchW += (cr - crouchW) * (1 - Math.exp(-9 / 60));
    if (t > 14.0 && t < 14.02 && airY === 0) { vy = 4.1; }
    if (vy !== 0 || airY > 0) {
      vy += -12.5 / 60; airY += vy / 60;
      if (airY <= 0) { airY = 0; landPulse = Math.min(1, Math.abs(vy) / 7.5); vy = 0; }
    }
    airW += ((airY > 0 ? 1 : 0) - airW) * (1 - Math.exp(-14 / 60));
    landPulse *= Math.exp(-5.5 / 60);
    if (airY === 0 && spd > 0.1) phase += (cad(spd) * Math.PI * (1 + crouchW * 0.18)) / 60;
    poseCharacter(rig, {
      time: t, speed: spd, phase, moveW: Math.min(1, spd), crouchW,
      airW, vy, landPulse,
      turnLean: Math.sin(t * 0.7) * 0.08, strafe: Math.sin(t * 0.5) * 0.4,
      lookYaw: Math.sin(t * 0.4) * 0.5, lookPitch: Math.sin(t * 0.3) * 0.2,
    });
    for (const n of rig.bones.keys()) {
      const p = wp(n);
      if (!Number.isFinite(p.x + p.y + p.z)) { console.log('NON-FINITE', n, 'at', t); failures++; }
    }
    if (airY === 0) {
      minToeGrounded = Math.min(minToeGrounded, wp('LeftToeBase').y, wp('RightToeBase').y);
    }
  }
  console.log(`soak min grounded toeY=${minToeGrounded.toFixed(3)}`);
  if (minToeGrounded < -0.06) failures++;
  console.log(failures === 0 ? 'SOAK PASS' : `SOAK FAILURES: ${failures}`);
  if (failures > 0) process.exitCode = 1;
}
