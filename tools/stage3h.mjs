// Stage 3H: smaller files. Drops unused data, halves the skin normal map and stores weights as 16-bit.
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
const sharp = createRequire(import.meta.url)('sharp');
const dir = process.argv[2];

for (const file of readdirSync(dir).filter(f => f.endsWith('.glb'))) {
  const buf = readFileSync(`${dir}/${file}`), len = buf.readUInt32LE(12);
  const g = JSON.parse(buf.subarray(20, 20 + len).toString('utf8'));
  const bin = buf.subarray(28 + len, 28 + len + buf.readUInt32LE(20 + len));
  const slice = i => { const v = g.bufferViews[i], o = v.byteOffset ?? 0; return bin.subarray(o, o + v.byteLength); };
  const replaced = new Map(); // bufferView -> new bytes

  const skinNormal = g.materials.find(m => m.name === 'mat_skin')?.normalTexture;
  if (skinNormal) {
    const image = g.images[g.textures[skinNormal.index].source];
    replaced.set(image.bufferView, await sharp(slice(image.bufferView)).resize(512, 512).jpeg({ quality: 88 }).toBuffer());
  }

  for (const p of g.meshes.flatMap(m => m.primitives)) {
    const a = g.accessors[p.attributes.WEIGHTS_0];
    if (!a || a.componentType !== 5126) continue;
    const v = g.bufferViews[a.bufferView], data = slice(a.bufferView), out = Buffer.alloc(a.count * 8);
    for (let n = 0; n < a.count; n++) {
      const w = [0,1,2,3].map(c => data.readFloatLE((a.byteOffset ?? 0) + n * (v.byteStride ?? 16) + c * 4));
      const q = w.map(x => Math.round(x * 65535));
      q[q.indexOf(Math.max(...q))] += 65535 - q.reduce((s, x) => s + x, 0); // must total exactly 1
      q.forEach((x, c) => out.writeUInt16LE(x, n * 8 + c * 2));
    }
    g.bufferViews.push({ buffer: 0, byteLength: out.length, target: 34962 });
    replaced.set(g.bufferViews.length - 1, out);
    p.attributes.WEIGHTS_0 = g.accessors.push({ bufferView: g.bufferViews.length - 1, componentType: 5123, normalized: true, type: 'VEC4', count: a.count }) - 1;
  }

  // Keep only accessors and buffer views that something still points to.
  const accessors = [], accessorAt = new Map(), views = [], viewAt = new Map(), chunks = [];
  let size = 0;
  const view = i => {
    if (!viewAt.has(i)) {
      const data = replaced.get(i) ?? slice(i), pad = Buffer.alloc((4 - data.length % 4) % 4);
      viewAt.set(i, views.push({ ...g.bufferViews[i], byteOffset: size, byteLength: data.length }) - 1);
      chunks.push(data, pad); size += data.length + pad.length;
    }
    return viewAt.get(i);
  };
  const accessor = i => {
    if (!accessorAt.has(i)) {
      const a = structuredClone(g.accessors[i]);
      if (a.bufferView !== undefined) a.bufferView = view(a.bufferView);
      if (a.sparse) for (const part of [a.sparse.indices, a.sparse.values]) part.bufferView = view(part.bufferView);
      accessorAt.set(i, accessors.push(a) - 1);
    }
    return accessorAt.get(i);
  };
  for (const p of g.meshes.flatMap(m => m.primitives)) {
    if (p.indices !== undefined) p.indices = accessor(p.indices);
    for (const set of [p.attributes, ...(p.targets ?? [])]) for (const k in set) set[k] = accessor(set[k]);
  }
  for (const s of g.skins) if (s.inverseBindMatrices !== undefined) s.inverseBindMatrices = accessor(s.inverseBindMatrices);
  for (const s of (g.animations ?? []).flatMap(a => a.samplers)) { s.input = accessor(s.input); s.output = accessor(s.output); }
  for (const image of g.images ?? []) image.bufferView = view(image.bufferView);
  g.accessors = accessors; g.bufferViews = views;

  const out = Buffer.concat(chunks);
  g.buffers = [{ byteLength: out.length }];
  let json = Buffer.from(JSON.stringify(g));
  json = Buffer.concat([json, Buffer.alloc((4 - json.length % 4) % 4, 0x20)]);
  const head = Buffer.alloc(20), tail = Buffer.alloc(8), total = 28 + json.length + out.length;
  [0x46546c67, 2, total, json.length, 0x4e4f534a].forEach((v, i) => head.writeUInt32LE(v, i * 4));
  tail.writeUInt32LE(out.length, 0); tail.writeUInt32LE(0x004e4942, 4);
  writeFileSync(`${dir}/${file}`, Buffer.concat([head, json, tail, out]));
  console.log(`${file}: ${buf.length} -> ${total} bytes (${Math.round((1 - total / buf.length) * 100)}% smaller)`);
}
