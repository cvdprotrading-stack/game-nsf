# game-nsf — Third-Person Character on a Blank Map

A browser third-person controller test stage featuring the supplied
`character.fbx` character, animated with a fully procedural,
mocap-style locomotion system.

## Play

```bash
npm install
npm run dev        # dev server with live reload
npm run serve      # production build + fast static serving (recommended)
```

The game starts in **Demo mode**: the character idles, walks, runs,
jumps and crouch-walks around the stage on its own. Pressing any
movement key (or clicking to capture the mouse) hands control to you.

### Controls

| Input | Action |
|---|---|
| `W A S D` / arrows | Move (camera-relative) |
| Mouse (click to lock) | Orbit camera, `Wheel` zoom |
| `Shift` | Sprint |
| `Space` | Jump |
| `C` or hold `Ctrl` | Crouch / crouch-walk |
| `R` | Reset to spawn |
| `M` | Mute footstep audio |

Touch devices get a virtual joystick, drag-to-look and Jump/Run/Crouch
buttons.

## The map

A deliberately **blank calibration stage**: a 160 m concrete-textured
floor with a 1 m grid, concentric range rings at the centre, crosshair
axes and a boundary ring at the 45 m walkable limit — lit by a physical
sky + sun (Three.js `Sky`), soft shadows and ACES tone mapping.

## The character & animation

- Source: `character.fbx` — Mixamo-rigged (`mixamorig:*`, 65 bones),
  **T-pose only, no baked animation take**.
- Three.js's `FBXLoader` rejects binary FBX 6100, so the mesh was
  converted once to `public/assets/character.glb` with FBX2glTF, then
  meshopt-compressed to 260 KB with gltf-transform (7× smaller, loads
  ~7× faster; three.js decodes it transparently). To regenerate the
  raw conversion: `npm i -D fbx2gltf && node scripts/convert-character.cjs`,
  then `gltf-transform optimize character.glb character-opt.glb --compress meshopt --flatten false --join false --simplify false --palette false --instance false --texture-compress false`.
- All motion is synthesised per-frame in
  [`src/proceduralAnimation.js`](src/proceduralAnimation.js):

  - **Idle** — breathing, weight shift, wandering gaze, relaxed arms/fingers
  - **Walk / jog / sprint** — event-based gait waveform
    (heel-strike → passing → toe-off → swing) with counter-rotating
    pelvis/torso, opposing arm swing, elbow pump and head stabilisation
  - **Pelvis height is solved from the stance leg's reach** each frame,
    so the stance foot stays planted through the stride (verified
    numerically: toe stays within ~2 cm of the floor in walk, run and
    crouch-walk)
  - **Crouch-walk** — flat-foot shuffle with shortened stride
  - **Jump / fall / landing** — rise tuck, falling reach, landing
    absorption dip in pelvis, knees and torso
  - **Turn & strafe lean**, speed-reactive forward lean, head look-at
    the camera direction at low speed
  - Synthesised footstep/landing sounds on foot-strike events

  Technique: each bone gets a desired *absolute* orientation in
  character space (rotations about the character's right/forward/up
  axes, auto-detected from the bind pose), then its local quaternion is
  solved against its parent — so joint swings are anatomically correct
  regardless of Mixamo's per-bone local axes.

## Verify the rig

```bash
npm run test:rig   # loads the GLB in Node, sweeps walk/run/crouch/Jump
                   # phases and asserts feet stay planted, plus a
                   # 24 s transition soak under a rotated root group
```

## Layout

- `character.fbx` — original asset (untouched)
- `public/assets/character.glb` — converted, web-ready version actually loaded
- `src/main.js` — renderer, sky/sun, blank map, controller, camera, HUD, audio
- `src/proceduralAnimation.js` — the procedural animation system
- `scripts/test-rig.mjs` — numerical verification of the gait
- `scripts/convert-character.cjs` — FBX → GLB conversion helper
