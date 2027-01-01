import * as THREE from 'three';
import * as ops from './meshOps.js';

/** Blender-style Edit Mode: pick vertices or faces and move, extrude, inset... */
export class EditMode extends EventTarget {
  constructor(studio, canvas) {
    super();
    this.studio = studio;
    this.canvas = canvas;
    this.node = null;
    this.mode = 'face';
    this.selection = new Set();
    this.history = [];

    this.overlay = new THREE.Group();
    this.overlay.matrixAutoUpdate = false;
    studio.scene.add(this.overlay);
    this.pivot = new THREE.Object3D();
    studio.scene.add(this.pivot);

    studio.gizmo.addEventListener('dragging-changed', (e) => {
      if (!this.node || studio.gizmo.object !== this.pivot) return;
      if (e.value) this.startDrag();
      else { this.drag = null; this.placePivot(); this.studio.changed(); }
    });
    studio.gizmo.addEventListener('objectChange', () => this.dragTo());
    studio.addEventListener('select', () => { if (this.node && studio.selected !== this.node) this.exit(); });
    studio.addEventListener('change', () => this.refresh());
  }

  changed() { this.dispatchEvent(new Event('change')); }

  enter() {
    const node = this.studio.selected;
    if (!node) throw new Error('Select an object first');
    this.studio.convertToMesh(node);
    this.node = node;
    this.studio.editing = true;
    this.studio.pick = (x, y) => this.tap(x, y);
    this.selection.clear();
    this.history = [];
    this.studio.outline.visible = false;
    this.studio.gizmo.detach();
    this.studio.changed();
    this.changed();
  }

  exit() {
    if (!this.node) return;
    this.node = null;
    this.drag = null;
    this.selection.clear();
    this.history = [];
    this.studio.editing = false;
    this.studio.pick = null;
    this.clearOverlay();
    this.studio.gizmo.detach();
    this.studio.outline.visible = !!this.studio.selected;
    this.studio.refreshGizmo();
    this.changed();
  }

  setMode(mode) {
    this.mode = mode;
    this.selection.clear();
    this.refresh();
    this.changed();
  }

  /** Vertex indices covered by the current selection. */
  picked() {
    if (!this.node) return [];
    return this.mode === 'vertex' ? [...this.selection] : ops.vertsOfFaces(this.node.mesh, [...this.selection]);
  }

  clearOverlay() {
    for (const o of [...this.overlay.children]) {
      o.geometry.dispose();
      o.material.dispose();
      this.overlay.remove(o);
    }
  }

  refresh() {
    if (!this.node) return;
    if (!this.studio.nodes.has(this.node.id)) return this.exit();
    const { mesh } = this.node;
    const count = this.mode === 'vertex' ? mesh.verts.length : mesh.faces.length;
    for (const i of this.selection) if (i >= count) this.selection.delete(i);

    this.clearOverlay();
    const points = (list) => new THREE.BufferGeometry().setFromPoints(list.map((v) => new THREE.Vector3(...v)));
    const edges = mesh.faces.flatMap((f) => f.flatMap((a, k) => [mesh.verts[a], mesh.verts[f[(k + 1) % f.length]]]));
    this.overlay.add(new THREE.LineSegments(points(edges), new THREE.LineBasicMaterial({ color: '#111111' })));

    const ratio = this.studio.renderer.getPixelRatio();
    const dots = (list, color) => {
      const p = new THREE.Points(points(list), new THREE.PointsMaterial({ color, size: 9 * ratio, sizeAttenuation: false, depthTest: false }));
      p.renderOrder = 2;
      this.overlay.add(p);
    };
    if (this.mode === 'vertex') {
      dots(mesh.verts, '#111111');
      if (this.selection.size) dots([...this.selection].map((i) => mesh.verts[i]), '#ffa028');
    } else if (this.selection.size) {
      const tris = [...this.selection].flatMap((i) => {
        const f = mesh.faces[i];
        return f.slice(2).flatMap((_, k) => [mesh.verts[f[0]], mesh.verts[f[k + 1]], mesh.verts[f[k + 2]]]);
      });
      this.overlay.add(new THREE.Mesh(points(tris), new THREE.MeshBasicMaterial({
        color: '#ffa028', transparent: true, opacity: 0.45, side: THREE.DoubleSide, depthWrite: false,
        polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
      })));
    }
    this.syncMatrix();
    if (!this.drag) this.placePivot();
  }

  syncMatrix() {
    this.node.body.updateWorldMatrix(true, false);
    this.overlay.matrix.copy(this.node.body.matrixWorld);
    this.overlay.matrixWorldNeedsUpdate = true;
  }

  /** Put the gizmo in the middle of the selection. */
  placePivot() {
    const verts = this.picked();
    const { gizmo, tool } = this.studio;
    if (!verts.length || !tool || tool === 'select') return gizmo.detach();
    this.node.body.updateWorldMatrix(true, false);
    const centre = ops.centroid(verts.map((i) => this.node.mesh.verts[i]));
    this.pivot.position.fromArray(centre).applyMatrix4(this.node.body.matrixWorld);
    this.node.body.getWorldQuaternion(this.pivot.quaternion);
    this.pivot.scale.set(1, 1, 1);
    this.pivot.updateMatrixWorld(true);
    gizmo.setMode(tool);
    gizmo.setSpace(tool === 'translate' ? 'world' : 'local');
    gizmo.attach(this.pivot);
  }

  startDrag() {
    this.remember();
    this.pivot.updateMatrixWorld(true);
    this.drag = {
      inverse: this.pivot.matrixWorld.clone().invert(),
      verts: this.picked().map((i) => [i, [...this.node.mesh.verts[i]]]),
    };
  }

  dragTo() {
    if (!this.drag || !this.node) return;
    this.pivot.updateMatrixWorld(true);
    const body = this.node.body.matrixWorld;
    const m = body.clone().invert().multiply(this.pivot.matrixWorld).multiply(this.drag.inverse).multiply(body);
    for (const [i, v] of this.drag.verts) this.node.mesh.verts[i] = new THREE.Vector3(...v).applyMatrix4(m).toArray();
    this.studio.rebuildMesh(this.node);
    this.refresh();
  }

  tap(x, y) {
    const r = this.canvas.getBoundingClientRect();
    const { camera, raycaster } = this.studio;
    this.node.body.updateWorldMatrix(true, false);
    let hit;
    if (this.mode === 'vertex') {
      // Nearest vertex on screen within a finger's width; ties go to the closest to the camera.
      let best = 24;
      let depth = Infinity;
      this.node.mesh.verts.forEach((v, i) => {
        const p = new THREE.Vector3(...v).applyMatrix4(this.node.body.matrixWorld).project(camera);
        if (p.z > 1) return;
        const d = Math.hypot(r.left + ((p.x + 1) / 2) * r.width - x, r.top + ((1 - p.y) / 2) * r.height - y);
        if (d < best - 1 || (d < best + 1 && p.z < depth)) { best = d; depth = p.z; hit = i; }
      });
    } else {
      raycaster.setFromCamera(new THREE.Vector2(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1), camera);
      raycaster.far = Infinity;
      const found = raycaster.intersectObject(this.node.body, false)[0];
      if (found) hit = this.node.body.userData.faceOfTriangle[found.faceIndex];
    }
    if (hit === undefined) this.selection.clear();
    else if (!this.selection.delete(hit)) this.selection.add(hit);
    this.refresh();
    this.changed();
  }

  remember() {
    this.history.push({ mesh: ops.clone(this.node.mesh), mode: this.mode, selection: [...this.selection] });
    if (this.history.length > 30) this.history.shift();
  }

  undo() {
    const last = this.history.pop();
    if (!last) throw new Error('Nothing to undo');
    this.node.mesh = last.mesh;
    this.mode = last.mode;
    this.selection = new Set(last.selection);
    this.studio.rebuildMesh(this.node);
    this.studio.changed();
    this.changed();
  }

  selectAll() {
    const count = this.mode === 'vertex' ? this.node.mesh.verts.length : this.node.mesh.faces.length;
    const all = this.selection.size === count;
    this.selection = new Set(all ? [] : [...Array(count).keys()]);
    this.refresh();
    this.changed();
  }

  /** extrude | inset | subdivide | delete_faces | merge_vertices */
  run(operation) {
    const faces = [...this.selection];
    const needsFaces = ['extrude', 'inset', 'delete_faces'].includes(operation);
    if (needsFaces && (this.mode !== 'face' || !faces.length)) throw new Error('Select a face first');
    if (operation === 'merge_vertices' && (this.mode !== 'vertex' || faces.length < 2)) throw new Error('Select two or more vertices first');
    this.remember();
    try {
      this.studio.editMesh(this.node, operation, {
        faces: this.mode === 'face' ? faces : undefined, vertices: this.mode === 'vertex' ? faces : undefined,
      });
    } catch (e) {
      this.history.pop();
      throw e;
    }
    if (operation === 'delete_faces' || operation === 'merge_vertices') this.selection.clear();
    // After extruding, switch to Move so the new face can be dragged straight away.
    if (operation === 'extrude' && (!this.studio.tool || this.studio.tool === 'select')) this.dispatchEvent(new Event('wantmove'));
    this.refresh();
    this.changed();
  }
}
