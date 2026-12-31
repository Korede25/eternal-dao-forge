// Stage 3B: contract joint names, hierarchy, sockets and height. Edits the exported GLBs in place.
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
const [dir, contractPath] = process.argv.slice(2);
const C = JSON.parse(readFileSync(contractPath, 'utf8'));
const MIN = 1.51, MAX = 2.03; // 1 cm inside the 1.50-2.05 range

const rename = { Root: 'root', pelvis: 'hips', spine_01: 'spine', spine_03: 'chest', neck_01: 'neck' };
for (const s of ['l', 'r']) {
  rename[`clavicle_${s}`] = `shoulder_${s}`;
  rename[`lowerarm_${s}`] = `forearm_${s}`;
  for (const f of ['thumb', 'index', 'middle', 'ring', 'pinky'])
    for (const n of [1, 2, 3]) rename[`${f}_0${n}_${s}`] = `${f}_${n}_${s}`;
}

const mul = (a, b) => a.map((_, i) => [0,1,2,3].reduce((s, k) => s + a[k*4 + i%4] * b[(i>>2)*4 + k], 0));
function matrix(n) {
  const [x,y,z,w] = n.rotation ?? [0,0,0,1], [a,b,c] = n.scale ?? [1,1,1], t = n.translation ?? [0,0,0];
  return [(1-2*(y*y+z*z))*a, 2*(x*y+z*w)*a, 2*(x*z-y*w)*a, 0,
          2*(x*y-z*w)*b, (1-2*(x*x+z*z))*b, 2*(y*z+x*w)*b, 0,
          2*(x*z+y*w)*c, 2*(y*z-x*w)*c, (1-2*(x*x+y*y))*c, 0, t[0], t[1], t[2], 1];
}
const qmul = ([ax,ay,az,aw], [bx,by,bz,bw]) => [aw*bx+ax*bw+ay*bz-az*by, aw*by-ax*bz+ay*bw+az*bx,
  aw*bz+ax*by-ay*bx+az*bw, aw*bw-ax*bx-ay*by-az*bz];
// New local transform equal to "outer then inner". Only valid when outer has unit scale.
function compose(outer, inner) {
  if ((outer.scale ?? [1,1,1]).some(v => Math.abs(v - 1) > 1e-4)) throw Error(`${outer.name} is scaled`);
  const m = matrix(outer), t = inner.translation ?? [0,0,0];
  inner.translation = [0,1,2].map(r => m[r]*t[0] + m[4+r]*t[1] + m[8+r]*t[2] + m[12+r]);
  inner.rotation = qmul(outer.rotation ?? [0,0,0,1], inner.rotation ?? [0,0,0,1]);
}

for (const file of readdirSync(dir).filter(f => f.endsWith('.glb'))) {
  const buf = readFileSync(`${dir}/${file}`), len = buf.readUInt32LE(12);
  const g = JSON.parse(buf.subarray(20, 20 + len).toString('utf8'));
  const bin = Buffer.from(buf.subarray(28 + len, 28 + len + buf.readUInt32LE(20 + len)));
  const nodes = g.nodes, skin = g.skins[0];
  if (nodes.some(n => n.matrix)) throw Error('matrix nodes are not supported');
  for (const n of nodes) if (skin.joints.some(j => nodes[j] === n) && rename[n.name]) n.name = rename[n.name];
  const id = name => { const i = nodes.findIndex(n => n.name === name); if (i < 0) throw Error(`${file}: no ${name}`); return i; };
  const parentOf = i => nodes.findIndex(n => n.children?.includes(i));
  const detach = i => { const p = parentOf(i); if (p >= 0) {
    nodes[p].children = nodes[p].children.filter(c => c !== i);
    if (!nodes[p].children.length) delete nodes[p].children; // glTF forbids empty arrays
  } return p; };

  // chest must hang directly from spine. spine_02 stays, with its weights, as a sibling.
  const chest = id('chest'), mid = id('spine_02'), spine = id('spine');
  if (parentOf(chest) === mid) {
    compose(nodes[mid], nodes[chest]);
    detach(chest);
    nodes[spine].children.push(chest);
  }
  // root must have no parent node.
  const root = id('root'), holder = parentOf(root);
  if (holder >= 0) {
    if (parentOf(holder) >= 0) throw Error('unexpected node above the armature');
    compose(nodes[holder], nodes[root]);
    detach(root);
    g.scenes[g.scene ?? 0].nodes.push(root);
  }
  delete skin.skeleton;

  // Uniform scale for height: every length changes by the same factor, so proportions hold.
  const floats = i => {
    const a = g.accessors[i], v = g.bufferViews[a.bufferView];
    if (a.componentType !== 5126 || a.sparse) throw Error('expected plain float accessor');
    const width = { VEC3: 3, MAT4: 16 }[a.type], start = (v.byteOffset ?? 0) + (a.byteOffset ?? 0);
    return { a, width, at: (n, k) => start + n * (v.byteStride ?? width * 4) + k * 4 };
  };
  const positions = new Set(g.meshes.flatMap(m => m.primitives.map(p => p.attributes.POSITION)));
  const lows = [...positions].map(i => g.accessors[i].min[1]), highs = [...positions].map(i => g.accessors[i].max[1]);
  const height = Math.max(...highs) - Math.min(...lows);
  const factor = height < MIN ? MIN / height : height > MAX ? MAX / height : 1;
  if (factor !== 1) {
    const scale = (i, keys) => {
      const f = floats(i);
      for (let n = 0; n < f.a.count; n++) for (const k of keys)
        bin.writeFloatLE(bin.readFloatLE(f.at(n, k)) * factor, f.at(n, k));
      for (const m of ['min', 'max']) if (f.a[m]) for (const k of keys) f.a[m][k] *= factor;
    };
    positions.forEach(i => scale(i, [0,1,2]));
    scale(skin.inverseBindMatrices, [12,13,14]);
    const moves = new Set((g.animations ?? []).flatMap(a => a.channels.filter(c => c.target.path === 'translation')
      .map(c => a.samplers[c.sampler].output)));
    moves.forEach(i => scale(i, [0,1,2]));
    for (const n of nodes) if (n.translation) n.translation = n.translation.map(v => v * factor);
  }

  // Sockets: contract values, added after scaling so they stay exact.
  for (const s of C.sockets12) {
    if (nodes.some(n => n.name === s.socketName)) throw Error(`${s.socketName} already exists`);
    const p = nodes[id(s.parentBone)];
    (p.children ??= []).push(nodes.push({ name: s.socketName, translation: s.position, rotation: s.rotation }) - 1);
  }

  let json = Buffer.from(JSON.stringify(g));
  json = Buffer.concat([json, Buffer.alloc((4 - json.length % 4) % 4, 0x20)]);
  const head = Buffer.alloc(20), mid2 = Buffer.alloc(8);
  [0x46546c67, 2, 28 + json.length + bin.length, json.length, 0x4e4f534a].forEach((v, i) => head.writeUInt32LE(v, i*4));
  mid2.writeUInt32LE(bin.length, 0); mid2.writeUInt32LE(0x004e4942, 4);
  writeFileSync(`${dir}/${file}`, Buffer.concat([head, json, mid2, bin]));

  // Where each socket landed, for visual review.
  const world = i => parentOf(i) < 0 ? matrix(nodes[i]) : mul(world(parentOf(i)), matrix(nodes[i]));
  const at = name => world(id(name)).slice(12, 15).map(v => v.toFixed(2)).join(', ');
  console.log(`${file}: height ${height.toFixed(3)} -> ${(height * factor).toFixed(3)} m`);
  for (const s of C.sockets12) console.log(`  ${s.socketName} at [${at(s.socketName)}], ${s.parentBone} at [${at(s.parentBone)}]`);
}
