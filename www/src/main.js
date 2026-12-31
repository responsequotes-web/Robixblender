import * as THREE from 'three';
import { Studio } from './studio.js';
import { Timeline } from './timeline.js';
import { McpClient } from './mcpClient.js';
import { UI } from './ui.js';

const canvas = document.getElementById('view');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));

const studio = new Studio(renderer, canvas);
const timeline = new Timeline(studio);
const mcp = new McpClient(studio, timeline);
const ui = new UI(studio, timeline, mcp);

function resize() {
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  studio.camera.aspect = window.innerWidth / window.innerHeight;
  studio.camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize);
resize();

const clock = new THREE.Clock();
renderer.setAnimationLoop(() => {
  const dt = Math.min(clock.getDelta(), 0.05);
  timeline.update(dt);
  studio.update(dt);
  ui.update();
  renderer.render(studio.scene, studio.camera);
});

document.getElementById('boot').remove();
window.robix = { studio, timeline, mcp, ui };
