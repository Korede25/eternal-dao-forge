// Stage 3C: writes Idle, Walk, Attack, Skill and Victory into each GLB. Geometry, weights and sockets are untouched.
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
const dir = process.argv[2], FPS = 30, I = [0,0,0,1], Z = [0,0,0];
const add = (a, b) => a.map((v, i) => v + b[i]), sub = (a, b) => a.map((v, i) => v - b[i]), mulS = (a, s) => a.map(v => v * s);
const dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0), norm = a => mulS(a, 1 / (Math.hypot(...a) || 1));
const cross = ([a,b,c], [x,y,z]) => [b*z-c*y, c*x-a*z, a*y-b*x];
const qm = ([ax,ay,az,aw], [bx,by,bz,bw]) => [aw*bx+ax*bw+ay*bz-az*by, aw*by-ax*bz+ay*bw+az*bx,
  aw*bz+ax*by-ay*bx+az*bw, aw*bw-ax*bx-ay*by-az*bz];
const inv = ([x,y,z,w]) => [-x,-y,-z,w];
const rot = (q, v) => qm(qm(q, [...v, 0]), inv(q)).slice(0, 3);
const axis = (a, deg) => { const r = deg * Math.PI / 360; return [...mulS(norm(a), Math.sin(r)), Math.cos(r)]; };
const arc = (a, b) => { a = norm(a); b = norm(b); return norm([...cross(a, b), 1 + dot(a, b)]); };
const smooth = x => x * x * (3 - 2 * x);

// Poses. Character faces +Z, its left is +X. d = hips drop and x, z = hips shift (fractions of leg length).
const ready = { d: .03, x: 0, z: 0, yaw: 0, lean: 2, head: 0, uR: [-.28,-1,.05], fR: [-.15,-.8,.45], uL: [.28,-1,.05], fL: [.15,-.8,.45], cR: .25, cL: .25 };
const P = o => ({ ...ready, ...o });
const KEYS = {
  Attack: [[0, ready], [.32, P({ d: .08, z: -.04, yaw: -28, uR: [-.55,-.45,-.7], fR: [0,.05,1], cR: 1, uL: [.3,-.5,.8], fL: [-.3,.3,.9] })],
    [.65, P({ d: .09, z: .07, yaw: 28, lean: 9, uR: [-.1,-.08,1], fR: [.03,0,1], cR: 1, uL: [.5,-.8,-.3], fL: [.1,-.3,.9], cL: .8 })],
    [.8, P({ d: .09, z: .07, yaw: 26, lean: 8, uR: [-.1,-.1,1], fR: [.03,-.02,1], cR: 1 })], [1.2, ready]],
  Skill: [[0, ready], [.45, P({ d: .06, head: 8, uR: [-.45,-.8,.4], fR: [.75,.2,.65], uL: [.45,-.8,.4], fL: [-.75,.2,.65], cR: .15, cL: .15 })],
    [1.05, P({ d: .02, lean: -4, head: -14, uR: [-.65,.55,.5], fR: [.3,.95,.15], uL: [.65,.55,.5], fL: [-.3,.95,.15], cR: 0, cL: 0 })],
    [1.4, P({ d: .1, z: .05, lean: 8, uR: [-.25,-.15,.95], fR: [.05,.15,1], uL: [.25,-.15,.95], fL: [-.05,.15,1], cR: 0, cL: 0 })],
    [1.6, P({ d: .1, z: .05, lean: 8, uR: [-.25,-.15,.95], fR: [.05,.15,1], uL: [.25,-.15,.95], fL: [-.05,.15,1], cR: 0, cL: 0 })], [2, ready]],
  Victory: [[0, ready], [.4, P({ d: .08, yaw: -10, lean: 8, head: 8, uR: [-.4,-.9,0], fR: [0,-.2,1], cR: 1 })],
    [1, P({ d: .01, yaw: 8, lean: -5, head: -12, uR: [-.45,.85,.2], fR: [-.08,1,.05], uL: [.55,-.8,.05], fL: [-.5,-.2,.8], cR: 1, cL: .9 })],
    [2, P({ d: .02, yaw: 6, lean: -3, head: -8, uR: [-.45,.85,.2], fR: [-.08,1,.05], uL: [.55,-.8,.05], fL: [-.5,-.2,.8], cR: 1, cL: .9 })]],
};
const lerp = (a, b, k) => Object.fromEntries(Object.keys(a).map(n =>
  [n, Array.isArray(a[n]) ? a[n].map((v, i) => v + (b[n][i] - v) * k) : a[n] + (b[n] - a[n]) * k]));
function keyed(keys, t) {
  const i = Math.max(1, keys.findIndex(k => k[0] >= t)), [t0, a] = keys[i-1], [t1, b] = keys[i];
  return lerp(a, b, smooth(Math.min(1, Math.max(0, (t - t0) / (t1 - t0)))));
}
const idle = t => { const s = Math.sin(2 * Math.PI * t / 3), c = 1 - Math.cos(2 * Math.PI * t / 3);
  return P({ d: .03 + .005 * c, lean: 2 - 1.2 * s, head: .8 * s, x: .006 * s, uR: [-.28 - .015 * c,-1,.05], uL: [.28 + .015 * c,-1,.05] }); };
const WALK = { T: 1.1, stride: .5, lift: .1, stance: .6 };
const walk = t => { const p = t / WALK.T, s = Math.cos(2 * Math.PI * p);
  const pose = P({ d: .065 - .012 * Math.cos(4 * Math.PI * (p - .05)), lean: 4, yaw: 6 * s,
    uR: [-.2,-1,.32 * s], fR: [-.1,-.9,.32 * s + .3], uL: [.2,-1,-.32 * s], fL: [.1,-.9,-.32 * s + .3] });
  pose.feet = [0, .5].map(off => { const ph = (p + off) % 1;
    if (ph < WALK.stance) return [0, 0, WALK.stride * (.5 - ph / WALK.stance)];
    const u = (ph - WALK.stance) / (1 - WALK.stance);
    return [0, WALK.lift * Math.sin(Math.PI * u), WALK.stride * (smooth(u) - .5)]; });
  return pose; };
// Seated cross-legged meditation. No root motion: only the hips move down.
const meditate = t => { const c = 1 - Math.cos(2 * Math.PI * t / 4);
  return P({ sit: true, lean: 3 - 1.5 * c, head: 6, uR: [-.3,-1,.12], fR: [.5,-.45,.74], uL: [.3,-1,.12], fL: [-.5,-.45,.74], cR: .35, cL: .35 }); };
const CLIPS = { Idle: [3, idle], Attack: [1.2, t => keyed(KEYS.Attack, t)],
  Skill: [2, t => keyed(KEYS.Skill, t)], Walk: [WALK.T, walk], Victory: [2, t => keyed(KEYS.Victory, t)], Meditate: [4, meditate] };

for (const file of readdirSync(dir).filter(f => f.endsWith('.glb'))) {
  const buf = readFileSync(`${dir}/${file}`), len = buf.readUInt32LE(12);
  const g = JSON.parse(buf.subarray(20, 20 + len).toString('utf8'));
  let bin = buf.subarray(28 + len, 28 + len + buf.readUInt32LE(20 + len));
  const nodes = g.nodes, parent = {};
  nodes.forEach((n, i) => (n.children ?? []).forEach(c => parent[c] = i));
  const id = name => nodes.findIndex(n => n.name === name);
  const R = i => i === undefined ? I : qm(R(parent[i]), nodes[i].rotation ?? I);
  const X = i => i === undefined ? Z : add(X(parent[i]), rot(R(parent[i]), nodes[i].translation ?? Z));
  const at = name => { if (id(name) < 0) throw Error(`${file}: no ${name}`); return X(id(name)); };
  const dirOf = (a, b) => sub(at(b), at(a));
  const thighLen = Math.hypot(...dirOf('thigh_l', 'calf_l')), shinLen = Math.hypot(...dirOf('calf_l', 'foot_l'));
  const leg = thighLen + shinLen;

  // Finger curl axis per hand. The palm side is taken to be the side the thumb leans to.
  const curl = {};
  for (const s of ['l', 'r']) {
    const along = norm(dirOf(`hand_${s}`, `middle_1_${s}`));
    let n = norm(cross(dirOf(`ring_1_${s}`, `index_1_${s}`), along));
    if (dot(n, dirOf(`index_1_${s}`, `thumb_2_${s}`)) < 0) n = mulS(n, -1);
    curl[s] = cross(along, n);
  }

  function solve(p) {
    const delta = {};
    const hips = add(at('hips'), mulS([p.x, p.sit ? -(at('thigh_l')[1] - .14) / leg : -p.d, p.z], leg));
    delta.hips = I;
    delta.spine = axis([1,0,0], p.lean * .5);
    delta.chest = qm(axis([0,1,0], p.yaw), axis([1,0,0], p.lean));
    delta.head = qm(axis([0,1,0], p.yaw * .2), axis([1,0,0], p.head));
    for (const [s, S, k] of [['l', 'L', 0], ['r', 'R', 1]]) {
      const H = add(hips, sub(at(`thigh_${s}`), at('hips')));
      const side = k ? -1 : 1;
      const T = p.sit ? [at('hips')[0] - side * .13 * leg, k ? .055 : .11, at('hips')[2] + (k ? .36 : .27) * leg]
        : add(at(`foot_${s}`), mulS(p.feet?.[k] ?? Z, leg));
      const to = sub(T, H), d = Math.min(Math.hypot(...to), leg * .9999), u = norm(to);
      const ca = Math.max(-1, Math.min(1, (thighLen**2 + d*d - shinLen**2) / (2 * thighLen * d)));
      const aim = p.sit ? norm([side, .05, .25]) : [0,0,1];
      const pole = norm(sub(aim, mulS(u, dot(u, aim))));
      const K = add(H, mulS(add(mulS(u, ca), mulS(pole, Math.sqrt(1 - ca*ca))), thighLen));
      delta[`thigh_${s}`] = arc(dirOf(`thigh_${s}`, `calf_${s}`), sub(K, H));
      delta[`calf_${s}`] = arc(dirOf(`calf_${s}`, `foot_${s}`), sub(T, K));
      // Seated: roll each foot onto its outer edge, sole toward the body, then turn it inward.
      delta[`foot_${s}`] = p.sit ? qm(axis([0,1,0], -side * 75), axis([0,0,1], -side * 100)) : I;
      const turn = qm(axis([0,1,0], p.yaw), I);
      delta[`upperarm_${s}`] = qm(turn, arc(dirOf(`upperarm_${s}`, `forearm_${s}`), p['u' + S]));
      delta[`forearm_${s}`] = qm(turn, arc(dirOf(`forearm_${s}`, `hand_${s}`), p['f' + S]));
    }
    // World deltas to local rotations. Bones not listed simply follow their parent.
    const world = new Map();
    const W = i => {
      if (i === undefined) return I;
      if (world.has(i)) return world.get(i);
      const name = nodes[i].name, m = /^(thumb|index|middle|ring|pinky)_\d_([lr])$/.exec(name);
      let q = delta[name];
      if (!q) {
        q = parent[i] === undefined ? I : qm(W(parent[i]), inv(R(parent[i])));
        if (m) q = qm(q, axis(curl[m[2]], p[m[2] === 'l' ? 'cL' : 'cR'] * (m[1] === 'thumb' ? 30 : 65)));
      }
      const out = qm(q, R(i));
      world.set(i, out);
      return out;
    };
    const out = {};
    nodes.forEach((n, i) => {
      if (delta[n.name] || /^(thumb|index|middle|ring|pinky)_\d_[lr]$/.test(n.name)) out[i] = qm(inv(W(parent[i])), W(i));
    });
    return { out, hips: rot(inv(R(parent[id('hips')])), sub(hips, X(parent[id('hips')]))) };
  }

  const chunks = [bin, Buffer.alloc((4 - bin.length % 4) % 4)];
  let size = chunks[0].length + chunks[1].length;
  const push = (type, rows) => {
    const flat = rows.flat(), data = Buffer.alloc(flat.length * 4);
    flat.forEach((v, i) => data.writeFloatLE(v, i * 4));
    g.bufferViews.push({ buffer: 0, byteOffset: size, byteLength: data.length });
    chunks.push(data); size += data.length;
    const a = { bufferView: g.bufferViews.length - 1, componentType: 5126, count: rows.length, type };
    if (type === 'SCALAR') { a.min = [Math.fround(flat[0])]; a.max = [Math.fround(flat.at(-1))]; }
    return g.accessors.push(a) - 1;
  };
  g.animations = Object.entries(CLIPS).map(([name, [seconds, poseAt]]) => {
    const n = Math.round(seconds * FPS), times = Array.from({ length: n + 1 }, (_, i) => [seconds * i / n]);
    const frames = times.map(([t]) => solve(poseAt(t)));
    if (name === 'Idle' || name === 'Walk' || name === 'Meditate') frames[n] = frames[0];
    const input = push('SCALAR', times), samplers = [], channels = [];
    const channel = (node, path, rows) => channels.push({ target: { node, path },
      sampler: samplers.push({ input, output: push(path === 'rotation' ? 'VEC4' : 'VEC3', rows), interpolation: 'LINEAR' }) - 1 });
    for (const key of Object.keys(frames[0].out)) {
      let last = frames[0].out[key];
      channel(+key, 'rotation', frames.map(f => { let q = norm(f.out[key]); if (dot(q, last) < 0) q = mulS(q, -1); return last = q; }));
    }
    channel(id('hips'), 'translation', frames.map(f => f.hips));
    const clip = { name, samplers, channels };
    if (name === 'Walk') clip.extras = { inPlace: true, groundSpeedMetresPerSecond: +(WALK.stride * leg / (WALK.stance * WALK.T)).toFixed(3) };
    return clip;
  });
  console.log(`${file}: 6 clips; move the character at ${g.animations.find(a => a.name === 'Walk').extras.groundSpeedMetresPerSecond} m/s during Walk`);

  bin = Buffer.concat(chunks);
  g.buffers[0].byteLength = bin.length;
  let json = Buffer.from(JSON.stringify(g));
  json = Buffer.concat([json, Buffer.alloc((4 - json.length % 4) % 4, 0x20)]);
  const head = Buffer.alloc(20), tail = Buffer.alloc(8);
  [0x46546c67, 2, 28 + json.length + bin.length, json.length, 0x4e4f534a].forEach((v, i) => head.writeUInt32LE(v, i * 4));
  tail.writeUInt32LE(bin.length, 0); tail.writeUInt32LE(0x004e4942, 4);
  writeFileSync(`${dir}/${file}`, Buffer.concat([head, json, tail, bin]));
}
