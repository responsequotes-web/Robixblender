import { serialize } from './publish.js';
import { centroid, faceNormal } from './meshOps.js';

const STORE = 'robix-mcp';
export const DEFAULT_WORKER = 'https://robixblender.responsequotes.workers.dev';
const SESSION_RE = /^[A-Za-z0-9_-]{16,64}$/;
const load = () => { try { return JSON.parse(localStorage.getItem(STORE)) || {}; } catch { return {}; } };

export const newSessionId = () => 'robix-' + [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, '0')).join('');

export class McpClient extends EventTarget {
  constructor(studio, timeline) {
    super();
    this.studio = studio;
    this.timeline = timeline;
    const saved = load();
    this.base = saved.base || DEFAULT_WORKER;
    this.session = saved.session || newSessionId();
    // Save straight away so the link stays the same after the app restarts.
    try { localStorage.setItem(STORE, JSON.stringify({ base: this.base, session: this.session })); } catch { /* not kept */ }
    this.status = 'Disconnected';
    this.socket = null;
    this.wanted = false;
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && this.wanted && this.socket?.readyState > 1) this.open();
    });
    window.addEventListener('online', () => { if (this.wanted) this.open(); });
  }

  get url() { return this.base ? `${this.base}/mcp?session=${this.session}` : ''; }

  /** Set the Worker URL and Session ID. A pasted full MCP link fills in both. */
  configure(input, session = this.session) {
    let base = input.trim();
    const link = base.match(/^(.*?)\/(?:mcp|ws)(?:\?session=|\/)([A-Za-z0-9_-]+)\/?$/);
    if (link) [, base, session] = link;
    base = base.replace(/\/+$/, '');
    if (base && !/^https?:\/\//.test(base)) base = `https://${base}`;
    session = session.trim();
    if (!SESSION_RE.test(session)) throw new Error('Session ID needs 16-64 letters, numbers, - or _');
    const changed = base !== this.base || session !== this.session;
    this.base = base;
    this.session = session;
    try { localStorage.setItem(STORE, JSON.stringify({ base, session })); } catch { /* not kept */ }
    // Never leave a socket open on a session the screen no longer shows.
    if (changed && this.wanted) {
      if (base) this.open();
      else this.disconnect();
    }
  }

  setStatus(status) {
    this.status = status;
    this.dispatchEvent(new Event('status'));
  }

  connect(base, session) {
    this.configure(base, session);
    if (!this.base) throw new Error('Enter your Worker URL first');
    this.wanted = true;
    this.retry = 1000;
    this.open();
  }

  open() {
    clearTimeout(this.retryTimer);
    clearInterval(this.pingTimer);
    this.socket?.close();
    this.setStatus('Connecting...');
    let socket;
    try {
      socket = new WebSocket(`${this.base.replace(/^http/, 'ws')}/ws?session=${this.session}`);
    } catch {
      this.wanted = false;
      this.setStatus('Disconnected');
      return;
    }
    this.socket = socket;
    socket.onopen = () => {
      if (socket !== this.socket) return;
      this.retry = 1000;
      this.setStatus('Connected');
      this.pingTimer = setInterval(() => socket.readyState === 1 && socket.send('{"type":"ping"}'), 25000);
    };
    socket.onmessage = (e) => this.onMessage(socket, e.data);
    socket.onclose = (e) => {
      if (socket !== this.socket) return;
      clearInterval(this.pingTimer);
      this.setStatus('Disconnected');
      if (e.code === 4000) this.wanted = false; // another device took this session
      if (this.wanted) {
        this.retryTimer = setTimeout(() => this.open(), this.retry);
        this.retry = Math.min(this.retry * 2, 15000);
      }
    };
  }

  disconnect() {
    this.wanted = false;
    clearTimeout(this.retryTimer);
    clearInterval(this.pingTimer);
    this.socket?.close(1000);
    this.socket = null;
    this.setStatus('Disconnected');
  }

  onMessage(socket, raw) {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    const who = /claude|anthropic/i.test(msg.client) ? 'Claude' : /chatgpt|openai/i.test(msg.client) ? 'ChatGPT' : 'AI';
    if (msg.type === 'hello') this.dispatchEvent(new CustomEvent('ai', { detail: { who } }));
    if (msg.type !== 'call') return;
    let reply;
    try {
      reply = { type: 'result', id: msg.id, ok: true, data: this.run(msg.name, msg.args || {}) };
    } catch (e) {
      reply = { type: 'result', id: msg.id, ok: false, error: e.message };
    }
    socket.send(JSON.stringify(reply));
    this.dispatchEvent(new CustomEvent('tool', { detail: msg.name }));
    // Point the marker at whatever was just touched.
    let node = reply.data?.created?.[0]?.id || reply.data?.model || reply.data?.id;
    try { node = node || this.studio.find(msg.args?.target).id; } catch { /* no single object */ }
    this.dispatchEvent(new CustomEvent('ai', { detail: { who, tool: msg.name, node } }));
  }

  /** Every tool is synchronous so it still answers while the app is hidden. */
  run(name, args) {
    const { studio, timeline } = this;
    if (studio.playing) this.dispatchEvent(new Event('stopplay'));
    const all = () => [...studio.nodes.values()];
    const roots = () => all().filter((n) => !n.parent);
    const tree = (node) => {
      const children = all().filter((n) => n.parent === node).map(tree);
      return { ...studio.info(node), tracks: timeline.describe(node), children: children.length ? children : undefined };
    };
    const state = () => ({ frame: Math.round(timeline.frame), length: timeline.length, playing: timeline.playing, loop: timeline.loop });
    const info = (node) => timeline.atRest(() => studio.info(node));
    const edit = (node, patch) => {
      timeline.atRest(() => {
        studio.modify(node, patch);
        timeline.rebase(node, patch);
      });
      timeline.apply();
      return info(node);
    };
    const pick = (...keys) => Object.fromEntries(keys.filter((k) => args[k] !== undefined).map((k) => [k, args[k]]));
    const isVec = (v) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
    const animate = (node, keys, replace) => {
      if (!Array.isArray(keys)) throw new Error('keyframes must be an array');
      if (replace) timeline.clear(node);
      for (const k of keys) timeline.addKey(node, k.frame, k, k.easing);
      timeline.seek(timeline.frame);
      studio.changed();
      return { animated: studio.path(node), frames: timeline.frames(node.id) };
    };
    const build = (specs, model) => {
      if (!Array.isArray(specs) || specs.length > 500) throw new Error('parts must be an array of up to 500');
      const before = new Set(studio.nodes.keys());
      try {
        return timeline.atRest(() => {
          const group = model ? studio.createModel(model) : null;
          const made = specs.map((p) => studio.create(p, p.parent ? studio.find(p.parent) : group));
          if (group) this.centrePivot(group);
          studio.changed();
          return { model: group?.id, created: made.map((n) => ({ id: n.id, path: studio.path(n) })) };
        });
      } catch (e) {
        // All or nothing: drop anything built before the bad part.
        for (const [id, node] of [...studio.nodes]) if (!before.has(id) && studio.nodes.has(id)) studio.remove(node);
        throw e;
      }
    };

    switch (name) {
      case 'get_scene_hierarchy':
        return timeline.atRest(() => ({ units: 'studs', baseplate: studio.baseplate.visible, workspace: roots().map(tree) }));
      case 'get_view': {
        const counts = {};
        for (const n of all()) counts[n.type] = (counts[n.type] || 0) + 1;
        return {
          camera: { position: studio.camera.position.toArray(), target: studio.orbit.target.toArray() },
          ...state(),
          selected: studio.selected?.name || null,
          workspace: { counts, top: roots().slice(0, 100).map((n) => ({ id: n.id, name: n.name, type: n.type })) },
        };
      }
      case 'add_primitive':
        return build([args]);
      case 'build_model':
        return build(args.parts, args.model);
      case 'transform_object': {
        const node = studio.find(args.target);
        const patch = pick('position', 'rotation', 'size');
        if (args.scale !== undefined) {
          if (!isVec(args.scale) || !args.scale.every((v) => v > 0)) throw new Error('scale must be three positive numbers');
          if (node.size) patch.size = (patch.size || node.size.toArray()).map((v, i) => v * args.scale[i]);
          else if (node.type !== 'Mesh') throw new Error('Scale the parts inside a Model, not the Model');
        }
        const result = edit(node, patch);
        if (args.scale !== undefined && node.type === 'Mesh') {
          timeline.atRest(() => {
            node.obj.scale.multiply({ x: args.scale[0], y: args.scale[1], z: args.scale[2] });
            const rest = timeline.tracks.get(node.id)?.rest;
            if (rest?.scale) rest.scale.copy(node.obj.scale);
          });
          timeline.apply();
          studio.changed();
          return info(node);
        }
        return result;
      }
      case 'set_material': {
        const node = studio.find(args.target);
        if (!node.size) throw new Error('Only parts have materials; pick a part inside it');
        return edit(node, pick('color', 'material', 'transparency', 'anchored', 'canCollide'));
      }
      case 'rename_object': {
        if (!args.name) throw new Error('name is required');
        return edit(studio.find(args.target), pick('name'));
      }
      case 'parent_object': {
        const node = studio.find(args.target);
        timeline.reparent(node, args.parent ? studio.find(args.parent) : null);
        return { path: studio.path(node), ...info(node) };
      }
      case 'duplicate_object': {
        const node = studio.find(args.target);
        timeline.atRest(() => studio.duplicate(node));
        return info(studio.selected);
      }
      case 'delete_object': {
        const node = studio.find(args.target);
        const path = studio.path(node);
        studio.remove(node);
        return { deleted: path };
      }
      case 'select_object': {
        const node = studio.find(args.target);
        studio.select(node);
        studio.focus(node);
        return { selected: studio.path(node) };
      }
      case 'set_camera': {
        for (const v of [args.position, args.target]) if (v !== undefined && !isVec(v)) throw new Error('Expected [x, y, z] numbers');
        if (args.position) studio.camera.position.fromArray(args.position);
        if (args.target) studio.orbit.target.fromArray(args.target);
        studio.orbit.update();
        return { position: studio.camera.position.toArray(), target: studio.orbit.target.toArray() };
      }
      case 'set_keyframe':
        return animate(studio.find(args.target), [args]);
      case 'animate_object':
        return animate(studio.find(args.target), args.keyframes, args.replace);
      case 'delete_keyframes': {
        const node = studio.find(args.target);
        if (args.frame === undefined) timeline.clear(node);
        else timeline.removeKey(node, args.frame);
        studio.changed();
        return { object: studio.path(node), frames: timeline.frames(node.id) };
      }
      case 'set_timeline':
      case 'play_animation':
      case 'pause_animation':
      case 'stop_animation':
        if (args.length !== undefined) timeline.setLength(args.length);
        if (args.loop !== undefined) timeline.loop = !!args.loop;
        if (args.frame !== undefined) timeline.seek(args.frame);
        if (name === 'play_animation') {
          if (args.from !== undefined) timeline.seek(args.from);
          timeline.play();
        }
        if (name === 'pause_animation') timeline.pause();
        if (name === 'stop_animation') timeline.stop();
        timeline.changed();
        return state();
      case 'create_mesh':
        return timeline.atRest(() => {
          const parent = args.parent ? studio.find(args.parent) : null;
          const node = studio.createMesh(args, parent);
          studio.changed();
          return { id: node.id, path: studio.path(node), vertices: node.mesh.verts.length, faces: node.mesh.faces.length };
        });
      case 'convert_to_mesh': {
        const node = studio.find(args.target);
        timeline.atRest(() => studio.convertToMesh(node));
        timeline.apply();
        return info(node);
      }
      case 'get_mesh': {
        const node = studio.find(args.target);
        if (!node.mesh) throw new Error('Not an editable mesh; use convert_to_mesh first');
        const round = (v) => v.map((n) => Math.round(n * 1000) / 1000);
        return {
          space: 'local studs', vertices: node.mesh.verts.map(round),
          faces: node.mesh.faces.map((f, index) => ({
            index, vertices: f, centre: round(centroid(f.map((i) => node.mesh.verts[i]))), normal: round(faceNormal(node.mesh, f)),
          })),
        };
      }
      case 'edit_mesh': {
        const node = studio.find(args.target);
        studio.editMesh(node, args.operation, args);
        return { ...info(node), note: 'Vertex and face indices may have changed; call get_mesh again before the next edit' };
      }
      case 'export_obj': {
        const obj = timeline.atRest(() => studio.exportOBJ(args.target ? studio.find(args.target) : null));
        if (obj.length > 150000) throw new Error('OBJ is too large to return; use File > Export OBJ in the app');
        return obj;
      }
      case 'get_rbxlx_code': {
        const xml = serialize(studio, timeline);
        if (xml.length > 150000) throw new Error(`The XML is ${xml.length} characters, too large to return. Export it from the Publish screen.`);
        return xml;
      }
      default:
        throw new Error(`Unknown tool: ${name}`);
    }
  }

  /** Move a Model's pivot to the centre of its parts without moving them. */
  centrePivot(group) {
    const parts = [...this.studio.nodes.values()].filter((n) => n.parent === group);
    if (!parts.length) return;
    const centre = parts.reduce((sum, n) => sum.add(this.studio.worldTransform(n).position), group.obj.position.clone().set(0, 0, 0)).divideScalar(parts.length);
    const local = group.obj.parent.worldToLocal(centre.clone());
    const shift = local.sub(group.obj.position);
    group.obj.position.add(shift);
    for (const n of parts) n.obj.position.sub(shift);
  }
}
