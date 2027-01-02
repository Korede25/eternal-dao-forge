// Stage 4A: first Xianxia prototypes (topknot hair, layered robe, sash, boots). Base models are not changed.
import { readFileSync, writeFileSync, readdirSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
const sharp = createRequire(import.meta.url)('sharp');
const dir = process.argv[2];
mkdirSync(`${dir}/xianxia`, { recursive: true });

const add = (a, b) => a.map((v, i) => v + b[i]), sub = (a, b) => a.map((v, i) => v - b[i]), mul = (a, s) => a.map(v => v * s);
const unit = a => mul(a, 1 / (Math.hypot(...a) || 1));
const cross = ([a,b,c], [x,y,z]) => [b*z-c*y, c*x-a*z, a*y-b*x];
const N = 256;
const png = f => { const raw = Buffer.alloc(N * N * 3);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) raw.set(f(x / N, y / N, x, y).map(v => Math.max(0, Math.min(255, v))), (y * N + x) * 3);
  return sharp(raw, { raw: { width: N, height: N, channels: 3 } }).png().toBuffer(); };
const cloth = (rgb, pattern) => png((u, v, x, y) => { const motif = pattern && Math.sin(u * 50) * Math.sin(v * 50) > .82;
  return rgb.map((c, i) => c + ((x + y) % 2) * 6 + (motif ? [60, 45, 5][i] : 0)); });
const weave = await png((u, v, x, y) => [128 + (x % 4 < 2 ? 5 : -5), 128 + (y % 4 < 2 ? 5 : -5), 254]);
const strands = await png((u) => [128 + 55 * Math.sin(u * 190), 128, 230]);
const orm = (rough, metal) => sharp({ create: { width: 8, height: 8, channels: 3, background: { r: 255, g: rough, b: metal } } }).png().toBuffer();
const gold = await png((u, v) => { const line = Math.sin(u * 120) * Math.sin(v * 30) > .5 ? 35 : 0; return [150 + line, 122 + line, 70 + line / 2]; });
const jade = await png((u, v) => { const t = Math.sin(u * 23) * Math.sin(v * 17) * 9; return [92 + t, 158 + t, 132 + t]; });
const hairColor = await png(u => { const s = Math.sin(u * 190) * 7 + Math.sin(u * 67) * 5; return [24 + s, 18 + s, 17 + s]; });
const LOOK = {
  female: { mat_robe_primary: await cloth([182, 210, 203]), mat_robe_sash: await cloth([44, 103, 104]), mat_boots: await cloth([205, 205, 192]) },
  male: { mat_robe_primary: await cloth([31, 42, 70]), mat_robe_sash: await cloth([102, 30, 36]), mat_boots: await cloth([28, 24, 26]) },
};

const WIDTH = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
const READ = { 5121: ['readUInt8', 1, 255], 5123: ['readUInt16LE', 2, 65535], 5125: ['readUInt32LE', 4, 1], 5126: ['readFloatLE', 4, 1] };

for (const file of readdirSync(dir).filter(f => f.endsWith('.glb'))) {
  const buf = readFileSync(`${dir}/${file}`), len = buf.readUInt32LE(12);
  const g = JSON.parse(buf.subarray(20, 20 + len).toString('utf8'));
  const bin = buf.subarray(28 + len, 28 + len + buf.readUInt32LE(20 + len));
  const read = i => { const a = g.accessors[i], v = g.bufferViews[a.bufferView], w = WIDTH[a.type], [fn, s, max] = READ[a.componentType];
    const o = (v.byteOffset ?? 0) + (a.byteOffset ?? 0);
    return Array.from({ length: a.count }, (_, n) => Array.from({ length: w }, (_, c) => bin[fn](o + n * (v.byteStride ?? w * s) + c * s) / (a.normalized ? max : 1))); };
  const body = g.meshes[0].primitives[0], A = body.attributes;
  const pos = read(A.POSITION), nor = read(A.NORMAL), uv = read(A.TEXCOORD_0), jnt = read(A.JOINTS_0), wgt = read(A.WEIGHTS_0);
  const idx = body.indices === undefined ? pos.map((_, i) => i).slice(0, pos.length - pos.length % 3) : read(body.indices).map(r => r[0]);
  const bodyCorners = idx.length, under = g.meshes.find(m => m.name === 'base_layer')?.primitives[0];
  if (under) {
    const B = under.attributes, offset = pos.length;
    for (const [list, key] of [[pos, 'POSITION'], [nor, 'NORMAL'], [uv, 'TEXCOORD_0'], [jnt, 'JOINTS_0'], [wgt, 'WEIGHTS_0']])
      for (const row of read(B[key])) list.push(row);
    for (const r of read(under.indices)) idx.push(r[0] + offset);
  }
  const names = g.skins[0].joints.map(j => g.nodes[j].name), J = n => names.indexOf(n);
  const bind = read(g.skins[0].inverseBindMatrices);
  const at = n => { const m = bind[J(n)], t = [m[12], m[13], m[14]]; return [0,1,2].map(c => -(m[c*4]*t[0] + m[c*4+1]*t[1] + m[c*4+2]*t[2])); };
  const female = file.startsWith('female');
  const hips = at('hips'), neck = at('neck'), knee = at('calf_l'), up = f => hips[1] + f * (neck[1] - hips[1]);
  const share = (i, re) => jnt[i].reduce((s, j, c) => s + (re.test(names[j]) ? wgt[i][c] : 0), 0);
  const parts = {}, part = name => parts[name] ??= { P: [], N: [], U: [], W: [], I: [] };
  const push = (p, P, Nn, U, W) => { p.P.push(P); p.N.push(Math.hypot(...Nn) > 1e-9 ? unit(Nn) : [0, 1, 0]); p.U.push(U); p.W.push(W); return p.P.length - 1; };
  const covered = new Set();

  // Fitted pieces are cut from the body and keep its skin weights.
  function shell(name, test, gap, hide, grow = () => 0) {
    const p = part(name), seen = new Map();
    for (let t = 0; t < idx.length; t += 3) {
      const tri = idx.slice(t, t + 3);
      if (!tri.every(test)) continue;
      if (hide?.(tri)) covered.add(t);
      for (const i of tri) {
        if (!seen.has(i)) seen.set(i, push(p, add(pos[i], mul(nor[i], gap + grow(i))), nor[i], uv[i], jnt[i].map((j, c) => [j, wgt[i][c]])));
        p.I.push(seen.get(i));
      }
    }
  }
  // Loose pieces are built from rings of points, each with its own weights.
  function loft(name, rings, segs, point, closed = true) {
    const p = part(name), first = p.P.length, grid = [];
    for (let r = 0; r <= rings; r++) grid.push(Array.from({ length: segs + 1 }, (_, s) => point(r / rings, s / segs)));
    for (let r = 0; r <= rings; r++) for (let s = 0; s <= segs; s++) {
      const left = grid[r][s ? s - 1 : closed ? segs - 1 : 0].p, right = grid[r][s < segs ? s + 1 : closed ? 1 : segs].p;
      const n = unit(cross(sub(right, left), sub(grid[Math.min(rings, r+1)][s].p, grid[Math.max(0, r-1)][s].p)));
      push(p, grid[r][s].p, n, [s / segs, r / rings], grid[r][s].w);
    }
    for (let r = 0; r < rings; r++) for (let s = 0; s < segs; s++) {
      const a = first + r * (segs + 1) + s, b = a + segs + 1;
      p.I.push(a, a + 1, b, a + 1, b + 1, b);
    }
  }
  const arms = /^(forearm|hand|thumb|index|middle|ring|pinky)/;
  const limb = /arm|hand|thumb|index|middle|ring|pinky/;
  // Tunic with upper sleeves, and boots.
  shell('mat_robe_primary', i => (pos[i][1] > up(0) || share(i, /^(upperarm|forearm)/) > .5) && pos[i][1] < up(1.04) && share(i, /^head/) < .2 && share(i, /^neck/) < .55 && share(i, /^(hand|thumb|index|middle|ring|pinky)/) < .2, .012,
    tri => tri.every(i => pos[i][1] > up(.08) && pos[i][1] < up(.72) && share(i, /arm|hand|shoulder/) < .05), i => female && pos[i][1] > up(.4) && pos[i][1] < up(.8) && pos[i][2] > 0 ? .004 : 0);
  shell('mat_boots', i => pos[i][1] < knee[1] * .62, .008, tri => tri.every(i => pos[i][1] < knee[1] * .55));

  // Smooth chest and toes so cloth and leather do not copy the skin underneath.
  function relax(p, pick, passes, lift) {
    const key = v => v.map(x => Math.round(x * 2e4)).join(), ids = p.P.map(key), at = new Map(p.P.map((v, i) => [ids[i], v])), near = new Map();
    for (let t = 0; t < p.I.length; t += 3) for (let e = 0; e < 3; e++) {
      const a = ids[p.I[t+e]], b = ids[p.I[t+(e+1)%3]];
      if (a !== b) for (const [x, y] of [[a, b], [b, a]]) (near.get(x) ?? near.set(x, new Set()).get(x)).add(y);
    }
    const free = [...near.keys()].filter(k => pick(at.get(k)));
    for (let n = 0; n < passes; n++) free.map(k => [k, [0,1,2].map(c => .4 * at.get(k)[c] + .6 * [...near.get(k)].reduce((t, x) => t + at.get(x)[c], 0) / near.get(k).size)])
      .forEach(([k, v]) => at.set(k, v));
    const done = new Set(free);
    p.P = p.P.map((v, i) => {
      if (!done.has(ids[i])) return v;
      const n = unit(p.N[i]), q = add(at.get(ids[i]), mul(n, lift)), d = sub(q, v).reduce((t, x, c) => t + x * n[c], 0);
      return d < .002 ? add(q, mul(n, .002 - d)) : q;
    });
  }
  if (female && parts.mat_robe_primary) relax(parts.mat_robe_primary, v => v[1] > up(.36) && v[1] < up(.84) && v[2] > 0 && Math.abs(v[0]) < .17, 25, .018);
  if (parts.mat_boots) relax(parts.mat_boots, v => v[1] < .11, 30, .014);

  // Waist size measured from the body, then the skirt and sash are built around it.
  const waist = up(.2), band = pos.filter((p, i) => Math.abs(p[1] - waist) < .04 && share(i, limb) < .1);
  const mid = [0, 2].map(c => (Math.max(...band.map(p => p[c])) + Math.min(...band.map(p => p[c]))) / 2);
  const rx = Math.max(.11, ...band.map(p => Math.abs(p[0] - mid[0]))) + .02, rz = Math.max(.09, ...band.map(p => Math.abs(p[2] - mid[1]))) + .02;
  const pleat = (a, v) => 1 + (.012 + .075 * v) * (.65 * Math.sin(a * 13) + .35 * Math.sin(a * 5 + 1));
  const ring = (a, y, sx, sz) => [mid[0] + Math.sin(a) * sx, y, mid[1] + Math.cos(a) * sz];
  const clear = (a, y, sx, sz, margin = .032) => {
    const dx = Math.sin(a), dz = Math.cos(a), own = 1 / Math.hypot(dx / sx, dz / sz);
    let need = own;
    for (let i = 0; i < pos.length; i++) {
      if (Math.abs(pos[i][1] - y) > .035 || share(i, limb) > .1) continue;
      const x = pos[i][0] - mid[0], z = pos[i][2] - mid[1], along = x * dx + z * dz;
      if (along > 0 && Math.abs(x * dz - z * dx) < .05) need = Math.max(need, along + margin);
    }
    return need / own;
  };
  const skirt = (name, hem, flare, open, extra) => loft(name, 14, 78, (v, u) => {
    const a = open + u * (2 * Math.PI - 2 * open), y = waist + (hem - waist) * v, fold = pleat(a, v);
    const leg = Math.min(.85, v * 1.25), left = Math.max(0, Math.min(1, .5 + Math.sin(a) * .9)), low = Math.max(0, (waist - y - (waist - knee[1])) / .2);
    const w = [[J('hips'), 1 - leg]];
    for (const [s, k] of [['l', left], ['r', 1 - left]]) w.push([J(`thigh_${s}`), leg * k * (1 - Math.min(1, low))], [J(`calf_${s}`), leg * k * Math.min(1, low)]);
    const sx = (rx + extra + flare * v) * fold, sz = (rz + extra + flare * v * .8) * fold, k = clear(a, y, sx, sz, .032 + extra);
    return { p: ring(a, y, sx * k, sz * k), w };
  }, false);
  skirt('mat_robe_primary', knee[1] * (female ? .25 : .45), female ? .2 : .13, .12, 0);
  skirt('mat_robe_sash', knee[1] * .5, female ? .1 : .06, 0, -.012); // closed inner skirt
  const hem = knee[1] * (female ? .25 : .45), rim = (female ? .2 : .13) + .004;
  loft('mat_robe_trim', 1, 78, (v, u) => { const a = .12 + u * (2 * Math.PI - .24), left = Math.max(0, Math.min(1, .5 + Math.sin(a) * .9)), fold = pleat(a, 1);
    return { p: ring(a, hem + .05 * (1 - v), (rx + rim) * fold, (rz + rim * .82) * fold), w: [[J('calf_l'), left], [J('calf_r'), 1 - left]] }; }, false);
  const flat = y => [[J('spine'), 1], [J('hips'), y]];
  for (const [name, lo, hi, out] of [['mat_robe_sash', -.035, .06, .016], ['mat_robe_trim', -.002, .022, .022]])
    loft(name, 1, 40, (v, u) => ({ p: ring(u * 2 * Math.PI, waist + lo + (hi - lo) * v, rx + out, rz + out), w: flat(1) }));

  // Wide hanging sleeves with a gold cuff.
  for (const s of ['l', 'r']) {
    const e = at(`forearm_${s}`), h = at(`hand_${s}`), d = unit(sub(h, e)), side = unit(cross(d, [0, 0, 1])), other = cross(d, side);
    for (const [name, from, to] of [['mat_robe_primary', -.12, .92], ['mat_robe_trim', .92, 1]]) loft(name, 14, 36, (v, u) => {
      const t = from + (to - from) * v, a = u * 2 * Math.PI, r = (.048 + .045 * Math.max(0, t)) * (1 + .09 * Math.max(0, t) * Math.sin(a * 7));
      const c = add(e, mul(sub(h, e), t)), o = add(mul(side, Math.cos(a) * r), mul(other, Math.sin(a) * r));
      const p = add(c, o);
      p[1] -= Math.max(0, t) ** 2 * .22 * Math.max(0, -o[1] / r) ** 2;
      return { p, w: [[J(`forearm_${s}`), Math.min(1, .6 + t)], [J(`upperarm_${s}`), Math.max(0, .4 - t)]] };
    });
  }
  // Belt clasp with jade, cord and tassel; boot cuffs.
  const front = Math.max(mid[1] + rz, ...pos.filter((p, i) => Math.abs(p[1] - waist) < .02 && Math.abs(p[0]) < .05 && share(i, limb) < .1).map(p => p[2])) + .03;
  const gem = (name, c, w, h, d) => loft(name, 8, 16, (v, u) => { const a = v * Math.PI, b = u * 2 * Math.PI;
    return { p: add(c, [w * Math.sin(a) * Math.sin(b), -h * Math.cos(a), d * Math.sin(a) * Math.cos(b)]), w: flat(1) }; });
  const drop = (name, from, to, r0, r1) => loft(name, 8, 8, (v, u) => { const y = from + (to - from) * v, r = r0 + (r1 - r0) * v, a = u * 2 * Math.PI;
    return { p: [mid[0] + .018 + r * Math.sin(a), y, front + .008 + .07 * (waist - y) + r * Math.cos(a)], w: flat(1) }; });
  gem('mat_robe_trim', [mid[0], waist + .012, front], .045, .032, .012);
  gem('mat_jade', [mid[0], waist + .012, front + .01], .019, .019, .008);
  drop('mat_robe_trim', waist - .02, waist - .19, .004, .004);
  gem('mat_jade', [mid[0] + .018, waist - .2, front + .022], .022, .022, .007);
  drop('mat_jade', waist - .22, waist - .36, .008, .022);
  for (const s of ['l', 'r']) { const c = add(at(`calf_${s}`), mul(sub(at(`foot_${s}`), at(`calf_${s}`)), .4));
    loft('mat_robe_trim', 1, 24, (v, u) => { const a = u * 2 * Math.PI;
      return { p: add(c, [.062 * Math.sin(a), .022 * (v - .5), .062 * Math.cos(a)]), w: [[J(`calf_${s}`), 1]] }; }); }

  // Open outer coat with gold lapels, always just outside the inner skirt.
  const coatTop = up(.9), coatEnd = knee[1] * (female ? .55 : .62), skirtEnd = knee[1] * (female ? .25 : .45), flare = female ? .2 : .13;
  const coat = (v, a, lift = 0) => {
    const y = coatTop + (coatEnd - coatTop) * v, q = Math.max(0, (waist - y) / (waist - skirtEnd)), fold = pleat(a, q);
    const sx = (rx + (y > waist ? -.01 : .028 + flare * q) + lift) * fold, sz = (rz + (y > waist ? -.01 : .028 + flare * q * .8) + lift) * fold;
    const k = clear(a, y, sx, sz, (y > waist ? (female && y > up(.36) ? .048 : .038) : .05) + lift);
    const leg = Math.min(.85, q * 1.25), left = Math.max(0, Math.min(1, .5 + Math.sin(a) * .9));
    const w = y > waist ? [[J(y > up(.55) ? 'chest' : 'spine'), 1]] : [[J('hips'), 1 - leg], [J('thigh_l'), leg * left], [J('thigh_r'), leg * (1 - left)]];
    return { p: ring(a, y, sx * k, sz * k), w };
  };
  const gap = v => .62 - .28 * Math.sin(Math.PI * Math.min(1, v * 1.7));
  loft('mat_robe_sash', 24, 78, (v, u) => coat(v, gap(v) + u * (2 * Math.PI - 2 * gap(v))), false);
  for (const edge of [0, 1]) loft('mat_robe_trim', 24, 2, (v, u) =>
    coat(v, edge ? 2 * Math.PI - gap(v) - .09 * u : gap(v) + .09 * u, .005), false);

  // Layered, pointed shoulder pieces.
  for (const s of ['l', 'r']) {
    const sh = at(`upperarm_${s}`), side = Math.sign(sh[0]);
    for (const [name, size, lift] of [['mat_robe_sash', 1, 0], ['mat_robe_trim', .74, .01], ['mat_robe_primary', .48, .018]])
      loft(name, 8, 16, (v, u) => {
        const t = u * Math.PI - Math.PI / 2, half = .086 * size * Math.sin(Math.PI * (.16 + .82 * (1 - v)));
        const x = sh[0] + side * (-.075 + .17 * size * v), y = sh[1] + .032 + lift - .065 * v * v + .045 * v ** 4;
        return { p: [x, y - (1 - Math.cos(t)) * .042, sh[2] + Math.sin(t) * half], w: [[J(`shoulder_${s}`), 1 - v * .6], [J(`upperarm_${s}`), v * .6]] };
      }, false);
  }

  // Crossed collar.
  const chestFront = y => Math.max(...pos.filter((p, i) => Math.abs(p[1] - y) < .02 && Math.abs(p[0]) < .07 && share(i, limb) < .1).map(p => p[2]), 0);
  for (const s of [1, -1]) loft('mat_robe_trim', 10, 2, (v, u) => {
    const q = s > 0 ? v : v * .42, y = up(.9) + (up(.28) - up(.9)) * q, x = s * (.058 - .11 * q) + (u - .5) * .024;
    return { p: [x, y, chestFront(y) + (female && y > up(.4) && y < up(.8) ? .033 : .019) + (s > 0 ? .004 : 0)], w: [[J(q < .6 ? 'chest' : 'spine'), 1]] };
  }, false);

  // Hair: fitted volume on the scalp, topknot, gold band, pin, flowing tail and side locks.
  const headV = pos.map((p, i) => i).filter(i => share(i, /^head/) > .6), top = Math.max(...headV.map(i => pos[i][1]));
  const zs = headV.filter(i => pos[i][1] > top - .1).map(i => pos[i][2]), cz = (Math.max(...zs) + Math.min(...zs)) / 2, depth = (Math.max(...zs) - Math.min(...zs)) / 2;
  shell('mat_hair', i => share(i, /^head/) > .5 && pos[i][1] > top - (pos[i][2] > cz + depth * .45 ? .062 : pos[i][2] > cz - .015 ? .115 : .175), .006,
    null, i => .012 * Math.max(0, (pos[i][1] - (top - .08)) / .08));
  const head = [[J('head'), 1]], knot = [0, top + .035, cz - .025];
  loft('mat_hair', 10, 20, (v, u) => { const a = v * Math.PI, b = u * 2 * Math.PI, k = 1 + .08 * Math.sin(b * 7);
    return { p: add(knot, [.045 * Math.sin(a) * Math.sin(b) * k, -.04 * Math.cos(a), .045 * Math.sin(a) * Math.cos(b) * k]), w: head }; });
  loft('mat_robe_trim', 1, 20, (v, u) => ({ p: add(knot, [.037 * Math.sin(u * 2 * Math.PI), -.035 + .02 * v, .037 * Math.cos(u * 2 * Math.PI)]), w: head }));
  loft('mat_robe_trim', 6, 8, (v, u) => ({ p: add(knot, [-.09 + .18 * v, .005 + .004 * Math.cos(u * 2 * Math.PI), .004 * Math.sin(u * 2 * Math.PI) + (v > .93 ? 0 : 0)]), w: head }));
  const spineBack = Math.min(...pos.filter((p, i) => p[1] > up(.4) && p[1] < up(1) && Math.abs(p[0]) < .06 && share(i, limb) < .1).map(p => p[2]));
  const back = Math.min(cz - depth - .025, spineBack - .06), length = female ? .55 : .36;
  const lock = (start, drop, curve, width, thick) => loft('mat_hair', 14, 10, (v, u) => {
    const a = u * 2 * Math.PI, taper = Math.sin(Math.PI * (.12 + .86 * v)) ** .7;
    const c = add(start, [Math.sin(v * 5) * .012, -drop * v, curve(v)]);
    const w = [[J('head'), Math.max(0, 1 - 2 * v)], [J('neck'), Math.max(0, 1 - Math.abs(2 * v - .8))], [J('chest'), Math.max(0, 1.6 * v - .6)]];
    return { p: add(c, [Math.cos(a) * width * taper * (1 + .15 * Math.sin(a * 5)), 0, Math.sin(a) * thick * taper]), w };
  });
  lock(add(knot, [0, -.02, -.03]), length, v => (back - knot[2] + .03) * Math.min(1, v * 2.5) - .02 * v, female ? .075 : .055, .025);
  for (const s of [1, -1]) lock([s * .074, top - .065, cz + depth * .62], female ? .27 : .18, v => .012 * Math.sin(v * 3), .011, .006);

  // Write the new model next to the untouched original.
  const chunks = [bin, Buffer.alloc((4 - bin.length % 4) % 4)];
  let size = chunks[0].length + chunks[1].length;
  const view = data => { g.bufferViews.push({ buffer: 0, byteOffset: size, byteLength: data.length });
    const pad = Buffer.alloc((4 - data.length % 4) % 4); chunks.push(data, pad); size += data.length + pad.length; return g.bufferViews.length - 1; };
  const put = (rows, type, componentType, extra = {}) => { const flatRows = rows.flat(), s = READ[componentType][1], data = Buffer.alloc(flatRows.length * s);
    flatRows.forEach((x, i) => componentType === 5126 ? data.writeFloatLE(x, i * 4) : s === 2 ? data.writeUInt16LE(x, i * 2) : data.writeUInt8(x, i));
    return g.accessors.push({ bufferView: view(data), componentType, type, count: rows.length, ...extra }) - 1; };
  const sampler = g.samplers.push({ wrapS: 10497, wrapT: 10497 }) - 1;
  const texture = data => { g.images.push({ bufferView: view(data), mimeType: 'image/png' }); return g.textures.push({ source: g.images.length - 1, sampler }) - 1; };
  const primitives = [];
  for (const [name, p] of Object.entries(parts)) {
    if (!p.I.length) continue;
    const hair = name === 'mat_hair', trim = name === 'mat_robe_trim';
    const color = texture(hair ? hairColor : trim ? gold : name === 'mat_jade' ? jade : LOOK[female ? 'female' : 'male'][name]);
    const normal = texture(hair ? strands : weave);
    const packed = texture(await orm(trim ? 130 : name === 'mat_jade' ? 70 : hair ? 150 : 215, trim ? 145 : 0));
    const material = g.materials.push({ name, doubleSided: true, normalTexture: { index: normal }, occlusionTexture: { index: packed },
      pbrMetallicRoughness: { baseColorTexture: { index: color }, metallicRoughnessTexture: { index: packed } } }) - 1;
    const weights = p.W.map(list => { const best = list.filter(x => x[0] >= 0 && x[1] > 1e-4).sort((a, b) => b[1] - a[1]).slice(0, 4);
      const total = best.reduce((s, x) => s + x[1], 0); while (best.length < 4) best.push([0, 0]);
      return { J: best.map(x => x[1] ? x[0] : 0), W: best.map(x => x[1] / total) }; });
    const T = p.N.map(n => [...unit(cross(Math.abs(n[1]) > .95 ? [0, 0, 1] : [0, 1, 0], n)), 1]);
    const P = p.P.map(v => v.map(Math.fround));
    primitives.push({ material, indices: put(p.I.map(i => [i]), 'SCALAR', 5123), attributes: {
      POSITION: put(P, 'VEC3', 5126, { min: [0,1,2].map(c => Math.min(...P.map(v => v[c]))), max: [0,1,2].map(c => Math.max(...P.map(v => v[c]))) }),
      NORMAL: put(p.N, 'VEC3', 5126), TANGENT: put(T, 'VEC4', 5126), TEXCOORD_0: put(p.U, 'VEC2', 5126),
      JOINTS_0: put(weights.map(w => w.J), 'VEC4', 5121), WEIGHTS_0: put(weights.map(w => w.W), 'VEC4', 5126) } });
  }
  // Skin fully hidden by the tunic and boots is dropped.
  body.indices = put(idx.slice(0, bodyCorners).filter((_, i) => !covered.has(i - i % 3)).map(i => [i]), 'SCALAR', 5123);
  g.meshes.push({ name: 'xianxia', primitives });
  g.scenes[g.scene ?? 0].nodes.push(g.nodes.push({ name: 'xianxia', mesh: g.meshes.length - 1, skin: 0 }) - 1);

  const out = Buffer.concat(chunks);
  g.buffers[0].byteLength = out.length;
  let json = Buffer.from(JSON.stringify(g));
  json = Buffer.concat([json, Buffer.alloc((4 - json.length % 4) % 4, 0x20)]);
  const h = Buffer.alloc(20), t = Buffer.alloc(8);
  [0x46546c67, 2, 28 + json.length + out.length, json.length, 0x4e4f534a].forEach((v, i) => h.writeUInt32LE(v, i * 4));
  t.writeUInt32LE(out.length, 0); t.writeUInt32LE(0x004e4942, 4);
  writeFileSync(`${dir}/xianxia/${file}`, Buffer.concat([h, json, t, out]));
  console.log(`${file}: outfit added, ${28 + json.length + out.length} bytes`);
}
