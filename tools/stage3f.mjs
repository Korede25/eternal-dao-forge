// Stage 3F: eyeballs, placed from the MakeHuman eye helpers and fitted to each model's eyelids.
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
const sharp = createRequire(import.meta.url)('sharp');
const [dir, mpfbData, unitsDir] = process.argv.slice(2);

// Read the base mesh: vertices, texture coordinates and which vertices form each eye helper.
const verts = [], uvs = [], uvList = [], eyes = { 'helper-l-eye': new Set(), 'helper-r-eye': new Set() };
let group = '';
for (const line of readFileSync(`${mpfbData}/3dobjs/base.obj`, 'utf8').split('\n')) {
  const p = line.trim().split(/\s+/);
  if (p[0] === 'v') verts.push(p.slice(1, 4).map(Number));
  else if (p[0] === 'vt') uvs.push([+p[1], 1 - p[2]]);
  else if (p[0] === 'g') group = p[1];
  else if (p[0] === 'f') for (const corner of p.slice(1)) {
    const [v, t] = corner.split('/').map(x => x - 1);
    eyes[group]?.add(v);
    if (group === 'body' || !group) uvList[t] = v;
  }
}
const cell = 1e-4, grid = new Map(), key = (u, v) => `${Math.round(u / cell)},${Math.round(v / cell)}`;
uvList.forEach((v, t) => { const k = key(...uvs[t]); if (!grid.has(k)) grid.set(k, []); grid.get(k).push([uvs[t], v]); });
function baseIndex(u, v) {
  let best = -1, dist = 5e-5;
  for (const du of [-cell, 0, cell]) for (const dv of [-cell, 0, cell])
    for (const [[a, b], i] of grid.get(key(u + du, v + dv)) ?? []) { const d = Math.hypot(a - u, b - v); if (d < dist) { dist = d; best = i; } }
  return best;
}
const targetFiles = readdirSync(unitsDir, { recursive: true }).map(String);
function lidVertices(name) {
  const f = targetFiles.find(x => x.endsWith(`${name}.target`) || x.endsWith(`${name}.target.gz`));
  if (!f || f.endsWith('.gz')) throw Error(`${name}.target not found as plain text`);
  const rows = readFileSync(`${unitsDir}/${f}`, 'utf8').split('\n').filter(l => /^\d/.test(l)).map(l => l.trim().split(/\s+/).map(Number));
  const size = r => Math.hypot(r[1], r[2], r[3]), max = Math.max(...rows.map(size));
  return rows.filter(r => size(r) > .3 * max).map(r => r[0]);
}
const mean = pts => [0,1,2].map(c => pts.reduce((s, p) => s + p[c], 0) / pts.length);
const spread = (pts, m) => Math.sqrt(pts.reduce((s, p) => s + p.reduce((a, x, c) => a + (x - m[c]) ** 2, 0), 0) / pts.length);
const lids = [...lidVertices('eyeBlinkLeft'), ...lidVertices('eyeBlinkRight')];

// Textures
const N = 256, paint = async f => {
  const raw = Buffer.alloc(N * N * 3);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) raw.set(f((x + .5) / N * 2 - 1, (y + .5) / N * 2 - 1), (y * N + x) * 3);
  return sharp(raw, { raw: { width: N, height: N, channels: 3 } }).png().toBuffer();
};
const LOOKS = [
  ['mat_eye_sclera', 0.28, await paint((x, y) => { const s = 1 - .12 * Math.min(1, x*x + y*y); return [228*s, 222*s, 218*s]; })],
  ['mat_eye_iris', 0.15, await paint((x, y) => { const r = Math.hypot(x, y), a = Math.atan2(y, x);
    const s = (.8 + .12 * Math.sin(a * 37) + .08 * Math.sin(a * 91 + r * 9)) * (r > .86 ? .45 : 1); return [105*s, 62*s, 34*s]; })],
  ['mat_eye_pupil', 0.08, await paint(() => [8, 6, 6])],
];
const SEG = 24, BANDS = [[0, 10, 2], [10, 29, 3], [29, 180, 10]]; // degrees from the front, rings
const LOOK_OF_BAND = [2, 1, 0];

for (const file of readdirSync(dir).filter(f => f.endsWith('.glb'))) {
  const buf = readFileSync(`${dir}/${file}`), len = buf.readUInt32LE(12);
  const g = JSON.parse(buf.subarray(20, 20 + len).toString('utf8'));
  const bin = buf.subarray(28 + len, 28 + len + buf.readUInt32LE(20 + len));
  const body = g.meshes[0].primitives[0];
  const floats = (i, w) => { const a = g.accessors[i], v = g.bufferViews[a.bufferView], o = (v.byteOffset ?? 0) + (a.byteOffset ?? 0);
    return Array.from({ length: a.count }, (_, n) => Array.from({ length: w }, (_, c) => bin.readFloatLE(o + n * (v.byteStride ?? w * 4) + c * 4))); };
  const pos = floats(body.attributes.POSITION, 3), model = new Map();
  floats(body.attributes.TEXCOORD_0, 2).forEach(([u, v], i) => { const b = baseIndex(u, v); if (b >= 0) model.set(b, pos[i]); });

  const balls = Object.entries(eyes).map(([name, set]) => {
    if (!set.size) throw Error(`base.obj has no ${name} group`);
    const eye = [...set].map(i => verts[i]), ec = mean(eye), radius = spread(eye, ec);
    const ids = lids.filter(i => model.has(i) && Math.sign(verts[i][0]) === Math.sign(ec[0]));
    if (ids.length < 4) throw Error(`${file}: too few eyelid vertices for ${name}`);
    const from = ids.map(i => verts[i]), to = ids.map(i => model.get(i)), fm = mean(from), tm = mean(to);
    const k = spread(to, tm) / spread(from, fm);
    return { centre: tm.map((x, c) => x + k * (ec[c] - fm[c])), r: .97 * k * radius };
  });

  const chunks = [bin, Buffer.alloc((4 - bin.length % 4) % 4)];
  let size = chunks[0].length + chunks[1].length;
  const view = data => { g.bufferViews.push({ buffer: 0, byteOffset: size, byteLength: data.length });
    const pad = Buffer.alloc((4 - data.length % 4) % 4); chunks.push(data, pad); size += data.length + pad.length; return g.bufferViews.length - 1; };
  const accessor = (rows, type, componentType, extra = {}) => {
    const flat = rows.flat(), bytes = componentType === 5126 ? 4 : componentType === 5123 ? 2 : 1, data = Buffer.alloc(flat.length * bytes);
    flat.forEach((x, i) => componentType === 5126 ? data.writeFloatLE(x, i * 4) : componentType === 5123 ? data.writeUInt16LE(x, i * 2) : data.writeUInt8(x, i));
    return g.accessors.push({ bufferView: view(data), componentType, type, count: type === 'SCALAR' ? flat.length : rows.length, ...extra }) - 1;
  };

  const head = g.skins[0].joints.findIndex(j => g.nodes[j].name === 'head');
  const prims = BANDS.map(([from, to, rings], band) => {
    const P = [], Nn = [], UV = [], T = [], I = [], reach = Math.sin(Math.min(to, 90) * Math.PI / 180);
    for (const { centre, r } of balls) {
      const first = P.length;
      for (let i = 0; i <= rings; i++) for (let s = 0; s <= SEG; s++) {
        const a = (from + (to - from) * i / rings) * Math.PI / 180, b = s / SEG * 2 * Math.PI;
        const n = [Math.sin(a) * Math.cos(b), Math.sin(a) * Math.sin(b), Math.cos(a)];
        P.push(n.map((x, c) => Math.fround(centre[c] + r * x))); Nn.push(n);
        UV.push([.5 + n[0] / reach / 2, .5 - n[1] / reach / 2]);
        const t = [1 - n[0]*n[0], -n[0]*n[1], -n[0]*n[2]], l = Math.hypot(...t);
        T.push(l > 1e-4 ? [...t.map(x => x / l), 1] : [0, 0, -1, 1]);
      }
      for (let i = 0; i < rings; i++) for (let s = 0; s < SEG; s++) {
        const a = first + i * (SEG + 1) + s, b = a + SEG + 1;
        if (!(from === 0 && i === 0)) I.push(a, b + 1, a + 1); // skip the empty triangle at the front pole
        if (!(to === 180 && i === rings - 1)) I.push(a, b, b + 1);
        else I.push(a, b, a + 1);
      }
    }
    const [name, rough, png] = LOOKS[LOOK_OF_BAND[band]];
    g.images.push({ bufferView: view(png), mimeType: 'image/png' });
    g.textures.push({ source: g.images.length - 1, sampler: 0 });
    g.materials.push({ name, pbrMetallicRoughness: { baseColorTexture: { index: g.textures.length - 1 }, metallicFactor: 0, roughnessFactor: rough } });
    return { material: g.materials.length - 1, indices: accessor(I, 'SCALAR', 5123), attributes: {
      POSITION: accessor(P, 'VEC3', 5126, { min: [0,1,2].map(c => Math.min(...P.map(p => p[c]))), max: [0,1,2].map(c => Math.max(...P.map(p => p[c]))) }),
      NORMAL: accessor(Nn, 'VEC3', 5126), TANGENT: accessor(T, 'VEC4', 5126), TEXCOORD_0: accessor(UV, 'VEC2', 5126),
      JOINTS_0: accessor(P.map(() => [head, 0, 0, 0]), 'VEC4', 5121), WEIGHTS_0: accessor(P.map(() => [1, 0, 0, 0]), 'VEC4', 5126) } };
  });
  g.meshes.push({ name: 'eyes', primitives: prims });
  g.scenes[g.scene ?? 0].nodes.push(g.nodes.push({ name: 'eyes', mesh: g.meshes.length - 1, skin: 0 }) - 1);

  const out = Buffer.concat(chunks);
  g.buffers[0].byteLength = out.length;
  let json = Buffer.from(JSON.stringify(g));
  json = Buffer.concat([json, Buffer.alloc((4 - json.length % 4) % 4, 0x20)]);
  const top = Buffer.alloc(20), tail = Buffer.alloc(8);
  [0x46546c67, 2, 28 + json.length + out.length, json.length, 0x4e4f534a].forEach((v, i) => top.writeUInt32LE(v, i * 4));
  tail.writeUInt32LE(out.length, 0); tail.writeUInt32LE(0x004e4942, 4);
  writeFileSync(`${dir}/${file}`, Buffer.concat([top, json, tail, out]));
  console.log(`${file}: eyes radius ${balls.map(b => (b.r * 1000).toFixed(1)).join(' / ')} mm at ${balls.map(b => b.centre.map(x => x.toFixed(3)).join(',')).join(' and ')}`);
}
