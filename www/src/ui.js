import * as THREE from 'three';
import { loadModel } from './meshLoader.js';
import { PART_TYPES, MATERIALS } from './studio.js';
import { serialize, publishPlace, exportRbxlx } from './publish.js';
import { newSessionId } from './mcpClient.js';

const $ = (s) => document.querySelector(s);
const el = (tag, props = {}, ...kids) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...kids);
  return node;
};
const field = (label, ...kids) => el('div', { className: 'field' }, el('span', { textContent: label }), ...kids);
const button = (text, onclick, className = '') => el('button', { textContent: text, onclick, className });

export class UI {
  constructor(studio, timeline, mcp) {
    Object.assign(this, { studio, timeline, mcp });
    this.publishForm = { universeId: '', placeId: '', workerUrl: '', versionType: 'Saved', apiKey: '' };
    this.bindTop();
    this.bindSticks();
    this.bindTimeline();

    studio.addEventListener('change', () => { this.dirtyTree = this.dirtyProps = this.dirtyTracks = true; });
    studio.addEventListener('select', () => { this.dirtyTree = this.dirtyProps = true; });
    timeline.addEventListener('change', () => this.syncTimeline());
    mcp.addEventListener('status', () => this.syncMcp());
    mcp.addEventListener('tool', (e) => this.pulse(e.detail));
    mcp.addEventListener('stopplay', () => this.stopPlay());
    $('#file').addEventListener('change', (e) => this.importFiles(e.target));
    this.dirtyTree = this.dirtyTracks = true;
  }

  update() {
    if (this.dirtyTree && !$('#explorer').classList.contains('hidden')) { this.renderTree(); this.dirtyTree = false; }
    if (this.dirtyProps && !$('#props').classList.contains('hidden')) { this.renderProps(); this.dirtyProps = false; }
    if (this.dirtyTracks && !$('#timeline').classList.contains('closed')) { this.renderTracks(); this.dirtyTracks = false; }
    const e = new THREE.Matrix4().makeRotationFromQuaternion(this.studio.camera.quaternion.clone().invert()).elements;
    // CSS has Y pointing down, so flip the Y row and column.
    const css = `matrix3d(${e[0]},${-e[1]},${e[2]},0,${-e[4]},${e[5]},${-e[6]},0,${e[8]},${-e[9]},${e[10]},0,0,0,0,1)`;
    if (css !== this.cubeCss) $('#cubeBody').style.transform = this.cubeCss = css;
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
      const { act, tool, face } = b.dataset;
      const start = b.dataset.new;
      if (tool) {
        document.querySelectorAll('#tools button').forEach((x) => x.classList.toggle('on', x === b));
        studio.setTool(tool);
      }
      if (face) studio.viewFrom(face);
      if (start) this.newProject(start);
      if (act) this.actions[act].call(this, b);
    });
    $('#jump').addEventListener('pointerdown', () => studio.jump());
  }

  actions = {
    hub() { this.stopPlay(); $('#hub').classList.remove('hidden'); },
    snap(b) {
      const steps = [1, 0.5, 0.2, 0];
      const next = steps[(steps.indexOf(this.studio.snap) + 1) % steps.length];
      this.studio.setSnap(next);
      b.textContent = `Snap ${next || 'off'}`;
    },
    add() {
      const spawn = (type) => {
        const t = this.studio.orbit.target;
        const snap = (v) => (this.studio.snap ? Math.round(v / this.studio.snap) * this.studio.snap : v);
        const node = this.studio.create({ type });
        const w = this.studio.worldTransform(node).position;
        this.studio.setTransform(node, [snap(t.x), w.y, snap(t.z)]);
        this.studio.select(node);
        this.studio.changed();
        this.closeModal();
      };
      this.modal(el('h2', { textContent: 'Add' }), el('div', { className: 'grid' },
        ...[...PART_TYPES, 'R15Rig', 'Model'].map((t) => button(t === 'R15Rig' ? 'R15 Dummy' : t, () => spawn(t)))));
    },
    import() {
      const input = $('#file');
      // Android greys out unknown types such as .glb, so only filter in browsers.
      if (!window.Capacitor?.isNativePlatform?.()) input.accept = '.glb,.gltf,.obj,.bin,.png,.jpg,.jpeg';
      input.click();
    },
    play(b) {
      const on = !this.studio.playing;
      this.studio.setPlaying(on);
      b.textContent = on ? '■ Stop' : '▶ Play';
      $('#jump').classList.toggle('hidden', !on);
      if (on) {
        $('#explorer').classList.add('hidden');
        $('#props').classList.add('hidden');
        if (this.timeline.tracks.size) this.timeline.play();
      } else this.timeline.stop();
    },
    explorer() { $('#explorer').classList.toggle('hidden'); this.dirtyTree = true; },
    props() { $('#props').classList.toggle('hidden'); this.dirtyProps = true; },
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
        const icon = { Model: '📁', Mesh: '🔷', Spawn: '⭐', Sphere: '●', Cylinder: '⬭', Wedge: '◢' }[n.type] || '■';
        const row = button(`${icon} ${n.name}`, () => { studio.select(n); $('#props').classList.remove('hidden'); this.dirtyProps = true; },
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
      try { studio.modify(node, patch); } catch (e) { this.toast(e.message); this.dirtyProps = true; }
    };
    const triple = (label, key) => {
      const inputs = info[key].map((v) => el('input', { type: 'number', value: v, step: 'any' }));
      inputs.forEach((i) => (i.onchange = () => apply({ [key]: inputs.map((x) => Number(x.value)) })));
      return field(label, el('div', { className: 'triple' }, ...inputs));
    };
    const name = el('input', { type: 'text', value: node.name, onchange: () => apply({ name: name.value }) });
    const items = [field('Name', name), triple('Position', 'position'), triple('Rotation', 'rotation')];

    if (node.size) {
      const color = el('input', { type: 'color', value: node.color, onchange: () => apply({ color: color.value }) });
      const material = el('select', { onchange: () => apply({ material: material.value }) },
        ...Object.keys(MATERIALS).map((m) => el('option', { textContent: m, selected: m === node.material })));
      const alpha = el('input', { type: 'range', min: 0, max: 1, step: 0.05, value: node.transparency, onchange: () => apply({ transparency: Number(alpha.value) }) });
      items.push(triple('Size', 'size'), field('Color', color), field('Material', material), field('Transparency', alpha));
      for (const key of ['anchored', 'canCollide']) {
        const box = el('input', { type: 'checkbox', checked: node[key], onchange: () => apply({ [key]: box.checked }) });
        items.push(el('label', { className: 'field' }, box, ` ${key}`));
      }
    }
    if (node.type === 'Mesh') {
      items.push(el('p', { textContent: `${node.triangles.toLocaleString()} triangles. Exports to Roblox as a placeholder box.` }));
    }
    items.push(el('div', { className: 'actions' },
      button('Focus', () => studio.focus(node)),
      button('Duplicate', () => { try { studio.duplicate(node); } catch (e) { this.toast(e.message); } }),
      button('Delete', () => studio.remove(node), 'red')));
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
    // Side panels end where the timeline begins, whatever its height.
    new ResizeObserver(() => document.documentElement.style.setProperty('--tl', `${$('#timeline').offsetHeight}px`)).observe($('#timeline'));
    $('#tlToggle').onclick = () => {
      const closed = $('#timeline').classList.toggle('closed');
      $('#tlToggle').textContent = closed ? '▲ Timeline' : '▼ Timeline';
      // Keep the thumbsticks clear of the open timeline.
      $('#stickL').classList.toggle('hidden', !closed && !studio.playing);
      $('#stickR').classList.toggle('hidden', !closed && !studio.playing);
      this.dirtyTracks = true;
    };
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
    const rows = [...this.timeline.tracks.keys()].map((id) => {
      const node = this.studio.nodes.get(id);
      const lane = el('div', { className: 'lane' }, ...this.timeline.frames(id).map((f) => {
        const dot = el('b');
        dot.style.left = `${(f / this.timeline.length) * 100}%`;
        return dot;
      }));
      return el('div', { className: 'track', onclick: () => this.studio.select(node) }, el('span', { textContent: node.name }), lane);
    });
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
    worker.onchange = session.onchange = apply;
    this.modal(
      el('h2', { textContent: 'Connect AI (MCP)' }),
      el('p', { textContent: 'Connect here, then add the link below to Claude, ChatGPT or another MCP client. Anyone with the link can edit your scene.' }),
      field('Cloudflare Worker URL', worker),
      field('Session ID', el('div', { className: 'inline' }, session,
        button('New', () => { session.value = newSessionId(); apply(); }))),
      status, field('MCP link (keep it private)', link),
      el('div', { className: 'actions' },
        button('Connect', () => { try { mcp.connect(worker.value, session.value); apply(); } catch (e) { this.toast(e.message); } }, 'blue'),
        button('Disconnect', () => mcp.disconnect()),
        button('Copy MCP link', async () => {
          if (!apply()) return;
          if (!mcp.url) return this.toast('Enter your Worker URL first');
          try { await navigator.clipboard.writeText(mcp.url); this.toast('MCP link copied'); } catch { this.toast('Long-press the link to copy it'); }
        }, 'green')),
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
