import * as THREE from 'three';
import { Studio } from './studio.js';
import { Timeline } from './timeline.js';
import { McpClient } from './mcpClient.js';
import { UI } from './ui.js';
import { AiCursor } from './aiCursor.js';
import { EditMode } from './editMode.js';

const canvas = document.getElementById('view');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));

const studio = new Studio(renderer, canvas);
const timeline = new Timeline(studio);
const mcp = new McpClient(studio, timeline);
const editMode = new EditMode(studio, canvas);
const ui = new UI(studio, timeline, mcp, editMode);

function resize() {
  const w = canvas.clientWidth || 1, h = canvas.clientHeight || 1;
  renderer.setSize(w, h, false);
  studio.camera.aspect = w / h;
  studio.camera.updateProjectionMatrix();
}
// The viewport changes size when panels open, close or hide for playtest.
new ResizeObserver(resize).observe(canvas);
resize();

const clock = new THREE.Clock();
renderer.setAnimationLoop(() => {
  const dt = Math.min(clock.getDelta(), 0.05);
  timeline.update(dt);
  studio.update(dt);
  ai.update(dt);
  ui.update();
  renderer.render(studio.scene, studio.camera);
});

document.getElementById('boot').remove();
const ai = new AiCursor(studio);
mcp.addEventListener('ai', ({ detail: d }) => ai.show(d.tool ? `${d.who}: ${d.tool.replaceAll('_', ' ')}` : `${d.who} is here`, d.node));
mcp.addEventListener('status', () => { if (mcp.status !== 'Connected') ai.hide(); });
window.robix = { ai, studio, timeline, mcp, ui, editMode };

// Connect on launch so the copied link works without opening any menu.
try { mcp.connect(mcp.base, mcp.session); } catch { /* bad saved values: fix them in Connect AI */ }
