import { serialize } from './publish.js';

const newSessionId = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');

export class McpClient extends EventTarget {
  constructor(studio, timeline) {
    super();
    this.studio = studio;
    this.timeline = timeline;
    this.base = '';
    this.session = newSessionId();
    this.status = 'Disconnected';
    this.socket = null;
    this.wanted = false;
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && this.wanted && this.socket?.readyState > 1) this.open();
    });
  }

  get url() { return this.base ? `${this.base}/mcp/${this.session}` : ''; }

  /** Accepts a base URL, or a full .../mcp/<id> URL to reuse an old session. */
  setBase(input) {
    let text = input.trim().replace(/\/+$/, '');
    const m = text.match(/^(.*)\/mcp\/([A-Za-z0-9_-]{16,64})$/);
    if (m) [, text, this.session] = m;
    if (text && !/^https?:\/\//.test(text)) text = `https://${text}`;
    this.base = text;
  }

  setStatus(status) {
    this.status = status;
    this.dispatchEvent(new Event('status'));
  }

  connect(base) {
    this.setBase(base);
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
      socket = new WebSocket(`${this.base.replace(/^http/, 'ws')}/ws/${this.session}`);
    } catch {
      this.wanted = false;
      this.setStatus('Disconnected');
      return;
    }
    this.socket = socket;
    socket.onopen = () => {
      if (socket !== this.socket) return;
      this.retry = 1000;
      this.setStatus('Connected to Claude');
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

  newSession() {
    const reconnect = this.wanted;
    this.disconnect();
    this.session = newSessionId();
    if (reconnect) this.connect(this.base);
    else this.setStatus('Disconnected');
  }

  onMessage(socket, raw) {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (msg.type !== 'call') return;
    let reply;
    try {
      reply = { type: 'result', id: msg.id, ok: true, data: this.run(msg.name, msg.args || {}) };
    } catch (e) {
      reply = { type: 'result', id: msg.id, ok: false, error: e.message };
    }
    socket.send(JSON.stringify(reply));
    this.dispatchEvent(new CustomEvent('tool', { detail: msg.name }));
  }

  /** Every tool is synchronous so it still answers while the app is hidden. */
  run(name, args) {
    const { studio, timeline } = this;
    if (studio.playing) studio.setPlaying(false);
    const roots = () => [...studio.nodes.values()].filter((n) => !n.parent);
    const tree = (node) => {
      const children = [...studio.nodes.values()].filter((n) => n.parent === node).map(tree);
      return { ...studio.info(node), tracks: timeline.describe(node), children: children.length ? children : undefined };
    };

    switch (name) {
      case 'see_3d_view': {
        const all = [...studio.nodes.values()];
        const counts = {};
        for (const n of all) counts[n.type] = (counts[n.type] || 0) + 1;
        return {
          camera: { position: studio.camera.position.toArray(), target: studio.orbit.target.toArray() },
          frame: Math.round(timeline.frame), length: timeline.length, playing: timeline.playing,
          selected: studio.selected?.name || null,
          workspace: { counts, top: roots().slice(0, 100).map((n) => ({ id: n.id, name: n.name, type: n.type })) },
        };
      }
      case 'read_scene':
        return timeline.atRest(() => ({ units: 'studs', baseplate: studio.baseplate.visible, workspace: roots().map(tree) }));
      case 'build_model': {
        if (!Array.isArray(args.parts) || args.parts.length > 500) throw new Error('parts must be an array of up to 500');
        const before = new Set(studio.nodes.keys());
        try {
          return timeline.atRest(() => {
            const group = args.model ? studio.createModel(args.model) : null;
            const made = args.parts.map((p) => studio.create(p, p.parent ? studio.find(p.parent) : group));
            if (group) this.centrePivot(group);
            studio.changed();
            return { model: group?.id, created: made.map((n) => ({ id: n.id, path: studio.path(n) })) };
          });
        } catch (e) {
          // All or nothing: drop anything built before the bad part.
          for (const [id, node] of [...studio.nodes]) if (!before.has(id) && studio.nodes.has(id)) studio.remove(node);
          throw e;
        }
      }
      case 'modify_object': {
        const node = studio.find(args.target);
        timeline.atRest(() => {
          studio.modify(node, args);
          timeline.rebase(node, args);
        });
        timeline.apply();
        return timeline.atRest(() => studio.info(node));
      }
      case 'delete_object': {
        const node = studio.find(args.target);
        const path = studio.path(node);
        studio.remove(node);
        return { deleted: path };
      }
      case 'animate_object': {
        const node = studio.find(args.target);
        if (!Array.isArray(args.keyframes)) throw new Error('keyframes must be an array');
        if (args.replace) timeline.clear(node);
        for (const k of args.keyframes) timeline.addKey(node, k.frame, k, k.easing);
        timeline.seek(timeline.frame);
        studio.changed();
        return { animated: studio.path(node), frames: timeline.frames(node.id) };
      }
      case 'control_timeline': {
        if (args.length !== undefined) timeline.setLength(args.length);
        if (args.loop !== undefined) timeline.loop = !!args.loop;
        if (args.frame !== undefined) timeline.seek(args.frame);
        if (args.action === 'play') timeline.play();
        if (args.action === 'pause') timeline.pause();
        if (args.action === 'stop') timeline.stop();
        timeline.changed();
        return { frame: Math.round(timeline.frame), length: timeline.length, playing: timeline.playing, loop: timeline.loop };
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
