// Stage 3D: adds the 16 facial morphs to each GLB from CC0 MakeHuman shape files.
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
const [dir, contractPath, mpfbData, unitsDir] = process.argv.slice(2);
const C = JSON.parse(readFileSync(contractPath, 'utf8'));

const both = (name, w) => [[`l-eye-${name}`, w], [`r-eye-${name}`, w]];
const cheek = (name, w) => [[`l-cheek-${name}`, w], [`r-cheek-${name}`, w]];
const pair = (name, w) => [[`${name}Left`, w], [`${name}Right`, w]];
const RECIPES = {
  face_serene: [['mouth-angles-up', .3], ['chin-width-decr', .25], ...both('eyefold-down', .35)],
  face_sharp: [['chin-width-decr', .8], ['chin-prominent-incr', .4], ['nose-scale-horiz-decr', .4], ...cheek('bones-incr', .6), ...cheek('volume-decr', .6)],
  face_noble: [['nose-scale-vert-incr', .7], ['nose-hump-decr', .6], ...cheek('bones-incr', .8)],
  face_resolute: [['chin-bones-incr', .8], ['chin-width-incr', .6], ['chin-prominent-incr', .5], ['mouth-scale-horiz-incr', .3]],
  face_youthful: [['chin-height-decr', .5], ['nose-scale-vert-decr', .4], ...cheek('volume-incr', .6), ...both('scale-incr', .3)],
  face_mystic: [['chin-triangle', .6], ['mouth-cupidsbow-incr', .4], ...cheek('bones-incr', .5), ...both('corner2-up', .4)],
  eye_phoenix: [...both('corner2-up', .9), ...both('height2-decr', .3), ...both('epicanthus-in', .3)],
  eye_almond: [...both('scale-incr', .3), ...both('height2-decr', .5), ...both('corner2-up', .2)],
  eye_sword_brow: pair('browOuterUp', .8),
  eye_moonlit: [...both('scale-incr', .6), ...both('height2-incr', .5)],
  eye_immortal: [...both('corner2-up', .5), ...both('height1-decr', .4), ...both('eyefold-up', .4)],
  blink_l: [['eyeBlinkLeft', 1]], blink_r: [['eyeBlinkRight', 1]],
  smile_soft: pair('mouthSmile', .6), brow_furrow: pair('browDown', 1), mouth_open: [['jawOpen', .8]],
};

// Strength for shapes that were too faint to see on the real models.
const GAIN = { face_serene: 2.2, eye_almond: 2.5, eye_immortal: 2, eye_moonlit: 1.6, eye_phoenix: 1.6 };
for (const [name, k] of Object.entries(GAIN)) RECIPES[name] = RECIPES[name].map(([t, w]) => [t, w * k]);

const files = new Map();
for (const root of [`${mpfbData}/targets`, unitsDir])
  for (const f of readdirSync(root, { recursive: true })) {
    const m = /([^/\\]+)\.target(\.gz)?$/.exec(f);
    if (m) files.set(m[1], `${root}/${f}`);
  }
const missing = [...new Set(Object.values(RECIPES).flat().map(r => r[0]))].filter(n => !files.has(n));
if (missing.length) throw Error(`Shape files not found: ${missing.join(', ')}`);
const shapes = new Map();
function shape(name) {
  if (!shapes.has(name)) {
    const raw = readFileSync(files.get(name));
    const text = (files.get(name).endsWith('.gz') ? gunzipSync(raw) : raw).toString();
    shapes.set(name, new Map(text.split('\n').filter(l => /^\d/.test(l)).map(l => { const [i, ...d] = l.trim().split(/\s+/).map(Number); return [i, d]; })));
  }
  return shapes.get(name);
}

// MakeHuman base mesh: texture coordinate -> vertex number (the shape files count in these numbers).
const verts = [], uvs = [], byUv = new Map(), cell = 1e-4;
const key = (u, v) => `${Math.round(u / cell)},${Math.round(v / cell)}`;
for (const line of readFileSync(`${mpfbData}/3dobjs/base.obj`, 'utf8').split('\n')) {
  const p = line.trim().split(/\s+/);
  if (p[0] === 'v') verts.push(p.slice(1, 4).map(Number));
  else if (p[0] === 'vt') uvs.push([+p[1], 1 - p[2]]);
  else if (p[0] === 'f') for (const corner of p.slice(1)) {
    const [v, t] = corner.split('/').map(x => x - 1), k = key(...uvs[t]);
    if (!byUv.has(k)) byUv.set(k, []);
    byUv.get(k).push([uvs[t], v]);
  }
}
function baseIndex(u, v) {
  let best = -1, dist = 5e-5;
  for (const du of [-cell, 0, cell]) for (const dv of [-cell, 0, cell])
    for (const [[a, b], i] of byUv.get(key(u + du, v + dv)) ?? []) {
      const d = Math.hypot(a - u, b - v);
      if (d < dist) { dist = d; best = i; }
    }
  return best;
}

for (const file of readdirSync(dir).filter(f => f.endsWith('.glb'))) {
  const buf = readFileSync(`${dir}/${file}`), len = buf.readUInt32LE(12);
  const g = JSON.parse(buf.subarray(20, 20 + len).toString('utf8'));
  const bin = buf.subarray(28 + len, 28 + len + buf.readUInt32LE(20 + len));
  const floats = (i, width) => {
    const a = g.accessors[i], v = g.bufferViews[a.bufferView], start = (v.byteOffset ?? 0) + (a.byteOffset ?? 0);
    const [read, size] = a.componentType === 5126 ? ['readFloatLE', 4] : a.componentType === 5123 ? ['readUInt16LE', 2]
      : a.componentType === 5125 ? ['readUInt32LE', 4] : ['readUInt8', 1];
    return Array.from({ length: a.count * width }, (_, k) => bin[read](start + Math.floor(k / width) * (v.byteStride ?? width * size) + (k % width) * size));
  };
  const chunks = [bin, Buffer.alloc((4 - bin.length % 4) % 4)];
  let size = chunks[0].length + chunks[1].length;
  const view = data => { g.bufferViews.push({ buffer: 0, byteOffset: size, byteLength: data.length }); chunks.push(data); size += data.length; return g.bufferViews.length - 1; };
  // Sparse accessor: only the vertices that move are stored.
  const sparse = rows => {
    const ids = rows.map((r, i) => r.some(x => Math.abs(x) > 1e-6) ? i : -1).filter(i => i >= 0);
    const a = { componentType: 5126, type: 'VEC3', count: rows.length,
      min: [0,1,2].map(c => Math.fround(Math.min(0, ...ids.map(i => rows[i][c])))),
      max: [0,1,2].map(c => Math.fround(Math.max(0, ...ids.map(i => rows[i][c])))) };
    if (!ids.length) a.bufferView = view(Buffer.alloc(rows.length * 12));
    else {
      const id = Buffer.alloc(ids.length * 4), val = Buffer.alloc(ids.length * 12);
      ids.forEach((v, n) => { id.writeUInt32LE(v, n * 4); rows[v].forEach((x, c) => val.writeFloatLE(x, n * 12 + c * 4)); });
      a.sparse = { count: ids.length, indices: { bufferView: view(id), componentType: 5125 }, values: { bufferView: view(val) } };
    }
    return g.accessors.push(a) - 1;
  };

  const head = g.nodes.findIndex(n => n.name === 'head'), under = new Set([head]);
  for (let grew = true; grew;) { grew = false; for (const i of under) for (const c of g.nodes[i]?.children ?? []) if (!under.has(c)) { under.add(c); grew = true; } }
  for (const mesh of g.meshes) {
    if (mesh.extras?.targetNames) throw Error(`${file} already has morphs`);
    for (const p of mesh.primitives) {
      const pos = floats(p.attributes.POSITION, 3), uv = floats(p.attributes.TEXCOORD_0, 2);
      const j = floats(p.attributes.JOINTS_0, 4), w = floats(p.attributes.WEIGHTS_0, 4);
      const n = pos.length / 3, base = Array.from({ length: n }, (_, i) => baseIndex(uv[i*2], uv[i*2+1]));
      const lost = base.filter(b => b < 0).length;
      if (lost) throw Error(`${file}: ${lost}/${n} vertices could not be matched to base.obj`);
      // Head size relative to the base mesh, so shapes fit small and large heads.
      const onHead = base.map((_, i) => i).filter(i => [0,1,2,3].some(c => w[i*4+c] > .9 && under.has(g.skins[0].joints[j[i*4+c]])));
      const spread = get => { const pts = onHead.map(get), mid = [0,1,2].map(c => pts.reduce((s, q) => s + q[c], 0) / pts.length);
        return Math.sqrt(pts.reduce((s, q) => s + Math.hypot(q[0]-mid[0], q[1]-mid[1], q[2]-mid[2]) ** 2, 0) / pts.length); };
      const fit = spread(i => pos.slice(i*3, i*3+3)) / spread(i => verts[base[i]]); // includes MakeHuman decimetres -> metres
      const tri = p.indices === undefined ? base.map((_, i) => i) : floats(p.indices, 1);
      const normals = points => {
        const sum = new Map();
        for (let t = 0; t + 2 < tri.length; t += 3) {
          const [a, b, c] = [0,1,2].map(k => points[tri[t+k]]);
          const u = b.map((x, k) => x - a[k]), v = c.map((x, k) => x - a[k]);
          const f = [u[1]*v[2]-u[2]*v[1], u[2]*v[0]-u[0]*v[2], u[0]*v[1]-u[1]*v[0]];
          for (let k = 0; k < 3; k++) { const id = base[tri[t+k]], s = sum.get(id) ?? [0,0,0]; sum.set(id, s.map((x, a) => x + f[a])); }
        }
        return base.map(id => { const s = sum.get(id) ?? [0,0,1], l = Math.hypot(...s) || 1; return s.map(x => x / l); });
      };
      const rest = base.map((_, i) => pos.slice(i*3, i*3+3)), n0 = normals(rest);
      p.targets = C.morphTargets.exactNames.map(name => {
        if (!RECIPES[name]) throw Error(`no recipe for ${name}`);
        const d = base.map(id => [0,1,2].map(c => RECIPES[name].reduce((s, [t, k]) => s + k * (shape(t).get(id)?.[c] ?? 0), 0) * fit));
        const n1 = normals(rest.map((q, i) => q.map((x, c) => x + d[i][c])));
        const dn = n1.map((q, i) => d[i].some(x => x) || Math.hypot(...q.map((x, c) => x - n0[i][c])) > 1e-4 ? q.map((x, c) => x - n0[i][c]) : [0,0,0]);
        const moved = d.map(q => Math.hypot(...q)).filter(m => m > 1e-5);
        if (!moved.length) throw Error(`${file}: ${name} moves nothing`);
        console.log(`${file} ${name}: ${moved.length} vertices, up to ${(Math.max(...moved) * 1000).toFixed(1)} mm`);
        return { POSITION: sparse(d), NORMAL: sparse(dn) };
      });
    }
    mesh.extras = { ...mesh.extras, targetNames: C.morphTargets.exactNames };
    mesh.weights = C.morphTargets.exactNames.map(() => 0);
  }

  const out = Buffer.concat(chunks);
  g.buffers[0].byteLength = out.length;
  let json = Buffer.from(JSON.stringify(g));
  json = Buffer.concat([json, Buffer.alloc((4 - json.length % 4) % 4, 0x20)]);
  const top = Buffer.alloc(20), tail = Buffer.alloc(8);
  [0x46546c67, 2, 28 + json.length + out.length, json.length, 0x4e4f534a].forEach((v, i) => top.writeUInt32LE(v, i * 4));
  tail.writeUInt32LE(out.length, 0); tail.writeUInt32LE(0x004e4942, 4);
  writeFileSync(`${dir}/${file}`, Buffer.concat([top, json, tail, out]));
}
