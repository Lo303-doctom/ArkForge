import * as THREE from 'three';

/* ============================================================
   ArkForge Engine - runtime RPG generique pilote par spec.json
   ============================================================ */

const SPEC_URL = 'spec.json';

/* ---------- Utilitaires ---------- */

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash2(x, y, seed) {
  let h = seed ^ Math.imul(x, 374761393) ^ Math.imul(y, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

const smooth = (t) => t * t * (3 - 2 * t);

function valueNoise(x, y, seed) {
  const xi = Math.floor(x), yi = Math.floor(y);
  const xf = x - xi, yf = y - yi;
  const a = hash2(xi, yi, seed), b = hash2(xi + 1, yi, seed);
  const c = hash2(xi, yi + 1, seed), d = hash2(xi + 1, yi + 1, seed);
  const u = smooth(xf), v = smooth(yf);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

function fbm(x, y, seed, octaves = 4) {
  let sum = 0, amp = 1, freq = 1, norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += valueNoise(x * freq, y * freq, seed + i * 101) * amp;
    norm += amp; amp *= 0.5; freq *= 2;
  }
  return sum / norm;
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const dist2D = (ax, az, bx, bz) => Math.hypot(ax - bx, az - bz);
const randRange = (rng, lo, hi) => lo + rng() * (hi - lo);
const randInt = (rng, lo, hi) => Math.floor(randRange(rng, lo, hi + 1));
const pickColor = (hex) => new THREE.Color(hex);

/* ---------- Etat global ---------- */

let spec, rng, scene, camera, renderer, clock;
let terrainMesh, waterMesh, gateGroup, gateOpen = false;
let enemies = [], npcs = [], pickups = [], chests = [], projectiles = [], traps = [];
let player, boss = null, bossSpawned = false;
let dungeonFloor = 1, companion = null, floorChests = [];
const dungeonFloors = () => (spec.world.dungeon && spec.world.dungeon.floors) || 1;
const keys = {};
let camYaw = 0.6, camPitch = 0.42, camDist = 14;
let dragging = false, lastX = 0, lastY = 0;
let gameState = 'title';
let saveTimer = 0, timeAlive = 0;
let audio = null;
let sunLight = null, composer = null, skyMesh = null;
let bloomPass = null, gradePass = null, smaaPass = null;
let reflector = null, motes = null, sunShafts = [], envTexture = null;
let ambLight = null, stars = null, rain = null;
let dayTime = 0.32, lightning = 0, lightningTimer = 6;
const DAY_LENGTH = 480;
let weather = 'clear', weatherTimer = 90, weatherFogFar = 380;
let padPrev = {};
let shake = 0, hitStop = 0;
let qualityTier = 2, fpsAccum = 0, fpsFrames = 0, qualityAdjusted = false;
const effectRings = [];
const globals = {};
let pbr = {};

const GradeShader = {
  uniforms: {
    tDiffuse: { value: null },
    uTime: { value: 0 },
    uGrain: { value: 0.04 },
    uAberration: { value: 0.2 },
  },
  vertexShader: `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }`,
  fragmentShader: `
    uniform sampler2D tDiffuse;
    uniform float uTime;
    uniform float uGrain;
    uniform float uAberration;
    varying vec2 vUv;
    float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7)) + uTime) * 43758.5453); }
    void main() {
      vec2 c = vUv - 0.5;
      float r2 = dot(c, c);
      vec2 off = c * r2 * uAberration * 0.02;
      vec4 col;
      col.r = texture2D(tDiffuse, vUv + off).r;
      col.g = texture2D(tDiffuse, vUv).g;
      col.b = texture2D(tDiffuse, vUv - off).b;
      col.a = 1.0;
      col.rgb *= 1.0 - r2 * 0.30;
      col.rgb += (hash(vUv * vec2(1287.0, 711.0)) - 0.5) * uGrain;
      gl_FragColor = col;
    }`,
};

function applyQuality(tier) {
  qualityTier = tier;
  if (!renderer || !sunLight) return;
  const sizes = [1024, 2048, 4096];
  const ratios = [1, 1.5, 2];
  renderer.setPixelRatio(Math.min(devicePixelRatio, ratios[tier]));
  const s = sizes[tier];
  if (sunLight.shadow.mapSize.x !== s) {
    sunLight.shadow.mapSize.set(s, s);
    if (sunLight.shadow.map) { sunLight.shadow.map.dispose(); sunLight.shadow.map = null; }
  }
  if (bloomPass) bloomPass.enabled = tier >= 1;
  if (gradePass) gradePass.enabled = tier >= 1;
  if (smaaPass) smaaPass.enabled = tier === 2;
  if (reflector) reflector.visible = tier >= 1;
  if (composer) composer.setSize(innerWidth, innerHeight);
}
const flickerLights = [];
const ambientParticles = [];
const interactables = [];

const P = {
  level: 1, xp: 0, gold: 30,
  baseHp: 100, baseMp: 40, baseAtk: 10, baseDef: 3,
  hp: 100, mp: 40,
  inventory: [], weapon: null, armor: null,
  kills: {}, position: null,
  skillPoints: 0, skillRanks: {}, activeSkill: null
};
const questState = {};

const xpNeeded = (level) => Math.round(60 * Math.pow(level, 1.4));
const CLASS_BONUS = {
  warrior: { hp: 25, mp: 0, atk: 2, label: 'Guerrier' },
  mage: { hp: -10, mp: 35, atk: 0, label: 'Mage' },
  ranger: { hp: 5, mp: 10, atk: 1, label: 'Rôdeur' },
};
const playerClass = () => P.class || (spec.player && spec.player.class) || 'warrior';
const classBonus = () => CLASS_BONUS[playerClass()] || CLASS_BONUS.warrior;
const maxHp = () => P.baseHp + (P.level - 1) * 14 + classBonus().hp;
const maxMp = () => P.baseMp + (P.level - 1) * 6 + classBonus().mp;
const atk = () => P.baseAtk + (P.level - 1) * 2 + classBonus().atk + (P.weapon ? (spec.items[P.weapon].attack || 0) : 0);
const def = () => P.baseDef + Math.floor((P.level - 1) / 2) + (P.armor ? (spec.items[P.armor].defense || 0) : 0);

/* ---------- DOM ---------- */

const $ = (id) => document.getElementById(id);
function toast(text, cls = '') {
  const el = document.createElement('div');
  el.className = 'toast ' + cls;
  el.textContent = text;
  $('toasts').appendChild(el);
  setTimeout(() => el.remove(), 3500);
}
const show = (id, on) => { $(id).style.display = on ? 'block' : 'none'; };

/* ---------- Audio procedural ---------- */

function initAudio() {
  if (audio) return;
  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  const master = ctx.createGain();
  master.gain.value = 0.35;
  master.connect(ctx.destination);
  audio = { ctx, master, musicOn: true };
  startAmbient();
}

function startAmbient() {
  const { ctx, master } = audio;
  const gain = ctx.createGain();
  gain.gain.value = 0.05;
  const filter = ctx.createBiquadFilter();
  filter.type = 'lowpass'; filter.frequency.value = 420;
  gain.connect(filter); filter.connect(master);
  [110, 164.8, 220].forEach((f, i) => {
    const osc = ctx.createOscillator();
    osc.type = i === 2 ? 'triangle' : 'sawtooth';
    osc.frequency.value = f;
    osc.detune.value = (i - 1) * 6;
    const g = ctx.createGain(); g.gain.value = 0.3;
    osc.connect(g); g.connect(gain);
    osc.start();
  });
  const lfo = ctx.createOscillator(); lfo.frequency.value = 0.07;
  const lfoGain = ctx.createGain(); lfoGain.gain.value = 0.025;
  lfo.connect(lfoGain); lfoGain.connect(gain.gain);
  lfo.start();
}

function sfx(kind) {
  if (!audio || !audio.musicOn) return;
  const { ctx, master } = audio;
  const t = ctx.currentTime;
  const blip = (freq, dur, type = 'square', vol = 0.12, delay = 0) => {
    const osc = ctx.createOscillator(), g = ctx.createGain();
    osc.type = type; osc.frequency.setValueAtTime(freq, t + delay);
    g.gain.setValueAtTime(vol, t + delay);
    g.gain.exponentialRampToValueAtTime(0.001, t + delay + dur);
    osc.connect(g); g.connect(master);
    osc.start(t + delay); osc.stop(t + delay + dur);
  };
  if (kind === 'attack') {
    const buf = ctx.createBuffer(1, 2200, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / d.length);
    const src = ctx.createBufferSource(); src.buffer = buf;
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1800;
    const g = ctx.createGain(); g.gain.value = 0.15;
    src.connect(bp); bp.connect(g); g.connect(master); src.start(t);
  } else if (kind === 'hit') blip(160, 0.12);
  else if (kind === 'hurt') blip(90, 0.2, 'sawtooth', 0.16);
  else if (kind === 'pickup') { blip(660, 0.1, 'sine', 0.1); blip(990, 0.14, 'sine', 0.1, 0.08); }
  else if (kind === 'quest') { blip(523, 0.15, 'triangle', 0.12); blip(784, 0.25, 'triangle', 0.12, 0.14); }
  else if (kind === 'levelup') [523, 659, 784, 1046].forEach((f, i) => blip(f, 0.18, 'triangle', 0.12, i * 0.09));
  else if (kind === 'die') { blip(220, 0.3, 'sawtooth', 0.14); blip(110, 0.5, 'sawtooth', 0.14, 0.2); }
  else if (kind === 'gate') { blip(80, 0.8, 'sawtooth', 0.2); blip(120, 0.6, 'square', 0.1, 0.3); }
  else if (kind === 'skill') { blip(440, 0.2, 'sawtooth', 0.1); blip(880, 0.3, 'sine', 0.1, 0.05); }
  else if (kind === 'thunder') {
    const dur = 1.4, buf = ctx.createBuffer(1, ctx.sampleRate * dur, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) {
      const decay = Math.pow(1 - i / d.length, 2.2);
      d[i] = (Math.random() * 2 - 1) * decay;
    }
    const src = ctx.createBufferSource(); src.buffer = buf;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass';
    lp.frequency.setValueAtTime(320, t);
    lp.frequency.exponentialRampToValueAtTime(60, t + dur);
    const g = ctx.createGain(); g.gain.value = 0.4;
    src.connect(lp); lp.connect(g); g.connect(master); src.start(t);
  }
}

/* ---------- Terrain ---------- */

function biomeFlatness(x, z) {
  let flat = 0;
  for (const b of spec.world.biomes) {
    const d = dist2D(x, z, b.center[0], b.center[1]);
    if (d < b.radius) flat = Math.max(flat, (1 - d / b.radius) * (b.flat ?? 0.7));
  }
  const dg = spec.world.dungeon;
  if (dg) {
    const d = dist2D(x, z, dg.center[0], dg.center[1]);
    if (d < dg.radius) flat = Math.max(flat, (1 - d / dg.radius) * 0.9);
  }
  return flat;
}

function terrainHeight(x, z) {
  const s = spec.world.size;
  const n = fbm(x * 0.012 + 100, z * 0.012 + 100, spec.seed, 4);
  const ridge = fbm(x * 0.004, z * 0.004, spec.seed + 777, 3);
  let h = (n - 0.42) * 26 + ridge * 10;
  h *= 1 - biomeFlatness(x, z);
  const edge = Math.max(0, (Math.max(Math.abs(x), Math.abs(z)) - s * 0.42) / (s * 0.1));
  h += edge * 40;
  return h;
}

function biomeAt(x, z) {
  let best = null, bestD = Infinity;
  for (const b of spec.world.biomes) {
    const d = dist2D(x, z, b.center[0], b.center[1]);
    if (d < b.radius && d < bestD) { bestD = d; best = b; }
  }
  return best;
}

/* ---------- Ciel ---------- */

function buildStars() {
  const N = 900, pos = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) {
    const a = rng() * Math.PI * 2, e = Math.acos(rng());
    const r = 700;
    pos[i * 3] = Math.cos(a) * Math.sin(e) * r;
    pos[i * 3 + 1] = Math.cos(e) * r;
    pos[i * 3 + 2] = Math.sin(a) * Math.sin(e) * r;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  stars = new THREE.Points(geo, new THREE.PointsMaterial({
    color: 0xdfe8ff, size: 1.7, sizeAttenuation: false,
    transparent: true, opacity: 0, depthWrite: false, fog: false,
  }));
  stars.frustumCulled = false;
  scene.add(stars);
}

function buildRain() {
  const N = 2600, pos = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) {
    pos[i * 3] = (rng() - 0.5) * 90;
    pos[i * 3 + 1] = rng() * 34;
    pos[i * 3 + 2] = (rng() - 0.5) * 90;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  rain = new THREE.Points(geo, new THREE.PointsMaterial({
    color: 0xaaccee, size: 0.09, transparent: true, opacity: 0.5, depthWrite: false,
  }));
  rain.visible = false;
  rain.frustumCulled = false;
  scene.add(rain);
}

function setWeather(w) {
  weather = w;
  weatherTimer = 70 + rng() * 90;
  if (rain) rain.visible = (w === 'rain' || w === 'storm');
  weatherFogFar = w === 'clear' ? 380 : w === 'cloudy' ? 300 : w === 'rain' ? 190 : 140;
  const u = skyMesh && skyMesh.material && skyMesh.material.uniforms;
  if (u && u.turbidity) {
    u.turbidity.value = w === 'clear' ? 4 : w === 'cloudy' ? 9 : 13;
    u.rayleigh.value = w === 'clear' ? 3 : w === 'cloudy' ? 1.2 : 0.5;
  }
  if (w === 'storm') { lightningTimer = 2 + rng() * 4; }
  toast(w === 'rain' ? '🌧 La pluie se met à tomber' : w === 'storm' ? '⛈ Un orage éclate !' :
        w === 'cloudy' ? '☁️ Le ciel se couvre' : '☀️ Le soleil revient', 'quest');
}

function buildSky() {
  const geo = new THREE.SphereGeometry(760, 24, 16);
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      topColor: { value: pickColor((spec.world.sky && spec.world.sky.top) || '#2a4a80') },
      bottomColor: { value: pickColor((spec.world.sky && spec.world.sky.bottom) || '#b8d0e8') },
      sunDir: { value: new THREE.Vector3(0.45, 0.55, 0.3).normalize() },
      sunColor: { value: pickColor('#fff4d8') },
    },
    vertexShader: `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `
      uniform vec3 topColor; uniform vec3 bottomColor; uniform vec3 sunDir; uniform vec3 sunColor;
      varying vec3 vDir;
      void main() {
        float h = clamp(vDir.y * 0.5 + 0.5, 0.0, 1.0);
        vec3 col = mix(bottomColor, topColor, pow(h, 0.9));
        float sunAmount = pow(max(dot(vDir, sunDir), 0.0), 220.0);
        float glow = pow(max(dot(vDir, sunDir), 0.0), 6.0) * 0.28;
        col += sunColor * (sunAmount * 1.4 + glow);
        gl_FragColor = vec4(col, 1.0);
      }`,
  });
  skyMesh = new THREE.Mesh(geo, mat);
  scene.add(skyMesh);
}

/* ---------- Textures PBR generees au build (textures/manifest.json) ---------- */

async function loadPbr() {
  try {
    const man = await (await fetch('textures/manifest.json')).json();
    const loader = new THREE.TextureLoader();
    const maxAniso = renderer.capabilities ? Math.min(8, renderer.capabilities.getMaxAnisotropy()) : 4;
    for (const key of ['ground', 'rock']) {
      const m = man[key];
      if (!m) continue;
      const load = (file, srgb) => loader.loadAsync('textures/' + file).then(t => {
        t.wrapS = t.wrapT = man.ai ? THREE.MirroredRepeatWrapping : THREE.RepeatWrapping;
        t.repeat.set(m.repeat, m.repeat);
        t.anisotropy = maxAniso;
        if (srgb) t.colorSpace = THREE.SRGBColorSpace;
        return t;
      });
      const [alb, nrm, rgh] = await Promise.all([
        load(m.albedo, true), load(m.normal, false), load(m.rough, false),
      ]);
      pbr[key] = { map: alb, normalMap: nrm, roughnessMap: rgh };
    }
  } catch (e) { /* textures procedurales canvas conservees */ }
}

function buildTerrain() {
  const s = spec.world.size, seg = 160;
  const geo = new THREE.PlaneGeometry(s, s, seg, seg);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position;
  const colors = new Float32Array(pos.count * 3);
  const base = pickColor(spec.world.baseColor || '#4a6a38');
  const tmp = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), z = pos.getZ(i);
    const h = terrainHeight(x, z);
    pos.setY(i, h);
    const b = biomeAt(x, z);
    tmp.copy(base);
    if (b) {
      const d = dist2D(x, z, b.center[0], b.center[1]);
      tmp.lerp(pickColor(b.color), clamp((1 - d / b.radius) * 1.2, 0, 1));
    }
    if (h < 1.2) tmp.lerp(pickColor('#3a5a6a'), clamp((1.2 - h) / 3, 0, 1));
    if (h > 14) tmp.lerp(pickColor('#8a8a92'), clamp((h - 14) / 8, 0, 1));
    colors[i * 3] = tmp.r; colors[i * 3 + 1] = tmp.g; colors[i * 3 + 2] = tmp.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  const g = pbr.ground;
  const detail = g ? null : makeDetailTexture();
  const nrm = g ? null : makeNormalTexture();
  terrainMesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({
    vertexColors: true,
    map: g ? g.map : detail,
    bumpMap: detail,
    bumpScale: 0.5,
    normalMap: g ? g.normalMap : nrm,
    normalScale: new THREE.Vector2(g ? 1.2 : 0.7, g ? 1.2 : 0.7),
    roughnessMap: g ? g.roughnessMap : null,
    roughness: g ? 1.0 : 0.95,
    metalness: 0,
    envMap: envTexture,
    envMapIntensity: 0.35,
  }));
  terrainMesh.receiveShadow = true;
  scene.add(terrainMesh);
  buildGrass();
  buildClouds();
}

/* ---------- Textures procedurales ---------- */

function makeShaftTexture() {
  const c = document.createElement('canvas');
  c.width = 64; c.height = 256;
  const ctx = c.getContext('2d');
  const g = ctx.createLinearGradient(0, 0, 0, 256);
  g.addColorStop(0, 'rgba(255,240,200,0.55)');
  g.addColorStop(0.6, 'rgba(255,230,180,0.18)');
  g.addColorStop(1, 'rgba(255,220,160,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 256);
  const side = ctx.createLinearGradient(0, 0, 64, 0);
  side.addColorStop(0, 'rgba(0,0,0,1)');
  side.addColorStop(0.5, 'rgba(0,0,0,0)');
  side.addColorStop(1, 'rgba(0,0,0,1)');
  ctx.globalCompositeOperation = 'destination-out';
  ctx.fillStyle = side;
  ctx.fillRect(0, 0, 64, 256);
  ctx.globalCompositeOperation = 'source-over';
  const t = new THREE.CanvasTexture(c);
  return t;
}

function makeNormalTexture() {
  const S = 256;
  const c = document.createElement('canvas');
  c.width = S; c.height = S;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(S, S);
  const h = new Float32Array(S * S);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    h[y * S + x] =
      Math.sin(x * 0.11 + Math.sin(y * 0.07) * 2.1) * 0.5 +
      Math.sin(y * 0.13 + Math.cos(x * 0.05) * 1.7) * 0.5 +
      Math.sin((x + y) * 0.21) * 0.3;
  }
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const xl = h[y * S + ((x - 1 + S) % S)], xr = h[y * S + ((x + 1) % S)];
    const yu = h[((y - 1 + S) % S) * S + x], yd = h[((y + 1) % S) * S + x];
    const nx = (xl - xr) * 0.5, ny = (yu - yd) * 0.5;
    const len = Math.sqrt(nx * nx + ny * ny + 1);
    const i = (y * S + x) * 4;
    img.data[i] = ((nx / len) * 0.5 + 0.5) * 255;
    img.data[i + 1] = ((ny / len) * 0.5 + 0.5) * 255;
    img.data[i + 2] = ((1 / len) * 0.5 + 0.5) * 255;
    img.data[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(26, 26);
  return t;
}

function buildMotes() {
  const N = 15000;
  const s = spec.world.size;
  const pos = new Float32Array(N * 3);
  const seed = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    pos[i * 3] = (rng() - 0.5) * s * 1.3;
    pos[i * 3 + 1] = rng() * 26 + 1.5;
    pos[i * 3 + 2] = (rng() - 0.5) * s * 1.3;
    seed[i] = rng() * 1000;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: { uTime: { value: 0 } },
    vertexShader: `
      uniform float uTime;
      attribute float aSeed;
      varying float vFade;
      void main() {
        vec3 p = position;
        p.x += sin(uTime * 0.22 + aSeed) * 2.4;
        p.z += cos(uTime * 0.18 + aSeed * 1.7) * 2.4;
        p.y += sin(uTime * 0.35 + aSeed * 2.3) * 1.6;
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        gl_PointSize = (5.0 + fract(aSeed) * 9.0) * (60.0 / -mv.z);
        vFade = 0.5 + 0.5 * sin(uTime * 1.4 + aSeed * 3.1);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `
      varying float vFade;
      void main() {
        vec2 d = gl_PointCoord - 0.5;
        float a = smoothstep(0.5, 0.05, length(d)) * (0.10 + 0.22 * vFade);
        gl_FragColor = vec4(1.0, 0.93, 0.78, a);
      }`,
  });
  motes = new THREE.Points(geo, mat);
  motes.frustumCulled = false;
  scene.add(motes);
}

function addSunShafts(b) {
  const tex = makeShaftTexture();
  const sunDir = new THREE.Vector3(0.6, 0.5, 0.35).normalize();
  for (let i = 0; i < 6; i++) {
    const a = rng() * Math.PI * 2, r = Math.sqrt(rng()) * b.radius * 0.8;
    const x = b.center[0] + Math.cos(a) * r, z = b.center[1] + Math.sin(a) * r;
    const y = terrainHeight(x, z);
    const m = new THREE.Mesh(
      new THREE.PlaneGeometry(7, 30),
      new THREE.MeshBasicMaterial({
        map: tex, transparent: true, opacity: 0.10,
        blending: THREE.AdditiveBlending, depthWrite: false,
        side: THREE.DoubleSide, fog: false,
      }));
    m.position.set(x, y + 14, z);
    m.lookAt(x - sunDir.x * 10, y + 14 - sunDir.y * 10, z - sunDir.z * 10);
    m.rotateY(rng() * 0.6 - 0.3);
    m.userData.phase = rng() * 6.28;
    scene.add(m);
    sunShafts.push(m);
  }
}

function makeDetailTexture() {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const c = canvas.getContext('2d');
  c.fillStyle = '#ffffff';
  c.fillRect(0, 0, size, size);
  for (let i = 0; i < 5200; i++) {
    const x = Math.random() * size, y = Math.random() * size;
    const v = 210 + Math.floor(Math.random() * 46);
    c.fillStyle = `rgb(${v},${v},${v})`;
    const w = Math.random() < 0.85 ? 1 : 2;
    c.fillRect(x, y, w, 1 + Math.random() * 2);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(80, 80);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

let bladeTex = null;
function makeBladeTexture() {
  if (bladeTex) return bladeTex;
  const canvas = document.createElement('canvas');
  canvas.width = 32; canvas.height = 64;
  const c = canvas.getContext('2d');
  const grad = c.createLinearGradient(0, 64, 0, 0);
  grad.addColorStop(0, '#ffffff');
  grad.addColorStop(1, '#c8c8c8');
  c.fillStyle = grad;
  c.beginPath();
  c.moveTo(16, 64);
  c.quadraticCurveTo(4, 40, 13, 2);
  c.lineTo(19, 2);
  c.quadraticCurveTo(28, 40, 16, 64);
  c.closePath();
  c.fill();
  bladeTex = new THREE.CanvasTexture(canvas);
  bladeTex.colorSpace = THREE.SRGBColorSpace;
  return bladeTex;
}

function buildGrass() {
  const mat = new THREE.MeshLambertMaterial({
    map: makeBladeTexture(), alphaTest: 0.5, side: THREE.DoubleSide, color: 0xffffff,
  });
  const geo = new THREE.PlaneGeometry(0.55, 0.75);
  geo.translate(0, 0.36, 0);
  for (const b of spec.world.biomes) {
    if (!['forest', 'village'].includes(b.props)) continue;
    const count = b.props === 'village'
      ? Math.round(b.radius * 16)
      : Math.round(b.radius * 18);
    const grass = new THREE.InstancedMesh(geo, mat, count);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(),
      e = new THREE.Euler(), v = new THREE.Vector3(), sc = new THREE.Vector3();
    const col = new THREE.Color();
    let placed = 0, guard = 0;
    while (placed < count && guard++ < count * 4) {
      const a = rng() * Math.PI * 2, r = Math.sqrt(rng()) * b.radius * 0.95;
      const x = b.center[0] + Math.cos(a) * r, z = b.center[1] + Math.sin(a) * r;
      const h = terrainHeight(x, z) - 0.09;
      if (h < 1.55) continue;
      e.set(0, rng() * Math.PI, (rng() - 0.5) * 0.25);
      q.setFromEuler(e);
      const s = randRange(rng, 0.7, 1.5);
      sc.set(s, s * randRange(rng, 0.8, 1.4), s);
      v.set(x, h, z);
      m.compose(v, q, sc);
      grass.setMatrixAt(placed, m);
      col.setHex(0x5a8a34).offsetHSL(randRange(rng, -0.02, 0.04), randRange(rng, -0.12, 0.08), randRange(rng, -0.1, 0.12));
      grass.setColorAt(placed, col);
      placed++;
    }
    grass.count = placed;
    grass.instanceMatrix.needsUpdate = true;
    if (grass.instanceColor) grass.instanceColor.needsUpdate = true;
    scene.add(grass);
  }
}

const clouds = [];
function buildClouds() {
  const mat = new THREE.MeshLambertMaterial({
    color: 0xf4f6fa, transparent: true, opacity: 0.88, flatShading: true,
  });
  const geo = new THREE.SphereGeometry(1, 7, 5);
  const world = spec.world.size;
  for (let i = 0; i < 12; i++) {
    const g = new THREE.Group();
    const n = 4 + Math.floor(rng() * 3);
    for (let j = 0; j < n; j++) {
      const puff = new THREE.Mesh(geo, mat);
      puff.position.set(randRange(rng, -7, 7), randRange(rng, -1.2, 1.2), randRange(rng, -3.5, 3.5));
      puff.scale.set(randRange(rng, 3, 7), randRange(rng, 1.6, 2.6), randRange(rng, 2.5, 4.5));
      g.add(puff);
    }
    g.position.set(randRange(rng, -world * 0.7, world * 0.7), randRange(rng, 55, 90), randRange(rng, -world * 0.7, world * 0.7));
    scene.add(g);
    clouds.push({ group: g, speed: randRange(rng, 0.7, 1.8) });
  }
}

function updateClouds(dt) {
  const lim = spec.world.size * 0.75;
  for (const c of clouds) {
    c.group.position.x += c.speed * dt;
    if (c.group.position.x > lim) c.group.position.x = -lim;
  }
}

function buildWater() {
  const s = spec.world.size * 1.4;
  const geo = new THREE.PlaneGeometry(s, s, 48, 48);
  geo.rotateX(-Math.PI / 2);
  waterMesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({
    color: 0x2a5a7a, transparent: true, opacity: 0.5,
    roughness: 0.08, metalness: 0.6,
    envMap: envTexture, envMapIntensity: 1.2
  }));
  waterMesh.position.y = 1.1;
  waterMesh.receiveShadow = true;
  waterMesh.userData.base = Float32Array.from(geo.attributes.position.array);
  scene.add(waterMesh);
}

function updateWater(dt) {
  if (!waterMesh) return;
  const t = timeAlive;
  const pos = waterMesh.geometry.attributes.position;
  const base = waterMesh.userData.base;
  for (let i = 0; i < pos.count; i++) {
    const x = base[i * 3], z = base[i * 3 + 2];
    pos.setY(i, Math.sin(x * 0.07 + t * 1.1) * 0.22 + Math.cos(z * 0.05 + t * 0.8) * 0.18);
  }
  pos.needsUpdate = true;
  waterMesh.geometry.computeVertexNormals();
}

function updateFlickers(dt) {
  for (const l of flickerLights) {
    if (l.isShaft) {
      l.mat.opacity = 0.09 + 0.07 * Math.abs(Math.sin(timeAlive * l.speed + l.phase));
      continue;
    }
    l.light.intensity = l.base * (0.82 + 0.36 * Math.abs(Math.sin(timeAlive * l.speed + l.phase)));
  }
}

/* ---------- Props ---------- */

function addTrees(count, cx, cz, radius, trunkColor, leafColor, sMin, sMax, snow = false) {
  const trunkGeo = new THREE.CylinderGeometry(0.28, 0.4, 2.6, 5);
  const leafGeo = snow ? new THREE.ConeGeometry(1.9, 4.6, 6) : new THREE.SphereGeometry(1.9, 6, 5);
  const trunks = new THREE.InstancedMesh(trunkGeo, new THREE.MeshLambertMaterial({ color: trunkColor }), count);
  const leaves = new THREE.InstancedMesh(leafGeo, new THREE.MeshLambertMaterial({ color: leafColor }), count);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), p = new THREE.Vector3();
  let placed = 0, guard = 0;
  while (placed < count && guard++ < count * 10) {
    const a = rng() * Math.PI * 2, r = Math.sqrt(rng()) * radius;
    const x = cx + Math.cos(a) * r, z = cz + Math.sin(a) * r;
    const h = terrainHeight(x, z);
    if (h < 1.6 || h > 16 || dist2D(x, z, 0, 0) < 26) continue;
    const s = randRange(rng, sMin, sMax);
    sc.set(s, s, s);
    q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), rng() * Math.PI * 2);
    p.set(x, h + 1.3 * s, z);
    m.compose(p, q, sc); trunks.setMatrixAt(placed, m);
    p.set(x, h + (snow ? 4.4 : 3.6) * s, z);
    m.compose(p, q, sc); leaves.setMatrixAt(placed, m);
    placed++;
  }
  trunks.count = leaves.count = placed;
  const leafBase = leafColor instanceof THREE.Color ? leafColor : new THREE.Color(leafColor);
  for (let i = 0; i < placed; i++) {
    const c = leafBase.clone().offsetHSL(0, 0, (hash2(i, 7, 99) - 0.5) * 0.14);
    leaves.setColorAt(i, c);
  }
  leaves.instanceColor.needsUpdate = true;
  trunks.castShadow = leaves.castShadow = true;
  scene.add(trunks, leaves);
}

let rockGeo = null;
function makeRockGeo() {
  if (rockGeo) return rockGeo;
  const geo = new THREE.DodecahedronGeometry(1, 1);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const n = 0.72 + valueNoise(x * 2 + 9, z * 2 + 9, 4242) * 0.55;
    pos.setXYZ(i, x * n, y * n * 0.85, z * n);
  }
  geo.computeVertexNormals();
  rockGeo = geo;
  return geo;
}

function addRocks(count, cx, cz, radius, color, sMin, sMax) {
  const mesh = new THREE.InstancedMesh(
    makeRockGeo(),
    new THREE.MeshLambertMaterial({ color }), count
  );
  mesh.castShadow = mesh.receiveShadow = true;
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), p = new THREE.Vector3();
  let placed = 0, guard = 0;
  while (placed < count && guard++ < count * 10) {
    const a = rng() * Math.PI * 2, r = Math.sqrt(rng()) * radius;
    const x = cx + Math.cos(a) * r, z = cz + Math.sin(a) * r;
    const h = terrainHeight(x, z);
    if (h < 1.0) continue;
    const s = randRange(rng, sMin, sMax);
    q.setFromEuler(new THREE.Euler(rng() * 0.6, rng() * Math.PI * 2, rng() * 0.6));
    sc.set(s, s * randRange(rng, 0.6, 1), s);
    p.set(x, h + s * 0.4, z);
    m.compose(p, q, sc);
    mesh.setMatrixAt(placed, m);
    placed++;
  }
  mesh.count = placed;
  scene.add(mesh);
}

const chimneys = [];

function addHouse(x, z, color) {
  const g = new THREE.Group();
  const h = terrainHeight(x, z);
  const w = randRange(rng, 3.4, 5), d = randRange(rng, 3.4, 5), hh = randRange(rng, 2.4, 3.2);
  const body = new THREE.Mesh(new THREE.BoxGeometry(w, hh, d),
    new THREE.MeshStandardMaterial({ color: 0x9a8a6a, roughness: 0.9 }));
  body.position.y = hh / 2;
  const roof = new THREE.Mesh(new THREE.ConeGeometry(Math.max(w, d) * 0.78, 2.2, 4),
    new THREE.MeshStandardMaterial({ color, roughness: 0.8, flatShading: true }));
  roof.position.y = hh + 1.05; roof.rotation.y = Math.PI / 4;
  const chimney = new THREE.Mesh(
    new THREE.BoxGeometry(0.5, 1.4, 0.5),
    new THREE.MeshStandardMaterial({ color: 0x6a5a50, roughness: 0.95 }));
  chimney.position.set(w * 0.28, hh + 1.2, 0);
  const winMat = new THREE.MeshBasicMaterial({ color: 0xffd890 });
  for (const side of [-1, 1]) {
    const win = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.6, 0.06), winMat);
    win.position.set(side * w * 0.24, hh * 0.55, d / 2 + 0.02);
    g.add(win);
  }
  const door = new THREE.Mesh(
    new THREE.BoxGeometry(0.8, 1.5, 0.08),
    new THREE.MeshStandardMaterial({ color: 0x4a3626, roughness: 0.9 }));
  door.position.set(0, 0.75, d / 2 + 0.05);
  const beamMat = new THREE.MeshStandardMaterial({ color: 0x50412e, roughness: 0.95 });
  for (const by of [0.35, hh - 0.35]) {
    const beam = new THREE.Mesh(new THREE.BoxGeometry(w + 0.12, 0.16, 0.12), beamMat);
    beam.position.set(0, by, d / 2 + 0.04);
    g.add(beam);
  }
  g.add(body, roof, chimney, door);
  g.traverse(o => { if (o.isMesh) o.castShadow = true; });
  g.position.set(x, h, z);
  g.rotation.y = rng() * Math.PI * 2;
  scene.add(g);
  const wp = new THREE.Vector3(w * 0.28, hh + 2.1, 0).applyEuler(g.rotation).add(g.position);
  chimneys.push(wp);
}

function buildVillage(v) {
  const [cx, cz] = v.center;
  const roofColors = [0x7a4030, 0x5a4a6a, 0x6a5a3a];
  for (let i = 0; i < 7; i++) {
    const a = (i / 7) * Math.PI * 2 + rng();
    const r = randRange(rng, 8, v.radius * 0.55);
    addHouse(cx + Math.cos(a) * r, cz + Math.sin(a) * r, roofColors[i % 3]);
  }
  const barrelMat = new THREE.MeshStandardMaterial({ color: 0x6a4a2a, roughness: 0.85 });
  const hoopMat = new THREE.MeshStandardMaterial({ color: 0x3a3a40, roughness: 0.5, metalness: 0.5 });
  const crateMat = new THREE.MeshStandardMaterial({ color: 0x8a6c44, roughness: 0.9 });
  const drySpot = (x, z) => terrainHeight(x, z) > 1.7;
  for (let i = 0; i < 4; i++) {
    let bx = cx, bz = cz;
    for (let t = 0; t < 8; t++) {
      const a = rng() * Math.PI * 2, r = randRange(rng, 3, 7);
      const tx = cx + Math.cos(a) * r, tz = cz + Math.sin(a) * r;
      if (drySpot(tx, tz)) { bx = tx; bz = tz; break; }
    }
    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.36, 0.9, 8), barrelMat);
    barrel.position.set(bx, terrainHeight(bx, bz) + 0.45, bz);
    barrel.castShadow = true;
    for (const hy of [-0.22, 0.22]) {
      const hoop = new THREE.Mesh(new THREE.TorusGeometry(0.42, 0.03, 5, 12), hoopMat);
      hoop.rotation.x = Math.PI / 2;
      hoop.position.set(0, hy, 0);
      barrel.add(hoop);
    }
    scene.add(barrel);
  }
  for (let i = 0; i < 3; i++) {
    let kx = cx + 5, kz = cz + 5;
    for (let t = 0; t < 8; t++) {
      const a = rng() * Math.PI * 2, r = randRange(rng, 4, 8);
      const tx = cx + Math.cos(a) * r, tz = cz + Math.sin(a) * r;
      if (drySpot(tx, tz)) { kx = tx; kz = tz; break; }
    }
    const crate = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.8, 0.8), crateMat);
    crate.position.set(kx, terrainHeight(kx, kz) + 0.4, kz);
    crate.rotation.y = rng() * Math.PI;
    crate.castShadow = true;
    scene.add(crate);
  }
  const fencePostMat = new THREE.MeshStandardMaterial({ color: 0x4e3c28, roughness: 0.95 });
  const fenceRailMat = new THREE.MeshStandardMaterial({ color: 0x5a462e, roughness: 0.95 });
  const fr = v.radius * 0.72;
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2 + 0.3;
    let da = Math.abs(a - Math.atan2(cz, cx));
    if (da > Math.PI) da = Math.PI * 2 - da;
    if (da < 0.5) continue;
    const fx = cx + Math.cos(a) * fr, fz = cz + Math.sin(a) * fr;
    if (!drySpot(fx, fz)) continue;
    for (const off of [-0.9, 0.9]) {
      const px = cx + Math.cos(a + off / fr) * fr, pz = cz + Math.sin(a + off / fr) * fr;
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.14, 1.1, 0.14), fencePostMat);
      post.position.set(px, terrainHeight(px, pz) + 0.55, pz);
      scene.add(post);
    }
    const rail = new THREE.Mesh(new THREE.BoxGeometry(2.0, 0.1, 0.06), fenceRailMat);
    rail.position.set(fx, terrainHeight(fx, fz) + 0.75, fz);
    rail.rotation.y = -a + Math.PI / 2;
    scene.add(rail);
  }
  const well = new THREE.Mesh(
    new THREE.CylinderGeometry(1.4, 1.6, 1.2, 8),
    new THREE.MeshLambertMaterial({ color: 0x7a7a80 })
  );
  well.position.set(cx, terrainHeight(cx, cz) + 0.6, cz);
  well.castShadow = true;
  scene.add(well);
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2 + 0.5;
    const lx = cx + Math.cos(a) * v.radius * 0.4, lz = cz + Math.sin(a) * v.radius * 0.4;
    const post = new THREE.Mesh(
      new THREE.CylinderGeometry(0.08, 0.1, 2.6, 5),
      new THREE.MeshLambertMaterial({ color: 0x4a3828 })
    );
    post.position.set(lx, terrainHeight(lx, lz) + 1.3, lz);
    const lamp = new THREE.Mesh(
      new THREE.SphereGeometry(0.22, 8, 6),
      new THREE.MeshBasicMaterial({ color: 0xffc860 })
    );
    lamp.position.set(lx, terrainHeight(lx, lz) + 2.7, lz);
    const light = new THREE.PointLight(0xffa040, 14, 16);
    light.position.copy(lamp.position);
    scene.add(post, lamp, light);
    flickerLights.push({ light, base: 14, speed: 7 + i, phase: i * 2.1 });
  }
}

function buildDungeon() {
  const dg = spec.world.dungeon;
  if (!dg) return;
  const [cx, cz] = dg.center, R = dg.radius;
  const h = terrainHeight(cx, cz);
  const disc = new THREE.Mesh(
    new THREE.CircleGeometry(R * 0.85, 40),
    new THREE.MeshLambertMaterial({ color: pickColor(dg.color || '#3a3a4a') })
  );
  disc.rotateX(-Math.PI / 2);
  disc.position.set(cx, h + 0.15, cz);
  scene.add(disc);
  const spireMat = new THREE.MeshLambertMaterial({ color: 0x1c1c26 });
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2;
    const spire = new THREE.Mesh(new THREE.ConeGeometry(1.6, randRange(rng, 7, 13), 5), spireMat);
    spire.position.set(cx + Math.cos(a) * R * 0.8, h + 4, cz + Math.sin(a) * R * 0.8);
    scene.add(spire);
  }
  const light = new THREE.PointLight(0xa04060, 40, R);
  light.position.set(cx, h + 6, cz);
  scene.add(light);
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + 0.4;
    const bx = cx + Math.cos(a) * R * 0.55, bz = cz + Math.sin(a) * R * 0.55;
    const bowl = new THREE.Mesh(
      new THREE.CylinderGeometry(0.5, 0.3, 0.4, 8),
      new THREE.MeshLambertMaterial({ color: 0x2a2a34 })
    );
    bowl.position.set(bx, terrainHeight(bx, bz) + 1.5, bz);
    const coal = new THREE.Mesh(
      new THREE.SphereGeometry(0.3, 8, 6),
      new THREE.MeshBasicMaterial({ color: 0xff7020 })
    );
    coal.position.set(bx, terrainHeight(bx, bz) + 1.78, bz);
    const bl = new THREE.PointLight(0xff6020, 22, 22);
    bl.position.set(bx, terrainHeight(bx, bz) + 2.2, bz);
    scene.add(bowl, coal, bl);
    flickerLights.push({ light: bl, base: 22, speed: 9 + i, phase: i * 1.7 });
  }
  gateGroup = new THREE.Group();
  const gateMat = new THREE.MeshLambertMaterial({ color: 0x503a5a });
  const doorL = new THREE.Mesh(new THREE.BoxGeometry(2.6, 9, 1.4), gateMat);
  const doorR = doorL.clone();
  doorL.position.set(-1.35, 4.5, 0); doorR.position.set(1.35, 4.5, 0);
  const arch = new THREE.Mesh(
    new THREE.TorusGeometry(3.4, 0.7, 8, 18, Math.PI),
    new THREE.MeshLambertMaterial({ color: 0x2a2a36 })
  );
  arch.position.y = 9;
  gateGroup.add(doorL, doorR, arch);
  const ga = Math.atan2(-cz, -cx);
  const gx = cx + Math.cos(ga) * R * 0.85, gz = cz + Math.sin(ga) * R * 0.85;
  gateGroup.position.set(gx, terrainHeight(gx, gz), gz);
  gateGroup.lookAt(cx, gateGroup.position.y, cz);
  scene.add(gateGroup);
  interactables.push({ obj: gateGroup, type: 'gate', ref: dg, radius: 7 });
  const pillarMat = new THREE.MeshStandardMaterial({ color: 0x2e2e3c, roughness: 0.85 });
  const innerPillars = [];
  [0.72, 0.48, 0.28].forEach((f, ring) => {
    const R2 = R * f;
    const n = 8 + ring * 4;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + ring * 0.3;
      const px = cx + Math.cos(a) * R2, pz = cz + Math.sin(a) * R2;
      const ruined = rng() < 0.22;
      const ph = ruined ? randRange(rng, 2.6, 4.2) : 6;
      const pillar = new THREE.Mesh(new THREE.CylinderGeometry(0.6, 0.75, ph, 6), pillarMat);
      pillar.position.set(px, terrainHeight(px, pz) + ph / 2, pz);
      pillar.rotation.z = randRange(rng, -0.06, 0.06);
      pillar.rotation.x = randRange(rng, -0.05, 0.05);
      pillar.castShadow = true;
      pillar.receiveShadow = true;
      scene.add(pillar);
      if (ring === 2 && !ruined) innerPillars.push([px, pz]);
    }
  });
  innerPillars.forEach(([px, pz], i) => {
    if (i % 2) return;
    const base = terrainHeight(px, pz);
    const bowl = new THREE.Mesh(
      new THREE.CylinderGeometry(0.22, 0.16, 0.3, 8),
      new THREE.MeshStandardMaterial({ color: 0x1e1e28, roughness: 0.9 }));
    bowl.position.set(px, base + 5.6, pz);
    const flame = new THREE.Mesh(
      new THREE.ConeGeometry(0.14, 0.42, 6),
      new THREE.MeshBasicMaterial({ color: 0xffa030 }));
    flame.position.set(px, base + 5.95, pz);
    const shaft = new THREE.Mesh(
      new THREE.ConeGeometry(1.15, 5.5, 10, 1, true),
      new THREE.MeshBasicMaterial({
        color: 0xffa848, transparent: true, opacity: 0.12,
        blending: THREE.AdditiveBlending, depthWrite: false,
        side: THREE.DoubleSide,
      }));
    shaft.position.set(px, base + 8.4, pz);
    const tl = new THREE.PointLight(0xff8030, 9, 14);
    tl.position.set(px, base + 6.2, pz);
    scene.add(bowl, flame, shaft, tl);
    flickerLights.push({ light: tl, base: 9, speed: 8 + i, phase: i * 2.4 });
    flickerLights.push({ light: shaft.material, base: null, isShaft: true, mat: shaft.material, speed: 6 + i, phase: i * 2.4 });
  });
  for (let i = 0; i < 3; i++) {
    const a = rng() * Math.PI * 2;
    const rr = R * randRange(rng, 0.35, 0.65);
    makeChest(cx + Math.cos(a) * rr, cz + Math.sin(a) * rr);
  }
  const wga = Math.atan2(-cz, -cx);
  const wallMat = new THREE.MeshStandardMaterial({ color: 0x26262f, roughness: 0.9 });
  const wallN = 14;
  for (let i = 0; i < wallN; i++) {
    const a = (i / wallN) * Math.PI * 2;
    let da = Math.abs(a - wga);
    if (da > Math.PI) da = Math.PI * 2 - da;
    if (da < Math.PI / wallN * 1.6) continue;
    const wx = cx + Math.cos(a) * R * 0.93, wz = cz + Math.sin(a) * R * 0.93;
    const seg = new THREE.Mesh(new THREE.BoxGeometry(R * 0.3, 5.5, 1.3), wallMat);
    seg.position.set(wx, terrainHeight(wx, wz) + 2.4, wz);
    seg.rotation.y = -a + Math.PI / 2;
    seg.rotation.z = randRange(rng, -0.03, 0.03);
    seg.castShadow = true;
    scene.add(seg);
  }
  const runeDisc = makeRuneTextureDisc(R);
  runeDisc.position.set(cx, h + 0.4, cz);
  runeDisc.rotation.x = -Math.PI / 2;
  scene.add(runeDisc);
  globals.runeDisc = runeDisc;
  const glowRing = new THREE.Mesh(
    new THREE.RingGeometry(R * 0.4, R * 0.44, 48),
    new THREE.MeshBasicMaterial({ color: 0x8040c0, transparent: true, opacity: 0.4, side: THREE.DoubleSide }));
  glowRing.rotation.x = -Math.PI / 2;
  glowRing.position.set(cx, h + 0.32, cz);
  scene.add(glowRing);
  const obeliskMat = new THREE.MeshStandardMaterial({ color: 0x1c1c26, roughness: 0.7 });
  const runeMat = new THREE.MeshBasicMaterial({ color: 0x9040d0 });
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + 0.9;
    const ox = cx + Math.cos(a) * R * 0.68, oz = cz + Math.sin(a) * R * 0.68;
    const ob = new THREE.Mesh(new THREE.BoxGeometry(0.9, 7, 0.9), obeliskMat);
    ob.position.set(ox, terrainHeight(ox, oz) + 3.4, oz);
    ob.rotation.z = randRange(rng, -0.08, 0.08);
    ob.castShadow = true;
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.94, 2.2, 0.2), runeMat);
    stripe.position.set(0, 1.2, 0.36);
    ob.add(stripe);
    scene.add(ob);
  }
  const dustGeo = new THREE.BufferGeometry();
  const dustN = 110, dustPos = new Float32Array(dustN * 3);
  for (let i = 0; i < dustN; i++) {
    const a = rng() * Math.PI * 2, rr = Math.sqrt(rng()) * R * 0.85;
    dustPos[i * 3] = cx + Math.cos(a) * rr;
    dustPos[i * 3 + 1] = h + randRange(rng, 0.5, 6);
    dustPos[i * 3 + 2] = cz + Math.sin(a) * rr;
  }
  dustGeo.setAttribute('position', new THREE.BufferAttribute(dustPos, 3));
  const dust = new THREE.Points(dustGeo, new THREE.PointsMaterial({
    color: 0xb060d0, size: 0.22, transparent: true, opacity: 0.7, depthWrite: false }));
  scene.add(dust);
  globals.dungeonDust = dust;
}

function makeRuneTextureDisc(R) {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const c = canvas.getContext('2d');
  c.strokeStyle = 'rgba(150,80,220,0.9)';
  c.lineWidth = 5;
  c.beginPath(); c.arc(size / 2, size / 2, size * 0.46, 0, 7); c.stroke();
  c.beginPath(); c.arc(size / 2, size / 2, size * 0.38, 0, 7); c.stroke();
  c.strokeStyle = 'rgba(150,80,220,0.75)';
  c.lineWidth = 3;
  for (let i = 0; i < 26; i++) {
    const a = (i / 26) * Math.PI * 2;
    const x = size / 2 + Math.cos(a) * size * 0.42, y = size / 2 + Math.sin(a) * size * 0.42;
    c.save(); c.translate(x, y); c.rotate(a);
    for (let s = 0; s < 3; s++) {
      c.beginPath();
      c.moveTo(randRange(rng, -7, 7), randRange(rng, -9, 9));
      c.lineTo(randRange(rng, -7, 7), randRange(rng, -9, 9));
      c.stroke();
    }
    c.restore();
  }
  c.lineWidth = 4;
  for (let i = 0; i < 8; i++) {
    const a1 = (i / 8) * Math.PI * 2;
    const x1 = size / 2 + Math.cos(a1) * size * 0.38, y1 = size / 2 + Math.sin(a1) * size * 0.38;
    const a2 = a1 + Math.PI / 4;
    const x2 = size / 2 + Math.cos(a2) * size * 0.18, y2 = size / 2 + Math.sin(a2) * size * 0.18;
    c.beginPath(); c.moveTo(x1, y1); c.lineTo(x2, y2); c.stroke();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return new THREE.Mesh(
    new THREE.PlaneGeometry(R * 0.95, R * 0.95),
    new THREE.MeshBasicMaterial({ map: tex, transparent: true, opacity: 0.55, depthWrite: false }));
}

function makeChest(x, z, temp = false) {
  const g = new THREE.Group();
  const body = new THREE.Mesh(
    new THREE.BoxGeometry(1.2, 0.7, 0.8),
    new THREE.MeshLambertMaterial({ color: 0x8a5a2a })
  );
  body.position.y = 0.35;
  const lid = new THREE.Mesh(
    new THREE.BoxGeometry(1.2, 0.3, 0.8),
    new THREE.MeshLambertMaterial({ color: 0x6a4a20 })
  );
  lid.position.set(0, 0.85, 0);
  const clasp = new THREE.Mesh(
    new THREE.BoxGeometry(0.2, 0.3, 0.1),
    new THREE.MeshLambertMaterial({ color: 0xd4b050 })
  );
  clasp.position.set(0, 0.65, 0.45);
  g.add(body, lid, clasp);
  g.position.set(x, terrainHeight(x, z), z);
  g.rotation.y = rng() * Math.PI * 2;
  scene.add(g);
  const chest = { mesh: g, lid, opened: false };
  if (temp) floorChests.push(chest); else chests.push(chest);
  interactables.push({ obj: g, type: 'chest', ref: chest, radius: 3.5 });
}

/* ---------- Etages du donjon ---------- */

function clearFloorEntities() {
  for (const c of floorChests) {
    const idx = interactables.findIndex(i => i.ref === c);
    if (idx >= 0) interactables.splice(idx, 1);
    scene.remove(c.mesh);
  }
  floorChests = [];
  for (const t of traps) scene.remove(t.group);
  traps = [];
}

function makeTrap(x, z) {
  const base = terrainHeight(x, z);
  const g = new THREE.Group();
  const plate = new THREE.Mesh(
    new THREE.CylinderGeometry(1.5, 1.5, 0.12, 14),
    new THREE.MeshStandardMaterial({ color: 0x2a2a36, roughness: 0.7, metalness: 0.3 }));
  plate.position.y = 0.06;
  plate.receiveShadow = true;
  const spikes = new THREE.Group();
  const spikeMat = new THREE.MeshStandardMaterial({ color: 0xb8bcc8, metalness: 0.7, roughness: 0.35 });
  for (let i = 0; i < 7; i++) {
    const s = new THREE.Mesh(new THREE.ConeGeometry(0.13, 1.1, 5), spikeMat);
    const a = (i / 7) * Math.PI * 2;
    s.position.set(Math.cos(a) * 0.7, -0.95, Math.sin(a) * 0.7);
    s.castShadow = true;
    spikes.add(s);
  }
  g.add(plate, spikes);
  g.position.set(x, base, z);
  scene.add(g);
  traps.push({ x, z, spikes, group: g, cd: 0 });
}

function buildSectorWall(cx, cz, R, a0, a1) {
  const rk = pbr.rock;
  const wallMat = rk
    ? new THREE.MeshStandardMaterial({ map: rk.map, normalMap: rk.normalMap, roughnessMap: rk.roughnessMap, roughness: 1.0 })
    : new THREE.MeshStandardMaterial({ color: 0x35354a, roughness: 0.9 });
  const midR = R * 0.62;
  const steps = 16;
  for (let i = 0; i <= steps; i++) {
    const f = i / steps;
    if (Math.abs(f - 0.5) < 0.09) continue;
    const a = a0 + (a1 - a0) * f;
    const x = cx + Math.cos(a) * midR, z = cz + Math.sin(a) * midR;
    const h = randRange(rng, 3.2, 4.6);
    const seg = new THREE.Mesh(new THREE.BoxGeometry(2.3, h, 0.7), wallMat);
    seg.position.set(x, terrainHeight(x, z) + h / 2, z);
    seg.rotation.y = -a;
    seg.castShadow = true;
    seg.receiveShadow = true;
    scene.add(seg);
  }
}

function populateFloor(floor, withMiniboss, withBoss) {
  const dg = spec.world.dungeon;
  if (!dg) return;
  const [cx, cz] = dg.center;
  const rooms = Math.max(1, Math.min(4, dg.rooms | 0));
  if (rooms > 1) {
    const off = rng() * Math.PI * 2;
    for (let i = 0; i < rooms; i++) {
      buildSectorWall(cx, cz, dg.radius, off + (i / rooms) * Math.PI * 2, off + ((i + 1) / rooms) * Math.PI * 2);
    }
    const nTraps = Math.min(6, rooms + floor);
    for (let i = 0; i < nTraps; i++) {
      const a = off + ((i + 0.5) / rooms) * Math.PI * 2 + randRange(rng, -0.35, 0.35);
      const r = dg.radius * randRange(rng, 0.3, 0.78);
      const tx = cx + Math.cos(a) * r, tz = cz + Math.sin(a) * r;
      if (terrainHeight(tx, tz) > 0.5) makeTrap(tx, tz);
    }
    const ta = off + ((rooms - 0.5) / rooms) * Math.PI * 2;
    const tr = dg.radius * 0.45;
    makeChest(cx + Math.cos(ta) * tr, cz + Math.sin(ta) * tr, true);
    if (rooms > 2) {
      const tb = off + ((rooms - 1.5) / rooms) * Math.PI * 2;
      makeChest(cx + Math.cos(tb) * tr, cz + Math.sin(tb) * tr, true);
    }
  }
  if (withMiniboss && dg.miniboss) {
    const mb = dg.miniboss;
    const scale = Math.pow(1.35, floor - 2);
    const defn = {
      ...mb, id: 'miniboss', name: mb.name + ' (E' + floor + ')',
      level: Math.round((mb.level || 5) + (floor - 2) * 2),
      hp: Math.round((mb.hp || 100) * scale),
      attack: Math.round((mb.attack || 10) * scale),
    };
    const a = floor * 1.7;
    spawnEnemy(defn, cx + Math.cos(a) * dg.radius * 0.3, cz + Math.sin(a) * dg.radius * 0.3, false, 'miniboss_f' + floor);
    for (let i = 0; i < 2; i++) {
      const ca = rng() * Math.PI * 2;
      const rr = dg.radius * randRange(rng, 0.3, 0.55);
      makeChest(cx + Math.cos(ca) * rr, cz + Math.sin(ca) * rr, true);
    }
  }
  if (withBoss) spawnBoss();
}

function enterDungeonFloor(floor) {
  const dg = spec.world.dungeon;
  if (!dg) return;
  clearFloorEntities();
  dungeonFloor = floor;
  const maxF = dungeonFloors();
  populateFloor(floor, floor < maxF, floor >= maxF);
  const ga = Math.atan2(-dg.center[1], -dg.center[0]);
  const gx = dg.center[0] + Math.cos(ga) * dg.radius * 0.72;
  const gz = dg.center[1] + Math.sin(ga) * dg.radius * 0.72;
  player.position.set(gx, terrainHeight(gx, gz), gz);
  sfx('gate');
  if (floor < maxF) toast('🗼 Etage ' + floor + ' — un gardien barre la salle', 'quest');
  else toast('🗼 Etage ' + floor + ' — ' + ((spec.boss || {}).name || 'le boss') + ' vous attend…', 'danger');
}

function openChest(chest) {
  chest.opened = true;
  chest.lid.rotation.x = -1.5;
  chest.lid.position.z = 0.35;
  chest.lid.position.y = 1.1;
  sfx('pickup');
  const gold = randInt(rng, 15, 40) + P.level * 5;
  P.gold += gold;
  toast('Coffre ouvert : +' + gold + ' or', 'gold');
  const pool = Object.entries(spec.items).filter(([, it]) => it.type === 'weapon' || it.type === 'armor');
  const potions = Object.keys(spec.items).filter(id => spec.items[id].type === 'potion');
  if (potions.length && rng() < 0.6) addItem(potions[randInt(rng, 0, potions.length - 1)]);
  if (pool.length && rng() < 0.35) {
    const [id] = pool[randInt(rng, 0, pool.length - 1)];
    addItem(id);
  }
  updateHud();
}

/* ---------- Entites ---------- */

function makeCharacterMesh(color, scale = 1, boss = false, weapon = 'sword') {
  const g = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({ color, roughness: 0.6, metalness: 0.1 });
  const dark = new THREE.MeshStandardMaterial({ color: new THREE.Color(color).multiplyScalar(0.45), roughness: 0.7 });
  const metal = new THREE.MeshStandardMaterial({ color: 0xb8c0cc, roughness: 0.35, metalness: 0.75 });
  const skin = new THREE.MeshStandardMaterial({ color: boss ? 0x9aa8b8 : 0xe0c0a0, roughness: 0.8 });

  const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.32, 0.6, 4, 10), mat);
  torso.position.y = 1.2;
  const hips = new THREE.Mesh(new THREE.SphereGeometry(0.3, 10, 8), mat);
  hips.position.y = 0.82; hips.scale.set(1, 0.7, 0.85);
  const belt = new THREE.Mesh(new THREE.TorusGeometry(0.31, 0.05, 6, 14), dark);
  belt.rotation.x = Math.PI / 2; belt.position.y = 0.98;
  for (const side of [-1, 1]) {
    const pad = new THREE.Mesh(new THREE.SphereGeometry(0.17, 8, 6), dark);
    pad.position.set(side * 0.44, 1.62, 0);
    g.add(pad);
  }

  const head = new THREE.Mesh(new THREE.SphereGeometry(0.29, 14, 12), skin);
  head.position.y = 1.92;
  if (boss) {
    const eyeMat = new THREE.MeshBasicMaterial({ color: 0xff3030 });
    for (const side of [-1, 1]) {
      const eye = new THREE.Mesh(new THREE.SphereGeometry(0.045, 6, 5), eyeMat);
      eye.position.set(side * 0.11, 1.96, 0.26);
      g.add(eye);
    }
    const crown = new THREE.Mesh(
      new THREE.ConeGeometry(0.34, 0.42, 6),
      new THREE.MeshLambertMaterial({ color: 0x2a2a34 })
    );
    crown.position.y = 2.32;
    g.add(crown);
  }

  const limbGeo = new THREE.CapsuleGeometry(0.1, 0.42, 3, 6);
  const mkLimb = (x, y, len) => {
    const pivot = new THREE.Group();
    pivot.position.set(x, y, 0);
    const m = new THREE.Mesh(new THREE.CapsuleGeometry(0.1, len, 3, 6), mat);
    m.position.y = -(len / 2 + 0.1);
    pivot.add(m);
    g.add(pivot);
    return pivot;
  };
  const armL = mkLimb(-0.46, 1.5, 0.42);
  const armR = mkLimb(0.46, 1.5, 0.42);
  const legL = mkLimb(-0.17, 0.78, 0.5);
  const legR = mkLimb(0.17, 0.78, 0.5);

  let wp = null;
  if (weapon === 'staff') {
    wp = new THREE.Group();
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.055, 1.7, 6), dark);
    const orb = new THREE.Mesh(
      new THREE.SphereGeometry(0.13, 8, 6),
      new THREE.MeshBasicMaterial({ color: boss ? 0xff5050 : 0x70c8ff })
    );
    orb.position.y = 0.92;
    wp.add(shaft, orb);
    wp.position.set(0, -0.55, 0.14);
    wp.rotation.x = 0.12;
  } else if (weapon === 'axe') {
    wp = new THREE.Group();
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.06, 1.5, 6), dark);
    const head = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.42, 0.5), metal);
    head.position.set(0, 0.62, 0.14);
    wp.add(shaft, head);
    wp.position.set(0, -0.5, 0.14);
    wp.rotation.x = 0.2;
  } else if (weapon === 'bow') {
    wp = new THREE.Group();
    const arc = new THREE.Mesh(
      new THREE.TorusGeometry(0.52, 0.035, 6, 14, Math.PI * 0.85), metal);
    arc.rotation.z = -Math.PI * 0.42;
    const string = new THREE.Mesh(
      new THREE.BoxGeometry(0.012, 0.86, 0.012),
      new THREE.MeshBasicMaterial({ color: 0xd8d8c0 }));
    string.position.x = -0.1;
    wp.add(arc, string);
    wp.position.set(0, -0.55, 0.14);
    wp.rotation.y = 0.35;
  } else if (weapon === 'sword') {
    wp = new THREE.Group();
    const blade = new THREE.Mesh(new THREE.BoxGeometry(0.09, 1.15, 0.09), metal);
    blade.position.set(0, -0.75, 0.14);
    blade.rotation.x = 0.25;
    const guard = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.06, 0.1),
      new THREE.MeshStandardMaterial({ color: 0xd4b050, roughness: 0.4, metalness: 0.6 }));
    guard.position.set(0, -0.28, 0.14);
    wp.add(blade, guard);
    wp.position.set(0, 0, 0);
  }
  if (wp) armR.add(wp);

  g.add(torso, hips, head, belt);
  g.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  g.scale.setScalar(scale);
  g.userData.anim = { armL, armR, legL, legR, wp, phase: 0 };
  return g;
}

function addCape(character, colorHex) {
  const cape = new THREE.Mesh(
    new THREE.PlaneGeometry(0.72, 1.15),
    new THREE.MeshStandardMaterial({ color: colorHex, roughness: 0.85, side: THREE.DoubleSide })
  );
  cape.position.set(0, 1.32, -0.28);
  cape.rotation.x = 0.16;
  cape.castShadow = true;
  character.add(cape);
  character.userData.cape = cape;
  return cape;
}

function animateWalk(mesh, amount) {
  const a = mesh.userData.anim;
  if (!a) return;
  a.phase += amount;
  const s = Math.sin(a.phase);
  a.armL.rotation.x = s * 0.55;
  a.armR.rotation.x = -s * 0.55;
  a.legL.rotation.x = -s * 0.7;
  a.legR.rotation.x = s * 0.7;
  a.armL.rotation.z = 0.12; a.armR.rotation.z = -0.12;
}

function makeHpBar(width = 1.4) {
  const canvas = document.createElement('canvas');
  canvas.width = 64; canvas.height = 8;
  const tex = new THREE.CanvasTexture(canvas);
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false }));
  sprite.scale.set(width, 0.18, 1);
  sprite.position.y = 2.9;
  sprite.renderOrder = 999;
  return { sprite, canvas, tex };
}

function drawHpBar(bar, ratio, color = '#d45050') {
  const c = bar.canvas.getContext('2d');
  c.clearRect(0, 0, 64, 8);
  c.fillStyle = 'rgba(0,0,0,0.7)'; c.fillRect(0, 0, 64, 8);
  c.fillStyle = color; c.fillRect(1, 1, 62 * clamp(ratio, 0, 1), 6);
  bar.tex.needsUpdate = true;
}

function spawnNpc(n) {
  const mesh = makeCharacterMesh(n.color || '#c0a060', n.scale || 1, false, 'none');
  const [x, z] = n.position;
  mesh.position.set(x, terrainHeight(x, z), z);
  scene.add(mesh);
  const bar = makeHpBar();
  mesh.add(bar.sprite);
  drawHpBar(bar, 1, '#d4b050');
  const npc = { ...n, mesh, home: [x, z], bar };
  npcs.push(npc);
  interactables.push({ obj: mesh, type: 'npc', ref: npc, radius: 4.5 });
  if (n.role !== 'lore') {
    const marker = new THREE.Sprite(new THREE.SpriteMaterial({ color: 0xd4b050, depthTest: false }));
    marker.scale.set(0.5, 0.5, 1); marker.position.y = 3.4; marker.renderOrder = 998;
    mesh.add(marker); npc.marker = marker;
  }
}

function spawnEnemy(defn, x, z, isBoss = false, uid = null) {
  const d = { ...defn, loot: { ...(defn.loot || {}) } };
  let scale = isBoss ? (d.scale || 2.4) : randRange(rng, 0.85, 1.15);
  let elite = false;
  if (!isBoss && d.id !== 'miniboss' && rng() < (d.eliteChance ?? 0.12)) {
    elite = true;
    d.name = 'Élite ' + d.name;
    d.hp = Math.round(d.hp * 2.2);
    d.attack = Math.round((d.attack || 5) * 1.4);
    d.xp = Math.round((d.xp || 10) * 2);
    if (d.loot.gold) d.loot.gold = [d.loot.gold[0] * 2, d.loot.gold[1] * 2];
    scale *= 1.45;
  }
  const color = elite
    ? new THREE.Color(d.color || '#a04040').offsetHSL(0.08, 0.1, 0.12)
    : (d.color || '#a04040');
  const mesh = makeCharacterMesh(color, scale, isBoss, isBoss ? 'axe' : (d.ranged ? 'staff' : 'sword'));
  mesh.position.set(x, terrainHeight(x, z), z);
  scene.add(mesh);
  const bar = makeHpBar(isBoss ? 3 : 1.4);
  mesh.add(bar.sprite);
  drawHpBar(bar, 1);
  const enemy = {
    def: d, mesh, bar, isBoss, elite,
    uid: uid || (d.id + '#' + (enemyUid++)),
    hp: d.hp, maxHp: d.hp,
    home: [x, z], target: new THREE.Vector3(x, 0, z),
    state: 'idle', atkCd: 0, dead: false, retarget: 0, swing: 0
  };
  if (d.archetype === 'flying') {
    enemy.flying = true;
    const wingMat = new THREE.MeshLambertMaterial({
      color: new THREE.Color(d.color || '#a04040').offsetHSL(0, 0.15, -0.12),
      side: THREE.DoubleSide, transparent: true, opacity: 0.88 });
    for (const side of [-1, 1]) {
      const wing = new THREE.Mesh(new THREE.PlaneGeometry(1.35 * scale, 0.55 * scale), wingMat);
      wing.position.set(side * 0.72 * scale, 1.65 * scale, -0.08);
      wing.rotation.z = side * 0.5;
      mesh.add(wing);
      (enemy.wings = enemy.wings || []).push(wing);
    }
  }
  if (d.archetype === 'invoker') {
    enemy.invoker = true;
    enemy.summonCd = 6;
    enemy.summons = [];
    const orb = new THREE.Mesh(
      new THREE.SphereGeometry(0.26 * scale, 10, 8),
      new THREE.MeshBasicMaterial({ color: 0xc060ff }));
    orb.position.set(0, 2.75 * scale, 0);
    mesh.add(orb);
    (enemy.orb = orb);
  }
  if (isBoss) { boss = enemy; bossSpawned = true; }
  else enemies.push(enemy);
  return enemy;
}

function summonMinions(e) {
  sfx('skill');
  spawnFlash(e.mesh.position, 0xc060ff);
  toast('⚠ ' + e.def.name + ' invoque des serviteurs !', 'danger');
  e.summons = (e.summons || []).filter(s => !s.dead);
  for (let i = 0; i < 2 && e.summons.length < 4; i++) {
    const a = rng() * Math.PI * 2;
    const x = e.mesh.position.x + Math.cos(a) * 3.2, z = e.mesh.position.z + Math.sin(a) * 3.2;
    const m = spawnEnemy({
      ...e.def, id: 'invocation', name: 'Serviteur invoké',
      archetype: undefined, ranged: false, eliteChance: 0,
      hp: Math.max(8, Math.round(e.def.hp * 0.16)),
      attack: Math.max(2, Math.round((e.def.attack || 4) * 0.5)),
      xp: Math.max(2, Math.round((e.def.xp || 8) * 0.3)),
      loot: { gold: [1, 4] }, scale: 0.62,
    }, x, z, false, 'inv#' + (enemyUid++));
    m.isSummon = true;
    e.summons.push(m);
    spawnFlash(m.mesh.position, 0xc060ff);
  }
}
let enemyUid = 0;

function spawnEnemies() {
  for (const e of spec.enemies) {
    const biome = spec.world.biomes.find(b => b.name === e.biome) || spec.world.biomes[1];
    for (let i = 0; i < (e.count || 5); i++) {
      let x, z, guard = 0;
      do {
        const a = rng() * Math.PI * 2, r = Math.sqrt(rng()) * biome.radius * 0.85;
        x = biome.center[0] + Math.cos(a) * r;
        z = biome.center[1] + Math.sin(a) * r;
      } while ((terrainHeight(x, z) < 1.6 || dist2D(x, z, 0, 0) < 30) && guard++ < 30);
      spawnEnemy(e, x, z, false, e.id + '#' + i);
    }
  }
}

function spawnBoss() {
  const dg = spec.world.dungeon;
  if (!dg || !spec.boss || bossSpawned) return;
  const [cx, cz] = dg.center;
  const e = spawnEnemy(spec.boss, cx, cz, true);
  e.state = 'idle';
  const mb = dg.miniboss;
  if (dungeonFloors() === 1 && mb && !enemies.some(x => x.def.id === 'miniboss')) {
    const m = spawnEnemy(mb, cx - 10, cz + 7, false, 'miniboss');
    m.isMiniboss = true;
    toast('⚠ ' + mb.name + ' garde les salles du donjon…', 'danger');
  }
  toast('⚠ ' + spec.boss.name + " s'eveille dans " + dg.name, 'danger');
  sfx('gate');
}

function spawnPickups() {
  for (const q of spec.quests) {
    if (q.type !== 'collect') continue;
    const biome = spec.world.biomes.find(b => b.name === (q.biome || q.target)) || spec.world.biomes[1];
    const n = (q.count || 3) + 3;
    for (let i = 0; i < n; i++) {
      const a = rng() * Math.PI * 2, r = Math.sqrt(rng()) * biome.radius * 0.8;
      const x = biome.center[0] + Math.cos(a) * r, z = biome.center[1] + Math.sin(a) * r;
      const mesh = new THREE.Mesh(
        new THREE.OctahedronGeometry(0.42, 0),
        new THREE.MeshLambertMaterial({ color: 0x50d4d4 })
      );
      mesh.position.set(x, terrainHeight(x, z) + 1, z);
      scene.add(mesh);
      pickups.push({ mesh, item: q.target, taken: false });
    }
  }
}

function updateParticles(dt) {
  for (const ps of ambientParticles) {
    const pos = ps.points.geometry.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      let y = pos.getY(i) + ps.vel * dt;
      if (ps.rise) {
        if (y > ps.top) y = ps.bottom;
        pos.setX(i, pos.getX(i) + Math.sin(timeAlive * 2 + i) * dt * 0.4);
      } else {
        if (y < ps.bottom) y = ps.top;
        pos.setX(i, pos.getX(i) + Math.sin(timeAlive + i * 3) * dt * 0.6);
      }
      pos.setY(i, y);
    }
    pos.needsUpdate = true;
  }
}

function buildAmbientParticles() {
  for (const b of spec.world.biomes) {
    let color = null, rise = false, vel = 0;
    if (b.props === 'snow') { color = 0xffffff; vel = -1.6; }
    else if (b.props === 'lava') { color = 0xff8030; vel = 2.2; rise = true; }
    else continue;
    const n = 160, hMax = 22;
    const positions = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const a = rng() * Math.PI * 2, r = Math.sqrt(rng()) * b.radius * 0.9;
      positions[i * 3] = b.center[0] + Math.cos(a) * r;
      positions[i * 3 + 1] = rng() * hMax;
      positions[i * 3 + 2] = b.center[1] + Math.sin(a) * r;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const points = new THREE.Points(geo, new THREE.PointsMaterial({
      color, size: rise ? 0.28 : 0.18, transparent: true,
      opacity: rise ? 0.85 : 0.8, depthWrite: false
    }));
    scene.add(points);
    ambientParticles.push({
      points, vel, rise,
      bottom: rise ? 1.5 : 0.5, top: hMax
    });
  }
}

/* ---------- Quetes ---------- */

function initQuests() {
  for (const q of spec.quests) questState[q.id] = { status: 'available', progress: 0, talked: false };
}

const questsFrom = (npcId) => spec.quests.filter(q =>
  q.giver === npcId && questState[q.id].status === 'available' &&
  (!q.prereq || questState[q.prereq].status === 'done'));

const readyQuestsFor = (npcId) => spec.quests.filter(q => {
  const st = questState[q.id];
  return (st.status === 'active' || st.status === 'ready') && objectivesMet(q) && q.giver === npcId;
});

const countItem = (itemId) => P.inventory.filter(i => i === itemId).length;

function branchOf(q) {
  const i = questState[q.id].branch;
  return (q.branches && i != null && q.branches.options[i]) ? q.branches.options[i] : null;
}

function questGoal(q) {
  const b = branchOf(q);
  return {
    target: (b && b.goal && b.goal.target) || q.target,
    count: (b && b.goal && b.goal.count) || q.count || 1,
  };
}

function objectivesMet(q) {
  if (q.type === 'kill') return (P.kills[questGoal(q).target] || 0) >= questGoal(q).count;
  if (q.type === 'collect') return countItem(questGoal(q).target) >= questGoal(q).count;
  if (q.type === 'talk') return questState[q.id].talked;
  if (q.type === 'reach') return true;
  return false;
}

function acceptQuest(q) {
  questState[q.id].status = 'active';
  toast('Quete acceptee : ' + q.name, 'quest');
  sfx('quest');
}

function acceptBranchQuest(q, branchIndex) {
  questState[q.id].branch = branchIndex;
  acceptQuest(q);
  const b = q.branches.options[branchIndex];
  if (b && b.text) toast(b.text, 'quest');
}

function completeQuest(q) {
  const b = branchOf(q);
  const goal = questGoal(q);
  if (q.type === 'collect') {
    for (let i = 0; i < goal.count; i++) {
      const idx = P.inventory.indexOf(goal.target);
      if (idx >= 0) P.inventory.splice(idx, 1);
    }
  }
  questState[q.id].status = 'done';
  P.gold += (b && b.reward && b.reward.gold != null ? b.reward.gold : q.rewardGold) || 0;
  gainXp((b && b.reward && b.reward.xp != null ? b.reward.xp : q.rewardXp) || 0);
  if (q.rewardItem) addItem(q.rewardItem);
  toast('✔ Quete terminee : ' + q.name + ' (+' + (q.rewardXp || 0) + ' XP, +' + (q.rewardGold || 0) + ' or)', 'gold');
  sfx('quest');
  if (spec.companion && spec.companion.joinsAfterQuest === q.id && !companion) spawnCompanion();
  if (q.next && spec.quests.find(x => x.id === q.next)) toast('Nouvelle quete disponible', 'quest');
}

function questTrackerHtml() {
  const active = spec.quests.filter(q => ['active', 'ready'].includes(questState[q.id].status));
  if (!active.length) return '<div class="q">Aucune quete — parlez aux PNJ marques ✦</div>';
  return active.slice(0, 4).map(q => {
    let obj;
    const b = branchOf(q);
    const goal = questGoal(q);
    if (q.type === 'kill') obj = (q.targetName || goal.target) + ' : ' + Math.min(P.kills[goal.target] || 0, goal.count) + '/' + goal.count;
    else if (q.type === 'collect') obj = ((spec.items[goal.target] || {}).name || goal.target) + ' : ' + Math.min(countItem(goal.target), goal.count) + '/' + goal.count;
    else if (q.type === 'talk') obj = 'Parler a ' + ((spec.npcs.find(n => n.id === q.target) || {}).name || q.target);
    else obj = q.summary || q.name;
    const done = objectivesMet(q);
    const giver = (spec.npcs.find(n => n.id === q.giver) || {}).name || '?';
    return '<div class="q ' + (done ? 'done' : '') + '"><b>' + q.name + '</b><br>' +
      (done ? 'Retourner voir ' + giver : obj) + '</div>';
  }).join('');
}

/* ---------- Inventaire ---------- */

function addItem(id) {
  if (!spec.items[id]) return;
  P.inventory.push(id);
  toast('Objet obtenu : ' + spec.items[id].name, 'gold');
  sfx('pickup');
}

const itemDesc = (it) => {
  const parts = [];
  if (it.attack) parts.push('ATQ +' + it.attack);
  if (it.defense) parts.push('DEF +' + it.defense);
  if (it.heal) parts.push('Soigne ' + it.heal + ' PV');
  if (it.mp) parts.push('+' + it.mp + ' PM');
  if (it.type === 'material') parts.push('Materiau d’artisanat');
  if (it.value) parts.push('Valeur : ' + it.value + ' or');
  return parts.join(' · ') || (it.desc || '');
};

function equipItem(id) {
  const it = spec.items[id];
  if (!it) return;
  const idx = P.inventory.indexOf(id);
  if (idx >= 0) P.inventory.splice(idx, 1);
  if (it.type === 'weapon') { if (P.weapon) P.inventory.push(P.weapon); P.weapon = id; }
  else if (it.type === 'armor') { if (P.armor) P.inventory.push(P.armor); P.armor = id; }
  P.hp = Math.min(P.hp, maxHp());
  toast('Equipe : ' + it.name);
  renderInventory(); updateHud();
}

function usePotion(id) {
  const it = spec.items[id];
  const idx = P.inventory.indexOf(id);
  if (!it || idx < 0) return;
  P.inventory.splice(idx, 1);
  P.hp = Math.min(maxHp(), P.hp + (it.heal || 30));
  P.mp = Math.min(maxMp(), P.mp + (it.mp || 0));
  sfx('pickup');
  renderInventory(); updateHud();
}

function renderInventory() {
  const el = $('inventory');
  if (el.style.display === 'none') return;
  let html = '<h2>Inventaire — ' + P.gold + ' or</h2>';
  if (P.weapon) html += invRow(P.weapon, 'arme');
  if (P.armor) html += invRow(P.armor, 'armure');
  const counts = {};
  P.inventory.forEach(i => counts[i] = (counts[i] || 0) + 1);
  for (const [id, n] of Object.entries(counts)) {
    if (id === P.weapon || id === P.armor) continue;
    const it = spec.items[id] || { name: id };
    html += '<div class="inv-item"><div>' + it.name + (n > 1 ? ' ×' + n : '') +
      '<br><small>' + itemDesc(it) + '</small></div>' +
      (it.type === 'weapon' || it.type === 'armor' ? '<button data-equip="' + id + '">Equiper</button>' : '') +
      (it.type === 'potion' ? '<button data-use="' + id + '">Utiliser</button>' : '') + '</div>';
  }
  if (!P.inventory.length && !P.weapon && !P.armor) html += '<div class="inv-item"><small>Vide.</small></div>';
  html += '<div style="margin-top:12px"><small>ATQ ' + atk() + ' · DEF ' + def() +
    ' · PV ' + Math.ceil(P.hp) + '/' + maxHp() + ' · PM ' + Math.floor(P.mp) + '/' + maxMp() + '</small></div>';
  el.innerHTML = html;
  el.querySelectorAll('[data-equip]').forEach(b => b.onclick = () => equipItem(b.dataset.equip));
  el.querySelectorAll('[data-use]').forEach(b => b.onclick = () => usePotion(b.dataset.use));
}

function invRow(id, slot) {
  const it = spec.items[id] || { name: id };
  return '<div class="inv-item"><div>' + it.name + ' <small>(' + slot + ')</small><br><small>' +
    itemDesc(it) + '</small></div></div>';
}

/* ---------- Progression ---------- */

function gainXp(n) {
  if (n <= 0) return;
  P.xp += n;
  while (P.xp >= xpNeeded(P.level)) {
    P.xp -= xpNeeded(P.level);
    P.level++;
    P.hp = maxHp(); P.mp = maxMp();
    toast('⬆ Niveau ' + P.level + ' ! +1 point de compétence (K)', 'gold');
    sfx('levelup');
    P.skillPoints++;
  }
  updateHud();
}

/* ---------- Combat ---------- */

function damageEnemy(e, amount, fromSkill = false) {
  if (e.dead) return;
  e.hp -= amount;
  drawHpBar(e.bar, e.hp / e.maxHp);
  spawnFloater(e.mesh.position, Math.round(amount), fromSkill ? '#e08040' : '#f0e0a0');
  sfx('hit');
  spawnFlash(e.mesh.position, fromSkill ? 0xe08040 : 0xfff0c0);
  shake = Math.min(shake + (fromSkill ? 0.45 : 0.18), 0.7);
  if (fromSkill) hitStop = 0.07;
  e.state = 'chase';
  if (e.hp <= 0) killEnemy(e);
}

function killEnemy(e) {
  e.dead = true;
  scene.remove(e.mesh);
  sfx('die');
  const d = e.def;
  P.kills[d.id] = (P.kills[d.id] || 0) + 1;
  gainXp(d.xp || 10);
  const goldLo = (d.loot && d.loot.gold && d.loot.gold[0]) ?? 1;
  const goldHi = (d.loot && d.loot.gold && d.loot.gold[1]) ?? 5;
  const gold = randInt(rng, goldLo, goldHi);
  P.gold += gold;
  if (d.loot && d.loot.items && rng() < (d.loot.chance ?? 0.3)) {
    addItem(d.loot.items[randInt(rng, 0, d.loot.items.length - 1)]);
  }
  toast('+' + gold + ' or');
  if (e.elite) {
    toast('★ Élite vaincu !', 'gold');
    const potions = Object.keys(spec.items).filter(id => spec.items[id].type === 'potion');
    if (potions.length && rng() < 0.6) addItem(potions[randInt(rng, 0, potions.length - 1)]);
  }
  if (e.uid && e.uid.startsWith('miniboss_f')) {
    toast('✔ Gardien vaincu ! La porte vers l’etage suivant est libre.', 'gold');
  }
  if (e.isBoss) {
    showBossBar(false);
    if (d.drop) addItem(d.drop);
    $('victory-text').textContent = (spec.victory || 'Le mal est vaincu !') + ' — ' + d.name + ' est tombe.';
    const choices = spec.quests
      .filter(q => q.branches && questState[q.id].branch != null && questState[q.id].status === 'done')
      .map(q => q.branches.options[questState[q.id].branch].label);
    if (choices.length) $('victory-text').textContent += ' Vos choix : ' + choices.join(' · ') + '.';
    show('victory-screen', true);
    gameState = 'victory';
  }
  updateHud();
}

function hostileTargets() {
  const t = [...enemies];
  if (boss && !boss.dead) t.push(boss);
  return t;
}

function playerAttack() {
  if (gameState !== 'playing' || player.userData.atkCd > 0) return;
  const cls = playerClass();
  if (cls === 'mage' || cls === 'ranger') {
    player.userData.atkCd = cls === 'ranger' ? 0.45 : 0.6;
    playerShoot(cls);
    player.userData.swing = 0.25;
    return;
  }
  player.userData.atkCd = 0.55;
  sfx('attack');
  const dir = new THREE.Vector3();
  player.getWorldDirection(dir);
  let hit = false;
  for (const e of hostileTargets()) {
    const to = e.mesh.position.clone().sub(player.position);
    to.y = 0;
    if (to.length() < 3.2 && to.normalize().dot(dir) > 0.35) {
      damageEnemy(e, Math.max(1, atk() * randRange(rng, 0.85, 1.2) - (e.def.defense || 0) * 0.4));
      hit = true;
    }
  }
  if (hit) player.userData.swing = 0.25;
}

function playerShoot(cls) {
  const from = player.position.clone().add(new THREE.Vector3(0, 1.45, 0));
  const dir = new THREE.Vector3();
  player.getWorldDirection(dir);
  const isMage = cls === 'mage';
  const mesh = new THREE.Mesh(
    new THREE.SphereGeometry(isMage ? 0.24 : 0.13, 8, 6),
    new THREE.MeshBasicMaterial({ color: isMage ? 0x60a0ff : 0xd8e0a0 }));
  mesh.position.copy(from).addScaledVector(dir, 0.9);
  scene.add(mesh);
  projectiles.push({
    mesh, vel: dir.clone().multiplyScalar(22),
    atk: Math.max(2, atk() * (isMage ? 0.9 : 0.8)),
    life: 1.6, friendly: true,
  });
  sfx('attack');
}

function castSkill() {
  const skill = (spec.skills || []).find(s => s.id === P.activeSkill);
  if (!skill) { toast('Aucune compétence active — touche K', 'quest'); return; }
  const rank = P.skillRanks[skill.id] || 0;
  if (rank <= 0) { toast('Compétence non apprise — touche K'); return; }
  if (player.userData.skillCd > 0) return;
  if (P.mp < skill.mp) { toast('Pas assez de PM'); return; }
  P.mp -= skill.mp;
  player.userData.skillCd = 2.2;
  sfx('skill');
  if (skill.heal) {
    const amount = Math.round(skill.heal * (1 + 0.5 * (rank - 1)));
    P.hp = Math.min(maxHp(), P.hp + amount);
    spawnFloater(player.position, '+' + amount, '#60d080');
  } else {
    const dmg = (skill.damage || 10) * (1 + 0.45 * (rank - 1));
    const radius = (skill.radius || 6) + (rank - 1);
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.5, 0.9, 32),
      new THREE.MeshBasicMaterial({
        color: pickColor(skill.color || '#e06030'),
        transparent: true, opacity: 0.9, side: THREE.DoubleSide
      })
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.copy(player.position).add(new THREE.Vector3(0, 0.4, 0));
    ring.scale.setScalar(radius / 0.9);
    scene.add(ring);
    ring.userData.life = 0.6; ring.userData.maxLife = 0.6; ring.userData.grow = radius / 0.9 * 14;
    effectRings.push(ring);
    for (const e of hostileTargets()) {
      if (e.mesh.position.distanceTo(player.position) < radius) {
        damageEnemy(e, dmg * randRange(rng, 0.9, 1.2), true);
      }
    }
  }
  updateHud();
}

function renderSkills() {
  const el = $('skills');
  if (el.style.display === 'none') return;
  let html = '<h2>Compétences ' + classBonus().label + ' — ' + P.skillPoints + ' point(s) disponible(s)</h2>';
  for (const s of (spec.skills || [])) {
    if (s.class && s.class !== playerClass()) continue;
    const maxRank = s.maxRank || 3;
    const rank = P.skillRanks[s.id] || 0;
    const locked = P.level < (s.level || 1);
    const eff = s.heal
      ? 'Soigne ' + s.heal + ' PV de base'
      : (s.damage || 0) + ' dégâts de base, zone ' + (s.radius || 6);
    html += '<div class="inv-item"><div>' + s.name +
      '<br><small>rang ' + rank + '/' + maxRank + ' · ' + s.mp + ' PM · ' + eff +
      (locked ? ' · requiert niveau ' + s.level : '') + '</small></div>';
    if (!locked) {
      html += '<button data-learn="' + s.id + '"' +
        (P.skillPoints < 1 || rank >= maxRank ? ' disabled' : '') + '>+1 rang</button>';
    }
    if (rank > 0) {
      html += '<button data-active="' + s.id + '"' +
        (P.activeSkill === s.id ? ' disabled' : '') + '>' +
        (P.activeSkill === s.id ? 'Active (F)' : 'Définir active') + '</button>';
    }
    html += '</div>';
  }
  html += '<div style="margin-top:12px"><small>La compétence active se lance avec F.</small></div>';
  el.innerHTML = html;
  el.querySelectorAll('[data-learn]').forEach(b => b.onclick = () => {
    const id = b.dataset.learn;
    if (P.skillPoints < 1) return;
    P.skillPoints--;
    P.skillRanks[id] = (P.skillRanks[id] || 0) + 1;
    if (!P.activeSkill) P.activeSkill = id;
    sfx('levelup');
    toast('Compétence améliorée : ' + ((spec.skills.find(s => s.id === id) || {}).name || id));
    renderSkills(); updateHud();
  });
  el.querySelectorAll('[data-active]').forEach(b => b.onclick = () => {
    P.activeSkill = b.dataset.active;
    renderSkills();
  });
}

/* ---------- Artisanat ---------- */

function renderCraft() {
  const el = $('craft');
  if (el.style.display === 'none') return;
  const recipes = spec.recipes || [];
  let html = '<h2>Artisanat</h2>';
  if (!recipes.length) html += '<div class="inv-item"><small>Aucune recette dans ce monde.</small></div>';
  for (const r of recipes) {
    let ok = true;
    const lines = Object.entries(r.inputs || {}).map(([id, n]) => {
      const have = countItem(id);
      if (have < n) ok = false;
      return ((spec.items[id] || {}).name || id) + ' ' + have + '/' + n;
    }).join(', ');
    const out = spec.items[r.output] || { name: r.output };
    html += '<div class="inv-item"><div>' + (r.name || out.name) +
      '<br><small>' + lines + ' \u2192 ' + out.name + '</small></div>' +
      '<button data-craft="' + r.id + '"' + (ok ? '' : ' disabled') + '>Fabriquer</button></div>';
  }
  html += '<div style="margin-top:12px"><small>Les materiaux tombent des ennemis et des coffres.</small></div>';
  el.innerHTML = html;
  el.querySelectorAll('[data-craft]').forEach(b => b.onclick = () => craftItem(b.dataset.craft));
}

function craftItem(id) {
  const r = (spec.recipes || []).find(x => x.id === id);
  if (!r) return;
  for (const [itemId, n] of Object.entries(r.inputs || {})) {
    if (countItem(itemId) < n) { toast('Materiaux manquants', 'danger'); return; }
  }
  for (const [itemId, n] of Object.entries(r.inputs || {})) {
    for (let k = 0; k < n; k++) P.inventory.splice(P.inventory.indexOf(itemId), 1);
  }
  addItem(r.output);
  renderCraft(); updateHud();
}

function damagePlayer(baseAtk, mult = 1) {
  const dmg = Math.max(1, baseAtk * mult * randRange(rng, 0.85, 1.15) - def() * 0.5);
  P.hp -= dmg;
  spawnFloater(player.position, Math.round(dmg), '#e06060');
  sfx('hurt');
  updateHud();
  if (P.hp <= 0) {
    P.hp = 0;
    gameState = 'dead';
    P.gold = Math.floor(P.gold * 0.9);
    show('death-screen', true);
  }
}

function enemyAttack(e) {
  damagePlayer(e.def.attack || 5);
}

function enemyShoot(e) {
  const from = e.mesh.position.clone().add(new THREE.Vector3(0, 1.8, 0));
  const dir = player.position.clone().add(new THREE.Vector3(0, 1.2, 0)).sub(from).normalize();
  const mesh = new THREE.Mesh(
    new THREE.SphereGeometry(0.22, 6, 6),
    new THREE.MeshBasicMaterial({ color: e.elite ? 0xffa040 : 0xff6040 })
  );
  mesh.position.copy(from);
  scene.add(mesh);
  projectiles.push({ mesh, vel: dir.multiplyScalar(11), atk: e.def.attack || 5, life: 3 });
  sfx('skill');
}

function updateProjectiles(dt) {
  const hitTarget = player.position.clone().add(new THREE.Vector3(0, 1.2, 0));
  for (let i = projectiles.length - 1; i >= 0; i--) {
    const pr = projectiles[i];
    pr.life -= dt;
    pr.mesh.position.addScaledVector(pr.vel, dt);
    pr.mesh.position.y = Math.max(pr.mesh.position.y, terrainHeight(pr.mesh.position.x, pr.mesh.position.z) + 0.2);
    if (pr.friendly) {
      let hit = null;
      for (const e of hostileTargets()) {
        if (!e.dead && e.mesh.position.clone().add(new THREE.Vector3(0, 1.2, 0))
          .distanceTo(pr.mesh.position) < 1.5) { hit = e; break; }
      }
      if (hit) {
        damageEnemy(hit, Math.max(1, pr.atk * randRange(rng, 0.9, 1.15) - (hit.def.defense || 0) * 0.3));
        scene.remove(pr.mesh);
        projectiles.splice(i, 1);
        continue;
      }
    } else if (gameState === 'playing' && pr.mesh.position.distanceTo(hitTarget) < 1.1) {
      damagePlayer(pr.atk);
      scene.remove(pr.mesh);
      projectiles.splice(i, 1);
      continue;
    }
    if (pr.life <= 0) {
      scene.remove(pr.mesh);
      projectiles.splice(i, 1);
    }
  }
}

function respawn() {
  show('death-screen', false);
  P.hp = maxHp(); P.mp = maxMp();
  if (dungeonFloor > 1) { dungeonFloor = 1; clearFloorEntities(); }
  const [sx, sz] = spec.startPosition || [0, 0];
  player.position.set(sx, terrainHeight(sx, sz), sz);
  for (const e of enemies) {
    if (e.dead) continue;
    e.state = 'idle';
    e.mesh.position.set(e.home[0], terrainHeight(e.home[0], e.home[1]), e.home[1]);
  }
  gameState = 'playing';
  updateHud();
}

/* ---------- Effets ---------- */

function spawnFloater(worldPos, text, color) {
  const v = worldPos.clone().project(camera);
  if (v.z > 1) return;
  const el = document.createElement('div');
  el.textContent = text;
  el.style.cssText = 'position:absolute;left:' + ((v.x * 0.5 + 0.5) * innerWidth) +
    'px;top:' + ((-v.y * 0.5 + 0.5) * innerHeight) + 'px;color:' + color +
    ';font-weight:700;font-size:16px;text-shadow:0 1px 3px #000;pointer-events:none;z-index:20;transition:all .8s ease-out;';
  document.body.appendChild(el);
  requestAnimationFrame(() => { el.style.transform = 'translateY(-46px)'; el.style.opacity = '0'; });
  setTimeout(() => el.remove(), 850);
}

function spawnFlash(pos, color) {
  const mesh = new THREE.Mesh(
    new THREE.SphereGeometry(0.14, 6, 5),
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.95 })
  );
  mesh.position.copy(pos).add(new THREE.Vector3(0, 1.4, 0));
  scene.add(mesh);
  mesh.userData.life = 0.22; mesh.userData.maxLife = 0.22; mesh.userData.grow = 26;
  effectRings.push(mesh);
}

let smokeTimer = 0, smokeIdx = 0;
function updateSmoke(dt) {
  if (!chimneys.length) return;
  smokeTimer -= dt;
  if (smokeTimer <= 0) {
    smokeTimer = 0.28;
    const src = chimneys[smokeIdx++ % chimneys.length];
    const puff = new THREE.Mesh(
      new THREE.SphereGeometry(0.22, 6, 5),
      new THREE.MeshLambertMaterial({ color: 0xd8dae2, transparent: true, opacity: 0.5 })
    );
    puff.position.copy(src).add(new THREE.Vector3(randRange(rng, -0.15, 0.15), 0, randRange(rng, -0.15, 0.15)));
    scene.add(puff);
    puff.userData.life = 4; puff.userData.maxLife = 4; puff.userData.grow = 0.8;
    puff.userData.op = 0.5;
    puff.userData.vel = new THREE.Vector3(0.5, 1.1, 0.1);
    effectRings.push(puff);
  }
}

function showBossBar(on) {
  show('boss-bar', on);
  if (on && boss) $('boss-name').textContent = boss.def.name + ' — Niv. ' + (boss.def.level || '?');
}

/* ---------- Compagnon ---------- */

function spawnCompanion(silent = false) {
  if (companion || !spec.companion) return;
  const c = spec.companion;
  const mesh = makeCharacterMesh(c.color || '#4a80c0', 0.9);
  const bar = makeHpBar(1.2);
  mesh.add(bar.sprite);
  drawHpBar(bar, 1, '#50b0d0');
  const [sx, sz] = spec.startPosition || [0, 0];
  mesh.position.set(sx + 2.2, terrainHeight(sx + 2.2, sz), sz);
  scene.add(mesh);
  addCape(mesh, 0x2a6a5a);
  companion = { def: c, mesh, atkCd: 0 };
  P.companionJoined = true;
  if (!silent) toast('\ud83e\udd1d ' + c.name + ' vous accompagne desormais !', 'gold');
}

function updateCompanion(dt) {
  if (!companion || gameState !== 'playing') return;
  companion.atkCd -= dt;
  const pos = companion.mesh.position;
  const behind = player.position.clone().add(new THREE.Vector3(
    Math.sin(player.rotation.y + 2.4) * 2.6, 0, Math.cos(player.rotation.y + 2.4) * 2.6));
  const toB = behind.clone().sub(pos); toB.y = 0;
  if (toB.length() > 1.2) {
    toB.normalize();
    pos.addScaledVector(toB, 7.5 * dt);
    companion.mesh.rotation.y = Math.atan2(toB.x, toB.z);
    animateWalk(companion.mesh, dt * 10);
  } else {
    const an = companion.mesh.userData.anim;
    if (an) { an.armL.rotation.x *= 0.9; an.armR.rotation.x *= 0.9; an.legL.rotation.x *= 0.9; an.legR.rotation.x *= 0.9; }
  }
  pos.y = terrainHeight(pos.x, pos.z);
  if (companion.atkCd <= 0) {
    let best = null, bestD = 9;
    for (const e of hostileTargets()) {
      if (e.dead) continue;
      const d = e.mesh.position.distanceTo(pos);
      if (d < bestD) { bestD = d; best = e; }
    }
    if (best) {
      companion.atkCd = 1.4;
      companion.mesh.rotation.y = Math.atan2(
        best.mesh.position.x - pos.x, best.mesh.position.z - pos.z);
      const an = companion.mesh.userData.anim;
      if (an) an.armR.rotation.x = -1.7;
      damageEnemy(best, Math.max(1, (companion.def.attack || 6) * randRange(rng, 0.8, 1.2)));
    }
  }
}

/* ---------- Dialogues ---------- */

let dlgNpc = null;

function openDialogue(npc) {
  dlgNpc = npc;
  gameState = 'dialogue';
  show('dialogue', true);
  const talkQuest = spec.quests.find(q => q.type === 'talk' && q.target === npc.id && questState[q.id].status === 'active');
  if (talkQuest) questState[talkQuest.id].talked = true;
  renderNode(pickNode(npc), questsFrom(npc.id), readyQuestsFor(npc.id));
}

function pickNode(npc) {
  const dlg = npc.dialogue || [];
  const byId = (id) => dlg.find(d => d.id === id);
  if (readyQuestsFor(npc.id).length) return byId('turnin') || byId('start') || dlg[0];
  if (questsFrom(npc.id).length) return byId('quest') || byId('start') || dlg[0];
  return byId('start') || dlg[0];
}

function renderNode(node, giveable, turnins) {
  if (!node) { closeDialogue(); return; }
  $('dlg-name').textContent = dlgNpc.name;
  $('dlg-text').textContent = node.text || '…';
  const opts = $('dlg-options');
  opts.innerHTML = '';
  const addOpt = (label, fn) => {
    const b = document.createElement('button');
    b.textContent = label;
    b.onclick = fn;
    opts.appendChild(b);
  };
  for (const q of turnins) addOpt('✔ Rendre : ' + q.name, () => { completeQuest(q); openDialogue(dlgNpc); });
  for (const q of giveable) {
    if (q.branches) {
      addOpt('❗ Accepter : ' + q.name, () => {
        $('dlg-text').textContent = q.branches.prompt || 'Que choisissez-vous ?';
        const opts = $('dlg-options');
        opts.innerHTML = '';
        q.branches.options.forEach((b, i) => {
          addOpt('› ' + b.label, () => { acceptBranchQuest(q, i); closeDialogue(); });
        });
        addOpt('Pas maintenant', closeDialogue);
      });
    } else {
      addOpt('❗ Accepter : ' + q.name, () => { acceptQuest(q); openDialogue(dlgNpc); });
    }
  }
  for (const o of (node.options || [])) {
    addOpt(o.text, () => {
      if (o.action === 'shop') { openShop(dlgNpc); return; }
      if (o.next === null || o.next === undefined) { closeDialogue(); return; }
      renderNode((dlgNpc.dialogue || []).find(d => d.id === o.next), giveable, turnins);
    });
  }
  if (!opts.children.length) addOpt('Fermer', closeDialogue);
  updateMarkers();
}

function closeDialogue() {
  show('dialogue', false);
  show('inventory', false);
  dlgNpc = null;
  if (gameState === 'dialogue') gameState = 'playing';
  updateMarkers();
}

function openShop(npc) {
  const el = $('inventory');
  show('dialogue', false);
  show('inventory', true);
  let html = '<h2>Boutique de ' + npc.name + ' — vous avez ' + P.gold + ' or</h2>';
  for (const id of (npc.shop || [])) {
    const it = spec.items[id];
    if (!it) continue;
    const price = it.value || 10;
    html += '<div class="inv-item"><div>' + it.name + '<br><small>' + itemDesc(it) +
      '</small></div><button data-buy="' + id + '" data-price="' + price + '">Acheter (' + price + ' or)</button></div>';
  }
  html += '<div style="margin-top:12px"><button id="btn-shop-close">Fermer</button></div>';
  el.innerHTML = html;
  el.querySelectorAll('[data-buy]').forEach(b => b.onclick = () => {
    const price = parseInt(b.dataset.price);
    if (P.gold >= price) { P.gold -= price; addItem(b.dataset.buy); openShop(npc); updateHud(); }
    else toast("Pas assez d'or", 'danger');
  });
  $('btn-shop-close').onclick = closeDialogue;
  updateHud();
}

/* ---------- Interaction ---------- */

let nearestInteract = null;

function updateInteract() {
  nearestInteract = null;
  let bestD = Infinity;
  for (const it of interactables) {
    const d = it.obj.position.distanceTo(player.position);
    if (d < it.radius && d < bestD) { bestD = d; nearestInteract = it; }
  }
  const hint = $('interact-hint');
  if (nearestInteract && gameState === 'playing') {
    hint.style.display = 'block';
    if (nearestInteract.type === 'npc') hint.textContent = '[E] Parler a ' + nearestInteract.ref.name;
    else if (nearestInteract.type === 'chest') hint.textContent = nearestInteract.ref.opened ? 'Coffre vide' : '[E] Ouvrir le coffre';
    else if (nearestInteract.type === 'gate') {
      hint.textContent = !gateOpen
        ? '[E] Porte scellee — Niv. ' + (nearestInteract.ref.gateLevel || 5) + ' requis'
        : (dungeonFloor >= dungeonFloors()
          ? 'Dernier etage'
          : enemies.some(e => !e.dead && e.uid === 'miniboss_f' + dungeonFloor)
            ? 'Le gardien barre le passage'
            : '[E] Monter a l’etage ' + (dungeonFloor + 1));
    }
    else hint.textContent = gateOpen ? 'Le donjon est ouvert' : '';
  } else hint.style.display = 'none';
}

function interact() {
  if (!nearestInteract) return;
  const it = nearestInteract;
  if (it.type === 'npc') openDialogue(it.ref);
  else if (it.type === 'chest') {
    if (it.ref.opened) { toast('Le coffre est vide.'); return; }
    openChest(it.ref);
  }
  else if (it.type === 'gate') {
    const maxF = dungeonFloors();
    if (!gateOpen) {
      if (P.level >= (it.ref.gateLevel || 5)) {
        gateOpen = true;
        sfx('gate');
        toast('🔓 ' + (it.ref.name || 'Le donjon') + " s'ouvre…", 'gold');
        gateGroup.children[0].rotation.y = -1.4;
        gateGroup.children[1].rotation.y = 1.4;
      } else toast('La porte est scellee — niveau ' + (it.ref.gateLevel || 5) + ' requis', 'danger');
      return;
    }
    if (dungeonFloor >= maxF) { toast('Vous etes au dernier etage.'); return; }
    const mbAlive = enemies.some(e => !e.dead && e.uid === 'miniboss_f' + dungeonFloor);
    if (mbAlive) { toast('Le gardien de l’etage barre le passage !', 'danger'); return; }
    enterDungeonFloor(dungeonFloor + 1);
  }
}

function updateMarkers() {
  for (const npc of npcs) {
    if (!npc.marker) continue;
    const ready = readyQuestsFor(npc.id).length;
    const has = ready || questsFrom(npc.id).length;
    npc.marker.visible = has > 0;
    npc.marker.material.color.set(ready ? 0x50d060 : 0xd4b050);
  }
}

/* ---------- HUD ---------- */

function updateHud() {
  $('hp-bar').style.width = clamp(P.hp / maxHp() * 100, 0, 100) + '%';
  $('mp-bar').style.width = clamp(P.mp / maxMp() * 100, 0, 100) + '%';
  $('xp-bar').style.width = clamp(P.xp / xpNeeded(P.level) * 100, 0, 100) + '%';
  $('hp-text').textContent = Math.ceil(P.hp) + ' / ' + maxHp();
  $('mp-text').textContent = Math.floor(P.mp) + ' / ' + maxMp();
  $('level-gold').textContent = 'Niv. ' + P.level + ' · ' + P.gold + ' or' +
    (P.weapon ? ' · ' + spec.items[P.weapon].name : '');
  $('quest-tracker').innerHTML = questTrackerHtml();
  if (boss && !boss.dead && bossSpawned) {
    $('boss-hp').style.width = clamp(boss.hp / boss.maxHp * 100, 0, 100) + '%';
    showBossBar(boss.mesh.position.distanceTo(player.position) < 60);
  }
}

function drawMinimap() {
  const c = $('minimap').getContext('2d');
  const S = 170, half = S / 2;
  const world = spec.world.size;
  const toMap = (x, z) => [half + x / world * S * 0.92, half + z / world * S * 0.92];
  c.clearRect(0, 0, S, S);
  c.fillStyle = 'rgba(10,16,28,0.85)'; c.fillRect(0, 0, S, S);
  c.globalAlpha = 0.55;
  for (const b of spec.world.biomes) {
    const [mx, my] = toMap(b.center[0], b.center[1]);
    c.fillStyle = b.color;
    c.beginPath(); c.arc(mx, my, b.radius / world * S * 0.92, 0, 7); c.fill();
  }
  c.globalAlpha = 1;
  const dg = spec.world.dungeon;
  if (dg) {
    const [mx, my] = toMap(dg.center[0], dg.center[1]);
    c.fillStyle = '#804060';
    c.beginPath(); c.arc(mx, my, 6, 0, 7); c.fill();
  }
  for (const n of npcs) {
    const [mx, my] = toMap(n.mesh.position.x, n.mesh.position.z);
    c.fillStyle = '#d4b050'; c.fillRect(mx - 1.5, my - 1.5, 3, 3);
  }
  for (const b of spec.world.biomes) {
    if (b.props !== 'village') continue;
    const [mx, my] = toMap(b.center[0], b.center[1]);
    c.fillStyle = '#e8c860';
    c.fillRect(mx - 3, my - 3, 6, 6);
  }
  c.fillStyle = '#50d4d4';
  for (const p of pickups) {
    if (p.taken) continue;
    const [mx, my] = toMap(p.mesh.position.x, p.mesh.position.z);
    c.fillRect(mx - 1, my - 1, 2, 2);
  }
  for (const e of enemies) {
    if (e.dead) continue;
    const [mx, my] = toMap(e.mesh.position.x, e.mesh.position.z);
    if (e.isBoss) {
      c.fillStyle = '#ff3030';
      c.beginPath(); c.arc(mx, my, 4 + Math.sin(timeAlive * 6) * 1.2, 0, 7); c.fill();
    } else {
      c.fillStyle = e.state === 'chase' ? '#ff7060' : '#d45050';
      c.fillRect(mx - 1, my - 1, 2.4, 2.4);
    }
  }
  const [px, py] = toMap(player.position.x, player.position.z);
  c.strokeStyle = '#ffffff'; c.lineWidth = 1.6;
  c.beginPath(); c.moveTo(px, py);
  c.lineTo(px + Math.sin(player.rotation.y) * 8, py - Math.cos(player.rotation.y) * 8);
  c.stroke();
  c.fillStyle = '#ffffff';
  c.beginPath(); c.arc(px, py, 3, 0, 7); c.fill();
}

/* ---------- Sauvegarde ---------- */

const saveKey = () => 'arkforge_' + spec.title;

function saveGame() {
  const data = {
    p: { ...P, position: [player.position.x, player.position.z] },
    questState, gateOpen, bossSpawned, dungeonFloor,
    chests: chests.map(c => c.opened),
    deadEnemies: enemies.filter(e => e.dead).map(e => e.uid)
  };
  localStorage.setItem(saveKey(), JSON.stringify(data));
}

function loadGame() {
  const raw = localStorage.getItem(saveKey());
  if (!raw) return false;
  try {
    const data = JSON.parse(raw);
    Object.assign(P, data.p);
    P.skillRanks = P.skillRanks || {};
    P.skillPoints = P.skillPoints || 0;
    if (!P.activeSkill) {
      const learned = (spec.skills || []).find(s => (P.skillRanks[s.id] || 0) > 0);
      if (learned) P.activeSkill = learned.id;
    }
    for (const [k, v] of Object.entries(data.questState)) questState[k] = v;
    gateOpen = data.gateOpen;
    dungeonFloor = data.dungeonFloor || 1;
    const [x, z] = P.position || spec.startPosition || [0, 0];
    player.position.set(x, terrainHeight(x, z), z);
    const dead = new Set(data.deadEnemies || []);
    for (const e of [...enemies]) {
      if (dead.has(e.uid)) {
        e.dead = true;
        scene.remove(e.mesh);
        enemies.splice(enemies.indexOf(e), 1);
      }
    }
    if (gateOpen) {
      gateGroup.children[0].rotation.y = -1.4;
      gateGroup.children[1].rotation.y = 1.4;
    }
    if (dungeonFloor > 1 && spec.world.dungeon) {
      const maxF = dungeonFloors();
      populateFloor(dungeonFloor,
        dungeonFloor < maxF && !dead.has('miniboss_f' + dungeonFloor),
        dungeonFloor >= maxF && data.bossSpawned);
    }
    if (P.companionJoined) spawnCompanion(true);
    if (data.chests) data.chests.forEach((opened, i) => {
      if (opened && chests[i]) {
        chests[i].opened = true;
        chests[i].lid.rotation.x = -1.5;
        chests[i].lid.position.z = 0.35;
        chests[i].lid.position.y = 1.1;
      }
    });
    return true;
  } catch { return false; }
}

/* ---------- Entrees ---------- */

addEventListener('keydown', (e) => {
  keys[e.code] = true;
  if (gameState === 'playing') {
    if (e.code === 'KeyE') interact();
    if (e.code === 'KeyF') castSkill();
    if (e.code === 'KeyI') { const on = $('inventory').style.display === 'none'; show('inventory', on); renderInventory(); }
    if (e.code === 'KeyK') { const on = $('skills').style.display === 'none'; show('skills', on); renderSkills(); }
    if (e.code === 'KeyC') { const on = $('craft').style.display === 'none'; show('craft', on); renderCraft(); }
    if (e.code === 'KeyJ') { const on = $('questlog').style.display === 'none'; show('questlog', on); renderQuestLog(); }
    if (e.code === 'KeyM' && audio) {
      audio.musicOn = !audio.musicOn;
      audio.master.gain.value = audio.musicOn ? 0.35 : 0;
      toast(audio.musicOn ? 'Son active' : 'Son coupe');
    }
    if (e.code === 'Space') { e.preventDefault(); playerAttack(); }
  } else if (gameState === 'dialogue') {
    if (e.code === 'Escape') closeDialogue();
  }
  if (e.code === 'Escape') {
    if ($('inventory').style.display !== 'none') show('inventory', false);
    if ($('skills').style.display !== 'none') show('skills', false);
    if ($('craft').style.display !== 'none') show('craft', false);
    if ($('questlog').style.display !== 'none') show('questlog', false);
  }
});
addEventListener('keyup', (e) => keys[e.code] = false);

addEventListener('mousedown', (e) => {
  if (e.target.tagName === 'BUTTON' || e.target.closest('#dialogue,#inventory,#questlog,#title-screen,#death-screen,#victory-screen')) return;
  if (!audio) initAudio();
  if (gameState === 'playing') {
    if (e.button === 0) playerAttack();
    dragging = true; lastX = e.clientX; lastY = e.clientY;
  }
});
addEventListener('mouseup', () => dragging = false);
addEventListener('mousemove', (e) => {
  if (!dragging) return;
  camYaw -= (e.clientX - lastX) * 0.006;
  camPitch = clamp(camPitch + (e.clientY - lastY) * 0.004, 0.08, 1.2);
  lastX = e.clientX; lastY = e.clientY;
});
addEventListener('wheel', (e) => { camDist = clamp(camDist + e.deltaY * 0.01, 6, 30); });
addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
  if (composer) composer.setSize(innerWidth, innerHeight);
});

function renderQuestLog() {
  const el = $('questlog');
  if (el.style.display === 'none') return;
  let html = '<h2>Journal de quetes</h2>';
  const groups = { active: [], available: [], done: [] };
  for (const q of spec.quests) {
    const st = questState[q.id].status;
    groups[st === 'done' ? 'done' : st === 'available' ? 'available' : 'active'].push(q);
  }
  const sections = [
    ['EN COURS', groups.active, ''],
    ['DISPONIBLES', groups.available.filter(q => !q.prereq || questState[q.prereq].status === 'done'), ''],
    ['TERMINEES', groups.done, 'done']
  ];
  for (const [label, qs, cls] of sections) {
    if (!qs.length) continue;
    html += '<div style="color:#8b9ab0;margin:10px 0 4px;font-size:12px;letter-spacing:1px">' + label + '</div>';
    for (const q of qs) {
      html += '<div class="quest-entry ' + cls + '"><b>' + q.name + '</b><br><span class="obj">' +
        (q.summary || '') + '</span></div>';
    }
  }
  el.innerHTML = html;
}

/* ---------- Boucle ---------- */

function updatePlayer(dt) {
  const speed = playerClass() === 'ranger' ? 10.4 : 9;
  const move = new THREE.Vector3();
  if (keys.KeyW || keys.KeyZ || keys.ArrowUp) move.z -= 1;
  if (keys.KeyS || keys.ArrowDown) move.z += 1;
  if (keys.KeyA || keys.KeyQ || keys.ArrowLeft) move.x -= 1;
  if (keys.KeyD || keys.ArrowRight) move.x += 1;
  let pad = null;
  if (navigator.getGamepads) {
    const pads = navigator.getGamepads();
    for (const p of pads) if (p && p.connected) { pad = p; break; }
  }
  if (pad) {
    const ax = pad.axes[0] || 0, ay = pad.axes[1] || 0;
    if (Math.abs(ax) > 0.22) move.x += ax;
    if (Math.abs(ay) > 0.22) move.z += ay;
    const btn = i => pad.buttons[i] && pad.buttons[i].pressed;
    if (btn(0) && !padPrev.b0) playerAttack();
    if (btn(2) && !padPrev.b2) interact();
    if (btn(3) && !padPrev.b3) castSkill();
    if (btn(1) && !padPrev.b1) { show('inventory', $('inventory').style.display === 'none'); renderInventory(); }
    padPrev = { b0: btn(0), b1: btn(1), b2: btn(2), b3: btn(3) };
  }
  if (move.lengthSq() > 0) {
    move.normalize().applyAxisAngle(new THREE.Vector3(0, 1, 0), camYaw);
    player.position.addScaledVector(move, speed * dt);
    const targetRot = Math.atan2(move.x, move.z);
    let diff = targetRot - player.rotation.y;
    while (diff > Math.PI) diff -= Math.PI * 2;
    while (diff < -Math.PI) diff += Math.PI * 2;
    player.rotation.y += diff * Math.min(1, dt * 12);
    player.userData.bob += dt * 10;
  }
  const s = spec.world.size * 0.48;
  player.position.x = clamp(player.position.x, -s, s);
  player.position.z = clamp(player.position.z, -s, s);
  player.position.y = terrainHeight(player.position.x, player.position.z);
  const anim = player.userData.anim;
  if (player.userData.swing > 0) {
    player.userData.swing -= dt;
    const t = 1 - Math.max(0, player.userData.swing) / 0.25;
    anim.armR.rotation.x = -1.9 * Math.sin(t * Math.PI);
  } else if (move.lengthSq() > 0) {
    animateWalk(player, dt * 11);
  } else {
    anim.armL.rotation.x *= 0.9; anim.armR.rotation.x *= 0.9;
    anim.legL.rotation.x *= 0.9; anim.legR.rotation.x *= 0.9;
  }

  if (player.userData.cape) {
    player.userData.cape.rotation.x = 0.16 + Math.sin(player.userData.bob || 0) * 0.08;
  }
  P.mp = Math.min(maxMp(), P.mp + dt * (playerClass() === 'mage' ? 1.9 : 1.2));
  P.hp = Math.min(maxHp(), P.hp + dt * 0.6);
  player.userData.atkCd = Math.max(0, player.userData.atkCd - dt);
  player.userData.skillCd = Math.max(0, player.userData.skillCd - dt);

  for (const pk of pickups) {
    if (pk.taken) continue;
    pk.mesh.rotation.y += dt * 2;
    pk.mesh.position.y = terrainHeight(pk.mesh.position.x, pk.mesh.position.z) + 1 +
      Math.sin(timeAlive * 2 + pk.mesh.position.x) * 0.15;
    if (pk.mesh.position.distanceTo(player.position) < 2.2) {
      pk.taken = true;
      scene.remove(pk.mesh);
      addItem(pk.item);
      updateHud();
    }
  }
}

function updateEnemies(dt) {
  const all = hostileTargets();
  for (const e of all) {
    if (e.dead) continue;
    e.atkCd -= dt;
    const pos = e.mesh.position;
    const toPlayer = player.position.clone().sub(pos); toPlayer.y = 0;
    const d = toPlayer.length();
    const aggro = e.isBoss ? 60 : (e.def.aggro || 12);

    if (e.state === 'idle') {
      e.retarget -= dt;
      if (e.retarget <= 0) {
        e.retarget = randRange(rng, 2, 5);
        const a = rng() * Math.PI * 2, r = rng() * 8;
        e.target.set(e.home[0] + Math.cos(a) * r, 0, e.home[1] + Math.sin(a) * r);
      }
      const toT = new THREE.Vector3(e.target.x - pos.x, 0, e.target.z - pos.z);
      if (toT.length() > 0.5) {
        toT.normalize();
        pos.addScaledVector(toT, 2.2 * dt);
        e.mesh.rotation.y = Math.atan2(toT.x, toT.z);
        animateWalk(e.mesh, dt * 8);
      }
      if (d < aggro && gameState === 'playing') {
        e.state = 'chase';
        if (e.isBoss) { showBossBar(true); toast('⚔ ' + e.def.name + ' vous attaque !', 'danger'); }
      }
    } else {
      const home = e.isBoss ? spec.world.dungeon.center : e.home;
      const leash = e.isBoss ? 40 : 60;
      if (dist2D(pos.x, pos.z, home[0], home[1]) > leash || gameState === 'dead') {
        e.state = 'idle';
        if (e.isBoss) showBossBar(false);
      } else if ((e.def.ranged || e.flying) && d > 4.5 && d < 22) {
        e.mesh.rotation.y = Math.atan2(toPlayer.x, toPlayer.z);
        if (e.atkCd <= 0 && gameState === 'playing') {
          e.atkCd = e.isBoss ? 1.8 : (e.flying ? 1.7 : 2.2);
          enemyShoot(e);
        }
      } else if (d > 2.2) {
        toPlayer.normalize();
        const spd = e.isBoss ? 5.5 : (e.flying ? 5.2 : 4.2);
        pos.addScaledVector(toPlayer, spd * dt);
        e.mesh.rotation.y = Math.atan2(toPlayer.x, toPlayer.z);
        animateWalk(e.mesh, dt * (e.isBoss ? 7 : 10));
      } else if (e.atkCd <= 0 && gameState === 'playing') {
        e.atkCd = e.isBoss ? 1.6 : 1.5;
        e.swing = 0.3;
        enemyAttack(e);
      }
    }
    if (e.swing > 0) {
      e.swing -= dt;
      const an = e.mesh.userData.anim;
      if (an) an.armR.rotation.x = -1.9 * Math.sin((1 - Math.max(0, e.swing) / 0.3) * Math.PI);
    }
    if (e.invoker) {
      e.summonCd -= dt;
      e.summons = (e.summons || []).filter(s => !s.dead);
      if (e.summonCd <= 0 && e.summons.length < 4 && gameState === 'playing' && d < aggro + 14) {
        e.summonCd = 9;
        summonMinions(e);
      }
      if (e.orb) e.orb.rotation.y += dt * 2.5;
    }
    if (e.flying) {
      pos.y = terrainHeight(pos.x, pos.z) + 2.5 + Math.sin(timeAlive * 2.3 + pos.x) * 0.45;
      if (e.wings) {
        const f = Math.sin(timeAlive * 13) * 0.55;
        e.wings[0].rotation.z = 0.5 + f;
        e.wings[1].rotation.z = -0.5 - f;
      }
    } else {
      pos.y = terrainHeight(pos.x, pos.z);
    }
  }
}

function updateCamera(dt) {
  const focus = player.position.clone().add(new THREE.Vector3(0, 2.2, 0));
  if (shake > 0) {
    focus.add(new THREE.Vector3(
      (Math.random() - 0.5) * shake,
      (Math.random() - 0.5) * shake * 0.6,
      (Math.random() - 0.5) * shake
    ));
    shake = Math.max(0, shake - dt * 2.4);
  }
  const off = new THREE.Vector3(
    Math.sin(camYaw) * Math.cos(camPitch),
    Math.sin(camPitch),
    Math.cos(camYaw) * Math.cos(camPitch)
  ).multiplyScalar(camDist);
  const target = focus.clone().add(off);
  target.y = Math.max(target.y, terrainHeight(target.x, target.z) + 1.2);
  camera.position.lerp(target, Math.min(1, dt * 8));
  camera.lookAt(focus);
}

function animate() {
  requestAnimationFrame(animate);
  const rawDt = Math.min(clock.getDelta(), 0.05);
  let dt = rawDt;
  if (hitStop > 0) { hitStop -= rawDt; dt = rawDt * 0.12; }
  fpsAccum += rawDt; fpsFrames++;
  if (fpsAccum >= 3 && gameState === 'playing') {
    const avg = fpsFrames / fpsAccum;
    fpsAccum = 0; fpsFrames = 0;
    if (!qualityAdjusted && avg < 26 && qualityTier > 0) {
      qualityAdjusted = true;
      applyQuality(qualityTier - 1);
      toast('Mode qualité adapté pour garder la fluidité', 'quest');
    }
  }
  if (['playing', 'dialogue', 'victory'].includes(gameState)) {
    timeAlive += dt;
    if (gameState === 'playing') updatePlayer(dt);
    updateEnemies(dt);
    updateProjectiles(dt);
    updateCompanion(dt);
    updateInteract();
    saveTimer += dt;
    if (saveTimer > 15) { saveTimer = 0; saveGame(); }
  }
  for (let i = effectRings.length - 1; i >= 0; i--) {
    const r = effectRings[i];
    r.userData.life -= dt;
    if (r.userData.vel) r.position.addScaledVector(r.userData.vel, dt);
    r.scale.addScalar(r.userData.grow * dt);
    r.material.opacity = Math.max(0, (r.userData.op ?? 1) * r.userData.life / r.userData.maxLife);
    if (r.userData.life <= 0) { scene.remove(r); effectRings.splice(i, 1); }
  }
  if (skyMesh) { skyMesh.position.copy(camera.position); skyMesh.visible = true; }
  if (globals.runeDisc) globals.runeDisc.rotation.z += dt * 0.22;
  if (globals.dungeonDust) {
    globals.dungeonDust.rotation.y += dt * 0.12;
    globals.dungeonDust.position.y = Math.sin(timeAlive * 0.7) * 0.3;
  }
  if (motes) motes.material.uniforms.uTime.value = timeAlive;
  for (const sh of sunShafts) sh.material.opacity = 0.07 + 0.05 * (0.5 + 0.5 * Math.sin(timeAlive * 0.5 + sh.userData.phase));
  /* ---------- Cycle jour/nuit ---------- */
  dayTime = (dayTime + dt / DAY_LENGTH) % 1;
  const sunElev = Math.sin((dayTime - 0.25) * Math.PI * 2);
  const hr = Math.sqrt(Math.max(0, 1 - sunElev * sunElev));
  const daySun = new THREE.Vector3(Math.cos(0.7) * hr, sunElev, Math.sin(0.7) * hr);
  const u = skyMesh && skyMesh.material && skyMesh.material.uniforms;
  if (u && u.sunPosition) u.sunPosition.value.copy(daySun);
  if (sunLight && player) {
    sunLight.position.set(
      player.position.x + daySun.x * 130,
      Math.max(20, player.position.y + daySun.y * 130),
      player.position.z + daySun.z * 130);
    sunLight.target.position.copy(player.position);
    const dayF = Math.max(0, Math.min(1, sunElev * 2.2 + 0.15));
    sunLight.intensity = dayF * 2.4;
    const warm = new THREE.Color(0xff9040), white = new THREE.Color(0xfff0d8);
    sunLight.color.copy(white).lerp(warm, Math.max(0, 1 - sunElev * 3));
    if (ambLight) ambLight.intensity = 0.16 + dayF * 0.7;
    const nightC = new THREE.Color(0x0a0f1e);
    const dayC = pickColor((spec.world.fog && spec.world.fog.color) || '#9db2c9');
    if (scene.fog) scene.fog.color.copy(dayC).lerp(nightC, 1 - dayF);
    if (scene.background && scene.background.isColor) scene.background.copy(scene.fog ? scene.fog.color : dayC);
    if (scene.fog) {
      scene.fog.far += (weatherFogFar - scene.fog.far) * Math.min(1, dt * 0.4);
      scene.fog.near += (weatherFogFar * 0.22 - scene.fog.near) * Math.min(1, dt * 0.4);
    }
    if (stars) {
      const so = Math.max(0, Math.min(0.9, -sunElev * 1.5));
      stars.material.opacity = so;
      stars.visible = so > 0.02;
      if (stars.visible) stars.position.copy(camera.position);
    }
  }
  /* ---------- Meteo ---------- */
  weatherTimer -= dt;
  if (weatherTimer <= 0) {
    const roll = rng();
    setWeather(roll < 0.42 ? 'clear' : roll < 0.62 ? 'cloudy' : roll < 0.87 ? 'rain' : 'storm');
  }
  for (const t of traps) {
    t.cd = Math.max(0, t.cd - dt);
    if (gameState === 'playing' && t.cd <= 0 &&
        dist2D(player.position.x, player.position.z, t.x, t.z) < 1.7) {
      t.cd = 1.5;
      t.spikes.position.y = 0.95;
      damagePlayer(6 + (P.level || 1) * 1.4);
      sfx('hit');
      shake = Math.min(shake + 0.25, 0.7);
    }
    t.spikes.position.y += (0 - t.spikes.position.y) * Math.min(1, dt * 3.5);
  }
  if (rain && rain.visible) {
    const rp = rain.geometry.attributes.position;
    for (let i = 0; i < rp.count; i++) {
      let y = rp.getY(i) - 38 * dt;
      if (y < 0) y = 30 + rng() * 6;
      rp.setY(i, y);
    }
    rp.needsUpdate = true;
    rain.position.set(camera.position.x, 0, camera.position.z);
  }
  if (weather === 'storm') {
    lightningTimer -= dt;
    if (lightningTimer <= 0) { lightningTimer = 4 + rng() * 9; lightning = 1; sfx('thunder'); }
  }
  if (lightning > 0 && ambLight) {
    lightning -= dt * 3.2;
    ambLight.intensity += Math.max(0, lightning) * 5;
  }
  updateWater(dt);
  updateFlickers(dt);
  updateParticles(dt);
  updateClouds(dt);
  updateSmoke(dt);
  updateCamera(dt);
  updateHud();
  drawMinimap();
  if (gradePass) gradePass.uniforms.uTime.value = timeAlive % 1000;
  if (composer) composer.render(); else renderer.render(scene, camera);
}

/* ---------- Demarrage ---------- */

function startGame(useSave) {
  show('title-screen', false);
  show('hud', true);
  initAudio();
  if (useSave && loadGame()) toast('Partie chargee');
  else {
    const [sx, sz] = spec.startPosition || [0, 0];
    player.position.set(sx, terrainHeight(sx, sz), sz);
    for (const l of (spec.lore || []).slice(0, 3)) toast(l, 'quest');
  }
  updateHud();
  updateMarkers();
  gameState = 'playing';
}

async function boot() {
  spec = await (await fetch(SPEC_URL)).json();
  rng = mulberry32(spec.seed || 12345);
  $('game-title').textContent = spec.title;
  $('game-tagline').textContent = spec.tagline || '';
  $('lore').textContent = (spec.lore || []).join('\n');
  document.title = spec.title;

  scene = new THREE.Scene();
  const fog = spec.world.fog || {};
  scene.fog = new THREE.Fog(pickColor(fog.color || '#9db2c9'), fog.near ?? 70, fog.far ?? 380);
  scene.background = new THREE.Color(pickColor(fog.color || '#9db2c9'));

  camera = new THREE.PerspectiveCamera(60, innerWidth / innerHeight, 0.1, 1200);
  renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setSize(innerWidth, innerHeight);
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.15;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.domElement.className = 'webgl';
  renderer.shadowMap.autoUpdate = true;
  document.body.prepend(renderer.domElement);

  ambLight = new THREE.HemisphereLight(0xbfd4e8, 0x3a4a30, 0.85);
  scene.add(ambLight);
  sunLight = new THREE.DirectionalLight(0xfff0d8, 2.4);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(4096, 4096);
  sunLight.shadow.radius = 4;
  sunLight.shadow.camera.left = -140;
  sunLight.shadow.camera.right = 140;
  sunLight.shadow.camera.top = 140;
  sunLight.shadow.camera.bottom = -140;
  sunLight.shadow.camera.near = 10;
  sunLight.shadow.camera.far = 500;
  sunLight.shadow.bias = -0.0008;
  scene.add(sunLight, sunLight.target);

  buildSky();
  try {
    const { Sky } = await import('three/addons/objects/Sky.js');
    const sky = new Sky();
    sky.scale.setScalar(750);
    const u = sky.material.uniforms;
    u.turbidity.value = 4;
    u.rayleigh.value = 3;
    u.mieCoefficient.value = 0.005;
    u.mieDirectionalG.value = 0.8;
    const sunDir = new THREE.Vector3(0.6, 0.5, 0.35).normalize();
    u.sunPosition.value.copy(sunDir);
    if (skyMesh) scene.remove(skyMesh);
    skyMesh = sky;
    const pmrem = new THREE.PMREMGenerator(renderer);
    const envScene = new THREE.Scene();
    envScene.add(skyMesh);
    const envRT = pmrem.fromScene(envScene);
    scene.add(skyMesh);
    envTexture = envRT.texture;
    pmrem.dispose();
  } catch (e) { console.warn('Ciel atmospherique indisponible, ciel procede conserve.', e); }
  try {
    const [{ EffectComposer }, { RenderPass }, { UnrealBloomPass }, { OutputPass }, { ShaderPass }, { SMAAPass }] = await Promise.all([
      import('three/addons/postprocessing/EffectComposer.js'),
      import('three/addons/postprocessing/RenderPass.js'),
      import('three/addons/postprocessing/UnrealBloomPass.js'),
      import('three/addons/postprocessing/OutputPass.js'),
      import('three/addons/postprocessing/ShaderPass.js'),
      import('three/addons/postprocessing/SMAAPass.js'),
    ]);
    composer = new EffectComposer(renderer);
    composer.addPass(new RenderPass(scene, camera));
    bloomPass = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.45, 0.7, 0.82);
    composer.addPass(bloomPass);
    gradePass = new ShaderPass(GradeShader);
    composer.addPass(gradePass);
    smaaPass = new SMAAPass(innerWidth * renderer.getPixelRatio(), innerHeight * renderer.getPixelRatio());
    composer.addPass(smaaPass);
    composer.addPass(new OutputPass());
  } catch (e) { console.warn('Post-processing indisponible, rendu direct.', e); }

  window.__arkDebug = () => ({
    sky: skyMesh ? skyMesh.material.type : null,
    skyScale: skyMesh ? skyMesh.scale.x : null,
    env: !!scene.environment,
    reflector: !!reflector,
    motes: motes ? motes.geometry.attributes.position.count : 0,
    shafts: sunShafts.length,
    passes: composer ? composer.passes.map(p => p.constructor.name + ':' + p.enabled) : null,
    tier: qualityTier,
  });
  window.__arkForceQuality = t => applyQuality(t);
  window.__arkSetDay = t => { dayTime = t; };
  window.__arkSetWeather = w => setWeather(w);
  window.__arkProbe = fn => fn({
    get projectiles() { return projectiles; },
    get enemies() { return enemies; },
    get traps() { return traps; },
    get questState() { return questState; },
    get spec() { return spec; },
    get P() { return P; },
    get player() { return player; },
    get gameState() { return gameState; },
    get pbr() { return Object.keys(pbr); },
    get terrainMaps() { return terrainMesh && terrainMesh.material.map ? terrainMesh.material.map.image.src : null; },
    terrainHeight, playerAttack, openDialogue, show, renderSkills, enterDungeonFloor,
  });
  window.__arkGetState = () => ({ dayTime, weather, stars: !!stars, rain: !!rain, sunElev: sunLight.position.y / 400, lightning });

  await loadPbr();
  buildTerrain();
  buildWater();
  buildStars();
  buildRain();
  buildMotes();
  try {
    const { Reflector } = await import('three/addons/objects/Reflector.js');
    const s = spec.world.size * 1.35;
    reflector = new Reflector(new THREE.PlaneGeometry(s, s), {
      textureWidth: 1024,
      textureHeight: 1024,
      color: 0xb0c4cc,
      clipBias: 0.003,
    });
    reflector.rotation.x = -Math.PI / 2;
    reflector.position.y = 1.02;
    scene.add(reflector);
  } catch (e) { console.warn('Reflexions d eau indisponibles.', e); }
  for (const b of spec.world.biomes) {
    const [cx, cz] = b.center;
    if (b.props === 'forest') { addTrees(Math.round(b.radius * 0.9), cx, cz, b.radius * 0.9, 0x5a4028, b.propColor || '#2f6a2f', 0.8, 1.6); addSunShafts(b); }
    else if (b.props === 'snow') addTrees(Math.round(b.radius * 0.7), cx, cz, b.radius * 0.85, 0x4a4038, 0xd8e0e8, 0.9, 1.7, true);
    else if (b.props === 'rock') addRocks(Math.round(b.radius * 0.5), cx, cz, b.radius * 0.8, b.propColor || '#7a7a82', 0.7, 2.4);
    else if (b.props === 'lava') {
      addRocks(Math.round(b.radius * 0.4), cx, cz, b.radius * 0.8, 0x2a2028, 0.8, 2.8);
      const glow = new THREE.PointLight(0xff5020, 60, b.radius * 1.4);
      glow.position.set(cx, terrainHeight(cx, cz) + 8, cz);
      scene.add(glow);
    } else if (b.props === 'dead') addTrees(Math.round(b.radius * 0.6), cx, cz, b.radius * 0.85, 0x3a3230, 0x4a4038, 0.7, 1.4);
    else if (b.props === 'village') buildVillage(b);
  }
  buildDungeon();
  buildAmbientParticles();
  for (const n of spec.npcs) spawnNpc(n);
  spawnEnemies();
  spawnPickups();
  initQuests();

  P.class = (spec.player && spec.player.class) || 'warrior';
  const classStyle = {
    warrior: { color: 0x4060c0, cape: 0x24347e, weapon: 'sword' },
    mage: { color: 0x5060c8, cape: 0x3a2a7e, weapon: 'staff' },
    ranger: { color: 0x3a7a50, cape: 0x1e4a2e, weapon: 'bow' },
  }[P.class] || { color: 0x4060c0, cape: 0x24347e, weapon: 'sword' };
  player = makeCharacterMesh(classStyle.color, 1, false, classStyle.weapon);
  Object.assign(player.userData, { atkCd: 0, skillCd: 0, swing: 0, bob: 0 });
  addCape(player, classStyle.cape);
  const [px, pz] = spec.startPosition || [0, 0];
  player.position.set(px, terrainHeight(px, pz), pz);
  scene.add(player);
  if (spec.companion && !spec.companion.joinsAfterQuest) spawnCompanion(true);

  if (localStorage.getItem(saveKey())) show('btn-continue', true);
  $('btn-new').onclick = () => { localStorage.removeItem(saveKey()); startGame(false); };
  $('btn-continue').onclick = () => startGame(true);
  $('btn-respawn').onclick = respawn;
  $('btn-keep-playing').onclick = () => { show('victory-screen', false); gameState = 'playing'; };

  clock = new THREE.Clock();
  animate();
}

boot().catch(err => {
  $('game-title').textContent = 'Erreur de chargement';
  $('game-tagline').textContent = String(err);
  console.error(err);
});
