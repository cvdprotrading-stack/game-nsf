/**
 * Re-convert character.fbx (root) -> public/assets/character.glb.
 *
 * Why: the source FBX is binary FBX 6100, which three.js FBXLoader
 * refuses (< 6400). FBX2glTF (official FBX SDK based) reads it fine.
 * The shipped GLB was produced exactly this way (1.9 MB, skinned,
 * 65 Mixamo bones, no baked animation clips in the source).
 *
 * Usage (optional tool, not a project dependency):
 *   npm i -D fbx2gltf
 *   node scripts/convert-character.cjs
 */
const path = require('path');

let convert;
try {
  convert = require('fbx2gltf');
} catch {
  console.error('fbx2gltf not installed. Run: npm i -D fbx2gltf');
  process.exit(1);
}

const src = path.join(__dirname, '..', 'character.fbx');
const dest = path.join(__dirname, '..', 'public', 'assets', 'character.glb');

convert(src, dest)
  .then((out) => console.log('Wrote', out))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
