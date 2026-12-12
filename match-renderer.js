import * as THREE from './vendor/three/three.module.min.js';

const PITCH_TILT = THREE.MathUtils.degToRad(30);
const PITCH_DEPTH = 1 / Math.cos(PITCH_TILT);
const CAPTURE_WIDTH = 224;
const CAPTURE_HEIGHT = 220;
const CAPTURE_FOOT = 172;

function canvasTexture(canvas, filter) {
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.generateMipmaps = false;
  texture.minFilter = texture.magFilter = filter;
  return texture;
}

// Each vertex of an icosahedron defines the center of a black pentagon.
function soccerTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  const pixels = ctx.createImageData(canvas.width, canvas.height);
  const golden = (1 + Math.sqrt(5)) / 2;
  const axes = [];
  for (const a of [-1, 1]) {
    for (const b of [-golden, golden]) {
      axes.push([0, a, b], [b, 0, a], [a, b, 0]);
    }
  }
  const centers = axes.map(axis => new THREE.Vector3(...axis).normalize());
  const pentagons = centers.map(center => {
    const neighbor = centers.find(axis => Math.abs(axis.dot(center) - Math.sqrt(0.2)) < 0.001);
    const tangent = neighbor.clone().addScaledVector(center, -neighbor.dot(center)).normalize();
    const bitangent = new THREE.Vector3().crossVectors(center, tangent);
    const edges = Array.from({length: 5}, (_, i) => {
      const angle = (i + 0.5) * Math.PI * 2 / 5;
      return tangent.clone().multiplyScalar(Math.cos(angle)).addScaledVector(bitangent, Math.sin(angle));
    });
    return {center, edges};
  });

  const normal = new THREE.Vector3();
  for (let row = 0; row < canvas.height; row++) {
    const latitude = Math.PI * (row + 0.5) / canvas.height;
    for (let col = 0; col < canvas.width; col++) {
      const longitude = 2 * Math.PI * (col + 0.5) / canvas.width;
      normal.set(-Math.cos(longitude) * Math.sin(latitude), Math.cos(latitude), Math.sin(longitude) * Math.sin(latitude));
      let closest = pentagons[0];
      let alignment = -1;
      for (const pentagon of pentagons) {
        const dot = pentagon.center.dot(normal);
        if (dot > alignment) {
          alignment = dot;
          closest = pentagon;
        }
      }
      let edgeDistance = -1;
      for (const edge of closest.edges) edgeDistance = Math.max(edgeDistance, edge.dot(normal));
      const boundary = alignment * 0.30;
      const blend = THREE.MathUtils.smoothstep(edgeDistance, boundary - 0.010, boundary + 0.006);
      const i = (row * canvas.width + col) * 4;
      pixels.data[i] = THREE.MathUtils.lerp(24, 245, blend);
      pixels.data[i + 1] = THREE.MathUtils.lerp(31, 245, blend);
      pixels.data[i + 2] = THREE.MathUtils.lerp(40, 234, blend);
      pixels.data[i + 3] = 255;
    }
  }
  ctx.putImageData(pixels, 0, 0);
  return canvasTexture(canvas, THREE.LinearFilter);
}

function buildGoal(goal, farSide, onPitch, postGeometry, postMaterial) {
  const group = new THREE.Group();
  const left = goal.cx - goal.w / 2;
  const right = goal.cx + goal.w / 2;
  const front = farSide ? goal.y1 : goal.y0;
  const rear = farSide ? goal.y0 + 5 : goal.y1 - 5;
  const height = 51;
  const rearHeight = 30;

  function bar(ax, ay, az, bx, by, bz, radius) {
    const a = onPitch(ax, ay, az);
    const b = onPitch(bx, by, bz);
    const direction = b.clone().sub(a);
    const mesh = new THREE.Mesh(postGeometry, postMaterial);
    mesh.position.copy(a).lerp(b, 0.5);
    mesh.scale.set(radius, direction.length(), radius);
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction.normalize());
    group.add(mesh);
  }

  for (const x of [left, right]) {
    bar(x, front, 0, x, front, height, 3.5);
    bar(x, front, height, x, rear, rearHeight, 1.5);
    bar(x, rear, rearHeight, x, rear, 0, 1.4);
    bar(x, front, 1, x, rear, 1, 1.4);
  }
  bar(left, front, height, right, front, height, 3.5);
  bar(left, rear, rearHeight, right, rear, rearHeight, 1.4);
  bar(left, rear, 1, right, rear, 1, 1.4);

  const net = [];
  function line(ax, ay, az, bx, by, bz) {
    net.push(...onPitch(ax, ay, az).toArray(), ...onPitch(bx, by, bz).toArray());
  }
  for (let i = 0; i <= 20; i++) {
    const x = left + goal.w * i / 20;
    line(x, front, height, x, rear, rearHeight);
    line(x, rear, rearHeight, x, rear, 0);
  }
  for (let i = 0; i <= 9; i++) {
    const t = i / 9;
    const y = THREE.MathUtils.lerp(front, rear, t);
    const h = THREE.MathUtils.lerp(height, rearHeight, t);
    line(left, y, h, right, y, h);
    for (const x of [left, right]) line(x, y, 0, x, y, h);
  }
  for (let i = 1; i < 5; i++) {
    const t = i / 5;
    line(left, rear, rearHeight * t, right, rear, rearHeight * t);
    for (const x of [left, right]) line(x, front, height * t, x, rear, rearHeight * t);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(net, 3));
  group.add(new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({
    color: 0xc9eae3, transparent: true, opacity: 0.38, depthWrite: false
  })));
  return group;
}

export function createMatchRenderer(canvas, {width, height, homeGoal, awayGoal, goldWidth, playerSlots}) {
  // WebGL2 can be disabled in embedded browsers. Leave their 2D canvas usable.
  const gl = canvas.getContext('webgl2', {alpha: true, antialias: true});
  if (!gl) return null;
  const renderer = new THREE.WebGLRenderer({canvas, context: gl});
  renderer.setClearColor(0x000000, 0);

  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-width / 2, width / 2, height / 2, -height / 2, 1, 3000);
  const cameraHome = new THREE.Vector3(0, 1200 * Math.cos(PITCH_TILT), 1200 * Math.sin(PITCH_TILT));
  camera.position.copy(cameraHome);
  camera.lookAt(0, 0, 0);
  const screenUp = new THREE.Vector3(0, Math.sin(PITCH_TILT), -Math.cos(PITCH_TILT));

  function place(position, x, y, elevation = 0) {
    return position.set(x - width / 2, elevation, (y - height / 2) * PITCH_DEPTH);
  }
  const onPitch = (x, y, elevation) => place(new THREE.Vector3(), x, y, elevation);
  function flatMesh(geometry, material) {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.rotation.x = -Math.PI / 2;
    scene.add(mesh);
    return mesh;
  }

  const fieldMaterial = new THREE.MeshBasicMaterial();
  flatMesh(new THREE.PlaneGeometry(width, height * PITCH_DEPTH), fieldMaterial);
  let fieldRevision = -1;
  const postGeometry = new THREE.CylinderGeometry(1, 1, 1, 12);
  const postMaterial = new THREE.MeshStandardMaterial({color: 0xe8f5ef, metalness: 0.2, roughness: 0.36});
  scene.add(buildGoal(awayGoal, true, onPitch, postGeometry, postMaterial));
  scene.add(buildGoal(homeGoal, false, onPitch, postGeometry, postMaterial));

  const zoneLength = awayGoal.y1 - awayGoal.y0 - 10;
  const zone = flatMesh(new THREE.PlaneGeometry(goldWidth, zoneLength * PITCH_DEPTH), new THREE.MeshBasicMaterial({
    color: 0xffcf64, transparent: true, opacity: 0.32, depthWrite: false
  }));
  const zoneOutline = new THREE.LineLoop(
    new THREE.BufferGeometry().setFromPoints([
      [-goldWidth / 2, -zoneLength / 2], [goldWidth / 2, -zoneLength / 2],
      [goldWidth / 2, zoneLength / 2], [-goldWidth / 2, zoneLength / 2]
    ].map(([x, y]) => new THREE.Vector3(x, y * PITCH_DEPTH, 0))),
    new THREE.LineBasicMaterial({color: 0xffd382})
  );
  zone.add(zoneOutline);

  scene.add(new THREE.HemisphereLight(0xf4faff, 0x639278, 2.0));
  const key = new THREE.DirectionalLight(0xfff0ce, 2.15);
  key.position.set(-230, 540, 130);
  scene.add(key);

  const ball = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 24), new THREE.MeshStandardMaterial({
    map: soccerTexture(), roughness: 0.58, transparent: true, depthWrite: false
  }));
  ball.renderOrder = 4;
  ball.rotation.order = 'YXZ';
  scene.add(ball);
  const shadow = flatMesh(new THREE.CircleGeometry(1, 32), new THREE.MeshBasicMaterial({
    color: 0x071310, transparent: true, opacity: 0.30, depthWrite: false
  }));

  const players = Array.from({length: playerSlots}, () => {
    const art = document.createElement('canvas');
    art.width = CAPTURE_WIDTH;
    art.height = CAPTURE_HEIGHT;
    const context = art.getContext('2d');
    const map = canvasTexture(art, THREE.NearestFilter);
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({map, depthTest: false, alphaTest: 0.01}));
    sprite.scale.set(art.width, art.height, 1);
    sprite.renderOrder = 3;
    scene.add(sprite);
    return {sprite, context, map};
  });

  function useWebGL(active) {
    canvas.hidden = !active;
    canvas.parentElement.dataset.renderer = active ? 'webgl' : 'canvas2d';
  }
  useWebGL(true);
  canvas.addEventListener('webglcontextlost', () => useWebGL(false));
  canvas.addEventListener('webglcontextrestored', () => useWebGL(true));

  return {
    get available() { return !canvas.hidden; },
    resize(viewWidth, viewHeight, scale, dpr) {
      if (scale <= 0) return;
      const halfWidth = viewWidth / scale / 2;
      const halfHeight = viewHeight / scale / 2;
      camera.left = -halfWidth;
      camera.right = halfWidth;
      camera.top = halfHeight;
      camera.bottom = -halfHeight;
      camera.updateProjectionMatrix();
      renderer.setPixelRatio(dpr);
      renderer.setSize(viewWidth, viewHeight, false);
    },
    capturePlayer(index, x, y) {
      const {sprite, context, map} = players[index];
      place(sprite.position, x, y);
      sprite.position.addScaledVector(screenUp, CAPTURE_FOOT - CAPTURE_HEIGHT / 2);
      context.resetTransform();
      context.clearRect(0, 0, CAPTURE_WIDTH, CAPTURE_HEIGHT);
      context.translate(CAPTURE_WIDTH / 2 - x, CAPTURE_FOOT - y);
      map.needsUpdate = true;
      return context;
    },
    render({backdrop, revision, playerCount, shot, goldX, zoom, shakeX, shakeY}) {
      if (revision !== fieldRevision) {
        if (fieldMaterial.map) fieldMaterial.map.needsUpdate = true;
        else {
          fieldMaterial.map = canvasTexture(backdrop, THREE.LinearFilter);
          fieldMaterial.needsUpdate = true;
        }
        fieldRevision = revision;
      }
      for (let i = 0; i < players.length; i++) players[i].sprite.visible = i < playerCount;
      zone.visible = goldX != null;
      if (zone.visible) place(zone.position, goldX, (awayGoal.y0 + awayGoal.y1) / 2, 0.5);

      const arc = shot.live ? Math.sin(Math.PI * Math.min(1, shot.t / shot.dur)) * shot.arc : 0;
      const lift = shot.r + arc * 0.48;
      place(ball.position, shot.x, shot.y + lift * Math.sin(PITCH_TILT), lift);
      ball.scale.setScalar(shot.r);
      ball.rotation.set(shot.spin * 1.35, 0.22 + shot.spin * 0.82, shot.spin);
      place(shadow.position, shot.x, shot.y + lift * Math.sin(PITCH_TILT), 0.6);
      shadow.scale.set(shot.r * 0.90, shot.r * 0.78, 1);
      shadow.material.opacity = 0.34 - Math.min(0.20, arc * 0.002);

      camera.position.copy(cameraHome).addScaledVector(screenUp, shakeY / zoom);
      camera.position.x -= shakeX / zoom;
      if (camera.zoom !== zoom) {
        camera.zoom = zoom;
        camera.updateProjectionMatrix();
      }
      renderer.render(scene, camera);
    }
  };
}
