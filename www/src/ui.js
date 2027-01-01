import * as THREE from 'three';
import { loadModel } from './meshLoader.js';
import { PART_TYPES, MATERIALS } from './studio.js';
import { serialize, publishPlace, exportRbxlx } from './publish.js';
import { newSessionId } from './mcpClient.js';
import { MESH_PRIMITIVES } from './meshOps.js';

const $ = (s) => document.querySelector(s);

/** Clipboard API first, then the old textarea trick for Android WebViews that refuse it. */
async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch { /* fall through */ }
  const area = document.createElement('textarea');
  area.value = text;
  area.readOnly = true; // stops the keyboard popping up
  area.style.cssText = 'position:fixed;opacity:0;left:0;top:0';
  document.body.append(area);
  area.select();
  area.setSelectionRange(0, text.length);
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { /* not supported */ }
  area.remove();
  return ok;
}
const el = (tag, props = {}, ...kids) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...kids);
  return node;
};
const field = (label, ...kids) => el('div', { className: 'field' }, el('span', { textContent: label }), ...kids);
const button = (text, onclick, className = '') => el('button', { textContent: text, onclick, className });

export class UI {
  constructor(studio, timeline, mcp, editMode) {
    Object.assign(this, { studio, timeline, mcp, editMode });
    this.publishForm = { universeId: '', placeId: '', workerUrl: '', versionType: 'Saved', apiKey: '' };
    this.bindTop();
    this.bindSticks();
    this.bindTimeline();
    this.bindMenus();
    this.bindEditMode();
    this.autoKey = false;
    // Registered after Studio's own listener, so scaled parts are already baked.
    studio.gizmo.addEventListener('dragging-changed', (e) => { if (!e.value) this.autoKeyNow(); });

    studio.addEventListener('change', () => { this.dirtyTree = this.dirtyProps = this.dirtyTracks = true; });
    studio.addEventListener('select', () => { this.dirtyTree = this.dirtyProps = true; });
    timeline.addEventListener('change', () => this.syncTimeline());
    studio.addEventListener('select', () => { this.dirtyTracks = true; $('#selLabel').textContent = studio.selected?.name || ''; });
    mcp.addEventListener('status', () => this.syncMcp());
    mcp.addEventListener('tool', (e) => this.pulse(e.detail));
    mcp.addEventListener('stopplay', () => this.stopPlay());
    $('#file').addEventListener('change', (e) => this.importFiles(e.target));
    this.dirtyTree = this.dirtyTracks = true;
  }

  update() {
    if (!document.body.classList.contains('nosidebar')) {
      if (this.dirtyTree) { this.renderTree(); this.dirtyTree = false; }
      // Don't rebuild the fields while one is being typed in.
      if (this.dirtyProps && !$('#propBody').contains(document.activeElement)) { this.renderProps(); this.dirtyProps = false; }
    }
    if (this.dirtyTracks && !document.body.classList.contains('tlclosed')) { this.renderTracks(); this.dirtyTracks = false; }
    this.updateAxes();
  }

  /** Point the X/Y/Z navigation gizmo the way the camera sees the world. */
  updateAxes() {
    const q = this.studio.camera.quaternion;
    const key = `${q.x.toFixed(3)},${q.y.toFixed(3)},${q.z.toFixed(3)},${q.w.toFixed(3)}`;
    if (key === this.axesKey) return;
    this.axesKey = key;
    const inverse = q.clone().invert();
    const dirs = { right: [1, 0, 0], left: [-1, 0, 0], top: [0, 1, 0], bottom: [0, -1, 0], back: [0, 0, 1], front: [0, 0, -1] };
    for (const b of document.querySelectorAll('#axes button')) {
      const v = new THREE.Vector3(...dirs[b.dataset.face]).applyQuaternion(inverse);
      b.style.transform = `translate(${v.x * 22}px, ${-v.y * 22}px)`;
      b.style.zIndex = Math.round(v.z * 10) + 10;
    }
  }

  autoKeyNow() {
    const node = this.studio.selected;
    if (!this.autoKey || !node || this.studio.playing || this.studio.editing) return;
    try {
      this.timeline.addKey(node, Math.round(this.timeline.frame), this.timeline.currentValues(node), $('#tlEase').value);
      this.dirtyTracks = true;
    } catch (e) { this.toast(e.message); }
  }

  bindEditMode() {
    const edit = this.editMode;
    const guard = (fn) => { try { fn(); } catch (e) { this.toast(e.message); } };
    $('#editBtn').onclick = () => guard(() => {
      if (edit.node) return edit.exit();
      this.stopPlay();
      edit.enter();
    });
    for (const b of document.querySelectorAll('#editBar button')) {
      b.onclick = () => guard(() => {
        const { mesh, op } = b.dataset;
        if (mesh) edit.setMode(mesh);
        else if (op === 'all') edit.selectAll();
        else if (op === 'undo') edit.undo();
        else edit.run(op);
      });
    }
    edit.addEventListener('wantmove', () => $('[data-tool=translate]').click());
    edit.addEventListener('change', () => {
      const on = !!edit.node;
      $('#editBar').classList.toggle('hidden', !on);
      $('#editBtn').classList.toggle('on', on);
      document.querySelectorAll('[data-mesh]').forEach((b) => b.classList.toggle('on', b.dataset.mesh === edit.mode));
      $('#selLabel').textContent = on ? `${edit.node.name} · Edit Mode (${edit.selection.size} selected)` : this.studio.selected?.name || '';
    });
  }

  bindMenus() {
    const menu = $('#menu');
    const { studio, timeline } = this;
    const close = () => {
      menu.classList.add('hidden');
      document.querySelectorAll('[data-menu]').forEach((b) => b.classList.remove('open'));
    };
    const withSelected = (fn) => () => {
      if (!studio.selected) return this.toast('Select an object first');
      try { fn(studio.selected); } catch (e) { this.toast(e.message); }
    };
    const act = (name) => () => this.actions[name].call(this, $('#playBtn'));
    const add = (type) => () => this.addObject(type);
    const menus = {
      File: () => [
        ['New / Project hub', act('hub')], ['Import 3D model…', act('import')],
        ['Export / Publish…', act('publish')],
        ['Export OBJ (.obj)', async () => {
          try { await exportRbxlx(studio.exportOBJ(), 'RobixBlender.obj'); } catch (e) { this.toast(e.message); }
        }],
        ['Connect AI (MCP)…', act('mcp')],
      ],
      Edit: () => [
        ['Duplicate', withSelected((n) => studio.duplicate(n))],
        ['Delete', withSelected((n) => studio.remove(n))],
        [`Snap: ${studio.snap || 'off'}`, () => {
          const steps = [1, 0.5, 0.2, 0];
          studio.setSnap(steps[(steps.indexOf(studio.snap) + 1) % steps.length]);
          this.toast(`Snap ${studio.snap || 'off'}`);
        }],
      ],
      Add: () => [
        ...MESH_PRIMITIVES.map((p) => [`Mesh ${p}`, () => this.addMesh(p)]),
        ...[...PART_TYPES, 'R15Rig', 'Model'].map((t) => [t === 'R15Rig' ? 'R15 Dummy' : t, add(t)]),
      ],
      Object: () => [
        ['Toggle Edit Mode', () => $('#editBtn').click()],
        ['Focus selected', withSelected((n) => studio.focus(n))],
        ['Insert keyframe', () => $('#tlKey').click()],
        ['Clear keyframes', () => $('#tlClear').click()],
        ['Front view', () => studio.viewFrom('front')], ['Right view', () => studio.viewFrom('right')],
        ['Top view', () => studio.viewFrom('top')], ['Reset camera', () => studio.resetCamera()],
      ],
      Render: () => [
        ['Wireframe', () => this.setShading('wire')], ['Solid', () => this.setShading('solid')],
        ['Rendered', () => this.setShading('rendered')],
        [timeline.playing ? 'Pause animation' : 'Play animation', () => (timeline.playing ? timeline.pause() : timeline.play())],
        ['Playtest', act('play')],
      ],
    };
    document.addEventListener('click', (e) => {
      const opener = e.target.closest('[data-menu]');
      const wasOpen = opener?.classList.contains('open');
      close();
      if (!opener || wasOpen) return;
      opener.classList.add('open');
      menu.replaceChildren(...menus[opener.dataset.menu]().map(([label, run]) => button(label, run)));
      menu.classList.remove('hidden');
      menu.style.left = `${Math.max(0, Math.min(opener.getBoundingClientRect().left, window.innerWidth - menu.offsetWidth))}px`;
    });
    // Taps on the 3D view don't produce a button click, so close from here too.
    $('#view').addEventListener('pointerdown', close);
  }

  setShading(mode) {
    this.studio.setShading(mode);
    document.querySelectorAll('#shading button').forEach((b) => b.classList.toggle('on', b.dataset.shade === mode));
  }

  addMesh(primitive) {
    const { studio } = this;
    const t = studio.orbit.target;
    const node = studio.createMesh({ primitive, name: primitive[0].toUpperCase() + primitive.slice(1) });
    const y = studio.worldTransform(node).position.y;
    studio.setTransform(node, [Math.round(t.x), y, Math.round(t.z)]);
    studio.select(node);
    studio.changed();
  }

  addObject(type) {
    const { studio } = this;
    const t = studio.orbit.target;
    const snap = (v) => (studio.snap ? Math.round(v / studio.snap) * studio.snap : v);
    const node = studio.create({ type });
    const w = studio.worldTransform(node).position;
    studio.setTransform(node, [snap(t.x), w.y, snap(t.z)]);
    studio.select(node);
    studio.changed();
  }

  toast(text) {
    const t = $('#toast');
    t.textContent = text;
    t.classList.remove('hidden');
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => t.classList.add('hidden'), 3500);
  }

  modal(...children) {
    const card = $('#modalCard');
    card.replaceChildren(...children, el('div', { className: 'actions' }, button('Close', () => this.closeModal())));
    $('#modal').classList.remove('hidden');
  }

  closeModal() {
    $('#modal').classList.add('hidden');
    $('#modalCard').replaceChildren();
    this.mcpView = null;
  }

  bindTop() {
    const studio = this.studio;
    document.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      const { act, tool, face, shade } = b.dataset;
      if (shade) this.setShading(shade);
      const start = b.dataset.new;
      if (tool) {
        document.querySelectorAll('#tools button').forEach((x) => x.classList.toggle('on', x === b));
        studio.setTool(tool);
        if (this.editMode.node) this.editMode.placePivot();
      }
      if (face) studio.viewFrom(face);
      if (start) this.newProject(start);
      if (act) this.actions[act].call(this, b);
    });
    $('#jump').addEventListener('pointerdown', () => studio.jump());
  }

  actions = {
    hub() { this.stopPlay(); $('#hub').classList.remove('hidden'); },
    add() {
      const types = [...PART_TYPES, 'R15Rig', 'Model'];
      this.modal(el('h2', { textContent: 'Add' }), el('div', { className: 'grid' },
        ...types.map((t) => button(t === 'R15Rig' ? 'R15 Dummy' : t, () => { this.addObject(t); this.closeModal(); }))));
    },
    import() {
      const input = $('#file');
      // Android greys out unknown types such as .glb, so only filter in browsers.
      if (!window.Capacitor?.isNativePlatform?.()) input.accept = '.glb,.gltf,.obj,.bin,.png,.jpg,.jpeg';
      input.click();
    },
    play(b) {
      const on = !this.studio.playing;
      this.editMode.exit();
      this.studio.setPlaying(on);
      b.textContent = on ? '■ Stop' : '▶ Play';
      document.body.classList.toggle('playing', on);
      for (const id of ['#jump', '#stickL', '#stickR']) $(id).classList.toggle('hidden', !on);
      this.studio.applyShading();
      if (on) {
        if (this.timeline.tracks.size) this.timeline.play();
      } else this.timeline.stop();
    },
    sidebar() { document.body.classList.toggle('nosidebar'); this.dirtyTree = this.dirtyProps = true; },
    mcp() { this.openMcp(); },
    publish() { this.openPublish(); },
  };

  stopPlay() { if (this.studio.playing) this.actions.play.call(this, $('#playBtn')); }

  newProject(kind) {
    $('#hub').classList.add('hidden');
    if (kind === 'resume') return;
    this.stopPlay();
    const { studio, timeline } = this;
    studio.clear();
    timeline.stop();
    studio.baseplate.visible = kind !== 'empty';
    studio.resetCamera();
    if (kind === 'baseplate') studio.create({ type: 'Spawn', position: [0, 0.5, 0] });
    if (kind === 'rig') {
      const rig = studio.createRig({ position: [0, 0, 0] });
      const arm = studio.find(`${rig.name}/UpperTorso/RightUpperArm`);
      for (const [frame, angle] of [[0, 0], [30, 160], [50, 120], [70, 160], [90, 120], [120, 0]]) {
        timeline.addKey(arm, frame, { rotation: [0, 0, angle] });
      }
      timeline.play();
    }
    studio.changed();
  }

  async importFiles(input) {
    if (!input.files.length) return;
    this.toast('Importing…');
    try {
      const { name, object } = await loadModel(input.files);
      this.stopPlay();
      $('#hub').classList.add('hidden');
      const node = this.studio.addImported(name, object);
      this.studio.changed();
      this.toast(`${name}: ${node.triangles.toLocaleString()} triangles`);
    } catch (e) {
      this.toast(`Import failed: ${e.message}`);
    } finally {
      input.value = '';
    }
  }

  renderTree() {
    const { studio } = this;
    const rows = [];
    const walk = (parent, depth) => {
      for (const n of studio.nodes.values()) {
        if (n.parent !== parent || n === studio.avatar) continue;
        const icon = { Model: '📁', Mesh: '🔷', Spawn: '⭐', Sphere: '●', Cylinder: '⬭', Wedge: '◢', EditMesh: '🔺' }[n.type] || '■';
        const row = button(`${icon} ${n.name}`, () => studio.select(n),
          `row${studio.selected === n ? ' on' : ''}`);
        row.style.paddingLeft = `${8 + depth * 12}px`;
        rows.push(row);
        walk(n, depth + 1);
      }
    };
    walk(null, 0);
    $('#tree').replaceChildren(...(rows.length ? rows : [el('p', { textContent: 'Workspace is empty' })]));
  }

  renderProps() {
    const { studio } = this;
    const node = studio.selected;
    const body = $('#propBody');
    if (!node) return body.replaceChildren(el('p', { textContent: 'Tap an object to select it' }));
    const info = studio.info(node);
    const apply = (patch) => {
      try {
        studio.modify(node, patch);
        this.autoKeyNow();
      } catch (e) { this.toast(e.message); }
      document.activeElement?.blur();
      this.dirtyProps = true;
    };
    const triple = (label, key) => {
      const inputs = info[key].map((v) => el('input', { type: 'number', value: v, step: 'any' }));
      inputs.forEach((i) => (i.onchange = () => apply({ [key]: inputs.map((x) => Number(x.value)) })));
      return el('div', {}, el('h4', { textContent: label }),
        ...inputs.map((input, i) => el('div', { className: 'axis' }, el('span', { textContent: 'XYZ'[i] }), input)));
    };
    const name = el('input', { type: 'text', value: node.name, onchange: () => apply({ name: name.value }) });
    const items = [field('Name', name), triple('Location', 'position'), triple('Rotation', 'rotation')];

    if (node.size) {
      const swatch = (c) => {
        const b = button('', () => apply({ color: c }), node.color === c ? 'on' : '');
        b.style.background = c;
        return b;
      };
      const color = el('input', { type: 'color', value: node.color, onchange: () => apply({ color: color.value }) });
      const material = el('select', { onchange: () => apply({ material: material.value }) },
        ...Object.keys(MATERIALS).map((m) => el('option', { textContent: m, selected: m === node.material })));
      const alpha = el('input', { type: 'range', min: 0, max: 1, step: 0.05, value: node.transparency, onchange: () => apply({ transparency: Number(alpha.value) }) });
      items.push(triple('Size', 'size'), el('h4', { textContent: 'Material' }),
        el('div', { className: 'swatches' }, ...['#a3a2a5', '#3b82f6', '#e5534b', '#f5c542', '#34c38f', '#a06be0'].map(swatch), color),
        field('Surface', material), field('Transparency', alpha));
      for (const key of ['anchored', 'canCollide']) {
        const box = el('input', { type: 'checkbox', checked: node[key], onchange: () => apply({ [key]: box.checked }) });
        items.push(el('label', { className: 'field' }, box, ` ${key}`));
      }
    }
    if (node.type === 'Mesh') {
      items.push(el('p', { textContent: `${node.triangles.toLocaleString()} triangles. Exports to Roblox as a placeholder box.` }));
    }
    body.replaceChildren(...items);
  }

  bindSticks() {
    for (const side of ['L', 'R']) {
      const pad = $(`#stick${side}`);
      const knob = pad.firstElementChild;
      const value = this.studio.sticks[side];
      let id = null;
      const move = (e) => {
        if (e.pointerId !== id) return;
        const r = pad.getBoundingClientRect();
        let x = (e.clientX - r.left - r.width / 2) / 40;
        let y = (e.clientY - r.top - r.height / 2) / 40;
        const len = Math.hypot(x, y);
        if (len > 1) { x /= len; y /= len; }
        Object.assign(value, { x, y });
        knob.style.transform = `translate(${x * 28}px, ${y * 28}px)`;
      };
      const end = (e) => {
        if (e.pointerId !== id) return;
        id = null;
        Object.assign(value, { x: 0, y: 0 });
        knob.style.transform = '';
      };
      pad.addEventListener('pointerdown', (e) => { id = e.pointerId; pad.setPointerCapture(id); move(e); });
      pad.addEventListener('pointermove', move);
      pad.addEventListener('pointerup', end);
      pad.addEventListener('pointercancel', end);
    }
  }

  bindTimeline() {
    const { timeline, studio } = this;
    $('#tlToggle').onclick = () => {
      const closed = document.body.classList.toggle('tlclosed');
      $('#tlToggle').textContent = closed ? '▲ Timeline' : '▼ Timeline';
      this.dirtyTracks = true;
    };
    $('#tlAuto').onclick = () => { this.autoKey = !this.autoKey; $('#tlAuto').classList.toggle('on', this.autoKey); };
    const jumpTo = (f) => { timeline.pause(); timeline.seek(f); this.dirtyProps = true; };
    $('#tlPrev').onclick = () => jumpTo(Math.round(timeline.frame) - 1);
    $('#tlNext').onclick = () => jumpTo(Math.round(timeline.frame) + 1);
    $('#tlLast').onclick = () => jumpTo(timeline.length);
    $('#tlPlay').onclick = () => (timeline.playing ? timeline.pause() : timeline.play());
    $('#tlStop').onclick = () => timeline.stop();
    $('#tlLoop').onclick = () => { timeline.loop = !timeline.loop; this.syncTimeline(); };
    $('#tlScrub').oninput = (e) => { timeline.pause(); timeline.seek(Number(e.target.value)); this.dirtyProps = true; };
    $('#tlLen').onchange = (e) => timeline.setLength(Number(e.target.value));
    $('#tlKey').onclick = () => {
      const node = studio.selected;
      if (!node) return this.toast('Select an object first');
      try {
        const frame = Math.round(timeline.frame);
        timeline.addKey(node, frame, timeline.currentValues(node), $('#tlEase').value);
        this.dirtyTracks = true;
        this.toast(`Key at frame ${frame}`);
      } catch (e) { this.toast(e.message); }
    };
    $('#tlClear').onclick = () => {
      if (!studio.selected) return this.toast('Select an object first');
      timeline.clear(studio.selected);
      this.dirtyTracks = true;
    };
  }

  syncTimeline() {
    const t = this.timeline;
    $('#tlScrub').max = $('#tlLen').value = t.length;
    $('#tlScrub').value = t.frame;
    $('#tlFrame').textContent = Math.round(t.frame);
    $('#tlPlay').textContent = t.playing ? '❚❚' : '▶';
    $('#tlLoop').classList.toggle('on', t.loop);
    if (!t.playing) this.dirtyTracks = true;
  }

  renderTracks() {
    const { timeline, studio } = this;
    const row = (label, frames, node, sub) => {
      const lane = el('div', { className: 'lane' }, ...frames.map((f) => {
        const dot = el('b', { onclick: () => { timeline.pause(); timeline.seek(f); } });
        dot.style.left = `${(f / timeline.length) * 100}%`;
        return dot;
      }));
      return el('div', { className: `track${sub ? ' sub' : ''}`, onclick: () => node && studio.select(node) }, el('span', { textContent: label }), lane);
    };
    const names = { position: 'Location', rotation: 'Rotation', scale: 'Scale', color: 'Color' };
    const rows = [];
    for (const [id, track] of timeline.tracks) {
      const node = studio.nodes.get(id);
      rows.push(row(node.name, timeline.frames(id), node));
      if (node !== studio.selected) continue;
      for (const [prop, label] of Object.entries(names)) {
        if (track[prop]) rows.push(row(label, track[prop].map((k) => k.frame), node, true));
      }
    }
    $('#tlTracks').replaceChildren(...rows);
  }

  pulse(tool) {
    const pill = $('#pill');
    pill.classList.remove('pulse');
    void pill.offsetWidth; // restart the animation
    pill.classList.add('pulse');
    pill.textContent = `● AI: ${tool}`;
    clearTimeout(this.pillTimer);
    this.pillTimer = setTimeout(() => (pill.textContent = '● AI Connected'), 2000);
  }

  syncMcp() {
    const connected = this.mcp.status === 'Connected';
    $('#pill').classList.toggle('hidden', !connected);
    this.mcpView?.();
  }

  openMcp() {
    const { mcp } = this;
    const text = (props) => el('input', { type: 'text', autocapitalize: 'off', autocomplete: 'off', spellcheck: false, ...props });
    const worker = text({ placeholder: 'https://robixblender-mcp.<you>.workers.dev', value: mcp.base });
    const session = text({ value: mcp.session });
    const status = el('p');
    const link = el('code');
    const apply = () => {
      try {
        mcp.configure(worker.value, session.value);
      } catch (e) {
        this.toast(e.message);
        return false;
      }
      worker.value = mcp.base;
      session.value = mcp.session;
      this.mcpView?.();
      return true;
    };
    // Update the link while typing, without reconnecting on every letter.
    worker.oninput = session.oninput = () => {
      const base = worker.value.trim().replace(/\/+$/, '');
      link.textContent = base ? `${/^https?:\/\//.test(base) ? '' : 'https://'}${base}/mcp?session=${session.value.trim()}` : 'Enter your Worker URL';
    };
    worker.onchange = session.onchange = apply;
    let copiedTimer;
    const copy = button('Copy MCP URL', async () => {
      if (!apply()) return;
      if (!mcp.url) return this.toast('Enter your Worker URL first');
      if (!(await copyText(mcp.url))) return this.toast('Long-press the link to copy it');
      copy.textContent = 'Copied!';
      clearTimeout(copiedTimer);
      copiedTimer = setTimeout(() => (copy.textContent = 'Copy MCP URL'), 2000);
    }, 'green copy');
    this.modal(
      el('h2', { textContent: 'Connect AI (MCP)' }),
      el('p', { textContent: 'Connect here, then add the link below to Claude, ChatGPT or another MCP client. Anyone with the link can edit your scene.' }),
      field('Cloudflare Worker URL', worker),
      field('Session ID', el('div', { className: 'inline' }, session,
        button('New', () => { session.value = newSessionId(); apply(); }))),
      status, field('MCP URL (keep it private)', el('div', { className: 'inline' }, link, copy)),
      el('div', { className: 'actions' },
        button('Connect', () => { try { mcp.connect(worker.value, session.value); apply(); } catch (e) { this.toast(e.message); } }, 'blue'),
        button('Disconnect', () => mcp.disconnect())),
    );
    this.mcpView = () => {
      const s = mcp.status;
      status.textContent = s;
      status.className = `dot${s === 'Connected' ? ' ok' : s === 'Connecting...' ? ' wait' : ''}`;
      link.textContent = mcp.url || 'Enter your Worker URL';
    };
    this.mcpView();
  }

  openPublish() {
    const form = this.publishForm;
    if (!form.workerUrl) form.workerUrl = this.mcp.base;
    const input = (key, props) => el('input', { type: 'text', value: form[key], autocapitalize: 'off', oninput: (e) => (form[key] = e.target.value.trim()), ...props });
    const key = input('apiKey', { type: 'password', autocomplete: 'off' });
    const show = button('Show', () => {
      key.type = key.type === 'password' ? 'text' : 'password';
      show.textContent = key.type === 'password' ? 'Show' : 'Hide';
    });
    const clear = button('Clear', () => { key.value = form.apiKey = ''; });
    const version = el('select', { onchange: () => (form.versionType = version.value) },
      ...['Saved', 'Published'].map((v) => el('option', { textContent: v, selected: v === form.versionType })));
    const status = el('p');
    const meshes = [...this.studio.nodes.values()].filter((n) => n.type === 'Mesh').length;

    let armed = false;
    const send = button('Upload to Roblox', async () => {
      if (!armed) {
        armed = true;
        send.textContent = 'Tap again: this REPLACES the whole place';
        return;
      }
      armed = false;
      send.disabled = true;
      send.textContent = 'Upload to Roblox';
      status.textContent = 'Uploading…';
      try {
        const n = await publishPlace({ ...form, xml: serialize(this.studio, this.timeline) });
        status.textContent = `Done. ${form.versionType}${n ? ` as version ${n}` : ''}.`;
      } catch (e) {
        status.textContent = e.message;
      }
      send.disabled = false;
    }, 'red');

    this.modal(
      el('h2', { textContent: 'Publish to Roblox' }),
      el('p', { textContent: `Uploading replaces everything in that place. Use a test place. Animations are not exported.${meshes ? ` ${meshes} imported mesh(es) export as placeholder boxes.` : ''}` }),
      field('Open Cloud API Key (memory only)', el('div', { className: 'inline' }, key, show, clear)),
      field('Universe ID', input('universeId', { inputMode: 'numeric' })),
      field('Place ID', input('placeId', { inputMode: 'numeric' })),
      field('Worker URL', input('workerUrl')),
      field('Version Type', version),
      status,
      el('div', { className: 'actions' }, send,
        button('Share / Download .rbxlx', async () => {
          try { await exportRbxlx(serialize(this.studio, this.timeline)); } catch (e) { this.toast(e.message); }
        })),
    );
  }
}
