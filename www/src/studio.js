import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { triangleCount } from './meshLoader.js';
import * as ops from './meshOps.js';

const DEG = Math.PI / 180;
export const PART_TYPES = ['Block', 'Wedge', 'Cylinder', 'Sphere', 'Spawn'];
export const MATERIALS = {
  Plastic: 256, SmoothPlastic: 272, Neon: 288, Wood: 512, WoodPlanks: 528, Marble: 784, Slate: 800,
  Concrete: 816, Granite: 832, Brick: 848, Pebble: 864, Cobblestone: 880, CorrodedMetal: 1040,
  DiamondPlate: 1056, Foil: 1072, Metal: 1088, Grass: 1280, Sand: 1296, Fabric: 1312, Ice: 1536,
  Glass: 1568, ForceField: 1584,
};

// R15 layout: [name, parent, joint (from the feet), size, centre (from the feet), colour]
const SKIN = '#f5cd30', SHIRT = '#0d69ac', PANTS = '#4b974b';
const R15 = [
  ['LowerTorso', null, [0, 2.2, 0], [2, 0.4, 1], [0, 2.2, 0], SHIRT],
  ['UpperTorso', 'LowerTorso', [0, 2.4, 0], [2, 1.6, 1], [0, 3.2, 0], SHIRT],
  ['Head', 'UpperTorso', [0, 4, 0], [1.2, 1.2, 1.2], [0, 4.6, 0], SKIN],
  ...[['Left', -1.5], ['Right', 1.5]].flatMap(([side, x]) => [
    [`${side}UpperArm`, 'UpperTorso', [x * 0.75, 3.7, 0], [1, 0.9, 1], [x, 3.45, 0], SKIN],
    [`${side}LowerArm`, `${side}UpperArm`, [x, 3, 0], [1, 0.8, 1], [x, 2.6, 0], SKIN],
    [`${side}Hand`, `${side}LowerArm`, [x, 2.2, 0], [1, 0.3, 1], [x, 2.05, 0], SKIN],
  ]),
  ...[['Left', -0.5], ['Right', 0.5]].flatMap(([side, x]) => [
    [`${side}UpperLeg`, 'LowerTorso', [x, 2, 0], [1, 0.9, 1], [x, 1.55, 0], PANTS],
    [`${side}LowerLeg`, `${side}UpperLeg`, [x, 1.1, 0], [1, 0.8, 1], [x, 0.7, 0], PANTS],
    [`${side}Foot`, `${side}LowerLeg`, [x, 0.3, 0], [1, 0.3, 1], [x, 0.15, 0], PANTS],
  ]),
];

const geometries = {};
function geometry(type) {
  if (geometries[type]) return geometries[type];
  let g;
  if (type === 'Sphere') g = new THREE.SphereGeometry(0.5, 20, 14);
  else if (type === 'Cylinder') g = new THREE.CylinderGeometry(0.5, 0.5, 1, 24).rotateZ(-Math.PI / 2);
  else if (type === 'Wedge') {
    // Same shape as a Roblox WedgePart: tall at +Z, sloping down towards -Z.
    const a = [-0.5, -0.5, -0.5], b = [0.5, -0.5, -0.5], c = [0.5, -0.5, 0.5], d = [-0.5, -0.5, 0.5];
    const e = [-0.5, 0.5, 0.5], f = [0.5, 0.5, 0.5];
    const tris = [a, b, c, a, c, d, d, c, f, d, f, e, a, e, f, a, f, b, a, d, e, b, f, c];
    g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(tris.flat(), 3));
    g.computeVertexNormals();
  } else g = new THREE.BoxGeometry(1, 1, 1);
  g.computeBoundsTree();
  return (geometries[type] = g);
}

function makeMaterial(name, color, transparency) {
  const m = new THREE.MeshStandardMaterial({
    color,
    roughness: ['SmoothPlastic', 'Glass', 'Ice', 'Marble'].includes(name) ? 0.2 : 0.75,
    metalness: ['Metal', 'Foil', 'DiamondPlate', 'CorrodedMetal'].includes(name) ? 0.7 : 0,
    side: THREE.FrontSide,
    transparent: transparency > 0 || name === 'ForceField',
    opacity: name === 'ForceField' ? 0.4 * (1 - transparency) : 1 - transparency,
  });
  if (name === 'Neon') { m.emissive.set(color); m.emissiveIntensity = 0.8; }
  return m;
}

/** Flat-shaded triangles for a polygon mesh, remembering which face each came from. */
function polygonGeometry(mesh) {
  const points = [], faceOfTriangle = [];
  mesh.faces.forEach((f, face) => {
    for (let k = 1; k < f.length - 1; k++) {
      points.push(...mesh.verts[f[0]], ...mesh.verts[f[k]], ...mesh.verts[f[k + 1]]);
      faceOfTriangle.push(face);
    }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
  g.computeVertexNormals();
  return { g, faceOfTriangle };
}

const boundsOf = (mesh) => new THREE.Box3().setFromPoints(mesh.verts.map((v) => new THREE.Vector3(...v)));

function studTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const x = c.getContext('2d');
  x.fillStyle = '#5b5f66'; x.fillRect(0, 0, 64, 64);
  x.strokeStyle = '#4a4e55'; x.lineWidth = 2; x.strokeRect(0, 0, 64, 64);
  x.fillStyle = '#6c717a'; x.beginPath(); x.arc(32, 32, 18, 0, Math.PI * 2); x.fill();
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

const round = (n) => Math.round(n * 1000) / 1000;
const arr = (v) => [round(v.x), round(v.y), round(v.z)];
const vec3 = (a, fallback) => {
  if (a === undefined) return fallback.clone();
  if (!Array.isArray(a) || a.length !== 3 || !a.every(Number.isFinite)) throw new Error('Expected [x, y, z] numbers');
  return new THREE.Vector3().fromArray(a);
};

export class Studio extends EventTarget {
  constructor(renderer, canvas) {
    super();
    this.scene = new THREE.Scene();
    this.renderer = renderer;
    this.shading = 'solid';
    this.scene.background = new THREE.Color('#393939');
    this.camera = new THREE.PerspectiveCamera(60, 1, 0.1, 4000);
    this.scene.add(new THREE.HemisphereLight('#ffffff', '#33363f', 1.6));
    const sun = new THREE.DirectionalLight('#ffffff', 1.4);
    sun.position.set(40, 80, 30);
    this.scene.add(sun);
    this.sun = sun;
    Object.assign(sun.shadow.camera, { left: -60, right: 60, top: 60, bottom: -60, far: 250 });
    sun.shadow.mapSize.set(1024, 1024);
    renderer.shadowMap.enabled = true;

    // Blender-style floor grid with red X and blue Z axis lines.
    this.grid = new THREE.GridHelper(256, 128, '#505050', '#4a4a4a');
    this.grid.position.y = 0.01;
    for (const [color, end] of [['#a4434f', [128, 0, 0]], ['#3f6ea8', [0, 0, 128]]]) {
      const points = [new THREE.Vector3(...end).negate(), new THREE.Vector3(...end)];
      this.grid.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(points), new THREE.LineBasicMaterial({ color })));
    }
    this.scene.add(this.grid);

    this.world = new THREE.Group();
    this.scene.add(this.world);
    this.nodes = new Map();
    this.nextId = 1;
    this.selected = null;
    this.snap = 1;
    this.playing = false;
    this.sticks = { L: { x: 0, y: 0 }, R: { x: 0, y: 0 } };

    this.baseplate = this.makeBaseplate();

    this.orbit = new OrbitControls(this.camera, canvas);
    this.orbit.maxDistance = 900;
    this.resetCamera();

    this.gizmo = new TransformControls(this.camera, canvas);
    this.gizmo.size = 1.1;
    this.scene.add(this.gizmo.getHelper());
    this.gizmo.addEventListener('dragging-changed', (e) => {
      this.orbit.enabled = !e.value;
      if (!e.value) { this.bakeScale(this.selected); this.changed(); }
    });
    this.setSnap(1);

    this.outline = new THREE.BoxHelper(this.world, '#ffa028');
    this.outline.visible = false;
    this.scene.add(this.outline);

    this.raycaster = new THREE.Raycaster();
    this.raycaster.firstHitOnly = true;
    this.bindTap(canvas);
    this.addEventListener('change', () => this.applyShading());
    this.applyShading();
  }

  setShading(mode) {
    this.shading = mode;
    this.applyShading();
  }

  applyShading() {
    const rendered = this.shading === 'rendered';
    const floor = rendered || this.playing;
    this.scene.background.set(rendered ? '#3d4a6b' : '#393939');
    this.grid.visible = !floor;
    // The baseplate is still exported; the grid stands in for it while modelling.
    for (const m of this.baseplate.material) m.visible = floor;
    this.baseplate.receiveShadow = rendered;
    this.sun.castShadow = rendered;
    this.world.traverse((o) => {
      if (!o.isMesh) return;
      o.castShadow = o.receiveShadow = rendered;
      for (const m of [o.material].flat()) m.wireframe = this.shading === 'wire';
    });
  }

  changed() { this.dispatchEvent(new Event('change')); }

  resetCamera() {
    this.camera.position.set(18, 16, 24);
    this.orbit.target.set(0, 3, 0);
    this.orbit.update();
  }

  makeBaseplate() {
    const tex = studTexture();
    tex.repeat.set(256, 256);
    const mesh = new THREE.Mesh(
      new THREE.BoxGeometry(256, 1, 256),
      new THREE.MeshStandardMaterial({ map: tex, roughness: 0.9 }),
    );
    mesh.geometry.computeBoundsTree();
    // Studs on top only; plain colour on the sides.
    const side = new THREE.MeshStandardMaterial({ color: '#4a4e55' });
    mesh.material = [side, side, mesh.material, side, side, side];
    mesh.position.y = -0.5;
    this.scene.add(mesh);
    return mesh;
  }

  // ---------- scene objects ----------

  register(node) {
    node.id = `o${this.nextId++}`;
    node.obj.userData.node = node;
    node.obj.rotation.order = 'YXZ';
    (node.parent ? node.parent.obj : this.world).add(node.obj);
    this.nodes.set(node.id, node);
    return node;
  }

  createModel(name = 'Model', position, parent = null) {
    const node = this.register({ type: 'Model', name, parent, obj: new THREE.Group() });
    if (position) this.setTransform(node, position);
    return node;
  }

  /** Create any object from a plain spec (positions are world space). */
  create(spec = {}, parent = null) {
    const type = spec.type || 'Block';
    if (type === 'R15Rig') return this.createRig(spec, parent);
    if (type === 'Model') return this.createModel(spec.name, spec.position, parent);
    if (type === 'EditMesh') return this.createMesh(spec, parent);
    if (!PART_TYPES.includes(type)) throw new Error(`Unknown type: ${type}`);

    const defaults = type === 'Spawn' ? [6, 1, 6] : type === 'Sphere' ? [4, 4, 4] : [4, 1.2, 2];
    const size = vec3(spec.size, new THREE.Vector3(...defaults));
    size.set(Math.max(0.05, Math.abs(size.x)), Math.max(0.05, Math.abs(size.y)), Math.max(0.05, Math.abs(size.z)));
    const node = {
      type, parent, size,
      name: spec.name || (type === 'Spawn' ? 'SpawnLocation' : type),
      color: '#a3a2a5', material: 'Plastic', transparency: 0, anchored: true, canCollide: true,
      obj: new THREE.Group(),
    };
    node.body = new THREE.Mesh(geometry(type));
    node.body.scale.copy(size);
    node.obj.add(node.body);
    this.register(node);
    this.setLook(node, spec);
    this.setTransform(node, spec.position || [0, size.y / 2, 0], spec.rotation);
    return node;
  }

  // ---------- Mesh Engine 2.0 ----------

  /** Editable polygon mesh, from a primitive name or raw vertices and faces (local space, studs). */
  createMesh(spec = {}, parent = null) {
    const size = vec3(spec.size, new THREE.Vector3(4, 4, 4));
    const mesh = spec.vertices || spec.faces
      ? ops.clone(ops.validate({ verts: spec.vertices, faces: spec.faces }))
      : ops.primitive(spec.primitive || 'cube', size.toArray());
    const node = {
      type: 'EditMesh', parent, mesh, size: new THREE.Vector3(),
      name: spec.name || 'Mesh',
      color: '#a3a2a5', material: 'Plastic', transparency: 0, anchored: true, canCollide: true,
      obj: new THREE.Group(),
    };
    node.body = new THREE.Mesh(new THREE.BufferGeometry());
    node.obj.add(node.body);
    this.rebuildMesh(node);
    this.register(node);
    this.setLook(node, spec);
    const halfHeight = node.size.y / 2;
    this.setTransform(node, spec.position || [0, halfHeight, 0], spec.rotation);
    return node;
  }

  rebuildMesh(node) {
    const { g, faceOfTriangle } = polygonGeometry(node.mesh);
    node.body.geometry.dispose();
    node.body.geometry = g;
    node.body.userData.faceOfTriangle = faceOfTriangle;
    boundsOf(node.mesh).getSize(node.size);
  }

  /** Turn a part into an editable mesh, keeping its id, children and keyframes. */
  convertToMesh(node) {
    if (node.type === 'EditMesh') return node;
    const kinds = { Block: 'cube', Wedge: 'wedge', Cylinder: 'cylinder', Sphere: 'sphere' };
    if (!kinds[node.type] || node.limb) throw new Error('Only Block, Wedge, Cylinder and Sphere parts can be edited');
    node.mesh = ops.primitive(kinds[node.type], node.size.toArray());
    node.type = 'EditMesh';
    node.body.geometry = new THREE.BufferGeometry(); // the old one is shared
    node.body.scale.set(1, 1, 1);
    this.rebuildMesh(node);
    this.setLook(node, {});
    this.changed();
    return node;
  }

  /** One mesh operation, applied to a copy so a bad request changes nothing. */
  editMesh(node, operation, args = {}) {
    if (node.type !== 'EditMesh') throw new Error('Not an editable mesh; use convert_to_mesh first');
    const mesh = ops.clone(node.mesh);
    if (operation === 'extrude') ops.extrude(mesh, args.faces, args.distance);
    else if (operation === 'inset') ops.inset(mesh, args.faces, args.amount);
    else if (operation === 'subdivide') ops.subdivide(mesh, args.faces);
    else if (operation === 'delete_faces') ops.deleteFaces(mesh, args.faces);
    else if (operation === 'merge_vertices') ops.mergeVertices(mesh, args.vertices);
    else if (operation === 'transform_vertices') {
      ops.transformVertices(mesh, args.vertices || ops.vertsOfFaces(mesh, args.faces || []), args);
    } else throw new Error(`Unknown operation: ${operation}`);
    ops.validate(mesh);
    node.mesh = mesh;
    this.rebuildMesh(node);
    this.changed();
    return node;
  }

  /** OBJ text of every part and editable mesh (or one of them), in world space. */
  exportOBJ(only) {
    const kinds = { Block: 'cube', Spawn: 'cube', Wedge: 'wedge', Cylinder: 'cylinder', Sphere: 'sphere' };
    const list = [...this.nodes.values()].filter((n) => n.size && (!only || this.isInside(n, only)));
    if (!list.length) throw new Error('Nothing to export');
    return ops.toOBJ(list.map((n) => {
      const mesh = n.mesh || ops.primitive(kinds[n.type]);
      n.body.updateWorldMatrix(true, false);
      // Primitives are built at 4 studs; body.scale holds the real size.
      const unit = n.mesh ? 1 : 0.25;
      const verts = mesh.verts.map((v) => new THREE.Vector3(...v).multiplyScalar(unit).applyMatrix4(n.body.matrixWorld).toArray());
      return { name: this.path(n), verts, faces: mesh.faces };
    }));
  }

  createRig(spec = {}, parent = null) {
    const feet = vec3(spec.position, new THREE.Vector3());
    const rig = this.createModel(spec.name || 'Dummy', null, parent);
    this.setTransform(rig, arr(feet));
    rig.isRig = true;
    const made = {}, joints = {};
    for (const [name, parentName, joint, size, centre, color] of R15) {
      const owner = parentName ? made[parentName] : rig;
      const node = this.create({ name, size, color: spec.color || color }, owner);
      node.limb = true;
      joints[name] = new THREE.Vector3(...joint);
      // Move the group origin to the joint and keep the mesh at its centre.
      const origin = parentName ? joints[name].clone().sub(joints[parentName]) : joints[name];
      node.obj.position.copy(origin);
      node.obj.rotation.set(0, 0, 0);
      node.body.position.fromArray(centre).sub(joints[name]);
      made[name] = node;
    }
    if (spec.rotation) this.setTransform(rig, undefined, spec.rotation);
    return rig;
  }

  addImported(name, object) {
    const box = new THREE.Box3().setFromObject(object);
    const size = box.getSize(new THREE.Vector3());
    const centre = box.getCenter(new THREE.Vector3());
    // Put the group origin at the bottom centre and normalise absurd scales.
    object.position.set(-centre.x, -box.min.y, -centre.z);
    const obj = new THREE.Group();
    obj.add(object);
    const longest = Math.max(size.x, size.y, size.z) || 1;
    if (longest < 2 || longest > 100) obj.scale.setScalar(10 / longest);
    const node = this.register({
      type: 'Mesh', name, parent: null, obj, body: object, anchored: true, canCollide: true,
      bounds: { size: size.clone(), centre: new THREE.Vector3(0, size.y / 2, 0) },
      triangles: triangleCount(object),
    });
    this.select(node);
    this.focus(node);
    return node;
  }

  setLook(node, p) {
    if (node.type === 'Model' || node.type === 'Mesh') return;
    if (p.color !== undefined) {
      if (!/^#[0-9a-f]{6}$/i.test(p.color)) throw new Error('color must be #rrggbb');
      node.color = p.color.toLowerCase();
    }
    if (p.material !== undefined) {
      if (!Object.hasOwn(MATERIALS, p.material)) throw new Error(`Unknown material: ${p.material}`);
      node.material = p.material;
    }
    if (p.transparency !== undefined) node.transparency = THREE.MathUtils.clamp(Number(p.transparency) || 0, 0, 1);
    if (p.anchored !== undefined) node.anchored = !!p.anchored;
    if (p.canCollide !== undefined) node.canCollide = !!p.canCollide;
    node.body.material?.dispose();
    node.body.material = makeMaterial(node.material, node.color, node.transparency);
    // Hand-made faces may point either way, so draw both sides of editable meshes.
    if (node.type === 'EditMesh') node.body.material.side = THREE.DoubleSide;
  }

  /** World position of the object's centre and its world orientation. */
  worldTransform(node) {
    node.obj.updateWorldMatrix(true, true);
    const position = node.body && node.type !== 'Mesh'
      ? node.body.getWorldPosition(new THREE.Vector3())
      : node.obj.getWorldPosition(new THREE.Vector3());
    const quaternion = node.obj.getWorldQuaternion(new THREE.Quaternion());
    const euler = new THREE.Euler().setFromQuaternion(quaternion, 'YXZ');
    return { position, quaternion, rotation: [euler.x / DEG, euler.y / DEG, euler.z / DEG].map(round) };
  }

  setTransform(node, position, rotation) {
    const before = this.worldTransform(node).position;
    const holder = node.obj.parent;
    holder.updateWorldMatrix(true, false);
    if (rotation !== undefined) {
      const r = vec3(rotation, new THREE.Vector3()).multiplyScalar(DEG);
      const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(r.x, r.y, r.z, 'YXZ'));
      node.obj.quaternion.copy(holder.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(q));
    }
    const wanted = position !== undefined ? vec3(position, before) : before;
    const delta = wanted.clone().sub(this.worldTransform(node).position);
    const origin = node.obj.getWorldPosition(new THREE.Vector3()).add(delta);
    node.obj.position.copy(holder.worldToLocal(origin));
    node.obj.updateWorldMatrix(false, true);
  }

  setSize(node, size) {
    if (!node.size) throw new Error('Only parts have a size; scale Models with animate_object or the Scale tool');
    const v = vec3(size, node.size);
    v.set(Math.max(0.05, Math.abs(v.x)), Math.max(0.05, Math.abs(v.y)), Math.max(0.05, Math.abs(v.z)));
    if (node.mesh) {
      // Resize by stretching the vertices; a flat axis stays flat.
      const ratio = ['x', 'y', 'z'].map((k) => (node.size[k] > 1e-6 ? v[k] / node.size[k] : 1));
      node.mesh.verts = node.mesh.verts.map((p) => p.map((n, i) => n * ratio[i]));
      return this.rebuildMesh(node);
    }
    node.size.copy(v);
    node.body.scale.copy(v);
  }

  modify(node, p) {
    // Validate everything first so a bad field leaves the object untouched.
    for (const k of ['position', 'rotation', 'size']) if (p[k] !== undefined) vec3(p[k], new THREE.Vector3());
    this.setLook(node, p);
    if (p.name) node.name = String(p.name).slice(0, 100);
    if (p.size !== undefined) this.setSize(node, p.size);
    if (p.position !== undefined || p.rotation !== undefined) this.setTransform(node, p.position, p.rotation);
    this.changed();
  }

  bakeScale(node) {
    if (!node?.size) return;
    const s = node.obj.scale;
    if (s.x === 1 && s.y === 1 && s.z === 1) return;
    const step = this.snap || 0.05;
    const next = ['x', 'y', 'z'].map((k) => Math.max(step, Math.round(Math.abs(node.size[k] * s[k]) / step) * step));
    node.body.position.multiply(s);
    s.set(1, 1, 1);
    this.setSize(node, next);
  }

  remove(node) {
    for (const child of [...this.nodes.values()].filter((n) => n.parent === node)) this.remove(child);
    if (this.selected === node) this.select(null);
    if (node.type === 'Mesh') {
      node.body.traverse((o) => {
        if (!o.isMesh) return;
        o.geometry.disposeBoundsTree?.();
        o.geometry.dispose();
        for (const m of [o.material].flat()) {
          Object.values(m).forEach((v) => v?.isTexture && v.dispose());
          m.dispose();
        }
      });
    } else {
      node.body?.material.dispose();
      if (node.mesh) node.body.geometry.dispose(); // part geometry is shared
    }
    node.obj.removeFromParent();
    this.nodes.delete(node.id);
    this.dispatchEvent(new CustomEvent('removed', { detail: node.id }));
    this.changed();
  }

  clear() {
    for (const n of [...this.nodes.values()]) if (!n.parent && this.nodes.has(n.id)) this.remove(n);
  }

  duplicate(node) {
    if (!node.size || node.limb) throw new Error('Duplicate works on single parts');
    const w = this.worldTransform(node);
    w.position.x += node.size.x + 1;
    const copy = this.create({
      type: node.type, name: node.name, size: node.size.toArray(), color: node.color, material: node.material,
      vertices: node.mesh?.verts, faces: node.mesh?.faces,
      transparency: node.transparency, anchored: node.anchored, canCollide: node.canCollide,
      position: w.position.toArray(), rotation: w.rotation,
    }, node.parent);
    this.select(copy);
    this.changed();
  }

  path(node) { return node.parent ? `${this.path(node.parent)}/${node.name}` : node.name; }

  find(ref) {
    if (this.nodes.has(ref)) return this.nodes.get(ref);
    const all = [...this.nodes.values()];
    let hits = all.filter((n) => this.path(n) === ref);
    if (!hits.length) hits = all.filter((n) => n.name === ref);
    if (!hits.length) {
      // "Dummy/RightUpperArm" matches even though other limbs sit in between.
      const wanted = String(ref).split('/');
      const last = wanted.pop();
      hits = all.filter((n) => {
        if (n.name !== last) return false;
        let i = wanted.length - 1;
        for (let p = n.parent; p && i >= 0; p = p.parent) if (p.name === wanted[i]) i--;
        return i < 0;
      });
    }
    if (!hits.length) throw new Error(`Nothing called "${ref}"`);
    if (hits.length > 1) throw new Error(`"${ref}" is ambiguous; use an id: ${hits.map((n) => n.id).join(', ')}`);
    return hits[0];
  }

  info(node) {
    const w = this.worldTransform(node);
    const out = { id: node.id, name: node.name, type: node.isRig ? 'R15Rig' : node.type, position: arr(w.position), rotation: w.rotation };
    if (node.size) {
      Object.assign(out, {
        size: arr(node.size), color: node.color, material: node.material, transparency: node.transparency,
        anchored: node.anchored, canCollide: node.canCollide, triangles: triangleCount(node.body),
      });
    }
    if (node.mesh) Object.assign(out, { vertices: node.mesh.verts.length, faces: node.mesh.faces.length });
    if (node.type === 'Mesh') Object.assign(out, { size: arr(node.bounds.size.clone().multiply(node.obj.scale)), triangles: node.triangles });
    return out;
  }

  // ---------- selection, gizmo, camera ----------

  select(node) {
    this.selected = node;
    this.outline.visible = !!node && !this.editing;
    if (node) this.outline.setFromObject(node.obj);
    this.refreshGizmo();
    this.dispatchEvent(new Event('select'));
  }

  setTool(tool) { this.tool = tool; this.refreshGizmo(); }

  refreshGizmo() {
    if (this.editing) return; // Edit Mode drives the gizmo
    if (this.selected && !this.playing && this.tool && this.tool !== 'select') {
      this.gizmo.setMode(this.tool);
      this.gizmo.setSpace(this.tool === 'translate' ? 'world' : 'local');
      this.gizmo.attach(this.selected.obj);
    } else this.gizmo.detach();
  }

  setSnap(v) {
    this.snap = v;
    this.gizmo.setTranslationSnap(v || null);
    this.gizmo.setRotationSnap(v ? 15 * DEG : null);
    this.gizmo.setScaleSnap(null);
  }

  focus(node) {
    const box = new THREE.Box3().setFromObject(node.obj);
    if (box.isEmpty()) return;
    const centre = box.getCenter(new THREE.Vector3());
    const dist = Math.max(8, box.getSize(new THREE.Vector3()).length() * 1.6);
    const dir = this.camera.position.clone().sub(this.orbit.target).normalize();
    this.orbit.target.copy(centre);
    this.camera.position.copy(centre).addScaledVector(dir, dist);
    this.orbit.update();
  }

  viewFrom(face) {
    const dirs = { front: [0, 0, -1], back: [0, 0, 1], right: [1, 0, 0], left: [-1, 0, 0], top: [0, 1, 0.001], bottom: [0, -1, 0.001] };
    const dist = this.camera.position.distanceTo(this.orbit.target);
    this.camera.position.copy(this.orbit.target).addScaledVector(new THREE.Vector3(...dirs[face]).normalize(), dist);
    this.orbit.update();
  }

  bindTap(canvas) {
    let start = null;
    canvas.addEventListener('pointerdown', (e) => {
      start = e.isPrimary && !this.gizmo.axis ? { x: e.clientX, y: e.clientY, t: performance.now() } : null;
    });
    canvas.addEventListener('pointerup', (e) => {
      if (!start || this.playing || this.gizmo.dragging) return;
      if (Math.hypot(e.clientX - start.x, e.clientY - start.y) > 8 || performance.now() - start.t > 500) return;
      if (this.pick) return this.pick(e.clientX, e.clientY);
      const r = canvas.getBoundingClientRect();
      this.raycaster.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), this.camera);
      this.raycaster.far = Infinity;
      const hit = this.raycaster.intersectObjects(this.world.children, true)[0];
      let o = hit?.object;
      while (o && !o.userData.node) o = o.parent;
      this.select(o ? o.userData.node : null);
    });
  }

  // ---------- playtest ----------

  setPlaying(on) {
    if (on === this.playing) return;
    this.playing = on;
    if (on) {
      this.editView = { position: this.camera.position.clone(), target: this.orbit.target.clone() };
      this.select(null);
      const spawn = [...this.nodes.values()].find((n) => n.type === 'Spawn');
      const at = spawn ? this.worldTransform(spawn).position : new THREE.Vector3(0, 0, 8);
      if (spawn) at.y += spawn.size.y / 2;
      this.avatar = this.createRig({ name: 'Player', position: at.toArray() });
      this.avatar.hidden = true;
      this.velocityY = 0;
      this.grounded = false;
      this.camYaw = 0;
      this.camPitch = 0.35;
      this.walk = 0;
      this.orbit.enabled = false;
    } else {
      this.remove(this.avatar);
      this.avatar = null;
      this.camera.position.copy(this.editView.position);
      this.orbit.target.copy(this.editView.target);
      this.orbit.enabled = true;
      this.orbit.update();
    }
    this.changed();
  }

  jump() { if (this.playing && this.grounded) { this.velocityY = 45; this.grounded = false; } }

  solids() {
    const list = [this.baseplate];
    for (const n of this.nodes.values()) {
      if (n.canCollide && n.body && n.parent !== this.avatar && !this.isInside(n, this.avatar)) list.push(n.body);
    }
    return list;
  }

  isInside(node, ancestor) {
    for (let n = node; n; n = n.parent) if (n === ancestor) return true;
    return false;
  }

  ray(origin, dir, far, solids) {
    this.raycaster.set(origin, dir);
    this.raycaster.far = far;
    return this.raycaster.intersectObjects(solids, true)[0];
  }

  updatePlay(dt) {
    const { L, R } = this.sticks;
    this.camYaw -= R.x * dt * 2.5;
    this.camPitch = THREE.MathUtils.clamp(this.camPitch + R.y * dt * 1.8, -0.2, 1.3);
    const p = this.avatar.obj.position;
    const solids = this.solids();

    const forward = new THREE.Vector3(-Math.sin(this.camYaw), 0, -Math.cos(this.camYaw));
    const right = new THREE.Vector3(-forward.z, 0, forward.x);
    const move = forward.multiplyScalar(-L.y).addScaledVector(right, L.x);
    const amount = Math.min(1, move.length());
    if (amount > 0.05) {
      move.normalize();
      const step = 16 * amount * dt;
      // Knee and chest rays block walls; anything lower than 2 studs is stepped up.
      const blocked = [2.1, 4].some((h) => this.ray(new THREE.Vector3(p.x, p.y + h, p.z), move, step + 0.8, solids));
      if (!blocked) p.addScaledVector(move, step);
      this.avatar.obj.rotation.y = Math.atan2(-move.x, -move.z);
      this.walk += dt * 10;
    }

    this.velocityY -= 120 * dt;
    let y = p.y + this.velocityY * dt;
    const ground = this.ray(new THREE.Vector3(p.x, p.y + 2, p.z), new THREE.Vector3(0, -1, 0), 2 + Math.max(0, p.y - y) + 0.05, solids);
    if (ground && this.velocityY <= 0 && y <= ground.point.y + 0.05) {
      y = ground.point.y;
      this.velocityY = 0;
      this.grounded = true;
    } else this.grounded = false;
    p.y = y;
    if (p.y < -100) p.set(0, 20, 8);

    const swing = amount > 0.05 ? Math.sin(this.walk) * 0.7 : 0;
    for (const n of this.nodes.values()) {
      if (!n.limb || !this.isInside(n, this.avatar)) continue;
      if (n.name.endsWith('UpperLeg')) n.obj.rotation.x = n.name.startsWith('Left') ? swing : -swing;
      if (n.name.endsWith('UpperArm')) n.obj.rotation.x = n.name.startsWith('Left') ? -swing : swing;
    }

    const head = new THREE.Vector3(p.x, p.y + 4.5, p.z);
    const back = new THREE.Vector3(Math.sin(this.camYaw) * Math.cos(this.camPitch), Math.sin(this.camPitch), Math.cos(this.camYaw) * Math.cos(this.camPitch));
    const wall = this.ray(head, back, 16, solids);
    this.camera.position.copy(head).addScaledVector(back, wall ? Math.max(1, wall.distance - 0.5) : 16);
    this.camera.lookAt(head);
  }

  updateEditSticks(dt) {
    const { L, R } = this.sticks;
    if (!(L.x || L.y || R.x || R.y)) return;
    const forward = this.camera.getWorldDirection(new THREE.Vector3());
    const right = new THREE.Vector3().crossVectors(forward, this.camera.up).normalize();
    const speed = Math.max(10, this.camera.position.distanceTo(this.orbit.target)) * dt;
    const move = forward.multiplyScalar(-L.y * speed).addScaledVector(right, L.x * speed);
    this.camera.position.add(move);
    this.orbit.target.add(move);

    const offset = this.orbit.target.clone().sub(this.camera.position);
    const s = new THREE.Spherical().setFromVector3(offset);
    s.theta -= R.x * dt * 2;
    s.phi = THREE.MathUtils.clamp(s.phi + R.y * dt * 1.5, 0.1, Math.PI - 0.1);
    this.orbit.target.copy(this.camera.position).add(offset.setFromSpherical(s));
  }

  update(dt) {
    if (this.playing) this.updatePlay(dt);
    else {
      this.updateEditSticks(dt);
      this.orbit.update();
      if (this.selected) this.outline.setFromObject(this.selected.obj);
    }
  }
}
