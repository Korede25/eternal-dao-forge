// Stage 3A diagnostic. Reads GLBs, never edits them, always exits 0.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';

// Confirmed NEXT_GEN_CHARACTER limits (AI Studio report). Other rules come from contract.json.
const L = { triWarn: 36000, triFail: 55000, prims: 24, mats: 20, vram: 48 * 1048576 };
// Tolerances are Forge choices, not contract values.
const TOL = { pos: 0.001, quat: 0.001, weight: 0.01, feet: 0.005, bind: 0.001 };
const SUPPORTED = ['clearcoat','sheen','unlit','ior','specular','emissive_strength','transmission','volume']
  .map(x => 'KHR_materials_' + x).concat('KHR_texture_transform', 'KHR_lights_punctual');
const COMPRESSED = ['KHR_draco_mesh_compression','EXT_meshopt_compression','KHR_texture_basisu','EXT_texture_webp'];
const WIDTH = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
const TYPES = { 5120: ['readInt8',1,127], 5121: ['readUInt8',1,255], 5122: ['readInt16LE',2,32767],
  5123: ['readUInt16LE',2,65535], 5125: ['readUInt32LE',4,1], 5126: ['readFloatLE',4,1] };

const mul = (a, b) => a.map((_, i) => [0,1,2,3].reduce((s, k) => s + a[k*4 + i%4] * b[(i>>2)*4 + k], 0));
function local(n) {
  if (n.matrix) return n.matrix;
  const [x,y,z,w] = n.rotation ?? [0,0,0,1], [a,b,c] = n.scale ?? [1,1,1], t = n.translation ?? [0,0,0];
  return [(1-2*(y*y+z*z))*a, 2*(x*y+z*w)*a, 2*(x*z-y*w)*a, 0,
          2*(x*y-z*w)*b, (1-2*(x*x+z*z))*b, 2*(y*z+x*w)*b, 0,
          2*(x*z+y*w)*c, 2*(y*z-x*w)*c, (1-2*(x*x+y*y))*c, 0, t[0], t[1], t[2], 1];
}
function imageSize(b) {
  if (b.length > 24 && b.readUInt32BE(0) === 0x89504e47) return [b.readUInt32BE(16), b.readUInt32BE(20)];
  if (b[0] === 0xff && b[1] === 0xd8)
    for (let i = 2; i + 9 < b.length; i += 2 + b.readUInt16BE(i + 2))
      if (b[i+1] >= 0xc0 && b[i+1] <= 0xc2) return [b.readUInt16BE(i+7), b.readUInt16BE(i+5)];
  return null;
}

function check(buf, C, add) {
  if (buf.readUInt32LE(0) !== 0x46546c67 || buf.readUInt32LE(4) !== 2 || buf.readUInt32LE(8) !== buf.length)
    return add('FAIL', 'container', 'not a valid GLB 2.0 header');
  const len = buf.readUInt32LE(12), g = JSON.parse(buf.subarray(20, 20 + len).toString('utf8'));
  const bin = buf.length >= 28 + len ? buf.subarray(28 + len, 28 + len + buf.readUInt32LE(20 + len)) : null;
  const nodes = g.nodes ?? [], views = g.bufferViews ?? [], acc = g.accessors ?? [];
  const dataUri = u => /^data:[^,]*;base64,/.test(u) ? Buffer.from(u.slice(u.indexOf(',') + 1), 'base64') : null;
  const buffers = (g.buffers ?? []).map((b, i) => b.uri === undefined ? (i === 0 ? bin : null) : dataUri(b.uri));
  const viewData = vi => {
    const v = views[vi], src = buffers[v?.buffer];
    if (!v || !src) throw Error('buffer data source is unsupported or missing');
    const start = v.byteOffset ?? 0;
    if (start + v.byteLength > src.length) throw Error('bufferView runs past its data');
    return src.subarray(start, start + v.byteLength);
  };
  const rule = (ok, id, msg, bad = 'FAIL') => add(ok ? 'PASS' : bad, id, msg);

  function values(vi, offset, n, width, type, stride, normalized) {
    const [fn, size, max] = TYPES[type], data = viewData(vi), out = [];
    const start = offset ?? 0, step = stride ?? views[vi].byteStride ?? size * width;
    if (n && start + (n - 1) * step + size * width > data.length) throw Error('accessor runs past its bufferView');
    for (let i = 0; i < n; i++) for (let k = 0; k < width; k++) {
      const x = data[fn](start + i * step + k * size);
      out.push(normalized ? Math.max(x / max, -1) : x);
    }
    return out;
  }
  function decode(i) {
    const a = acc[i], w = WIDTH[a.type];
    const out = a.bufferView === undefined ? new Array(a.count * w).fill(0)
      : values(a.bufferView, a.byteOffset, a.count, w, a.componentType, undefined, a.normalized);
    if (a.sparse) {
      const s = a.sparse, size = TYPES[s.indices.componentType][1];
      const ids = values(s.indices.bufferView, s.indices.byteOffset, s.count, 1, s.indices.componentType, size);
      const vals = values(s.values.bufferView, s.values.byteOffset, s.count, w, a.componentType,
        TYPES[a.componentType][1] * w, a.normalized);
      ids.forEach((id, j) => { for (let k = 0; k < w; k++) out[id*w+k] = vals[j*w+k]; });
    }
    return out;
  }

  const cache = new Map();
  function read(i) {
    if (!cache.has(i)) {
      try {
        const out = decode(i);
        if (out.some(x => !Number.isFinite(x))) throw Error('non-finite values');
        cache.set(i, out);
      } catch (e) { cache.set(i, null); add('NOT VERIFIED', `data accessor ${i}`, e.message); }
    }
    return cache.get(i);
  }

  rule(g.asset?.version === '2.0', 'version', 'asset.version is 2.0');
  rule(![...g.buffers ?? [], ...g.images ?? []].some(x => x.uri && !x.uri.startsWith('data:')), 'self-contained', 'no external files');
  const badExt = [...new Set([...(g.extensionsRequired ?? []).filter(e => !SUPPORTED.includes(e)),
    ...(g.extensionsUsed ?? []).filter(e => COMPRESSED.includes(e))])];
  rule(!badExt.length, 'extensions', badExt.join(', ') || 'no unsupported extensions');

  // Skeleton, sockets, bind pose
  const parent = {};
  nodes.forEach((n, i) => (n.children ?? []).forEach(c => parent[c] = i));
  const find = name => nodes.findIndex(n => n.name === name);
  const skin = g.skins?.[0], joints = skin?.joints ?? [];
  const world = i => i in parent ? mul(world(parent[i]), local(nodes[i])) : local(nodes[i]);
  rule(skin, 'skin', 'skin present');
  add('PASS', 'joint-count', `${joints.length} joints (information only)`);
  const HAND = ['l','r'].flatMap(x => ['thumb','index','middle','ring'].flatMap(f => [
    { name: `${f}_1_${x}`, parent: `hand_${x}` }, { name: `${f}_2_${x}`, parent: `${f}_1_${x}` }]));
  for (const [kind, list] of [['core', C.coreJoints20], ['hand', HAND]]) {
    let good = 0, absent = 0;
    for (const j of list) {
      const i = find(j.name), p = nodes[parent[i]]?.name ?? null, id = `${kind} joint ${j.name}`;
      if (i < 0 || !joints.includes(i)) { absent++; add('FAIL', id, 'missing from skin'); }
      else { if (p === j.parent) good++; rule(p === j.parent, id, `parent ${p}, expected ${j.parent}`); }
    }
    rule(good === list.length, `${kind} joints total`, `${good}/${list.length} correct, ${absent} missing`);
  }
  add('NOT VERIFIED', 'socket-orientation', 'bone local axes unconfirmed; inspect attachments in the game');
  for (const s of C.sockets12) {
    const id = s.socketName, i = find(id), n = nodes[i];
    if (!n) { add('FAIL', id, 'missing'); continue; }
    const p = nodes[parent[i]]?.name ?? 'none';
    rule(p === s.parentBone, `${id} parent`, `${p}, expected ${s.parentBone}`);
    rule(!joints.includes(i) && n.mesh === undefined, `${id} type`, 'must be an empty node');
    if (n.matrix) { add('NOT VERIFIED', `${id} transform`, 'stored as a matrix'); continue; }
    const t = n.translation ?? [0,0,0], q = n.rotation ?? [0,0,0,1];
    rule(t.every((v, k) => Math.abs(v - s.position[k]) <= TOL.pos), `${id} position`, `[${t}], expected [${s.position}]`);
    const dot = q.reduce((a, v, k) => a + v * s.rotation[k], 0);
    rule(1 - Math.abs(dot) <= TOL.quat, `${id} rotation`, `[${q}], expected [${s.rotation}]`);
    rule((n.scale ?? [1,1,1]).every(v => Math.abs(v - 1) <= TOL.pos), `${id} scale`, 'expected 1 (not in contract)', 'WARNING');
  }
  const identity = [1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1];
  const skinMatrices = sk => {
    if (!sk?.joints?.every(j => nodes[j])) return null;
    const m = sk.inverseBindMatrices === undefined ? null : read(sk.inverseBindMatrices);
    if (sk.inverseBindMatrices !== undefined && (!m || m.length < sk.joints.length * 16)) return null;
    return sk.joints.map((j, k) => mul(world(j), m ? m.slice(k*16, k*16+16) : identity));
  };
  const skinned = nodes.filter(n => n.mesh !== undefined && n.skin !== undefined);
  if (!skinned.length) add('NOT VERIFIED', 'bind-pose', 'no skinned mesh node');
  for (const n of skinned) {
    const id = `bind-pose ${n.name ?? 'mesh ' + n.mesh}`, m = skinMatrices(g.skins?.[n.skin]);
    if (!m) { add('NOT VERIFIED', id, 'skin transforms cannot be calculated'); continue; }
    const target = world(nodes.indexOf(n));
    const off = m.filter(x => x.some((v, k) => Math.abs(v - target[k]) > TOL.bind)).length;
    rule(!off, id, `${off} joints differ from the mesh node world transform`, 'WARNING');
  }

  // Geometry
  let tris = 0, verts = 0, prims = 0, badCount = 0, noTris = 0, unreadW = 0, unreadT = 0, checkedW = 0;
  const missing = new Set();
  let badW = 0, extra = 0, badJ = 0, badT = 0, mapped = 0, supplied = 0;
  for (const [mi, mesh] of (g.meshes ?? []).entries()) for (const [pi, p] of mesh.primitives.entries()) {
    const where = `mesh "${mesh.name ?? mi}" primitive ${pi}`;
    const mat = g.materials?.[p.material];
    if (p.material !== undefined && !mat) add('FAIL', where, `invalid material index ${p.material}`);
    if (mat && (mat.normalTexture || mat.extensions?.KHR_materials_clearcoat?.clearcoatNormalTexture)) {
      const has = p.attributes.TANGENT !== undefined;
      if (has) mapped++;
      rule(has, `tangents ${where}`, `material "${mat.name ?? p.material}" has a normal map; TANGENT ${has ? 'present' : 'missing'}`);
    }
    const a = p.attributes;
    prims++;
    C.geometryLimits.requiredVertexAttributes.filter(k => k !== 'TANGENT' && !(k in a)).forEach(k => missing.add(k));
    if (a.JOINTS_1 !== undefined || a.WEIGHTS_1 !== undefined) extra++;
    const count = acc[a.POSITION]?.count;
    for (const k of ['POSITION','NORMAL','TEXCOORD_0','JOINTS_0','WEIGHTS_0','TANGENT']) {
      if (a[k] === undefined || (count !== undefined && acc[a[k]]?.count === count)) continue;
      badCount++;
      add('FAIL', `count ${where} ${k}`, `${acc[a[k]]?.count ?? 'invalid accessor'}, POSITION has ${count ?? 'none'}`);
    }
    if (count === undefined) { noTris++; continue; }
    verts += count;
    const corners = acc[p.indices ?? a.POSITION]?.count;
    if (corners === undefined) { noTris++; add('FAIL', where, 'invalid indices accessor'); }
    else tris += Math.floor(corners / 3);
    if ((p.mode ?? 4) !== 4) add('WARNING', 'primitive-mode', 'non-triangle-list primitive; triangle count unreliable');
    if (a.WEIGHTS_0 !== undefined && a.JOINTS_0 !== undefined) {
      const w = read(a.WEIGHTS_0), j = read(a.JOINTS_0);
      const ok = w?.length === count * 4 && j?.length === count * 4;
      if (ok) checkedW++; else unreadW++;
      for (let v = 0; ok && v < count; v++) {
        const q = w.slice(v*4, v*4+4);
        if (q.some(x => x < 0) || Math.abs(q.reduce((s, x) => s + x, 0) - 1) > TOL.weight) badW++;
        if (q.some((x, k) => x > 0 && j[v*4+k] >= joints.length)) badJ++;
      }
    }
    if (a.TANGENT !== undefined) {
      let t = read(a.TANGENT);
      if (t?.length === count * 4) supplied++; else { unreadT++; t = []; }
      for (let v = 0; v < t.length; v += 4)
        if (!(Math.abs(Math.hypot(t[v], t[v+1], t[v+2]) - 1) < 0.01) || Math.abs(t[v+3]) !== 1) badT++;
    }
  }
  rule(prims > 0, 'mesh', `${prims} primitives, ${verts} vertices`);
  rule(prims <= L.prims, 'primitive-limit', `${prims} of ${L.prims}`);
  if (tris > L.triFail) add('FAIL', 'triangles', `${tris}, over ${L.triFail}`);
  else if (noTris) add('NOT VERIFIED', 'triangles', `${noTris} primitives could not be counted`);
  else rule(tris <= L.triWarn, 'triangles', `${tris}, warning above ${L.triWarn}`, 'WARNING');
  rule(!missing.size, 'attributes', missing.size ? `missing ${[...missing]}` : 'all required present');
  if (!badCount && prims) add('PASS', 'attribute-counts', 'attribute counts match POSITION');
  rule(!extra, 'influences', `${extra} primitives use more than 4`);
  if (missing.has('WEIGHTS_0') || missing.has('JOINTS_0')) add('NOT VERIFIED', 'weights', 'weights or joints missing');
  else if (!badW && !badJ && (unreadW || !checkedW)) add('NOT VERIFIED', 'weights', 'weight data could not be read');
  else rule(!badW && !badJ, 'weights', `${badW} not normalised or negative, ${badJ} bad joint indices`);
  if (unreadT) add('NOT VERIFIED', 'tangent-data', `${unreadT} tangent sets could not be read`);
  if (supplied) rule(!badT, 'tangent-values', `${badT} non-unit or bad handedness in supplied tangents`);
  if (mapped) add('NOT VERIFIED', 'mikktspace', `${mapped} normal-mapped primitives have tangents; the algorithm cannot be proven from values`);

  // World-space bounds at rest, computed the way glTF draws: skinned vertices follow joints, others follow their node.
  let minY = Infinity, maxY = -Infinity, unsure = '';
  const inScene = new Set(), visit = i => { inScene.add(i); (nodes[i]?.children ?? []).forEach(visit); };
  const scene = g.scenes?.[g.scene ?? 0];
  if (scene) (scene.nodes ?? []).forEach(visit); else nodes.forEach((_, i) => inScene.add(i));
  for (const i of inScene) {
    const n = nodes[i], mesh = g.meshes?.[n?.mesh];
    if (!mesh) continue;
    if ((n.weights ?? mesh.weights ?? []).some(x => x !== 0)) unsure = 'non-zero default morph weights';
    const rigid = world(i), mats = n.skin === undefined ? null : skinMatrices(g.skins?.[n.skin]);
    if (n.skin !== undefined && !mats) { unsure = 'skin transforms unavailable'; continue; }
    for (const p of mesh.primitives) {
      const a = p.attributes, v = a.POSITION === undefined ? null : read(a.POSITION);
      const j = mats && a.JOINTS_0 !== undefined ? read(a.JOINTS_0) : null;
      const w = mats && a.WEIGHTS_0 !== undefined ? read(a.WEIGHTS_0) : null;
      if (!v || (mats && (j?.length !== v.length / 3 * 4 || w?.length !== v.length / 3 * 4))) { unsure = 'vertex data unavailable'; continue; }
      for (let k = 0; k < v.length / 3; k++) {
        const y = m => m[1]*v[k*3] + m[5]*v[k*3+1] + m[9]*v[k*3+2] + m[13];
        let out = mats ? 0 : y(rigid), total = 0;
        for (let c = 0; mats && c < 4; c++) {
          const weight = w[k*4+c], m = mats[j[k*4+c]];
          if (!weight) continue;
          if (!m) { unsure = 'invalid joint index'; continue; }
          out += weight * y(m); total += weight;
        }
        if (mats && Math.abs(total - 1) > TOL.weight) unsure = 'weights are not normalised';
        minY = Math.min(minY, out); maxY = Math.max(maxY, out);
      }
    }
  }
  if (!unsure && !(maxY >= minY)) unsure = 'no mesh in the scene';
  if (unsure) { add('NOT VERIFIED', 'feet', unsure); add('NOT VERIFIED', 'height', unsure); }
  else {
    rule(Math.abs(minY) <= TOL.feet, 'feet', `lowest vertex world Y=${minY.toFixed(3)}`);
    const h = maxY - minY;
    rule(h >= 1.5 && h <= 2.05, 'height', `${h.toFixed(3)} m; 1.50-2.05 is from your brief, not contract.json`, 'WARNING');
  }

  // Face test (Forge heuristic): 90% of movement on vertices weighted to head or its children.
  const head = find('head'), underHead = i => i === head || (i in parent && underHead(parent[i]));
  const found = new Map();
  for (const [mi, mesh] of (g.meshes ?? []).entries()) {
    const ni = nodes.findIndex(n => n.mesh === mi), sk = g.skins?.[nodes[ni]?.skin];
    const here = new Map();
    for (const p of mesh.primitives) (p.targets ?? []).forEach((target, k) => {
      const name = mesh.extras?.targetNames?.[k];
      if (!name) return;
      const t = here.get(name) ?? { total: 0, face: 0, unknown: false };
      here.set(name, t);
      if (target.POSITION === undefined) return;
      const d = read(target.POSITION);
      if (!d) { t.unread = true; return; }
      const skinned = sk && p.attributes.JOINTS_0 !== undefined && p.attributes.WEIGHTS_0 !== undefined;
      const j = skinned && read(p.attributes.JOINTS_0), w = skinned && read(p.attributes.WEIGHTS_0);
      if (skinned && (!j || !w)) t.unknown = true;
      for (let v = 0; v < d.length / 3; v++) {
        const move = Math.hypot(d[v*3], d[v*3+1], d[v*3+2]);
        if (move <= 1e-5) continue;
        t.total += move;
        if (head < 0 || ni < 0) t.unknown = true;
        else if (skinned && j && w) {
          let share = 0;
          for (let c = 0; c < 4; c++) if (underHead(sk.joints[j[v*4+c]])) share += w[v*4+c];
          if (share >= 0.5) t.face += move;
        } else if (underHead(ni)) t.face += move;
      }
    });
    for (const [name, t] of here) {
      if (!found.has(name)) found.set(name, []);
      const face = t.total > 0 && !t.unknown && t.face / t.total >= 0.9;
      const note = !t.total ? 'no movement' : t.unknown ? 'face region unknown' : `${Math.round(100 * t.face / t.total)}% on face`;
      found.get(name).push({ unread: t.unread, face, moves: t.total > 0, text: `mesh "${mesh.name ?? mi}" (${note})` });
    }
  }
  for (const name of C.morphTargets.exactNames) {
    const hits = found.get(name) ?? [], id = `morph ${name}`;
    const moving = hits.filter(h => h.moves), list = hits.map(h => h.text).join('; ');
    if (!hits.length) add('FAIL', id, 'missing');
    else if (hits.some(h => h.unread)) add('NOT VERIFIED', id, 'morph data could not be read');
    else if (!moving.length) add('FAIL', id, `no vertex movement: ${list}`);
    else if (moving.every(h => h.face)) add('PASS', id, list);
    else add('NOT VERIFIED', id, `not confirmed as facial: ${list}`);
  }

  // Size and fold-over test at full weight (thresholds are Forge choices).
  for (const [mi, mesh] of (g.meshes ?? []).entries()) for (const p of mesh.primitives) (p.targets ?? []).forEach((target, k) => {
    const name = mesh.extras?.targetNames?.[k] ?? k, v = read(p.attributes.POSITION), d = read(target.POSITION);
    const idx = p.indices === undefined ? null : read(p.indices);
    if (!v || !d || (p.indices !== undefined && !idx)) return add('NOT VERIFIED', `distortion ${name}`, 'data unavailable');
    let max = 0, flipped = 0;
    for (let i = 0; i < d.length; i += 3) max = Math.max(max, Math.hypot(d[i], d[i+1], d[i+2]));
    const count = idx ? idx.length : v.length / 3;
    for (let t = 0; t + 2 < count; t += 3) {
      const ids = [0,1,2].map(c => idx ? idx[t+c] : t+c);
      if (ids.every(i => !d[i*3] && !d[i*3+1] && !d[i*3+2])) continue;
      const normal = w => { const [a, b, c] = ids.map(i => [0,1,2].map(x => v[i*3+x] + w * d[i*3+x]));
        const e = b.map((x, i) => x - a[i]), f = c.map((x, i) => x - a[i]);
        return [e[1]*f[2]-e[2]*f[1], e[2]*f[0]-e[0]*f[2], e[0]*f[1]-e[1]*f[0]]; };
      if (normal(0).reduce((sum, x, i) => sum + x * normal(1)[i], 0) < 0) flipped++;
    }
    rule(max <= 0.04 && !flipped, `distortion ${name}`, `largest move ${(max*1000).toFixed(1)} mm, ${flipped} triangles flipped`, 'WARNING');
  });

  // Materials and textures. Shared images are counted once.
  const sizes = (g.images ?? []).map((img, i) => {
    let s = null;
    try { s = imageSize(img.uri ? dataUri(img.uri) : viewData(img.bufferView)); } catch {}
    if (!s) add('NOT VERIFIED', `image ${i}`, 'not an embedded PNG/JPEG in a buffer view');
    return s;
  });
  const vram = sizes.reduce((t, s) => t + (s ? s[0] * s[1] * 16 / 3 : 0), 0);
  const info = `${(vram / 1048576).toFixed(1)} MiB estimated as RGBA8 with mipmaps`;
  if (vram > L.vram) add('FAIL', 'vram', info);
  else add(sizes.includes(null) ? 'NOT VERIFIED' : 'PASS', 'vram', info);
  const mats = g.materials ?? [];
  rule(mats.length > 0 && mats.length <= L.mats, 'material-count', `${mats.length}, need 1-${L.mats}`);
  const refs = (o, path = '') => Object.entries(o ?? {}).flatMap(([k, v]) =>
    !v || typeof v !== 'object' || k === 'extras' ? []
      : /Texture$/.test(k) ? [[path + k, v]] : refs(v, `${path}${k}.`));
  const sizeOf = t => sizes[g.textures?.[t?.index]?.source];
  for (const [i, m] of mats.entries()) for (const [ch, t] of refs(m)) {
    const ok = g.textures?.[t.index] && g.images?.[g.textures[t.index].source];
    rule(ok, `texture-ref ${m.name ?? i} ${ch}`, ok ? 'resolves to an image' : 'broken or unsupported texture reference');
  }
  for (const want of C.materials) {
    const matches = mats.filter(x => x.name === want.name);
    if (!matches.length) { add('NOT VERIFIED', want.name, 'absent; not confirmed whether this character type needs it'); continue; }
    for (const m of matches) for (const ch of want.requiredChannels) {
      const t = m[ch] ?? m.pbrMetallicRoughness?.[ch];
      if (!t) { add('FAIL', `${want.name} ${ch}`, 'required channel missing'); continue; }
      const s = sizeOf(t);
      if (!s) add('NOT VERIFIED', `${want.name} ${ch}`, 'size unreadable');
      else rule(Math.max(...s) <= want.maxTextureSizePx, `${want.name} ${ch}`, `${s[0]}x${s[1]}, max ${want.maxTextureSizePx}`);
    }
  }
  rule(buf.length <= C.fileSizeLimits.recommendedBinaryGlbSizeBytes, 'file-size', `${buf.length} bytes (recommendation)`, 'WARNING');

  // Plays a clip on the real skeleton and skin. Thresholds are Forge choices, not contract rules.
  function playback(clip, id, want) {
    const tracks = clip.channels.map(c => ({ c, t: read(clip.samplers[c.sampler].input), v: read(clip.samplers[c.sampler].output) }));
    const times = [...new Set(tracks.flatMap(k => k.t))].sort((a, b) => a - b), seconds = times.at(-1) - times[0];
    rule(seconds > 0.2 && seconds < 10, `${id} duration`, `${seconds.toFixed(2)} s (range is a Forge choice)`, 'WARNING');
    const bad = tracks.filter(k => !nodes[k.c.target.node] || k.c.target.path === 'scale' || k.t.some((x, i) => i && x <= k.t[i-1])
      || (k.c.target.path === 'rotation' && k.t.some((_, i) => Math.abs(Math.hypot(...k.v.slice(i*4, i*4+4)) - 1) > 0.01)));
    rule(!bad.length, `${id} channels`, `${tracks.length} channels, ${bad.length} invalid`);
    let jump = 0;
    for (const k of tracks) if (k.c.target.path === 'rotation') for (let i = 1; i < k.t.length; i++) {
      const d = Math.abs([0,1,2,3].reduce((a, x) => a + k.v[i*4+x] * k.v[(i-1)*4+x], 0));
      jump = Math.max(jump, 2 * Math.acos(Math.min(1, d)) * 180 / Math.PI);
    }
    rule(jump <= 35, `${id} snapping`, `largest step between keys ${jump.toFixed(1)} degrees`, 'WARNING');
    const saved = nodes.map(n => ({ ...n })), feet = ['foot_l', 'foot_r'].map(find), rootAt = [], footAt = [];
    let lowest = Infinity;
    for (const time of times) {
      for (const { c, t, v } of tracks) {
        const w = v.length / t.length;
        let i = t.findIndex(x => x >= time); if (i < 0) i = t.length - 1;
        const a = Math.max(0, i - 1), f = i === a ? 0 : (time - t[a]) / (t[i] - t[a]);
        let value = Array.from({ length: w }, (_, k) => v[a*w+k] + (v[i*w+k] - v[a*w+k]) * f);
        if (c.target.path === 'rotation') value = value.map(x => x / Math.hypot(...value));
        nodes[c.target.node][c.target.path] = value;
      }
      rootAt.push(world(find('root')));
      footAt.push(feet.map(i => world(i).slice(12, 15)));
      const mats = skinMatrices(g.skins[0]);
      for (const p of g.meshes.flatMap(m => m.primitives)) {
        const v = read(p.attributes.POSITION), j = read(p.attributes.JOINTS_0), w = read(p.attributes.WEIGHTS_0);
        for (let k = 0; k < v.length / 3; k++) {
          let y = 0;
          for (let c = 0; c < 4; c++) if (w[k*4+c]) { const m = mats[j[k*4+c]]; y += w[k*4+c] * (m[1]*v[k*3] + m[5]*v[k*3+1] + m[9]*v[k*3+2] + m[13]); }
          lowest = Math.min(lowest, y);
        }
      }
      nodes.forEach((n, i) => { for (const key of ['translation','rotation']) if (saved[i][key]) n[key] = saved[i][key]; else delete n[key]; });
    }
    rule(rootAt.every(m => m.every((x, i) => Math.abs(x - rootAt[0][i]) < 1e-4)), `${id} root-still`, 'root world transform stays fixed');
    rule(lowest >= -0.02, `${id} ground`, `lowest skinned vertex Y=${lowest.toFixed(3)}`, 'WARNING');
    if (want.name === 'Walk') add('NOT VERIFIED', `${id} foot-sliding`, 'in-place walk; depends on the game movement speed');
    else {
      const drift = Math.max(...footAt.flatMap(f => f.map((p, s) => Math.hypot(...p.map((x, i) => x - footAt[0][s][i])))));
      rule(drift <= 0.01, `${id} planted-feet`, `largest ankle drift ${(drift * 100).toFixed(2)} cm`, 'WARNING');
    }
  }

  // Animations
  const root = find('root');
  for (const want of C.animationClips) {
    const clip = (g.animations ?? []).find(a => a.name === want.name), id = `clip ${want.name}`;
    if (!clip) { add('FAIL', id, 'missing'); continue; }
    let moves = false, rootMoves = false, seam = false, unread = false;
    for (const ch of clip.channels) {
      const s = clip.samplers[ch.sampler], v = read(s.output), times = read(s.input);
      if (!v || !times?.length) { unread = true; continue; }
      const w = v.length / times.length, cubic = s.interpolation === 'CUBICSPLINE';
      const size = cubic ? w / 3 : w;
      const key = k => v.slice(k*w + (cubic ? size : 0), k*w + (cubic ? size : 0) + size);
      const differs = (a, b) => a.some((x, i) => Math.abs(x - b[i]) > 0.001);
      const changes = times.some((_, k) => differs(key(k), key(0)));
      moves ||= changes;
      rootMoves ||= changes && ch.target.node === root && ch.target.path === 'translation';
      seam ||= differs(key(0), key(times.length - 1));
    }
    if (unread) { add('NOT VERIFIED', id, 'animation data could not be read'); continue; }
    rule(moves, id, moves ? 'present with movement' : 'present but static');
    playback(clip, id, want);
    if (want.rootMotion === false) rule(!rootMoves, `${id} root-motion`, 'root translation must stay fixed');
    if (want.looping) rule(!seam, `${id} loop`, 'first and last keys should match', 'WARNING');
  }
  add('NOT VERIFIED', 'forward-and-rest-pose', '+Z facing and T/A-pose need a visual check');
  add('NOT VERIFIED', 'animation-quality', 'look, timing and deformation need a visual check');
  add('NOT VERIFIED', 'filament-and-kotlin', 'needs a device import and the game validator');
}

let report;
try {
  const [dir, contract] = process.argv.slice(2);
  const C = JSON.parse(readFileSync(contract, 'utf8'));
  report = readdirSync(dir).filter(f => f.endsWith('.glb')).map(file => {
    const rows = [], add = (status, id, msg) => rows.push({ status, id, msg });
    try { check(readFileSync(`${dir}/${file}`), C, add); }
    catch (e) { add('NOT VERIFIED', 'checker-error', e.message); }
    const order = ['FAIL', 'WARNING', 'NOT VERIFIED', 'PASS'];
    const tally = order.map(s => `${s}: ${rows.filter(r => r.status === s).length}`).join(', ');
    rows.sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status));
    return `${file}\n${tally}\n` + rows.map(r => `[${r.status}] ${r.id}: ${r.msg}`).join('\n');
  }).join('\n\n') || 'NOT VERIFIED: no GLB files found';
  console.log(report);
  writeFileSync(`${dir}/contract-report.txt`, report);
} catch (e) {
  console.log('NOT VERIFIED: checker could not run:', e.message);
}
