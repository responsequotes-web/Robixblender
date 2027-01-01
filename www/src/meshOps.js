// Mesh Engine 2.0: polygon mesh operations on plain data, { verts: [[x,y,z]], faces: [[i,j,k,...]] }.
// No Three.js here, so the editor and the AI tools share exactly the same code.
export const MAX_VERTS = 5000;
export const MAX_FACES = 5000;
export const MESH_PRIMITIVES = ['cube', 'plane', 'wedge', 'cylinder', 'sphere'];

const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const lerp = (a, b, t) => add(a, mul(sub(b, a), t));
export const centroid = (points) => mul(points.reduce(add, [0, 0, 0]), 1 / (points.length || 1));

export function faceNormal(mesh, face) {
  const n = [0, 0, 0];
  face.forEach((index, i) => {
    const a = mesh.verts[index], b = mesh.verts[face[(i + 1) % face.length]];
    n[0] += (a[1] - b[1]) * (a[2] + b[2]);
    n[1] += (a[2] - b[2]) * (a[0] + b[0]);
    n[2] += (a[0] - b[0]) * (a[1] + b[1]);
  });
  return mul(n, 1 / (Math.hypot(...n) || 1));
}

export function clone(mesh) {
  return { verts: mesh.verts.map((v) => [...v]), faces: mesh.faces.map((f) => [...f]) };
}

export function validate(mesh) {
  const { verts, faces } = mesh;
  if (!Array.isArray(verts) || !Array.isArray(faces) || !verts.length || !faces.length) throw new Error('A mesh needs vertices and faces');
  if (verts.length > MAX_VERTS || faces.length > MAX_FACES) throw new Error(`Mesh limit is ${MAX_VERTS} vertices and ${MAX_FACES} faces`);
  if (!verts.every((v) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite))) throw new Error('Each vertex must be [x, y, z]');
  for (const f of faces) {
    if (!Array.isArray(f) || f.length < 3 || new Set(f).size !== f.length || !f.every((i) => Number.isInteger(i) && i >= 0 && i < verts.length)) {
      throw new Error('Each face needs 3 or more different vertex indices');
    }
  }
  return mesh;
}

/** Faces are counter-clockwise seen from outside. */
export function primitive(kind = 'cube', size = [4, 4, 4]) {
  const [x, y, z] = size.map((v) => Math.abs(v) / 2);
  if (kind === 'cube') {
    return {
      verts: [[-x, -y, -z], [x, -y, -z], [x, -y, z], [-x, -y, z], [-x, y, -z], [x, y, -z], [x, y, z], [-x, y, z]],
      faces: [[0, 1, 2, 3], [4, 7, 6, 5], [3, 2, 6, 7], [1, 0, 4, 5], [0, 3, 7, 4], [2, 1, 5, 6]],
    };
  }
  if (kind === 'plane') return { verts: [[-x, 0, -z], [-x, 0, z], [x, 0, z], [x, 0, -z]], faces: [[0, 1, 2, 3]] };
  if (kind === 'wedge') {
    return {
      verts: [[-x, -y, -z], [x, -y, -z], [x, -y, z], [-x, -y, z], [-x, y, z], [x, y, z]],
      faces: [[0, 1, 2, 3], [3, 2, 5, 4], [0, 4, 5, 1], [0, 3, 4], [1, 5, 2]],
    };
  }
  const n = 16;
  const turn = (i) => (i / n) * Math.PI * 2;
  const ring = [...Array(n).keys()];
  if (kind === 'cylinder') {
    // Axis is X, like a Roblox cylinder.
    const verts = [-x, x].flatMap((px) => ring.map((i) => [px, Math.cos(turn(i)) * y, Math.sin(turn(i)) * z]));
    const faces = ring.map((i) => [i, n + i, n + ((i + 1) % n), (i + 1) % n]);
    faces.push([...ring], ring.map((i) => n + i).reverse());
    return { verts, faces: faces.map((f) => f.reverse()) };
  }
  if (kind === 'sphere') {
    const rows = 10;
    const verts = [[0, y, 0]];
    for (let r = 1; r < rows; r++) {
      const p = (r / rows) * Math.PI;
      for (const i of ring) verts.push([Math.sin(p) * Math.cos(turn(i)) * x, Math.cos(p) * y, Math.sin(p) * Math.sin(turn(i)) * z]);
    }
    const bottom = verts.push([0, -y, 0]) - 1;
    const at = (r, i) => 1 + (r - 1) * n + (i % n);
    const faces = ring.map((i) => [0, at(1, i + 1), at(1, i)]);
    for (let r = 1; r < rows - 1; r++) for (const i of ring) faces.push([at(r, i), at(r, i + 1), at(r + 1, i + 1), at(r + 1, i)]);
    for (const i of ring) faces.push([bottom, at(rows - 1, i), at(rows - 1, i + 1)]);
    return { verts, faces };
  }
  throw new Error(`Unknown mesh primitive: ${kind}`);
}

function check(list, count, what) {
  if (!Array.isArray(list) || !list.length) throw new Error(`Give a list of ${what} indices`);
  if (!list.every((i) => Number.isInteger(i) && i >= 0 && i < count)) throw new Error(`${what} index out of range (0-${count - 1})`);
  return [...new Set(list)];
}

/** Drop vertices that no face uses. Returns old index -> new index. */
function compact(mesh) {
  const map = new Map();
  const verts = [];
  mesh.faces = mesh.faces.map((f) => f.map((i) => {
    if (!map.has(i)) map.set(i, verts.push(mesh.verts[i]) - 1);
    return map.get(i);
  }));
  mesh.verts = verts;
  return map;
}

/** Pull a region of faces out along its average normal. The selected faces keep their indices. */
export function extrude(mesh, faces, distance = 1) {
  const picked = check(faces, mesh.faces.length, 'face');
  if (!Number.isFinite(distance)) throw new Error('distance must be a number');
  const normal = picked.map((i) => faceNormal(mesh, mesh.faces[i])).reduce(add, [0, 0, 0]);
  const length = Math.hypot(...normal);
  if (length < 1e-6) throw new Error('Those faces point in opposite directions; extrude them separately');
  const offset = mul(normal, distance / length);
  const edges = new Set(picked.flatMap((i) => mesh.faces[i].map((a, k, f) => `${a},${f[(k + 1) % f.length]}`)));
  const copy = new Map();
  const lifted = (i) => {
    if (!copy.has(i)) copy.set(i, mesh.verts.push(add(mesh.verts[i], offset)) - 1);
    return copy.get(i);
  };
  const sides = [];
  for (const i of picked) {
    const f = mesh.faces[i];
    f.forEach((a, k) => {
      const b = f[(k + 1) % f.length];
      if (!edges.has(`${b},${a}`)) sides.push([a, b, lifted(b), lifted(a)]);
    });
  }
  for (const i of picked) mesh.faces[i] = mesh.faces[i].map(lifted);
  mesh.faces.push(...sides);
  compact(mesh);
  return picked;
}

/** Shrink each face towards its centre and ring it with new faces. amount is 0-1. */
export function inset(mesh, faces, amount = 0.25) {
  const picked = check(faces, mesh.faces.length, 'face');
  if (!(amount > 0 && amount < 1)) throw new Error('amount must be between 0 and 1');
  for (const i of picked) {
    const f = mesh.faces[i];
    const centre = centroid(f.map((v) => mesh.verts[v]));
    const inner = f.map((v) => mesh.verts.push(lerp(mesh.verts[v], centre, amount)) - 1);
    f.forEach((a, k) => {
      const next = (k + 1) % f.length;
      mesh.faces.push([a, f[next], inner[next], inner[k]]);
    });
    mesh.faces[i] = inner;
  }
  return picked;
}

/** Split faces into quads. Neighbours get the shared midpoints so no cracks open. */
export function subdivide(mesh, faces) {
  const picked = new Set(faces?.length ? check(faces, mesh.faces.length, 'face') : mesh.faces.keys());
  const mids = new Map();
  const key = (a, b) => (a < b ? `${a},${b}` : `${b},${a}`);
  for (const i of picked) {
    mesh.faces[i].forEach((a, k, f) => {
      const b = f[(k + 1) % f.length];
      if (!mids.has(key(a, b))) mids.set(key(a, b), mesh.verts.push(lerp(mesh.verts[a], mesh.verts[b], 0.5)) - 1);
    });
  }
  const out = [];
  mesh.faces.forEach((f, i) => {
    const mid = (k) => mids.get(key(f[k], f[(k + 1) % f.length]));
    if (!picked.has(i)) {
      out.push(f.flatMap((a, k) => (mid(k) === undefined ? [a] : [a, mid(k)])));
      return;
    }
    const c = mesh.verts.push(centroid(f.map((v) => mesh.verts[v]))) - 1;
    f.forEach((a, k) => out.push([a, mid(k), c, mid((k + f.length - 1) % f.length)]));
  });
  mesh.faces = out;
}

export function deleteFaces(mesh, faces) {
  const picked = new Set(check(faces, mesh.faces.length, 'face'));
  if (picked.size === mesh.faces.length) throw new Error('That would delete every face; delete the object instead');
  mesh.faces = mesh.faces.filter((_, i) => !picked.has(i));
  compact(mesh);
}

/** Join vertices into one at their centre. */
export function mergeVertices(mesh, verts) {
  const picked = check(verts, mesh.verts.length, 'vertex');
  if (picked.length < 2) throw new Error('Pick at least two vertices');
  const [keep] = picked;
  const centre = centroid(picked.map((i) => mesh.verts[i]));
  const faces = mesh.faces
    .map((f) => f.map((i) => (picked.includes(i) ? keep : i)).filter((i, k, all) => all.indexOf(i) === k))
    .filter((f) => f.length > 2);
  if (!faces.length) throw new Error('Merging those would remove every face');
  mesh.faces = faces;
  mesh.verts[keep] = centre;
  compact(mesh);
}

/** Scale, then rotate (degrees, X Y Z), about the selection's centre; then translate. */
export function transformVertices(mesh, verts, { translate = [0, 0, 0], rotate = [0, 0, 0], scale = [1, 1, 1] } = {}) {
  const picked = check(verts, mesh.verts.length, 'vertex');
  for (const v of [translate, rotate, scale]) {
    if (!Array.isArray(v) || v.length !== 3 || !v.every(Number.isFinite)) throw new Error('translate, rotate and scale must be [x, y, z]');
  }
  const centre = centroid(picked.map((i) => mesh.verts[i]));
  const spin = (p, axis, degrees) => {
    const a = (axis + 1) % 3, b = (axis + 2) % 3, r = (degrees * Math.PI) / 180, out = [...p];
    out[a] = p[a] * Math.cos(r) - p[b] * Math.sin(r);
    out[b] = p[a] * Math.sin(r) + p[b] * Math.cos(r);
    return out;
  };
  for (const i of picked) {
    let p = sub(mesh.verts[i], centre).map((v, k) => v * scale[k]);
    for (let axis = 0; axis < 3; axis++) p = spin(p, axis, rotate[axis]);
    mesh.verts[i] = add(add(p, centre), translate);
  }
}

export const vertsOfFaces = (mesh, faces) => [...new Set(faces.flatMap((i) => mesh.faces[i] || []))];

/** objects: [{ name, verts (world space), faces }] */
export function toOBJ(objects) {
  let offset = 1;
  const lines = ['# RobixBlender Mesh Engine 2.0'];
  for (const { name, verts, faces } of objects) {
    lines.push(`o ${name.replace(/\s+/g, '_')}`);
    for (const v of verts) lines.push(`v ${v.map((n) => +n.toFixed(5)).join(' ')}`);
    for (const f of faces) lines.push(`f ${f.map((i) => i + offset).join(' ')}`);
    offset += verts.length;
  }
  return `${lines.join('\n')}\n`;
}
