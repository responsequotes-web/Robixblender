import * as THREE from 'three';

/** A floating marker that shows where the connected AI is working. Not part of the scene you export. */
export class AiCursor {
  constructor(studio) {
    this.studio = studio;
    this.group = new THREE.Group();
    this.group.visible = false;
    this.goal = new THREE.Vector3(0, 6, 0);
    this.time = 0;

    const onTop = { depthTest: false, transparent: true };
    this.gem = new THREE.Mesh(new THREE.OctahedronGeometry(0.7), new THREE.MeshBasicMaterial({ color: '#ffa028', ...onTop }));
    this.gem.add(new THREE.LineSegments(new THREE.EdgesGeometry(this.gem.geometry), new THREE.LineBasicMaterial({ color: '#ffffff', ...onTop })));
    this.gem.renderOrder = 10;

    this.canvas = document.createElement('canvas');
    this.canvas.width = 512;
    this.canvas.height = 72;
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.label = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.texture, sizeAttenuation: false, ...onTop }));
    this.label.scale.set(0.5, 0.07, 1);
    this.label.center.set(0.5, -0.6);
    this.label.renderOrder = 11;

    this.group.add(this.gem, this.label);
    studio.scene.add(this.group);
  }

  write(text) {
    const x = this.canvas.getContext('2d');
    x.clearRect(0, 0, 512, 72);
    x.font = 'bold 34px system-ui, sans-serif';
    const width = Math.min(508, x.measureText(text).width + 36);
    x.fillStyle = '#c96a1b';
    x.fillRect((512 - width) / 2, 10, width, 52);
    x.fillStyle = '#ffffff';
    x.textAlign = 'center';
    x.textBaseline = 'middle';
    x.fillText(text, 256, 37, 490);
    this.texture.needsUpdate = true;
  }

  /** Show the marker and, if the object exists, fly to just above it. */
  show(text, nodeId) {
    this.write(text);
    const node = this.studio.nodes.get(nodeId);
    if (node) {
      const box = new THREE.Box3().setFromObject(node.obj);
      if (!box.isEmpty()) this.goal.copy(box.getCenter(new THREE.Vector3())).setY(box.max.y + 2);
    }
    if (!this.group.visible) this.group.position.copy(this.goal);
    this.group.visible = true;
  }

  hide() { this.group.visible = false; }

  update(dt) {
    if (!this.group.visible) return;
    this.time += dt;
    this.group.position.lerp(this.goal, Math.min(1, dt * 6));
    this.gem.rotation.y += dt * 2;
    this.gem.position.y = Math.sin(this.time * 3) * 0.3;
  }
}
