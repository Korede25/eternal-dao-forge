// Stage 3G: modest base layer cut from the body surface, with the body's own skin weights.
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
const sharp = createRequire(import.meta.url)('sharp');
const dir = process.argv[2], GAP = 0.005, INSET = 0.015;

const N = 512, image = f => {
  const raw = Buffer.alloc(N * N * 3);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) raw.set(f(x, y), (y * N + x) * 3);
  return sharp(raw, { raw: { width: N, height: N, channels: 3 } }).png().toBuffer();
};
const weave = (x, y) => ((x >> 1) + (y >> 1)) % 2 ? 1 : 0;
const color = await image((x, y) => [38, 58, 70].map(c => c + weave(x, y) * 7));
const bumps = await image((x, y) => [128 + (weave(x, y) ? 5 : -5), 128, 254]);
const orm = await sharp({ create: { width: 64, height: 64, channels: 3, background: { r: 255, g: 215, b: 0 } } }).png().toBuffer();

const WIDTH = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
const READ = { 5121: ['readUInt8', 1], 5123: ['readUInt16LE', 2], 5125: ['readUInt32LE', 4], 5126: ['readFloatLE', 4] };

for (const file of readdirSync(dir).filter(f => f.endsWith('.glb'))) {
  const buf = readFileSync(`${dir}/${file}`), len = buf.readUInt32LE(12);
  const g = JSON.parse(buf.subarray(20, 20 + len).toString('utf8'));
  const bin = buf.subarray(28 + len, 28 + len + buf.readUInt32LE(20 + len));
  const read = i => { const a = g.accessors[i], v = g.bufferViews[a.bufferView], w = WIDTH[a.type], [fn, s] = READ[a.componentType];
    const o = (v.byteOffset ?? 0) + (a.byteOffset ?? 0);
    return Array.from({ length: a.count }, (_, n) => Array.from({ length: w }, (_, c) => bin[fn](o + n * (v.byteStride ?? w * s) + c * s))); };
  const body = g.meshes[0].primitives[0], A = body.attributes;
  const pos = read(A.POSITION), nor = read(A.NORMAL), tan = read(A.TANGENT), uv = read(A.TEXCOORD_0), jnt = read(A.JOINTS_0), wgt = read(A.WEIGHTS_0);
  const idx = read(body.indices).map(r => r[0]);
  const names = g.skins[0].joints.map(j => g.nodes[j].name);

  // Joint heights from the bind pose.
  const bind = read(g.skins[0].inverseBindMatrices);
  const jointY = name => { const m = bind[names.indexOf(name)]; if (!m) throw Error(`${file}: no joint ${name}`);
    return -(m[4] * m[12] + m[5] * m[13] + m[6] * m[14]); };
  const hips = jointY('hips'), neck = jointY('neck'), thigh = jointY('thigh_l'), knee = jointY('calf_l');
  const arm = /^(upperarm|forearm|hand|thumb|index|middle|ring|pinky)/;
  const armShare = i => jnt[i].reduce((s, j, c) => s + (arm.test(names[j]) ? wgt[i][c] : 0), 0);
  const female = file.startsWith('female'), up = f => hips + f * (neck - hips);
  const bands = [[thigh - .45 * (thigh - knee), up(.18)]];
  if (female) bands.push([up(.46), up(.76)]);

  const chunks = [bin, Buffer.alloc((4 - bin.length % 4) % 4)];
  let size = chunks[0].length + chunks[1].length;
  const view = data => { g.bufferViews.push({ buffer: 0, byteOffset: size, byteLength: data.length });
    const pad = Buffer.alloc((4 - data.length % 4) % 4); chunks.push(data, pad); size += data.length + pad.length; return g.bufferViews.length - 1; };
  const put = (rows, type, componentType, extra = {}) => {
    const flat = rows.flat(), [, s] = READ[componentType], data = Buffer.alloc(flat.length * s);
    flat.forEach((x, i) => componentType === 5126 ? data.writeFloatLE(x, i * 4) : s === 2 ? data.writeUInt16LE(x, i * 2)
      : s === 4 ? data.writeUInt32LE(x, i * 4) : data.writeUInt8(x, i));
    return g.accessors.push({ bufferView: view(data), componentType, type, count: rows.length, ...extra }) - 1;
  };

  // Clip body triangles at the hem heights so edges are straight.
  const vertex = i => ({ p: pos[i], n: nor[i], t: tan[i], u: uv[i], w: new Map(jnt[i].map((j, c) => [j, wgt[i][c]]).filter(x => x[1] > 0)) });
  const mix = (a, b, f) => {
    const L = (x, y) => x.map((v, i) => v + (y[i] - v) * f), w = new Map();
    for (const [j, v] of a.w) w.set(j, v * (1 - f));
    for (const [j, v] of b.w) w.set(j, (w.get(j) ?? 0) + v * f);
    return { p: L(a.p, b.p), n: L(a.n, b.n), t: [...L(a.t.slice(0, 3), b.t.slice(0, 3)), a.t[3]], u: L(a.u, b.u), w };
  };
  const clip = (poly, limit, keepAbove) => poly.flatMap((a, i) => {
    const b = poly[(i + 1) % poly.length], ina = keepAbove ? a.p[1] >= limit : a.p[1] <= limit, inb = keepAbove ? b.p[1] >= limit : b.p[1] <= limit;
    const out = ina ? [a] : [];
    if (ina !== inb) out.push(mix(a, b, (limit - a.p[1]) / (b.p[1] - a.p[1])));
    return out;
  });
  const shell = [], kept = [];
  for (let t = 0; t < idx.length; t += 3) {
    const tri = idx.slice(t, t + 3), clothed = tri.every(i => armShare(i) < .35);
    let hidden = false;
    for (const [low, high] of clothed ? bands : []) {
      const poly = clip(clip(tri.map(vertex), low, true), high, false);
      for (let k = 1; k + 1 < poly.length; k++) shell.push(poly[0], poly[k], poly[k + 1]);
      // Skin well inside the garment is removed, so it cannot poke through.
      hidden ||= tri.every(i => pos[i][1] > low + INSET && pos[i][1] < high - INSET && armShare(i) < .1);
    }
    if (!hidden) kept.push(...tri);
  }
  if (!shell.length) throw Error(`${file}: base layer is empty`);

  const unit = v => { const l = Math.hypot(...v) || 1; return v.map(x => x / l); };
  const key = p => p.map(x => Math.round(x * 2e4)).join(), smooth = new Map(), unique = new Map(), verts = [], indices = [];
  for (const v of shell) { const k = key(v.p); smooth.set(k, unit(v.n).map((x, c) => x + (smooth.get(k)?.[c] ?? 0))); }
  for (const v of shell) {
    const k = key(v.p) + v.u.map(x => Math.round(x * 1e5)).join();
    if (!unique.has(k)) {
      const n = unit(smooth.get(key(v.p))), top = [...v.w].sort((a, b) => b[1] - a[1]).slice(0, 4), total = top.reduce((s, x) => s + x[1], 0);
      while (top.length < 4) top.push([0, 0]);
      unique.set(k, verts.push({ P: v.p.map((x, c) => Math.fround(x + n[c] * GAP)), N: n, T: [...unit(v.t.slice(0, 3)), v.t[3]], U: v.u,
        J: top.map(x => x[1] ? x[0] : 0), W: top.map(x => x[1] / total) }) - 1);
    }
    indices.push(unique.get(k));
  }
  // Relax the female top so it reads as stretched cloth. Hem vertices stay put.
  if (female) {
    const ids = verts.map(v => key(v.P)), near = new Map(), edges = new Map(), at = new Map(verts.map((v, i) => [ids[i], v.P]));
    for (let t = 0; t < indices.length; t += 3) for (let e = 0; e < 3; e++) {
      const a = ids[indices[t+e]], b = ids[indices[t+(e+1)%3]];
      if (a === b) continue;
      for (const [x, y] of [[a, b], [b, a]]) { if (!near.has(x)) near.set(x, new Set()); near.get(x).add(y); }
      const k = a < b ? a + '|' + b : b + '|' + a; edges.set(k, (edges.get(k) ?? 0) + 1);
    }
    const hem = new Set([...edges].filter(([, n]) => n === 1).flatMap(([k]) => k.split('|')));
    const free = [...near.keys()].filter(k => !hem.has(k) && at.get(k)[1] > up(.46) + INSET && at.get(k)[1] < up(.76) - INSET);
    for (let pass = 0; pass < 30; pass++) {
      const next = free.map(k => [k, [0,1,2].map(c => .4 * at.get(k)[c] + .6 * [...near.get(k)].reduce((sum, n) => sum + at.get(n)[c], 0) / near.get(k).size)]);
      next.forEach(([k, p]) => at.set(k, p));
    }
    // Where skin remains underneath, the fabric must not move, or the skin shows through.
    const used = new Set(kept), skinPts = pos.filter((p, i) => used.has(i) && p[1] > up(.46) - .05 && p[1] < up(.76) + .05);
    verts.forEach((v, i) => {
      const d = Math.sqrt(Math.min(...skinPts.map(p => (p[0]-v.P[0])**2 + (p[1]-v.P[1])**2 + (p[2]-v.P[2])**2)));
      const f = Math.max(0, Math.min(1, (d - .018) / .015)); // 0 = keep original, 1 = fully smoothed
      v.P = at.get(ids[i]).map((x, c) => Math.fround(v.P[c] + (x - v.P[c]) * f));
    });
    const sums = new Map();
    for (let t = 0; t < indices.length; t += 3) {
      const [a, b, c] = [0,1,2].map(e => verts[indices[t+e]].P);
      const u = b.map((x, k) => x - a[k]), w = c.map((x, k) => x - a[k]);
      const f = [u[1]*w[2]-u[2]*w[1], u[2]*w[0]-u[0]*w[2], u[0]*w[1]-u[1]*w[0]];
      for (let e = 0; e < 3; e++) { const k = ids[indices[t+e]]; sums.set(k, f.map((x, c) => x + (sums.get(k)?.[c] ?? 0))); }
    }
    verts.forEach((v, i) => v.N = unit(sums.get(ids[i]) ?? v.N));
  }
  const col = k => verts.map(v => v[k]);
  const bounds = { min: [0,1,2].map(c => Math.min(...verts.map(v => v.P[c]))), max: [0,1,2].map(c => Math.max(...verts.map(v => v.P[c]))) };
  body.indices = put(kept.map(i => [i]), 'SCALAR', pos.length > 65535 ? 5125 : 5123);

  const sampler = g.samplers.push({ magFilter: 9729, minFilter: 9987, wrapS: 10497, wrapT: 10497 }) - 1;
  const [c, n, m] = [color, bumps, orm].map(png => { g.images.push({ bufferView: view(png), mimeType: 'image/png' });
    return g.textures.push({ source: g.images.length - 1, sampler }) - 1; });
  const material = g.materials.push({ name: 'mat_trousers', doubleSided: true, normalTexture: { index: n },
    pbrMetallicRoughness: { baseColorTexture: { index: c }, metallicRoughnessTexture: { index: m }, metallicFactor: 0, roughnessFactor: 1 } }) - 1;
  g.meshes.push({ name: 'base_layer', primitives: [{ material, indices: put(indices.map(i => [i]), 'SCALAR', verts.length > 65535 ? 5125 : 5123),
    attributes: { POSITION: put(col('P'), 'VEC3', 5126, bounds), NORMAL: put(col('N'), 'VEC3', 5126), TANGENT: put(col('T'), 'VEC4', 5126),
      TEXCOORD_0: put(col('U'), 'VEC2', 5126), JOINTS_0: put(col('J'), 'VEC4', 5121), WEIGHTS_0: put(col('W'), 'VEC4', 5126) } }] });
  g.scenes[g.scene ?? 0].nodes.push(g.nodes.push({ name: 'base_layer', mesh: g.meshes.length - 1, skin: 0 }) - 1);

  const out = Buffer.concat(chunks);
  g.buffers[0].byteLength = out.length;
  let json = Buffer.from(JSON.stringify(g));
  json = Buffer.concat([json, Buffer.alloc((4 - json.length % 4) % 4, 0x20)]);
  const head = Buffer.alloc(20), tail = Buffer.alloc(8);
  [0x46546c67, 2, 28 + json.length + out.length, json.length, 0x4e4f534a].forEach((v, i) => head.writeUInt32LE(v, i * 4));
  tail.writeUInt32LE(out.length, 0); tail.writeUInt32LE(0x004e4942, 4);
  writeFileSync(`${dir}/${file}`, Buffer.concat([head, json, tail, out]));
  console.log(`${file}: base layer ${indices.length / 3} triangles, ${(idx.length - kept.length) / 3} hidden skin triangles removed, ${out.length} bytes`);
}
