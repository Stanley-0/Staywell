// Procedural Three.js globe for the hero. Exposes window.hotelGlobe.focus(lat, lon, label).
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

const canvas = document.getElementById('globe');
const caption = document.getElementById('globeCaption');
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.outputColorSpace = THREE.SRGBColorSpace;

const scene = new THREE.Scene();
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(renderer), 0.04).texture;

const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 100);
camera.position.set(0, 0, 7.4);

// Studio key / rim lights
const key = new THREE.DirectionalLight(0xfff1dc, 1.6);
key.position.set(3, 4, 5);
const rim = new THREE.DirectionalLight(0x7fd1bb, 1.4);
rim.position.set(-4, -1, -3);
scene.add(key, rim, new THREE.AmbientLight(0x404858, 0.4));

// tilt (x) wraps spin (y) so we can aim any lat/lon at the camera
const tilt = new THREE.Group();
const spin = new THREE.Group();
tilt.add(spin);
scene.add(tilt);

const R = 1.5;

// Core sphere: dark lacquered PBR
const core = new THREE.Mesh(
  new THREE.SphereGeometry(R, 96, 96),
  new THREE.MeshPhysicalMaterial({
    color: 0x0d1220, roughness: 0.62, metalness: 0.1,
    clearcoat: 0.35, clearcoatRoughness: 0.45, envMapIntensity: 0.18,
  })
);
spin.add(core);

// Procedural "land" dots: fibonacci lattice masked by layered value noise
function hash(x, y, z) {
  const s = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453;
  return s - Math.floor(s);
}
function noise3(x, y, z) {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const xf = x - xi, yf = y - yi, zf = z - zi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf), w = zf * zf * (3 - 2 * zf);
  const l = (a, b, t) => a + (b - a) * t;
  const c = (dx, dy, dz) => hash(xi + dx, yi + dy, zi + dz);
  return l(
    l(l(c(0,0,0), c(1,0,0), u), l(c(0,1,0), c(1,1,0), u), v),
    l(l(c(0,0,1), c(1,0,1), u), l(c(0,1,1), c(1,1,1), u), v), w);
}
const N = 9000;
const pos = [];
const golden = Math.PI * (3 - Math.sqrt(5));
for (let i = 0; i < N; i++) {
  const y = 1 - (i / (N - 1)) * 2;
  const r = Math.sqrt(1 - y * y);
  const t = golden * i;
  const x = Math.cos(t) * r, z = Math.sin(t) * r;
  const n = noise3(x * 1.8 + 3, y * 1.8, z * 1.8) * 0.65 + noise3(x * 4 + 9, y * 4, z * 4) * 0.35;
  if (n > 0.5 && Math.abs(y) < 0.93) pos.push(x * R * 1.003, y * R * 1.003, z * R * 1.003);
}
const dotsGeo = new THREE.BufferGeometry();
dotsGeo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
const dots = new THREE.Points(dotsGeo, new THREE.PointsMaterial({
  color: 0xe8d6ad, size: 0.03, sizeAttenuation: true, transparent: true, opacity: 0.95,
}));
spin.add(dots);

// Fresnel atmosphere
const atmo = new THREE.Mesh(
  new THREE.SphereGeometry(R * 1.1, 64, 64),
  new THREE.ShaderMaterial({
    side: THREE.BackSide, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    uniforms: { c: { value: new THREE.Color(0xe3a23b) } },
    vertexShader: `varying vec3 vN; varying vec3 vP;
      void main(){ vN = normalize(normalMatrix * normal); vec4 mv = modelViewMatrix * vec4(position,1.); vP = mv.xyz; gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `uniform vec3 c; varying vec3 vN; varying vec3 vP;
      void main(){ float d = -dot(vN, normalize(-vP)); float f = smoothstep(0.0, 0.36, d); gl_FragColor = vec4(c, f * f * 0.5); }`,
  })
);
scene.add(atmo);

// Location pin (hidden until a search is geocoded)
const pin = new THREE.Group();
const pinMat = new THREE.MeshPhysicalMaterial({ color: 0xe3a23b, roughness: 0.3, metalness: 0.4, emissive: 0x6a4000, clearcoat: 1, envMapIntensity: 0.6 });
const head = new THREE.Mesh(new THREE.SphereGeometry(0.06, 32, 32), pinMat);
head.position.y = 0.26;
const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.22, 12), pinMat);
stem.position.y = 0.13;
const ring = new THREE.Mesh(
  new THREE.RingGeometry(0.035, 0.045, 48),
  new THREE.MeshBasicMaterial({ color: 0xe3a23b, transparent: true, side: THREE.DoubleSide })
);
ring.rotation.x = -Math.PI / 2;
pin.add(head, stem, ring);
pin.visible = false;
spin.add(pin);

function latLonToVec(lat, lon, r = R) {
  const phi = (90 - lat) * Math.PI / 180;
  const theta = (lon + 180) * Math.PI / 180;
  return new THREE.Vector3(-r * Math.sin(phi) * Math.cos(theta), r * Math.cos(phi), r * Math.sin(phi) * Math.sin(theta));
}

// Target-driven orientation
let target = null; // { spinY, tiltX }
let autoSpin = !reduceMotion;

window.hotelGlobe = {
  focus(lat, lon, label) {
    const p = latLonToVec(lat, lon);
    pin.position.copy(p);
    pin.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), p.clone().normalize());
    pin.visible = true;
    // spin so the point faces +z, then tilt by latitude (softened)
    let spinY = -Math.atan2(p.x, p.z);
    const cur = spin.rotation.y;
    spinY = cur + Math.atan2(Math.sin(spinY - cur), Math.cos(spinY - cur)); // shortest path
    target = { spinY, tiltX: (lat * Math.PI / 180) * 0.75 };
    autoSpin = false;
    if (label) caption.textContent = label;
  },
  reset() {
    pin.visible = false;
    target = null;
    autoSpin = !reduceMotion;
    caption.textContent = 'Drag to spin';
  },
};

// Drag to rotate (pointer only on the canvas, so it never covers the form)
let dragging = false, lastX = 0, lastY = 0, velY = 0;
canvas.addEventListener('pointerdown', (e) => {
  dragging = true; lastX = e.clientX; lastY = e.clientY; target = null;
  canvas.setPointerCapture(e.pointerId);
});
canvas.addEventListener('pointermove', (e) => {
  if (!dragging) return;
  const dx = e.clientX - lastX, dy = e.clientY - lastY;
  lastX = e.clientX; lastY = e.clientY;
  velY = dx * 0.006;
  spin.rotation.y += velY;
  tilt.rotation.x = THREE.MathUtils.clamp(tilt.rotation.x + dy * 0.004, -0.9, 0.9);
});
const endDrag = () => { dragging = false; };
canvas.addEventListener('pointerup', endDrag);
canvas.addEventListener('pointercancel', endDrag);

function resize() {
  const { clientWidth: w, clientHeight: h } = canvas;
  if (!w || !h) return;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
new ResizeObserver(resize).observe(canvas);
resize();

tilt.rotation.x = 0.25;
const clock = new THREE.Clock();
renderer.setAnimationLoop(() => {
  const dt = Math.min(clock.getDelta(), 0.05);
  const t = clock.elapsedTime;
  if (target && !dragging) {
    const k = 1 - Math.pow(0.02, dt);
    spin.rotation.y += (target.spinY - spin.rotation.y) * k;
    tilt.rotation.x += (target.tiltX - tilt.rotation.x) * k;
  } else if (!dragging) {
    velY *= 0.94;
    spin.rotation.y += velY + (autoSpin ? dt * 0.12 : 0);
  }
  if (pin.visible) {
    const s = 1 + ((t * 0.8) % 1) * 1.8;
    ring.scale.setScalar(s);
    ring.material.opacity = 1 - ((t * 0.8) % 1);
  }
  renderer.render(scene, camera);
});
