import * as THREE from 'three';
import { MATERIALS } from './studio.js';

const esc = (s) => String(s)
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const num = (n) => +n.toFixed(5);

const str = (name, v) => `<string name="${name}">${esc(v)}</string>`;
const bool = (name, v) => `<bool name="${name}">${!!v}</bool>`;
const float = (name, v) => `<float name="${name}">${num(v)}</float>`;
const token = (name, v) => `<token name="${name}">${v}</token>`;
const vector = (name, v) => `<Vector3 name="${name}"><X>${num(v.x)}</X><Y>${num(v.y)}</Y><Z>${num(v.z)}</Z></Vector3>`;

function cframe(p, q) {
  const e = new THREE.Matrix4().makeRotationFromQuaternion(q).elements;
  const r = [e[0], e[4], e[8], e[1], e[5], e[9], e[2], e[6], e[10]];
  const names = ['R00', 'R01', 'R02', 'R10', 'R11', 'R12', 'R20', 'R21', 'R22'];
  return `<CoordinateFrame name="CFrame"><X>${num(p.x)}</X><Y>${num(p.y)}</Y><Z>${num(p.z)}</Z>${r.map((v, i) => `<${names[i]}>${num(v)}</${names[i]}>`).join('')}</CoordinateFrame>`;
}

/** Build the .rbxlx XML in memory from the rest pose. */
export function serialize(studio, timeline) {
  return timeline.atRest(() => {
    let ref = 0;
    const item = (cls, props, children = '') => `<Item class="${cls}" referent="RBX${++ref}"><Properties>${props}</Properties>${children}</Item>`;

    const part = (cls, name, position, quaternion, size, look, extra = '') => item(cls, [
      str('Name', name),
      cframe(position, quaternion),
      vector('size', size),
      `<Color3uint8 name="Color3uint8">${(0xff000000 + parseInt(look.color.slice(1), 16)) >>> 0}</Color3uint8>`,
      token('Material', MATERIALS[look.material]),
      float('Transparency', look.transparency),
      bool('Anchored', look.anchored),
      bool('CanCollide', look.canCollide),
      extra,
    ].join(''));

    const all = [...studio.nodes.values()].filter((n) => !studio.avatar || !studio.isInside(n, studio.avatar));
    const childrenOf = (node) => all.filter((n) => n.parent === node);
    const limbsUnder = (node) => childrenOf(node).flatMap((n) => [n, ...limbsUnder(n)]);

    const write = (node, flat = false) => {
      const children = () => (flat ? '' : childrenOf(node).map((n) => write(n)).join(''));
      if (node.type === 'Model') {
        const inner = node.isRig ? limbsUnder(node).map((n) => write(n, true)).join('') : children();
        return item('Model', str('Name', node.name), inner);
      }
      const w = studio.worldTransform(node);
      const scale = node.obj.getWorldScale(new THREE.Vector3());
      if (node.type === 'Mesh' || node.type === 'EditMesh') {
        // Mesh geometry needs an uploaded asset id, so export a placeholder box.
        const edited = node.type === 'EditMesh';
        const centre = edited
          ? node.body.localToWorld(new THREE.Box3().setFromPoints(node.mesh.verts.map((v) => new THREE.Vector3(...v))).getCenter(new THREE.Vector3()))
          : node.obj.localToWorld(node.bounds.centre.clone());
        const box = part('Part', `${node.name}_MeshPlaceholder`, centre, w.quaternion, (edited ? node.size : node.bounds.size).clone().multiply(scale),
          { color: edited ? node.color : '#a3a2a5', material: edited ? node.material : 'Plastic', transparency: 0.5, anchored: true, canCollide: node.canCollide });
        const nested = children();
        return nested ? box.replace(/<\/Item>$/, `${nested}</Item>`) : box;
      }
      const size = node.size.clone().multiply(scale);
      const cls = node.type === 'Wedge' ? 'WedgePart' : node.type === 'Spawn' ? 'SpawnLocation' : 'Part';
      const shape = cls === 'WedgePart' ? '' : token('shape', node.type === 'Sphere' ? 0 : node.type === 'Cylinder' ? 2 : 1);
      const xml = part(cls, node.name, w.position, w.quaternion, size, node, shape);
      const inner = children();
      return inner ? xml.replace(/<\/Item>$/, `${inner}</Item>`) : xml;
    };

    const base = part('Part', 'Baseplate', new THREE.Vector3(0, -0.5, 0), new THREE.Quaternion(), new THREE.Vector3(256, 1, 256),
      { color: '#5b5f66', material: 'Plastic', transparency: 0, anchored: true, canCollide: true }, token('shape', 1));
    const content = (studio.baseplate.visible ? base : '') + childrenOf(null).map((n) => write(n)).join('');
    const workspace = item('Workspace', str('Name', 'Workspace'), content);

    return `<roblox xmlns:xmime="http://www.w3.org/2005/05/xmlmime" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:noNamespaceSchemaLocation="http://www.roblox.com/roblox.xsd" version="4">\n${workspace}\n</roblox>\n`;
  });
}

export async function publishPlace({ xml, apiKey, universeId, placeId, workerUrl, versionType }) {
  if (!apiKey) throw new Error('Enter your Open Cloud API key');
  if (!/^\d+$/.test(universeId) || !/^\d+$/.test(placeId)) throw new Error('Universe ID and Place ID must be numbers');
  if (!/^https:\/\//.test(workerUrl)) throw new Error('Worker URL must start with https://');
  const res = await fetch(`${workerUrl.replace(/\/+$/, '')}/publish/${universeId}/${placeId}?versionType=${versionType}`, {
    method: 'POST',
    headers: { 'x-api-key': apiKey, 'content-type': 'application/xml' },
    body: xml,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Roblox said ${res.status}: ${text.slice(0, 300)}`);
  try { return JSON.parse(text).versionNumber; } catch { return undefined; }
}

/** Share sheet on Android, download in a browser. Only runs when you tap it. */
export async function exportRbxlx(xml, filename = 'RobixBlender.rbxlx') {
  const cap = window.Capacitor;
  if (cap?.isNativePlatform?.()) {
    const { Filesystem, Share } = cap.Plugins;
    const { uri } = await Filesystem.writeFile({ path: filename, data: xml, directory: 'CACHE', encoding: 'utf8' });
    await Share.share({ title: filename, files: [uri] });
    return;
  }
  const url = URL.createObjectURL(new Blob([xml], { type: 'application/xml' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
