import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { computeBoundsTree, disposeBoundsTree, acceleratedRaycast } from 'three-mesh-bvh';

THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
THREE.BufferGeometry.prototype.disposeBoundsTree = disposeBoundsTree;
THREE.Mesh.prototype.raycast = acceleratedRaycast;

const DRACO_PATH = 'https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/libs/draco/';
const base = (s) => decodeURIComponent(s).split(/[\\/]/).pop().toLowerCase();

/** Load a .glb/.gltf/.obj from the picked files (companion .bin/textures allowed). */
export async function loadModel(files) {
  const list = [...files];
  const main = list.find((f) => /\.(glb|gltf|obj)$/i.test(f.name));
  if (!main) throw new Error('Pick a .glb, .gltf or .obj file');

  const urls = new Map(list.map((f) => [f.name.toLowerCase(), URL.createObjectURL(f)]));
  const manager = new THREE.LoadingManager();
  manager.setURLModifier((u) => (u.startsWith('blob:') || u.startsWith('data:') ? urls.get(base(u)) || u : urls.get(base(u)) || u));
  let pendingItems = false;
  const idle = new Promise((resolve) => {
    manager.onStart = () => { pendingItems = true; };
    manager.onLoad = resolve;
  });

  let draco;
  try {
    const url = urls.get(main.name.toLowerCase());
    let root;
    if (/\.obj$/i.test(main.name)) {
      root = await new OBJLoader(manager).loadAsync(url);
    } else {
      draco = new DRACOLoader().setDecoderPath(DRACO_PATH);
      const loader = new GLTFLoader(manager).setDRACOLoader(draco).setMeshoptDecoder(MeshoptDecoder);
      root = (await loader.loadAsync(url)).scene;
    }
    // Wait for any textures before the object URLs are revoked.
    if (pendingItems) await Promise.race([idle, new Promise((r) => setTimeout(r, 4000))]);
    return { name: main.name.replace(/\.[^.]+$/, ''), object: optimize(root) };
  } finally {
    urls.forEach((u) => URL.revokeObjectURL(u));
    draco?.dispose();
  }
}

/** Plain float attribute, whatever the source (quantized or interleaved). */
function toFloat(attr) {
  const out = new Float32Array(attr.count * attr.itemSize);
  for (let i = 0; i < attr.count; i++) {
    for (let k = 0; k < attr.itemSize; k++) out[i * attr.itemSize + k] = attr.getComponent(i, k);
  }
  return new THREE.BufferAttribute(out, attr.itemSize);
}

/** Merge static sub-meshes by material to cut draw calls, then build BVHs. */
export function optimize(root) {
  root.updateMatrixWorld(true);
  const buckets = new Map();
  const keep = [];
  const meshes = [];
  root.traverse((o) => { if (o.isMesh) meshes.push(o); });
  if (!meshes.length) throw new Error('No meshes in that file');

  for (const m of meshes) {
    const simple = !m.isSkinnedMesh && !m.isInstancedMesh && !Array.isArray(m.material)
      && !Object.keys(m.geometry.morphAttributes).length;
    if (!simple) { keep.push(m); continue; }

    let g = new THREE.BufferGeometry();
    for (const key of ['position', 'normal', 'uv', 'color']) {
      if (m.geometry.attributes[key]) g.setAttribute(key, toFloat(m.geometry.attributes[key]));
    }
    if (m.geometry.index) g.setIndex(Array.from(m.geometry.index.array));
    if (g.index) g = g.toNonIndexed();
    if (!g.attributes.normal) g.computeVertexNormals();
    g.applyMatrix4(m.matrixWorld);
    if (m.matrixWorld.determinant() < 0) flipWinding(g);

    const key = m.material.uuid + '|' + Object.keys(g.attributes).sort().join();
    if (!buckets.has(key)) buckets.set(key, { material: m.material, list: [] });
    buckets.get(key).list.push(g);
  }

  const out = new THREE.Group();
  for (const { material, list } of buckets.values()) {
    const merged = list.length > 1 ? mergeGeometries(list, false) : list[0];
    if (list.length > 1) list.forEach((g) => g.dispose());
    out.add(new THREE.Mesh(merged, material));
  }
  for (const m of keep) out.attach(m);
  meshes.filter((m) => !keep.includes(m)).forEach((m) => m.geometry.dispose());

  out.traverse((o) => {
    if (o.isMesh && !o.isSkinnedMesh) o.geometry.computeBoundsTree();
  });
  return out;
}

function flipWinding(g) {
  for (const a of Object.values(g.attributes)) {
    const s = a.itemSize;
    for (let v = 0; v < a.count; v += 3) {
      for (let k = 0; k < s; k++) {
        const i = (v + 1) * s + k, j = (v + 2) * s + k;
        [a.array[i], a.array[j]] = [a.array[j], a.array[i]];
      }
    }
  }
}

export function triangleCount(object) {
  let n = 0;
  object.traverse((o) => {
    if (o.isMesh) n += (o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count) / 3;
  });
  return Math.round(n);
}
