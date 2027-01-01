import * as THREE from 'three';

export const FPS = 30;
export const MAX_FRAME = 120;
const DEG = Math.PI / 180;
const PROPS = ['position', 'rotation', 'scale', 'color'];

export const EASING = {
  linear: (t) => t,
  easeInOut: (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2),
  bounce: (t) => {
    const n = 7.5625, d = 2.75;
    if (t < 1 / d) return n * t * t;
    if (t < 2 / d) return n * (t -= 1.5 / d) * t + 0.75;
    if (t < 2.5 / d) return n * (t -= 2.25 / d) * t + 0.9375;
    return n * (t -= 2.625 / d) * t + 0.984375;
  },
};

export class Timeline extends EventTarget {
  constructor(studio) {
    super();
    this.studio = studio;
    this.tracks = new Map(); // node id -> { position: [keys], ..., rest: {} }
    this.length = MAX_FRAME;
    this.frame = 0;
    this.playing = false;
    this.loop = true;
    studio.addEventListener('removed', (e) => { this.tracks.delete(e.detail); this.changed(); });
  }

  changed() { this.dispatchEvent(new Event('change')); }

  /**
   * Add one keyframe. Values are user facing: world studs/degrees for normal
   * objects, joint angle and offset for rig limbs, multiplier for scale.
   */
  addKey(node, frame, values, easing = 'easeInOut') {
    if (!Number.isInteger(frame) || frame < 0 || frame > MAX_FRAME) throw new Error('frame must be 0-120');
    if (!Object.hasOwn(EASING, easing)) throw new Error(`Unknown easing: ${easing}`);
    for (const prop of PROPS) {
      const v = values[prop];
      if (v === undefined) continue;
      if (prop === 'color') {
        if (!node.size || !/^#[0-9a-f]{6}$/i.test(v)) throw new Error('color keys need a part and #rrggbb');
      } else if (!Array.isArray(v) || v.length !== 3 || !v.every(Number.isFinite)) {
        throw new Error(`${prop} must be [x, y, z]`);
      }
    }
    let track = this.tracks.get(node.id);
    if (!track) this.tracks.set(node.id, (track = { rest: {} }));

    for (const prop of PROPS) {
      if (values[prop] === undefined) continue;
      if (!track[prop]) {
        track[prop] = [];
        track.rest[prop] = this.capture(node, prop);
      }
      const value = prop === 'color' ? values[prop] : this.toLocal(node, track, prop, values[prop]);
      const keys = track[prop].filter((k) => k.frame !== frame);
      keys.push({ frame, value, easing });
      track[prop] = keys.sort((a, b) => a.frame - b.frame);
    }
    this.changed();
  }

  capture(node, prop) {
    if (prop === 'position') return node.obj.position.clone();
    if (prop === 'rotation') return node.obj.quaternion.clone();
    if (prop === 'scale') return node.obj.scale.clone();
    return node.color;
  }

  /** Convert a world space value into the object's parent space (rest pose). */
  toLocal(node, track, prop, value) {
    if (node.limb || prop === 'scale') return [...value];
    return this.atRest(() => {
      const holder = node.obj.parent;
      holder.updateWorldMatrix(true, false);
      const parentQ = holder.getWorldQuaternion(new THREE.Quaternion());
      if (prop === 'rotation') {
        if (Math.abs(parentQ.w) > 0.9999) return [...value]; // keeps multi-turn spins
        const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(value[0] * DEG, value[1] * DEG, value[2] * DEG, 'YXZ'));
        const e = new THREE.Euler().setFromQuaternion(parentQ.invert().multiply(q), 'YXZ');
        return [e.x / DEG, e.y / DEG, e.z / DEG];
      }
      const origin = new THREE.Vector3(...value);
      if (node.body && node.type !== 'Mesh') {
        const centre = node.body.getWorldPosition(new THREE.Vector3());
        origin.sub(centre.sub(node.obj.getWorldPosition(new THREE.Vector3())));
      }
      return holder.worldToLocal(origin).toArray();
    });
  }

  /** Current pose of an object expressed as key values (for the "+ Key" button). */
  currentValues(node) {
    const track = this.tracks.get(node.id);
    const rest = track?.rest || {};
    const out = { scale: node.obj.scale.toArray().map((v, i) => v / (rest.scale?.toArray()[i] || 1)) };
    if (node.limb) {
      const base = rest.rotation || node.obj.quaternion;
      const e = new THREE.Euler().setFromQuaternion(base.clone().invert().multiply(node.obj.quaternion), 'YXZ');
      out.rotation = [e.x / DEG, e.y / DEG, e.z / DEG];
      out.position = node.obj.position.clone().sub(rest.position || node.obj.position).toArray();
    } else {
      const w = this.studio.worldTransform(node);
      out.rotation = w.rotation;
      out.position = w.position.toArray();
    }
    if (node.size) out.color = `#${node.body.material.color.getHexString()}`;
    return out;
  }

  /** After a rest-pose edit, keep the edit as the new rest value. */
  rebase(node, patch) {
    const rest = this.tracks.get(node.id)?.rest;
    if (!rest) return;
    const touched = {
      position: patch.position || patch.rotation, rotation: patch.rotation,
      scale: false, color: patch.color || patch.material || patch.transparency !== undefined,
    };
    for (const prop of Object.keys(rest)) if (touched[prop]) rest[prop] = this.capture(node, prop);
  }

  removeKey(node, frame) {
    const track = this.tracks.get(node.id);
    if (!track || !this.frames(node.id).includes(frame)) throw new Error(`No keyframe at frame ${frame}`);
    for (const prop of PROPS) {
      if (!track[prop]) continue;
      track[prop] = track[prop].filter((k) => k.frame !== frame);
      if (track[prop].length) continue;
      this.restore(node, { rest: { [prop]: track.rest[prop] } });
      delete track[prop];
      delete track.rest[prop];
    }
    if (!this.frames(node.id).length) this.tracks.delete(node.id);
    this.seek(this.frame);
  }

  /** Re-parent, keeping the rest pose and keyframes in the same place in the world. */
  reparent(node, parent) {
    const { studio } = this;
    if (node.limb) throw new Error('Rig limbs cannot be re-parented');
    if (parent && (parent.type === 'Mesh' || parent.isRig)) throw new Error('Parent must be a Model or a part');
    if (parent && studio.isInside(parent, node)) throw new Error('Cannot parent an object to itself or its children');

    // Rest pose everything, so parents are measured without animation.
    for (const [id, track] of this.tracks) this.restore(studio.nodes.get(id), track);
    const from = node.obj.parent;
    const to = parent ? parent.obj : studio.world;
    studio.scene.updateMatrixWorld(true);
    const change = to.matrixWorld.clone().invert().multiply(from.matrixWorld);
    const turn = to.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(from.getWorldQuaternion(new THREE.Quaternion()));
    to.attach(node.obj);
    node.parent = parent;

    const track = this.tracks.get(node.id);
    if (track) {
      for (const prop of Object.keys(track.rest)) if (prop !== 'color') track.rest[prop] = this.capture(node, prop);
      for (const k of track.position || []) k.value = new THREE.Vector3(...k.value).applyMatrix4(change).toArray();
      if (Math.abs(turn.w) < 0.9999) {
        for (const k of track.rotation || []) {
          const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(k.value[0] * DEG, k.value[1] * DEG, k.value[2] * DEG, 'YXZ'));
          const e = new THREE.Euler().setFromQuaternion(turn.clone().multiply(q), 'YXZ');
          k.value = [e.x / DEG, e.y / DEG, e.z / DEG];
        }
      }
    }
    this.apply();
    studio.changed();
    this.changed();
  }

  clear(node) {
    const track = this.tracks.get(node.id);
    if (!track) return;
    this.restore(node, track);
    this.tracks.delete(node.id);
    this.changed();
  }

  restore(node, track) {
    const r = track.rest;
    if (r.position) node.obj.position.copy(r.position);
    if (r.rotation) node.obj.quaternion.copy(r.rotation);
    if (r.scale) node.obj.scale.copy(r.scale);
    if (r.color) this.paint(node, r.color);
  }

  paint(node, color) {
    node.body.material.color.set(color);
    if (node.material === 'Neon') node.body.material.emissive.set(color);
  }

  /** Run fn with every animated property at its rest value, then re-pose. */
  atRest(fn) {
    if (this.resting) return fn();
    this.resting = true;
    const saved = [];
    for (const [id, track] of this.tracks) {
      const node = this.studio.nodes.get(id);
      const now = {};
      for (const prop of Object.keys(track.rest)) now[prop] = prop === 'color' ? `#${node.body.material.color.getHexString()}` : this.capture(node, prop);
      saved.push([node, track, now]);
      this.restore(node, track);
    }
    try {
      return fn();
    } finally {
      // Properties first animated inside fn were never posed, so they are not in `now`.
      for (const [node, track, now] of saved) this.restore(node, { ...track, rest: now });
      this.resting = false;
    }
  }

  sample(keys, frame) {
    let i = keys.findIndex((k) => k.frame >= frame);
    if (i === -1) i = keys.length - 1;
    const b = keys[i];
    const a = i > 0 && b.frame > frame ? keys[i - 1] : b;
    const t = a === b ? 0 : EASING[b.easing]((frame - a.frame) / (b.frame - a.frame));
    return [a.value, b.value, t];
  }

  apply(frame = this.frame) {
    for (const [id, track] of this.tracks) {
      const node = this.studio.nodes.get(id);
      for (const prop of PROPS) {
        if (!track[prop]) continue;
        const [a, b, t] = this.sample(track[prop], frame);
        if (prop === 'color') {
          this.paint(node, new THREE.Color(a).lerp(new THREE.Color(b), t));
          continue;
        }
        const v = a.map((x, i) => x + (b[i] - x) * t);
        const rest = track.rest[prop];
        if (prop === 'position') {
          node.obj.position.set(...v);
          if (node.limb) node.obj.position.add(rest);
        } else if (prop === 'rotation') {
          node.obj.quaternion.setFromEuler(new THREE.Euler(v[0] * DEG, v[1] * DEG, v[2] * DEG, 'YXZ'));
          if (node.limb) node.obj.quaternion.premultiply(rest);
        } else node.obj.scale.set(...v).multiply(rest);
      }
    }
  }

  seek(frame) {
    this.frame = THREE.MathUtils.clamp(frame, 0, this.length);
    this.apply();
    this.changed();
  }

  setLength(n) {
    this.length = THREE.MathUtils.clamp(Math.round(n) || 1, 1, MAX_FRAME);
    this.seek(this.frame);
  }

  play() {
    if (this.frame >= this.length) this.frame = 0;
    this.playing = true;
    this.changed();
  }

  pause() { this.playing = false; this.changed(); }
  stop() { this.playing = false; this.seek(0); }

  update(dt) {
    if (!this.playing) return;
    let f = this.frame + dt * FPS;
    if (f >= this.length) {
      if (this.loop) f %= this.length;
      else { f = this.length; this.playing = false; }
    }
    this.seek(f);
  }

  describe(node) {
    const track = this.tracks.get(node.id);
    if (!track) return undefined;
    const out = {};
    for (const p of PROPS) {
      if (track[p]) out[p] = track[p].map((k) => ({ frame: k.frame, value: k.value, easing: k.easing }));
    }
    return out;
  }

  frames(id) {
    const track = this.tracks.get(id);
    return [...new Set(PROPS.flatMap((p) => track?.[p]?.map((k) => k.frame) || []))];
  }
}
