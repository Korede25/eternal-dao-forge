// Stage 3E (part 1): embedded mat_skin textures from the CC0 MakeHuman system skins.
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
const sharp = createRequire(import.meta.url)('sharp');
const [dir, skinsDir] = process.argv.slice(2);
const SIZE = 1024;
const all = readdirSync(skinsDir, { recursive: true }).map(String);

async function textures(sex) {
  const name = `young_asian_${sex}`;
  const mhmat = all.find(f => f.endsWith(`${name}.mhmat`));
  if (!mhmat) throw Error(`no ${name}.mhmat; found: ${all.filter(f => f.endsWith('.mhmat')).join(', ')}`);
  const wanted = /^diffuseTexture\s+(\S+)/m.exec(readFileSync(`${skinsDir}/${mhmat}`, 'utf8'))?.[1];
  const found = wanted && all.find(f => f.endsWith(wanted.split('/').pop()));
  if (!found) throw Error(`diffuse texture for ${name} not found (${wanted})`);
  const image = sharp(`${skinsDir}/${found}`).resize(SIZE, SIZE, { fit: 'fill' }).removeAlpha();
  const color = await image.clone().jpeg({ quality: 86 }).toBuffer();
  // Gentle surface detail: slopes of the skin's brightness become the normal map.
  const gray = await image.clone().greyscale().blur(0.6).raw().toBuffer({ resolveWithObject: true });
  const step = gray.info.channels, h = (x, y) => gray.data[(Math.min(SIZE-1, Math.max(0, y)) * SIZE + Math.min(SIZE-1, Math.max(0, x))) * step] / 255;
  const normal = Buffer.alloc(SIZE * SIZE * 3);
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
    const clamp = v => Math.max(-.25, Math.min(.25, v));
    const n = [clamp((h(x-1, y) - h(x+1, y)) * 1.5), clamp((h(x, y+1) - h(x, y-1)) * 1.5), 1], l = Math.hypot(...n);
    n.forEach((v, c) => normal[(y * SIZE + x) * 3 + c] = Math.round((v / l * .5 + .5) * 255));
  }
  const png = raw => sharp(raw, { raw: { width: SIZE, height: SIZE, channels: 3 } }).jpeg({ quality: 88 }).toBuffer();
  // One small packed map: red = occlusion, green = roughness, blue = metallic.
  const orm = await sharp({ create: { width: 64, height: 64, channels: 3, background: { r: 255, g: 148, b: 0 } } }).png().toBuffer();
  return [[color, 'image/jpeg'], [await png(normal), 'image/jpeg'], [orm, 'image/png']];
}

const skins = { male: await textures('male'), female: await textures('female') };
for (const file of readdirSync(dir).filter(f => f.endsWith('.glb'))) {
  const buf = readFileSync(`${dir}/${file}`), len = buf.readUInt32LE(12);
  const g = JSON.parse(buf.subarray(20, 20 + len).toString('utf8'));
  const bin = buf.subarray(28 + len, 28 + len + buf.readUInt32LE(20 + len));
  const chunks = [bin, Buffer.alloc((4 - bin.length % 4) % 4)];
  let size = chunks[0].length + chunks[1].length;
  g.images = []; g.textures = []; g.samplers = [{ magFilter: 9729, minFilter: 9987 }];
  for (const [data, mimeType] of skins[file.startsWith('female') ? 'female' : 'male']) {
    g.bufferViews.push({ buffer: 0, byteOffset: size, byteLength: data.length });
    const pad = Buffer.alloc((4 - data.length % 4) % 4);
    chunks.push(data, pad); size += data.length + pad.length;
    g.images.push({ bufferView: g.bufferViews.length - 1, mimeType });
    g.textures.push({ source: g.images.length - 1, sampler: 0 });
  }
  g.materials = [{ name: 'mat_skin', normalTexture: { index: 1 }, occlusionTexture: { index: 2 },
    pbrMetallicRoughness: { baseColorTexture: { index: 0 }, baseColorFactor: [1,1,1,1], metallicRoughnessTexture: { index: 2 }, metallicFactor: 1, roughnessFactor: 1 } }];
  g.meshes.forEach(m => m.primitives.forEach(p => p.material = 0));
  const out = Buffer.concat(chunks);
  g.buffers[0].byteLength = out.length;
  let json = Buffer.from(JSON.stringify(g));
  json = Buffer.concat([json, Buffer.alloc((4 - json.length % 4) % 4, 0x20)]);
  const top = Buffer.alloc(20), tail = Buffer.alloc(8);
  [0x46546c67, 2, 28 + json.length + out.length, json.length, 0x4e4f534a].forEach((v, i) => top.writeUInt32LE(v, i * 4));
  tail.writeUInt32LE(out.length, 0); tail.writeUInt32LE(0x004e4942, 4);
  writeFileSync(`${dir}/${file}`, Buffer.concat([top, json, tail, out]));
  console.log(`${file}: mat_skin added, file now ${28 + json.length + out.length} bytes`);
}
