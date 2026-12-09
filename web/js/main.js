import { VERT, SCENE, BOKEH, POST } from './shaders.js';
import { AudioEngine } from './audio.js';
import { Tracker, REGIONS, OVERLAYS } from './tracker.js';
import { Layers, MATERIALS } from './layers.js';

const loader = window.__loader || { step() {}, done() {} };

// ============================================================ GL setup
const canvas = document.getElementById('gl');
const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, powerPreference: 'high-performance', preserveDrawingBuffer: false });
if (!gl) { throw new Error('webgl2'); }
const halfFloat = !!gl.getExtension('EXT_color_buffer_float');

function compile(type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(s);
    console.error(log, src.split('\n').map((l, i) => (i + 1) + ': ' + l).join('\n'));
    throw new Error('shader: ' + log);
  }
  return s;
}
function program(fs) {
  const p = gl.createProgram();
  gl.attachShader(p, compile(gl.VERTEX_SHADER, VERT));
  gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fs));
  gl.bindAttribLocation(p, 0, 'aPos');
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('link: ' + gl.getProgramInfoLog(p));
  const u = {};
  const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < n; i++) {
    const info = gl.getActiveUniform(p, i);
    const name = info.name.replace(/\[0\]$/, '');
    u[name] = { loc: gl.getUniformLocation(p, info.name), type: info.type, size: info.size };
  }
  return { p, u };
}
function setU(P, vals) {
  for (const k in vals) {
    const d = P.u[k];
    if (!d) continue;
    const v = vals[k];
    switch (d.type) {
      case gl.FLOAT: gl.uniform1f(d.loc, v); break;
      case gl.FLOAT_VEC2: gl.uniform2fv(d.loc, v); break;
      case gl.FLOAT_VEC3: gl.uniform3fv(d.loc, v); break;
      case gl.FLOAT_VEC4: gl.uniform4fv(d.loc, v); break;
      default: if (d.size > 1) gl.uniform1iv(d.loc, v); else gl.uniform1i(d.loc, v | 0);
    }
  }
}

const layers = new Layers(gl);
const progScene = program(SCENE);
const progBokeh = program(BOKEH);
const progPost = program(POST);

const vao = gl.createVertexArray();
gl.bindVertexArray(vao);
const vbo = gl.createBuffer();
gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
gl.enableVertexAttribArray(0);
gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

function tex(filter = gl.LINEAR) {
  const t = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 0]));
  return t;
}
function target(w, h) {
  const t = tex();
  if (halfFloat) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
  else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  const fb = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
  gl.clearColor(0, 0, 0, 1);
  gl.clear(gl.COLOR_BUFFER_BIT);
  return { tex: t, fb, w, h };
}
function freeTarget(T) { if (T) { gl.deleteTexture(T.tex); gl.deleteFramebuffer(T.fb); } }

const camTex = tex(), maskTex = tex(), overTex = tex();
const audioTex = tex();
gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);

// ============================================================ engine objects
const audio = new AudioEngine();
const tracker = new Tracker();
const video = document.getElementById('cam');
let hasCam = false;

const QUALITY = [0.45, 0.6, 0.8, 1.0];
let qi = 1;
let W = 0, H = 0, scene = [null, null], bok = null, cur = 0;
function resize() {
  const s = QUALITY[qi];
  W = Math.max(320, Math.round(innerWidth * s));
  H = Math.max(180, Math.round(innerHeight * s));
  canvas.width = W; canvas.height = H;
  freeTarget(scene[0]); freeTarget(scene[1]); freeTarget(bok);
  scene = [target(W, H), target(W, H)];
  bok = target(W >> 1, H >> 1);
  layers.resize(W, H);
}
addEventListener('resize', resize);
resize();

// ============================================================ state
const LV = [0, 0.35, 0.65, 1.0];
const BLENDS = ['normal', 'add', 'subtract', 'multiply', 'screen', 'overlay', 'soft light', 'hard light', 'difference', 'exclusion', 'XOR', 'AND', 'OR', 'lighten', 'darken', 'dodge', 'burn', 'invert below'];
const RFX = ['off', 'blur', 'pixelate', 'RGB glitch', '1-bit dither', 'game boy', 'posterize', 'thermal', 'invert', 'neon edges', 'halftone', 'CRT', 'solid', 'tint', 'VHS', 'soft glow'];

const FX = {};
const KEYFX = {};
function def(code, id, label, variants, level = 0, variant = 0) {
  FX[id] = { id, code, label, variants, level, variant, burst: 0, last: 2 };
  KEYFX[code] = id;
}
def('KeyQ', 'vhs', 'VHS', ['tape', 'worn', 'destroyed']);
def('KeyW', 'glitch', 'DIGITAL GLITCH', ['blocks', 'tear', 'corrupt', 'quantize']);
def('KeyE', 'aberr', 'ABERRATION', ['radial', 'split', 'wobble']);
def('KeyR', 'lens', 'LENS', ['click lenses', 'face focus', 'face + hands', 'tilt-shift', 'loupe', 'jump'], 0, 0);
def('KeyT', 'bokeh', 'BOKEH', ['round', 'blades', 'anamorphic', 'swirly', 'mirror donut', 'soft'], 0);
def('KeyY', 'pixel', 'PIXELATE', ['square', 'scanline', 'chunky']);
def('KeyU', 'poster', 'POSTERIZE', ['dither']);
def('KeyI', 'invert', 'INVERT', ['full', 'on beat', 'solar']);
def('KeyO', 'mirror', 'MIRROR', ['left|right', 'top/bottom', 'quad', 'diagonal']);
def('KeyP', 'kaleido', 'KALEIDOSCOPE', ['3', '4', '6', '8', '12'], 0, 2);
def('KeyA', 'viz', 'FORMS', ['forms', 'forms + fractal', 'fractal mix', 'julia', 'kali', 'apollonian', 'burning ship'], 2, 0);
def('KeyF', 'feedback', 'FEEDBACK', ['trails', 'zoom', 'spin', 'echo hue'], 1);
def('KeyG', 'layer', 'LAYER BLEND', BLENDS, 3);
def('KeyH', 'overlay', 'OVERLAY', OVERLAYS);
def('KeyJ', 'camera', 'CAMERA', ['color', 'mono', 'dim'], 0);
def('KeyK', 'warp', 'HAND WARP', ['swirl', 'bulge', 'ripple']);
def('KeyZ', 'palette', 'PALETTE', ['game boy', 'CGA', 'thermal', 'sepia', 'neon duo', '1-bit', 'amber']);
def('KeyC', 'crt', 'CRT', ['curved', 'flat', 'fishbowl']);
def('KeyV', 'smear', 'DATAMOSH', ['horizontal', 'vertical', 'melt']);
def('KeyB', 'bloom', 'BLOOM', ['glow', 'streak', 'haze'], 1);
def('KeyN', 'noise', 'NOISE', ['grain', 'snow', 'dust'], 1);
def('KeyM', 'strobe', 'STROBE', ['white', 'invert', 'color']);
def('KeyD', 'face3d', 'FACE MESH', MATERIALS, 3, 0);
def('KeyL', 'hand3d', 'HANDS 3D', MATERIALS, 3, 1);

const S = {
  time: 0, speed: 1, hue: 0, hueSpin: 0, objScale: 1,
  explode: 0, stack: { face: [{}], hand: [{}] }, mergeIdx: 0, spread: 1, lenses: [], selLens: -1, mouseT: -1e9, drag: null,
  rot: [0, 0, 0], spin: 1, spinBoost: 0,
  rfx: 0, rfxLevel: 2, rfxBurst: 0, region: 1, regionInv: false, rfxAuto: false,
  fbZoom: 0, fbRot: 0, tunnel: 0,
  kick: 0, strobeRapid: 0, freeze: false,
  auto: true, autoPause: 0,
  hud: true, hudT: 0, showLens: false,
  selected: 'lens',
  chain: 0, lastHit: 0, energy: 0,
  seed: 0,
  faceBlend: 0, handBlend: 0, handsAbove: true, layerGrid: 1, glyphs: true, glyphSeed: 0,
};

const amt = (f) => LV[f.level] + f.burst;

// ============================================================ UI helpers
const $ = (id) => document.getElementById(id);
// no on-screen captions (only the ? help sheet has text): feedback is visual
function toast() {}
function comboBanner() {
  S.kick = 1;
  FX.strobe.burst = Math.max(FX.strobe.burst, 0.55);
  FX.aberr.burst = Math.max(FX.aberr.burst, 1.0);
  FX.glitch.burst = Math.max(FX.glitch.burst, 0.5);
  S.glyphSeed++;
}
function fxLabel(f) { return `${f.label} ${'▮'.repeat(f.level)}${'▯'.repeat(3 - f.level)}  ${f.variants[f.variant] ?? ''}`; }

// ============================================================ actions
function select(id) { S.selected = id; }

function fxTap(f, n, m) {
  select(f.id);
  if (f.id === 'strobe') return strobeTap(f, n, m);
  if (m.shiftKey) { f.level = Math.max(0, f.level - 1); f.burst = 0; toast(fxLabel(f)); return; }
  if (m.altKey) { f.level = Math.min(3, f.level + 1); toast(fxLabel(f)); return; }
  if (n === 1) {
    if (f.level > 0) { f.last = f.level; f.level = 0; } else f.level = f.last || 2;
  } else if (n === 2) {
    f.level = f.last || 2;
    f.variant = (f.variant + 1) % f.variants.length;
  } else if (n === 3) {
    f.level = 3; f.burst = 1.2;
    if (f.id === 'viz') { reseedFractal(); reseedForms(); }
  } else {
    f.level = 3; f.burst = 2; f.variant = (Math.random() * f.variants.length) | 0;
  }
  toast((n >= 3 ? (n >= 4 ? 'OVERDRIVE ' : 'BURST ') : '') + fxLabel(f));
}

function strobeTap(f, n, m) {
  if (m.shiftKey) { f.level = 0; toast('STROBE off'); return; }
  if (n === 1) { f.burst = 1; }
  else if (n === 2) { f.level = f.level ? 0 : 2; f.variant = (f.variant + 1) % 3; toast(f.level ? 'STROBE on beat: ' + f.variants[f.variant] : 'STROBE off'); }
  else if (n === 3) { S.strobeRapid = 2; toast('RAPID STROBE'); }
  else { S.strobeRapid = 3; f.variant = 1; toast('RAPID INVERT STROBE'); }
}


function rfxTap(k, n, m) {
  if (m.shiftKey && k <= 5) k = 10 + k;   // shift+1..5 -> CRT, solid, tint, VHS, soft glow
  if (n === 1) {
    if (S.rfx === k) S.rfx = 0; else { S.rfx = k; if (S.region === 0) S.region = 1; }
  } else if (n === 2) { S.rfx = k; S.rfxLevel = S.rfxLevel % 3 + 1; }
  else if (n === 3) { S.rfx = k; S.regionInv = !S.regionInv; S.rfxBurst = 1; }
  else { S.rfx = k; S.region = (Math.random() * REGIONS.length) | 0; S.rfxBurst = 1.5; }
  toast(S.rfx ? `REGION FX: ${RFX[S.rfx]} ${'▮'.repeat(S.rfxLevel)} @ ${REGIONS[S.region]}${S.regionInv ? ' (inverted)' : ''}` : 'REGION FX off');
}

function regionStep(d, n) {
  S.region = (S.region + d * (n >= 2 ? 3 : 1) + REGIONS.length * 3) % REGIONS.length;
  if (!S.rfx) S.rfx = 7;
  toast(`REGION: ${REGIONS[S.region]} → ${RFX[S.rfx]}`);
}

let tapTimes = [];
function beatHit(n) {
  S.kick = 1;
  FX.strobe.burst = Math.max(FX.strobe.burst, 0.35);
  const now = performance.now() / 1000;
  tapTimes = tapTimes.filter(x => now - x < 2.5);
  tapTimes.push(now);
  if (n === 2) { FX.invert.burst = 1; }
  else if (n === 3) { drop(); }
  else if (n >= 4) {
    if (tapTimes.length >= 4) {
      const iv = []; for (let i = 1; i < tapTimes.length; i++) iv.push(tapTimes[i] - tapTimes[i - 1]);
      const mean = iv.reduce((a, b) => a + b, 0) / iv.length;
      const dev = Math.max(...iv.map(x => Math.abs(x - mean)));
      if (dev < mean * 0.25) { tapBpm = 60 / mean; comboBanner('BEAT LOCK ' + Math.round(tapBpm) + ' BPM'); FX.strobe.level = 1; FX.invert.variant = 1; FX.invert.level = 1; }
    }
  }
}
let tapBpm = 0;

function drop() {
  for (const f of Object.values(FX)) if (f.level > 0 && !['camera', 'layer', 'lens'].includes(f.id)) f.burst = 1.4;
  S.explode = 1; S.kick = 1; S.tunnel = 1; FX.strobe.burst = 1;
  comboBanner('DROP', 'SPACE x3');
}

function randomize(hard) {
  const pool = ['vhs', 'glitch', 'aberr', 'pixel', 'poster', 'invert', 'mirror', 'feedback', 'overlay', 'warp', 'palette', 'crt', 'smear', 'bloom', 'noise'];
  for (const id of pool) {
    const f = FX[id];
    const p = hard ? 0.45 : 0.22;
    f.level = Math.random() < p ? 1 + ((Math.random() * (hard ? 3 : 2)) | 0) : 0;
    f.variant = (Math.random() * f.variants.length) | 0;
  }
  FX.viz.variant = pickVizVariant(); reseedFractal(); reseedForms();
  FX.layer.variant = Math.random() < 0.5 ? 0 : (Math.random() * BLENDS.length) | 0;
  FX.bokeh.variant = (Math.random() * 6) | 0;
  FX.face3d.variant = (Math.random() * MATERIALS.length) | 0;
  FX.hand3d.variant = (Math.random() * MATERIALS.length) | 0;
  S.rfx = Math.random() < 0.4 ? 1 + ((Math.random() * 15) | 0) : 0;
  S.region = 1 + ((Math.random() * (REGIONS.length - 1)) | 0);
  S.hue = Math.random();
  comboBanner(hard ? 'TOTAL CHAOS' : 'SHUFFLE', 'SCENE');
}

function resetFx(full) {
  for (const f of Object.values(FX)) { f.level = 0; f.burst = 0; }
  FX.viz.level = 2; FX.camera.level = 0; FX.layer.level = 3; FX.layer.variant = 0; FX.lens.level = 0; FX.bokeh.level = 0; FX.face3d.level = 3; FX.hand3d.level = 3;
  S.rfx = 0; S.regionInv = false; S.rfxAuto = false; S.hueSpin = 0; S.tunnel = 0; S.freeze = false; S.fbZoom = 0; S.fbRot = 0;
  if (full) { S.stack = { face: [{}], hand: [{}] }; S.spread = 1; S.objScale = 1; S.speed = 1; S.hue = 0; S.spin = 1; S.lenses = []; FX.face3d.variant = 0; FX.hand3d.variant = 1; FX.feedback.level = 1; FX.bloom.level = 1; }
  comboBanner(full ? 'FULL RESET' : 'CLEAN', 'RESET');
}

// presets (F1..F12): tap = load, double tap = save
function snapshot() {
  const fx = {};
  for (const f of Object.values(FX)) fx[f.id] = [f.level, f.variant];
  return { fx, rfx: S.rfx, rfxLevel: S.rfxLevel, region: S.region, regionInv: S.regionInv, hue: S.hue, objScale: S.objScale, speed: S.speed };
}
function loadSnap(s) {
  for (const id in s.fx) if (FX[id]) { FX[id].level = s.fx[id][0]; FX[id].variant = s.fx[id][1]; }
  Object.assign(S, { rfx: s.rfx, rfxLevel: s.rfxLevel, region: s.region, regionInv: s.regionInv, hue: s.hue, objScale: s.objScale, speed: s.speed });
}
function presetTap(i, n) {
  const key = 'vjsaver.preset.' + i;
  if (n >= 2) { localStorage.setItem(key, JSON.stringify(snapshot())); comboBanner('SAVED F' + i, 'PRESET'); return; }
  const raw = localStorage.getItem(key);
  if (raw) { loadSnap(JSON.parse(raw)); comboBanner('F' + i, 'PRESET'); }
  else { randomize(false); toast(`F${i} empty — double-tap F${i} to save`); }
}

function randomHit() {
  const pool = ['glitch', 'aberr', 'vhs', 'smear', 'invert', 'pixel'];
  const f = FX[pool[(Math.random() * pool.length) | 0]];
  f.burst = Math.max(f.burst, 0.9);
  S.kick = 0.7; S.seed = Math.random() * 100;
  toast('HIT ' + f.label);
}

// ============================================================ combos (key sequences)
const COMBOS = [
  { seq: ['KeyQ', 'KeyW', 'KeyE'], name: 'SIGNAL LOSS', fn() { for (const id of ['vhs', 'glitch', 'aberr']) { FX[id].level = 3; FX[id].burst = 1.5; } FX.vhs.variant = 2; FX.noise.burst = 1.5; FX.noise.variant = 1; } },
  { seq: ['KeyR', 'KeyT', 'KeyY'], name: 'FOCUS PULL', fn() { FX.lens.level = 3; FX.lens.variant = 5; FX.bokeh.level = 3; FX.bokeh.burst = 1; FX.bokeh.variant = (FX.bokeh.variant + 1) % 6; lensBurst = 1.5; } },
  { seq: ['KeyA', 'KeyS', 'KeyD', 'KeyF'], name: 'THE DROP', fn() { drop(); FX.mirror.burst = 1; reseedForms(); S.strobeRapid = 1; } },
  { seq: ['KeyZ', 'KeyX', 'KeyC'], name: 'ARCADE MODE', fn() { FX.palette.level = 1; FX.palette.variant = 0; FX.pixel.level = 2; FX.pixel.variant = 0; FX.crt.level = 3; FX.crt.variant = 0; } },
  { seq: ['KeyF', 'KeyG', 'KeyH'], name: 'ECHO CHAMBER', fn() { FX.feedback.level = 3; FX.feedback.variant = 3; FX.layer.variant = 8; FX.overlay.level = 3; FX.overlay.variant = 4; } },
  { seq: ['KeyJ', 'KeyK', 'KeyL'], name: 'MIRROR WORLD', fn() { FX.mirror.level = 1; FX.mirror.variant = 2; FX.kaleido.level = 2; FX.kaleido.variant = 4; FX.face3d.level = 3; FX.face3d.variant = 4; FX.hand3d.variant = 4; } },
  { seq: ['KeyU', 'KeyI', 'KeyO', 'KeyP'], name: 'ACID TRIP', fn() { S.hueSpin = 0.25; FX.feedback.level = 3; FX.feedback.variant = 3; FX.palette.level = 1; FX.palette.variant = 4; FX.invert.level = 0; FX.mirror.level = 0; FX.poster.level = 0; } },
  { seq: ['KeyP', 'KeyO', 'KeyI', 'KeyU'], name: 'CLEAN CUT', fn() { resetFx(false); } },
  { seq: ['KeyV', 'KeyB', 'KeyN', 'KeyM'], name: 'MELTDOWN', fn() { FX.smear.level = 3; FX.smear.variant = 2; FX.smear.burst = 1; FX.bloom.level = 3; FX.noise.level = 2; FX.noise.variant = 1; FX.strobe.level = 2; FX.strobe.variant = 2; } },
  { seq: ['Digit1', 'Digit2', 'Digit3'], name: 'FACE ROULETTE', fn() { S.rfxAuto = !S.rfxAuto; S.region = 1; if (!S.rfx) S.rfx = 7; } },
  { seq: ['ArrowUp', 'ArrowUp', 'ArrowDown', 'ArrowDown'], name: 'HYPERSPACE', fn() { S.tunnel = 3; FX.aberr.burst = 1.5; FX.bloom.burst = 1.5; FX.feedback.level = 3; FX.feedback.variant = 1; } },
  { seq: ['KeyQ', 'KeyA', 'KeyZ'], name: 'TAPE DECK', fn() { FX.vhs.level = 2; FX.vhs.variant = 1; FX.crt.level = 2; FX.crt.variant = 0; FX.noise.level = 2; FX.noise.variant = 0; FX.palette.level = 0; } },
  { seq: ['KeyW', 'KeyA', 'KeyS', 'KeyD'], name: 'SPIN CYCLE', fn() { S.spinBoost = 4; FX.warp.level = 3; FX.warp.variant = 0; } },
  { seq: ['KeyH', 'KeyJ', 'KeyK', 'KeyL'], name: 'HANDS UP', fn() { FX.overlay.level = 3; FX.overlay.variant = 0; FX.warp.level = 2; S.rfx = 7; S.region = 7; FX.lens.level = 2; FX.lens.variant = 4; } },
  { seq: ['Comma', 'Period', 'Comma', 'Period'], name: 'REGION ROULETTE', fn() { S.region = 1 + ((Math.random() * (REGIONS.length - 1)) | 0); S.rfx = 1 + ((Math.random() * 15) | 0); } },
  { seq: ['KeyE', 'KeyW', 'KeyQ'], name: 'REWIND', fn() { FX.vhs.level = 3; FX.vhs.variant = 2; FX.vhs.burst = 2; S.speed = -Math.abs(S.speed); setTimeout(() => { S.speed = Math.abs(S.speed); }, 1800); } },
  { seq: ['KeyM', 'KeyN', 'KeyB', 'KeyV'], name: 'COOL DOWN', fn() { for (const id of ['smear', 'bloom', 'noise', 'strobe', 'glitch']) { FX[id].level = 0; FX[id].burst = 0; } } },
].sort((a, b) => b.seq.length - a.seq.length);

let seqBuf = [];
function checkCombos(code, now) {
  seqBuf.push({ code, t: now });
  seqBuf = seqBuf.filter(e => now - e.t < 2500).slice(-8);
  for (const c of COMBOS) {
    const L = c.seq.length;
    if (seqBuf.length < L) continue;
    const tail = seqBuf.slice(-L);
    let ok = true;
    for (let i = 0; i < L; i++) {
      if (tail[i].code !== c.seq[i]) { ok = false; break; }
      if (i && tail[i].t - tail[i - 1].t > 550) { ok = false; break; }
    }
    if (ok) { c.fn(); comboBanner(c.name); seqBuf = []; S.chain += 3; return true; }
  }
  return false;
}

// ============================================================ keyboard
const hits = {};
const MULTI = 320; // ms window for double / triple taps

function exitSaver() {
  if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.vj) window.webkit.messageHandlers.vj.postMessage('exit');
  else { document.body.classList.add('ended'); if (document.fullscreenElement) document.exitFullscreen(); }
}

function adjustSelected(code, m) {
  if (m.shiftKey) {
    if (code === 'ArrowUp') S.spin = Math.min(8, S.spin * 1.4);
    if (code === 'ArrowDown') S.spin = Math.max(0, S.spin / 1.4 - 0.01);
    if (code === 'ArrowLeft') S.hue = (S.hue + 0.97) % 1;
    if (code === 'ArrowRight') S.hue = (S.hue + 0.03) % 1;
    toast(`SPIN ${S.spin.toFixed(2)}  HUE ${S.hue.toFixed(2)}`);
    return;
  }
  const f = FX[S.selected];
  if (!f) return;
  const L = S.lenses[S.selLens];
  if (f.id === 'lens' && L) {
    if (code === 'ArrowUp') L.mag = Math.min(6, L.mag * 1.12);
    if (code === 'ArrowDown') L.mag = Math.max(1, L.mag / 1.12);
    if (code === 'ArrowRight') L.r = Math.min(0.6, L.r * 1.1);
    if (code === 'ArrowLeft') L.r = Math.max(0.04, L.r / 1.1);
    return;
  }
  if (code === 'ArrowUp') { if (f.level < 3) f.level++; else f.burst = Math.min(2, f.burst + 0.4); }
  if (code === 'ArrowDown') { f.level = Math.max(0, f.level - 1); f.burst = 0; }
  if (code === 'ArrowRight') { f.variant = (f.variant + 1) % f.variants.length; if (!f.level) f.level = 2; }
  if (code === 'ArrowLeft') { f.variant = (f.variant + f.variants.length - 1) % f.variants.length; if (!f.level) f.level = 2; }
  toast('▸ ' + fxLabel(f));
}

function layerKey(code, n, m) {
  const id = KEYFX['Alt+' + code];
  if (id) return fxTap(FX[id], n, { shiftKey: m.shiftKey, altKey: false }), true;
  const step = m.shiftKey ? -1 : 1, nb = 18;
  switch (code) {
    case 'KeyN': S.handBlend = (S.handBlend + step + nb) % nb; if (!FX.hand3d.level) FX.hand3d.level = 2; return true;
    case 'KeyO': S.handsAbove = !S.handsAbove; return true;
    case 'KeyG': S.layerGrid = [1, 1.6, 0.6][([1, 1.6, 0.6].indexOf(S.layerGrid) + 1) % 3]; return true;
    case 'KeyR': rerollMix(m.shiftKey); return true;
    case 'KeyF': stackTap('face', n, m); return true;
    case 'KeyH': stackTap('hand', n, m); return true;
    case 'KeyM': { const k = (S.mergeIdx + step + MERGES.length) % MERGES.length; S.mergeIdx = k; for (const w of ['face', 'hand']) { const st = S.stack[w]; if (st[1]) st[1].blend = MERGES[k]; if (st[2]) st[2].blend = MERGES[(k + 3) % MERGES.length]; } return true; }
    case 'KeyT': { for (const w of ['face', 'hand']) S.stack[w].forEach((c, i) => { if (i) c.mat = (c.mat + step + MATERIALS.length) % MATERIALS.length; }); return true; }
    case 'KeyE': S.spread = [0, 1, 2.2][([0, 1, 2.2].indexOf(S.spread) + 1) % 3]; return true;
    case 'KeyD': lockTap('face'); return true;
    case 'KeyL': lockTap('hands'); return true;
    case 'KeyK': { const on = !(tracker.faceLocked && tracker.handsLocked); for (const w of ['face', 'hands']) if ((w === 'face' ? tracker.faceLocked : tracker.handsLocked) !== on) lockTap(w); return true; }
  }
  return false;
}

// every FX that comes on is layered over the picture so far with a random mix mode,
// so the same keys give different looks each time (⌥R rerolls, ⇧⌥R = all plain)
const MIX_FX = ['mirror', 'kaleido', 'glitch', 'vhs', 'pixel', 'smear', 'bloom', 'palette', 'poster', 'invert', 'noise', 'crt'];
const MIX_POOL = [0, 0, 0, 1, 4, 8, 9, 10, 5, 6, 7, 13, 12, 15, 11];   // plain weighted, then add, screen, difference, exclusion, XOR, overlay, soft/hard light, lighten, OR, dodge, AND
const mixU = new Int32Array(12);
let mixOn = true;
function pickMix() { return mixOn ? MIX_POOL[(Math.random() * MIX_POOL.length) | 0] : 0; }
function rerollMix(plain) { mixOn = !plain; for (const id of MIX_FX) FX[id].mix = pickMix(); }
function mixUniforms() {
  MIX_FX.forEach((id, i) => {
    const f = FX[id], on = f.level > 0 || f.burst > 0.05;
    if (on && !f.wasOn) f.mix = pickMix();          // newly added: new random mix
    f.wasOn = on;
    mixU[i] = f.mix || 0;
  });
  return mixU;
}

// stacked copies of the face / hand model, merged with blend modes (⌥F / ⌥H)
const MERGES = [10, 8, 1, 3, 4, 9, 2, 5, 15];   // XOR, difference, add, multiply, screen, exclusion, subtract, overlay, dodge
function stackTap(w, n, m) {
  const st = S.stack[w], f = FX[w === 'face' ? 'face3d' : 'hand3d'];
  if (!f.level) f.level = 3;
  const extra = () => ({ mat: (Math.random() * MATERIALS.length) | 0, blend: MERGES[(Math.random() * MERGES.length) | 0] });
  if (n >= 2) { for (let i = 1; i < st.length; i++) st[i] = extra(); if (st.length < 2) st.push(extra()); return; }
  if (m.shiftKey) { if (st.length > 1) st.pop(); return; }
  if (st.length >= 3) st.length = 1;
  else st.push({ mat: st.length === 1 ? MATERIALS.indexOf('tron grid') : (f.variant + 3) % MATERIALS.length, blend: MERGES[st.length === 1 ? 0 : 1] });
}

// lock face / hands: freeze the current pose (no more camera for it), it then floats in space
function lockTap(what) {
  const on = tracker.toggleLock(what, performance.now());
  if (on) { S.kick = 1; FX.aberr.burst = Math.max(FX.aberr.burst, 0.6); const f = FX[what === 'face' ? 'face3d' : 'hand3d']; if (!f.level) f.level = 3; }
  else FX.glitch.burst = Math.max(FX.glitch.burst, 0.4);
}

function handleKey(code, n, m) {
  if (m.altKey && layerKey(code, n, m)) return;
  if (KEYFX[code]) return fxTap(FX[KEYFX[code]], n, m);
  if (code === 'KeyS') { if (n >= 2) { layers.reshuffleGlyphs(); S.glyphs = true; S.glyphSeed++; } else S.glyphs = !S.glyphs; return; }
  if (code === 'KeyX') { S.faceBlend = (S.faceBlend + (m.shiftKey ? 17 : 1)) % 18; if (n >= 3) S.faceBlend = (Math.random() * 18) | 0; if (!FX.face3d.level) FX.face3d.level = 3; return; }
  const dm = code.match(/^(?:Digit|Numpad)(\d)$/);
  if (dm) { const d = +dm[1]; return rfxTap(d === 0 ? 10 : d, n, m); }
  const fm = code.match(/^F(\d+)$/);
  if (fm) return presetTap(+fm[1], n);
  switch (code) {
    case 'Space': return beatHit(n);
    case 'Enter': case 'NumpadEnter': return n >= 3 ? randomize(true) : randomize(n === 2);
    case 'Backspace': case 'Delete': return resetFx(n >= 2);
    case 'Tab': S.auto = !S.auto; S.autoPause = 0; return comboBanner('AUTO VJ ' + (S.auto ? 'ON' : 'OFF'), 'MODE');
    case 'ArrowUp': case 'ArrowDown': case 'ArrowLeft': case 'ArrowRight': return adjustSelected(code, m);
    case 'Minus': case 'NumpadSubtract': S.speed = Math.max(0.1, S.speed / 1.25); return toast('SPEED ' + S.speed.toFixed(2));
    case 'Equal': case 'NumpadAdd': S.speed = Math.min(6, S.speed * 1.25); return toast('SPEED ' + S.speed.toFixed(2));
    case 'BracketLeft': S.objScale = Math.max(0.25, S.objScale / 1.15); return;
    case 'BracketRight': S.objScale = Math.min(2.2, S.objScale * 1.15); return;
    case 'Semicolon': S.fbZoom = m.shiftKey ? Math.max(-0.04, S.fbZoom - 0.01) : Math.min(0.08, S.fbZoom + 0.01); if (!FX.feedback.level) FX.feedback.level = 2; return toast('FEEDBACK ZOOM ' + S.fbZoom.toFixed(2));
    case 'Quote': S.fbRot = m.shiftKey ? S.fbRot - 0.01 : S.fbRot + 0.01; if (n >= 2) S.fbRot = 0; if (!FX.feedback.level) FX.feedback.level = 2; return toast('FEEDBACK ROTATE ' + S.fbRot.toFixed(2));
    case 'Comma': return regionStep(-1, n);
    case 'Period': return regionStep(1, n);
    case 'Slash':
      if (m.shiftKey) { $('help').classList.toggle('show'); return; }
      if (n >= 2) { S.region = 0; return toast('REGION: whole frame'); }
      S.regionInv = !S.regionInv; return toast('REGION ' + (S.regionInv ? 'INVERTED' : 'normal'));
    case 'Backquote': S.showLens = !S.showLens; return;
    case 'Backslash': qi = (qi + 1) % QUALITY.length; resize(); return toast('RENDER SCALE ' + QUALITY[qi]);
    case 'CapsLock': S.freeze = !S.freeze; return toast(S.freeze ? 'FREEZE' : 'UNFREEZE');
    case 'ShiftLeft': case 'ShiftRight': FX.aberr.burst = Math.max(FX.aberr.burst, 0.35); return;
    case 'ControlLeft': case 'ControlRight': FX.glitch.burst = Math.max(FX.glitch.burst, 0.4); return;
    case 'AltLeft': case 'AltRight': FX.smear.burst = Math.max(FX.smear.burst, 0.4); return;
    case 'MetaLeft': case 'MetaRight': FX.invert.burst = Math.max(FX.invert.burst, 0.3); return;
    case 'Home': S.hue = 0; return toast('HUE RESET');
    case 'End': S.lenses = []; S.selLens = -1; return;
    case 'PageUp': audio.sensitivity = Math.min(3, audio.sensitivity * 1.25); return toast('BEAT SENSITIVITY ' + audio.sensitivity.toFixed(2));
    case 'PageDown': audio.sensitivity = Math.max(0.3, audio.sensitivity / 1.25); return toast('BEAT SENSITIVITY ' + audio.sensitivity.toFixed(2));
  }
  randomHit();
}

addEventListener('keydown', (e) => {
  e.preventDefault();
  e.stopPropagation();
  audio.resume();
  if (e.code === 'Escape' || e.key === 'Escape') return exitSaver();
  const now = e.timeStamp || performance.now();   // event time, so slow frames don't break multi-tap timing
  S.hudT = now;
  S.autoPause = performance.now() + 20000;   // manual play pauses auto VJ for 20 s
  if (e.repeat) {
    const id = (e.altKey && KEYFX['Alt+' + e.code]) || KEYFX[e.code];
    if (id) { FX[id].burst = Math.min(1.6, FX[id].burst + 0.1); if (!FX[id].level) FX[id].level = 1; }
    else if (e.code.startsWith('Arrow')) adjustSelected(e.code, e);
    else if (e.code === 'Space') S.kick = 1;
    return;
  }
  let h = hits[e.code];
  if (h && now - h.last < MULTI) h.count++; else h = hits[e.code] = { count: 1, last: now };
  h.last = now;
  // fighting-game style hit chain
  S.chain = now - S.lastHit < 650 ? S.chain + 1 : 1;
  S.lastHit = now;
  handleKey(e.code, h.count, e);
  checkCombos(e.code, now);
}, true);
addEventListener('keyup', (e) => e.preventDefault(), true);
addEventListener('contextmenu', (e) => e.preventDefault());
// ---- mouse: click to drop thick magnifier lenses (max 4), drag to move, wheel to tune,
// double-click / right-click removes. Cursor shows only while the mouse moves.
const MAXL = 4;
function mouseUv(e) { return [e.clientX / innerWidth, 1 - e.clientY / innerHeight]; }
function lensAt(u) {
  const asp = innerWidth / innerHeight;
  let best = -1, bd = 1e9;
  S.lenses.forEach((L, i) => { const d = Math.hypot((u[0] - L.x) * asp, u[1] - L.y) / L.r; if (d < 1.05 && d < bd) { bd = d; best = i; } });
  return best;
}
function wakeMouse() { S.mouseT = performance.now(); document.body.style.cursor = 'crosshair'; }
addEventListener('mousemove', (e) => {
  wakeMouse();
  if (S.drag) { const u = mouseUv(e); const L = S.lenses[S.drag.i]; if (L) { L.x = u[0] - S.drag.dx; L.y = u[1] - S.drag.dy; } }
});
addEventListener('mousedown', (e) => {
  audio.resume();
  wakeMouse();
  if (!window.webkit?.messageHandlers?.vj && !document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => {});
  const u = mouseUv(e);
  let i = lensAt(u);
  if (e.button === 2) { if (i >= 0) { S.lenses.splice(i, 1); S.selLens = -1; } return; }
  if (i < 0) {
    if (S.lenses.length >= MAXL) S.lenses.shift();
    const k = S.lenses.length;
    S.lenses.push({ x: u[0], y: u[1], r: 0.15, mag: 2.2, dist: 0.55, ca: 1.0, rim: 1.2, pulse: 1, band: ['bass', 'mid', 'high', 'full'][k % 4], born: performance.now() / 1000 });
    i = S.lenses.length - 1;
    FX.lens.level = Math.max(FX.lens.level, 2); FX.lens.variant = 0;
  }
  S.selLens = i; select('lens');
  const L = S.lenses[i];
  S.drag = { i, dx: u[0] - L.x, dy: u[1] - L.y };
});
addEventListener('mouseup', () => { S.drag = null; });
addEventListener('dblclick', (e) => { const i = lensAt(mouseUv(e)); if (i >= 0) { S.lenses.splice(i, 1); S.selLens = -1; } });
addEventListener('wheel', (e) => {
  e.preventDefault();
  wakeMouse();
  let i = lensAt(mouseUv(e));
  if (i < 0) i = S.selLens;
  const L = S.lenses[i];
  if (!L) return;
  S.selLens = i;
  const k = Math.exp(-e.deltaY * 0.0025);
  if (e.shiftKey || e.ctrlKey) L.r = Math.min(0.6, Math.max(0.04, L.r * k));
  else if (e.altKey) L.dist = Math.min(2, Math.max(-1.5, L.dist + (k - 1) * 2));
  else if (e.metaKey) L.pulse = Math.min(3, Math.max(0, L.pulse * k));
  else L.mag = Math.min(6, Math.max(1, L.mag * k));
}, { passive: false });

// ============================================================ beats -> auto VJ, lens envelopes, region roulette
let lastBass = 0;
const lensEnv = [{ t: -9 }, { t: -9 }, { t: -9 }, { t: -9 }];
let lensBurst = 0, jumpIdx = [0, 3, 6, 9], lensToggle = [0, 0, 0, 0];
function lensBeat(i) { lensEnv[i].t = S.realT; lensToggle[i] ^= 1; jumpIdx[i]++; }

audio.onBeat((band, count) => {
  const L = FX.lens.variant;
  if (band === 'bass') {
    lastBass = S.realT;
    S.kick = Math.max(S.kick, 0.6);
    lensBeat(0);
    // models flare on the kick, colours step every bar
    FX.face3d.burst = Math.max(FX.face3d.burst, 0.3); FX.hand3d.burst = Math.max(FX.hand3d.burst, 0.25);
    if (count % 8 === 0) S.hue = (S.hue + 0.05) % 1;
    if (L === 5) { lensBeat(count % 3); }
    if (S.rfxAuto && count % 2 === 0) S.rfx = 1 + (count / 2 | 0) % 15;
    if (count % 4 === 0) S.glyphSeed++;
    autoStep(count);
  }
  if (band === 'mid') { lensBeat(1); FX.hand3d.burst = Math.max(FX.hand3d.burst, 0.3); }
  if (band === 'high' && count % 2 === 0) lensBeat(2);
  if (band === 'full' && count % 2 === 0) lensBeat(3);
});

let virtualBeat = 0, vbCount = 0;
function autoStep(n) {
  if (!S.auto || performance.now() < S.autoPause) return;
  const pool = ['vhs', 'glitch', 'aberr', 'pixel', 'invert', 'mirror', 'feedback', 'overlay', 'warp', 'palette', 'crt', 'smear', 'bloom', 'noise', 'poster'];
  const active = pool.filter(id => FX[id].level > 0);
  if (n % 4 === 0 && Math.random() < 0.55) {
    if (active.length > 4 || (active.length && Math.random() < 0.35)) { const f = FX[active[(Math.random() * active.length) | 0]]; f.level = 0; }
    else { const f = FX[pool[(Math.random() * pool.length) | 0]]; f.level = 1 + ((Math.random() * 3) | 0); f.variant = (Math.random() * f.variants.length) | 0; }
  }
  if (Math.random() < 0.12) { const f = FX[['glitch', 'aberr', 'vhs', 'smear', 'invert'][(Math.random() * 5) | 0]]; f.burst = 0.8; }
  if (n % 8 === 0 && Math.random() < 0.35) { S.rfx = Math.random() < 0.3 ? 0 : 1 + ((Math.random() * 15) | 0); S.region = 1 + ((Math.random() * (REGIONS.length - 1)) | 0); }
  if (n % 32 === 0) FX.bokeh.variant = (Math.random() * 6) | 0;
  if (n % 32 === 0) reseedFractal();
  if (n % 16 === 0) reseedForms();
  if (n % 64 === 0 && Math.random() < 0.5) FX.viz.variant = pickVizVariant();
  if (n % 12 === 0 && Math.random() < 0.3) FX.layer.variant = Math.random() < 0.5 ? 0 : [1, 4, 8, 9, 13, 10][(Math.random() * 6) | 0];
  if (n % 64 === 0) S.hue = Math.random();
  if (n % 8 === 4 && Math.random() < 0.3) { const a = MIX_FX.filter(id => FX[id].level); if (a.length) FX[a[(Math.random() * a.length) | 0]].mix = pickMix(); }
  if (n % 16 === 8 && Math.random() < 0.4) { const f = FX[Math.random() < 0.5 ? 'face3d' : 'hand3d']; f.variant = (Math.random() * MATERIALS.length) | 0; if (Math.random() < 0.3) S[f.id === 'face3d' ? 'faceBlend' : 'handBlend'] = [0, 1, 4, 8, 9, 10][(Math.random() * 6) | 0]; }
}

tracker.onPinch = (i) => { beatHit(1); FX.glitch.burst = Math.max(FX.glitch.burst, 0.6); toast('PINCH ' + (i ? 'R' : 'L')); };

// ============================================================ fractal layers
// each layer: [kind 0..3, seed 0..1, zoom, spin]; variant 0 mixes kinds, 1..4 pins one kind
const frac = new Float32Array(12);
let fracVar = -1;
function reseedFractal() {
  const v = FX.viz.variant;
  const base = (Math.random() * 4) | 0;
  for (let i = 0; i < 3; i++) {
    frac[i * 4] = v >= 3 ? v - 3 : (base + i + (Math.random() < 0.4 ? 1 : 0)) % 4;
    frac[i * 4 + 1] = Math.random();
    frac[i * 4 + 2] = (0.55 + Math.random() * 0.6) * (1 + i * 0.55);
    frac[i * 4 + 3] = (Math.random() - 0.5) * 0.12 * (i + 1);
  }
}
const pickVizVariant = () => [0, 0, 0, 0, 1, 1, 2, 3, 4, 5, 6][(Math.random() * 11) | 0];

// forms: a few big/small geometric shapes (2D outlines, fills, concentric echoes, wire 3D solids)
const FORM_TYPES = [0, 1, 1, 2, 2, 3, 4, 4, 5, 6, 7, 8, 8, 9, 9];
let forms = [];
const foA = new Float32Array(32), foB = new Float32Array(32);
function reseedForms() {
  const n = 3 + ((Math.random() * 4) | 0);
  const hero = FORM_TYPES[(Math.random() * FORM_TYPES.length) | 0];
  forms = [];
  for (let i = 0; i < n; i++) {
    const big = i === 0;
    const a = Math.random() * 6.283, rr = big ? 0 : 0.25 + Math.random() * 0.45;
    forms.push({
      type: big ? hero : FORM_TYPES[(Math.random() * FORM_TYPES.length) | 0],
      x: Math.cos(a) * rr * 1.4, y: Math.sin(a) * rr * 0.8,
      size: big ? 0.22 + Math.random() * 0.14 : 0.04 + Math.random() * 0.1,
      rot: Math.random() * 6.283, spin: (Math.random() - 0.5) * (big ? 0.3 : 0.8),
      drift: big ? 0.02 : 0.05 + Math.random() * 0.08, ph: Math.random() * 6.283, sp: 0.1 + Math.random() * 0.25,
      hue: Math.random() < 0.6 ? 0 : Math.random(), style: Math.random() < 0.5 ? 0 : Math.random() < 0.5 ? 1 : 2,
      band: (Math.random() * 3) | 0,
    });
  }
}
reseedForms();
function formsU(t) {
  forms.forEach((f, i) => {
    foA.set([f.x + Math.sin(t * f.sp + f.ph) * f.drift, f.y + Math.cos(t * f.sp * 0.8 + f.ph) * f.drift * 0.7,
      f.size * (1 + 0.12 * S.kick), f.rot + t * f.spin], i * 4);
    foB.set([f.type, f.hue, f.style, f.band], i * 4);
  });
  return [foA, foB];
}

function fracU() {
  if (FX.viz.variant !== fracVar) { fracVar = FX.viz.variant; reseedFractal(); }
  return frac;
}

// ============================================================ lens layout (obsFxLens port)
const lensU = new Float32Array(64);
function envFocus(i, rest) {
  const dt = S.realT - lensEnv[i].t;
  const atk = 0.035, hold = 0.07, fade = 0.32;
  let f;
  if (dt < 0) f = 0; else if (dt < atk) f = dt / atk; else if (dt < atk + hold) f = 1; else f = Math.exp(-(dt - atk - hold) / fade);
  return Math.min(1, rest + (1 - rest) * Math.max(f, lensBurst));
}
function setLens(i, o) {
  const b = i * 16;
  lensU.set([o.x, o.y, o.r, o.feather ?? 0.35, o.aspect ?? 1, o.angle ?? 0, o.shape ?? 1, o.mode ?? 1, o.focus, o.mag ?? 1, o.dist ?? 0, o.ca ?? 0, o.rim ?? 0, o.hue ?? i * 0.25, 0, 0], b);
}
function updateLenses(t) {
  lensU.fill(0);
  const f = FX.lens;
  if (!f.level) return;
  const lv = amt(f);
  const face = tracker.faceInfo();
  const hand = (k) => { const h = tracker.handInfo(k); return h[3] ? { x: h[0], y: h[1], r: Math.max(0.06, tracker.handSize(k) * 0.75), p: h[2] } : null; };
  const orbit = (k, rad = 0.26) => { const a = jumpIdx[k] * 2.39996; return { x: 0.5 + Math.cos(a) * rad * H / W, y: 0.5 + Math.sin(a) * rad }; };
  const center = face || { x: 0.5, y: 0.5, r: 0.24, ang: 0 };
  const L = f.variant - 1;
  if (L === -1) {
    S.lenses.forEach((U, i) => {
      const lv = audio.level[U.band] || 0, fl = audio.flash[U.band] || 0;
      const pr = U.pulse * (0.6 + 0.4 * Math.min(1, lv));
      const sel = i === S.selLens && performance.now() - S.mouseT < 2500;
      setLens(i, { x: U.x, y: U.y, r: U.r * (1 + 0.14 * pr * fl + 0.05 * S.kick), feather: 0.05, focus: 1, mag: U.mag * (1 + 0.22 * pr * fl), dist: U.dist, ca: U.ca * (1 + fl * 0.5), rim: U.rim + (sel ? 0.6 : 0), hue: i * 0.25 });
    });
  } else if (L === 0) {
    setLens(0, { x: center.x, y: center.y, r: center.r * (1 + 0.15 * S.kick), aspect: 0.8, angle: center.ang || 0, focus: envFocus(0, 0.35), rim: 0.3 * lv, ca: 0.4 });
  } else if (L === 1) {
    setLens(0, { x: center.x, y: center.y, r: center.r, aspect: 0.8, angle: center.ang || 0, focus: envFocus(0, 0.3), rim: 0.25 });
    for (let k = 0; k < 2; k++) {
      const h = hand(k);
      if (h) setLens(1 + k, { x: h.x, y: h.y, r: h.r, focus: envFocus(1 + k, 0.2 + 0.6 * h.p), mag: 1 + 0.6 * h.p, dist: -0.3 * h.p, ca: 0.8, rim: 0.4 });
    }
    const o = orbit(3, 0.32);
    setLens(3, { x: o.x, y: o.y, r: 0.1 + 0.05 * S.kick, focus: envFocus(3, 0.0), rim: 0.5 * lv, mag: 1.2 });
  } else if (L === 2) {
    setLens(0, { x: 0.5, y: center.y, r: 0.08 + 0.08 * envFocus(0, 0), shape: 2, angle: Math.sin(t * 0.21) * 0.5, focus: envFocus(0, 0.45), feather: 0.6 });
  } else if (L === 3) {
    setLens(0, { x: center.x, y: center.y, r: center.r * 0.9, focus: envFocus(0, 0.6), mag: 1.15 + 0.25 * envFocus(0, 0), dist: -0.2, ca: 1, rim: 0.6 });
    for (let k = 0; k < 2; k++) {
      const h = hand(k) || { ...orbit(1 + k, 0.3), r: 0.12, p: 0.3 };
      setLens(1 + k, { x: h.x, y: h.y, r: h.r * 1.1, focus: 1, mag: 1.5 + 1.2 * h.p + 0.3 * envFocus(1 + k, 0), dist: -0.6, ca: 1.5, rim: 1, mode: 1 });
    }
  } else {
    for (let k = 0; k < 3; k++) {
      const o = orbit(k, 0.22 + 0.06 * k);
      setLens(k, { x: o.x, y: o.y, r: 0.13 + 0.04 * k, focus: lensToggle[k] ? envFocus(k, 0.85) : envFocus(k, 0.05), rim: 0.4, ca: 0.6, mode: k === 2 ? -1 : 1 });
    }
  }
}

// ============================================================ camera / mic start
async function startCamera() {
  try {
    const st = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' } });
    video.srcObject = st;
    await video.play();
    hasCam = true;
    loader.step('camera');
    tracker.init();
  } catch (e) {
    console.warn('no camera', e);
    tracker.status = 'no camera';
    loader.step('camera'); loader.step('models');
  }
}
tracker.onProgress = (k) => loader.step(k);
startCamera();
audio.start().then(() => loader.step('mic'));

// ============================================================ help sheet (the only text on screen)
const keyLabel = (c) => c.replace('Alt+', '⌥').replace('Key', '');
function renderHud(now, fps) {
  const st = $('helpStats');
  if (st && $('help').classList.contains('show')) {
    const on = Object.values(FX).filter(f => f.level).map(f => `${f.label.toLowerCase()} (${f.variants[f.variant]})`).join(' · ');
    st.textContent = `${fps | 0} fps · ${audio.ok ? 'mic' : 'synth beat'}${audio.bpm ? ' ' + audio.bpm + ' bpm' : ''} · ${tracker.status} · ${S.auto ? 'auto VJ' : 'manual'} · lenses ${S.lenses.length} · face blend ${BLENDS[S.faceBlend]} · hand blend ${BLENDS[S.handBlend]} · on: ${on}`;
  }
}
// help sheet
$('help').innerHTML = `<h1>VJ SAVER — keys</h1><p>ESC is the only way out. Tap = on/off · double tap = next variant · triple = burst · 4+ = overdrive · hold = ramp up · ⇧ = lower · ⌥ = raise</p>
<div class="cols">${Object.values(FX).map(f => `<div><kbd>${keyLabel(f.code)}</kbd>${f.label} <em>${f.variants.slice(0, 5).join(' / ')}${f.variants.length > 5 ? '…' : ''}</em></div>`).join('')}
<div><kbd>S</kbd>symbols on/off · 2× new symbols <kbd>X</kbd>face blend mode (⇧ back · 3× random)</div>
<div><kbd>CLICK</kbd>drop a thick magnifier lens (max 4) · drag to move · wheel = magnification · ⇧wheel = size · ⌥wheel = fisheye · ⌘wheel = pulse · double/right-click removes · <kbd>End</kbd> clears · with R selected: ↑↓ magnification ←→ size</div>
<div><kbd>1-0</kbd>REGION FX (blur, pixel, RGB glitch, dither, game boy, posterize, thermal, invert, neon edges, halftone) · ⇧1-5: CRT, solid, tint, VHS, glow</div>
<div><kbd>, .</kbd>region (face, skin, eyes, mouth, eye bar, hands…) · <kbd>/</kbd> invert region</div>
<div><kbd>SPACE</kbd>beat hit · 2× invert · 3× DROP · 4 even taps = BEAT LOCK</div>
<div><kbd>⏎</kbd>shuffle · 2× chaos <kbd>⌫</kbd> clean · 2× full reset <kbd>TAB</kbd> auto VJ</div>
<div><kbd>←→↑↓</kbd>tune selected FX · ⇧ arrows: spin / hue</div>
<div><kbd>- =</kbd>speed <kbd>[ ]</kbd>forms / fractal zoom · A 3× = new random forms + fractal <kbd>; '</kbd>feedback zoom / rotate</div>
<div><kbd>⌥N</kbd>hand layer blend mode (18, ⇧ back) <kbd>⌥O</kbd>hands above/below face</div>
<div><kbd>⌥G</kbd>grid density · <kbd>⌥R</kbd> new random mix modes for the FX stack (each FX is layered over the one before; ⇧⌥R = plain)</div>
<div><kbd>⌥F</kbd>/<kbd>⌥H</kbd> face / hand layers 1→2→3 stacked copies (⇧ remove · 2× random materials + merges) · <kbd>⌥M</kbd> merge mode (XOR, difference, add, multiply, screen, exclusion, subtract, overlay, dodge) · <kbd>⌥T</kbd> material of the copies · <kbd>⌥E</kbd> spread between copies</div>
<div><kbd>⌥D</kbd>lock face · <kbd>⌥L</kbd>lock hands · <kbd>⌥K</kbd>lock / unlock both: the model stops following the camera and floats in space</div>
<div><kbd>F1-F12</kbd>preset · 2× save <kbd>\`</kbd>lens outlines <kbd>\\</kbd>render scale <kbd>⇪</kbd>freeze</div>
<div><kbd>PgUp/Dn</kbd>beat sensitivity <kbd>Home</kbd>hue reset · any other key = random hit · pinch fingers = hit</div>
</div><h2>Combos (fast sequences)</h2><div class="cols">${COMBOS.map(c => `<div><kbd>${c.seq.map(s => s.replace(/Key|Digit/, '').replace('Arrow', '').replace('Comma', ',').replace('Period', '.')).join(' ')}</kbd>${c.name}</div>`).join('')}</div><p id="helpStats" class="stats"></p>`;

// ============================================================ main loop
let lastT = performance.now() / 1000, fps = 60, hudTick = 0, firstFrame = false;
const fxCol = [0, 0, 0];

function frame(nowMs) {
  requestAnimationFrame(frame);
  const t = nowMs / 1000;
  const dt = Math.min(0.1, Math.max(0.001, t - lastT));
  lastT = t;
  S.realT = t;
  fps += (1 / dt - fps) * 0.05;
  S.time += dt * S.speed * (1 + S.spinBoost * 0.3);

  audio.update(t, dt);
  // virtual beat when the room is quiet, so auto VJ keeps going
  if (t - lastBass > 2 && t - virtualBeat > 0.5) { virtualBeat = t; vbCount++; lensBeat(0); if (vbCount % 2 === 0) lensBeat(3); autoStep(vbCount); }

  // decay
  const k = Math.exp(-dt * 1.6);
  for (const f of Object.values(FX)) f.burst *= k;
  S.kick *= Math.exp(-dt * 3.5);
  S.explode *= Math.exp(-dt * 2.5);
  if (performance.now() - S.mouseT > 2500 && document.body.style.cursor !== 'none') document.body.style.cursor = 'none';
  S.tunnel *= Math.exp(-dt * 0.9);
  S.spinBoost *= Math.exp(-dt * 0.5);
  S.rfxBurst *= k;
  lensBurst *= Math.exp(-dt * 2);
  S.strobeRapid = Math.max(0, S.strobeRapid - dt);
  S.hue = (S.hue + S.hueSpin * dt + 1) % 1;
  // smoothed sound: quick-ish rise, slow fall, so things breathe instead of flicker
  const sm = S.snd || (S.snd = { bass: 0, mid: 0, high: 0 });
  for (const k of ['bass', 'mid', 'high']) { const v = audio.level[k] || 0; sm[k] += (v - sm[k]) * (1 - Math.exp(-dt * (v > sm[k] ? 7 : 2.2))); }
  const bass = sm.bass, mid = sm.mid, high = sm.high;
  S.energy = Math.min(1, (performance.now() - S.lastHit < 1500 ? S.chain : 0) / 24);

  const sp = S.spin * dt * (1 + S.spinBoost) * Math.sign(S.speed || 1);
  S.rot[0] += sp * (0.31 + bass * 0.6);
  S.rot[1] += sp * (0.47 + mid * 0.4);
  S.rot[2] += sp * 0.13;
  for (let i = 0; i < 3; i++) if (!Number.isFinite(S.rot[i])) S.rot[i] = 0; else S.rot[i] %= 6283.1853;

  // tracking
  const camAsp = hasCam && video.videoWidth ? video.videoWidth / video.videoHeight : 16 / 9;
  tracker.setView(W / H, camAsp);
  const regionNeedsFace = [1, 2, 3, 4, 5, 6, 8].includes(S.region);
  const ovl = FX.overlay.level ? FX.overlay.variant : -1;
  const lensNeedsFace = FX.lens.level && [1, 2, 3, 4].includes(FX.lens.variant);
  tracker.update(video, nowMs, {
    face: (S.rfx && regionNeedsFace) || (ovl >= 1) || lensNeedsFace || FX.face3d.level > 0,
    hands: true,
  });
  tracker.applyLocks(nowMs);
  if (S.rfx) {
    tracker.drawMask(S.region, 1);
    gl.bindTexture(gl.TEXTURE_2D, maskTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, tracker.mask);
  }
  if (ovl >= 0) {
    tracker.drawOverlay(ovl, W >> 1, H >> 1, S.time, S.hue);
    gl.bindTexture(gl.TEXTURE_2D, overTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, tracker.over);
  }
  if (hasCam && video.readyState >= 2) {
    gl.bindTexture(gl.TEXTURE_2D, camTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
  }
  gl.bindTexture(gl.TEXTURE_2D, audioTex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, 512, 2, 0, gl.RED, gl.UNSIGNED_BYTE, audio.tex);

  updateLenses(t);
  const hA = tracker.handInfo(0), hB = tracker.handInfo(1);
  const hc = [(S.hue + 0.5) % 1, 1, 0.6];
  const c = hsl2rgb(hc[0], 1, 0.6); fxCol[0] = c[0]; fxCol[1] = c[1]; fxCol[2] = c[2];

  // ---------------- pass 0: tracked 3D layers
  const faceOn = FX.face3d.level > 0, handOn = FX.hand3d.level > 0;
  if (faceOn || handOn) {
    layers.render(tracker, {
      face: { on: faceOn, mat: FX.face3d.variant, glow: FX.face3d.burst, grid: S.layerGrid, stack: S.stack.face, spread: S.spread },
      hand: { on: handOn, mat: FX.hand3d.variant, glow: FX.hand3d.burst, grid: S.layerGrid, stack: S.stack.hand, spread: S.spread },
      hue: S.hue, time: S.time, bass, kick: S.kick, camTex, camAsp, hasCam,
      seed: S.glyphSeed, symbols: S.glyphs,
    });
  }
  gl.bindVertexArray(vao);

  // ---------------- pass 1: scene
  const fb = FX.feedback;
  const fbA = fb.level ? Math.min(0.97, 0.6 + 0.37 * Math.min(1, amt(fb))) : Math.min(0.95, fb.burst * 0.9);
  const fbV = fb.variant;
  const src = scene[cur], dst = scene[1 - cur];
  gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fb);
  gl.viewport(0, 0, W, H);
  gl.useProgram(progScene.p);
  bindTex(0, camTex); bindTex(1, src.tex); bindTex(2, audioTex); bindTex(3, maskTex); bindTex(4, overTex);
  bindTex(5, layers.face.tex); bindTex(6, layers.hand.tex);
  bindTex(7, layers.faceT[1].tex); bindTex(8, layers.faceT[2].tex); bindTex(9, layers.handT[1].tex); bindTex(10, layers.handT[2].tex);
  setU(progScene, {
    uCam: 0, uPrev: 1, uAudio: 2, uMask: 3, uOver: 4, uFaceL: 5, uHandL: 6, uFaceL2: 7, uFaceL3: 8, uHandL2: 9, uHandL3: 10,
    uFaceN: S.stack.face.length, uHandN: S.stack.hand.length,
    uFaceM2: S.stack.face[1]?.blend ?? 0, uFaceM3: S.stack.face[2]?.blend ?? 0, uHandM2: S.stack.hand[1]?.blend ?? 0, uHandM3: S.stack.hand[2]?.blend ?? 0,
    uFaceOp: faceOn ? Math.min(1, amt(FX.face3d) + 0.25) : 0, uHandOp: handOn ? Math.min(1, amt(FX.hand3d) + 0.25) : 0,
    uFaceBlend: S.faceBlend, uHandBlend: S.handBlend, uHandsAbove: S.handsAbove ? 1 : 0,
    uRes: [W, H], uTime: S.time,
    uCamAspect: camAsp, uHasCam: hasCam ? 1 : 0, uCamOn: LV[FX.camera.level], uCamMode: FX.camera.variant,
    uRFx: S.rfx, uRAmt: [0, 14, 32, 64][S.rfxLevel] * (1 + S.rfxBurst), uRStr: 1, uRInv: S.regionInv ? 1 : 0, uFxCol: fxCol,
    uHandA: hA, uHandB: hB, uWarp: amt(FX.warp), uWarpMode: FX.warp.variant,
    uObjScale: S.objScale * (1 + S.explode * 0.5),
    ...(() => { const [a, b] = formsU(S.time); const v = FX.viz.variant, on = FX.viz.level > 0 || FX.viz.burst > 0.05; return { uFo: a, uFoB: b, uFoN: on && v <= 1 ? forms.length : 0, uFoAmt: Math.min(1.2, amt(FX.viz) * 0.8 + FX.viz.burst * 0.5) }; })(),
    uViz: FX.viz.level && FX.viz.variant >= 1 ? 1 : 0, uVizAmt: Math.min(1.2, amt(FX.viz) * 0.8 + FX.viz.burst * 0.6) * (FX.viz.variant === 1 ? 0.45 : 0.8), uFrL: fracU(), uFrN: FX.viz.variant === 1 ? 1 : FX.viz.level >= 3 ? 3 : FX.viz.level === 2 ? 2 : 1,
    uBlend: FX.layer.variant, uLayerOp: Math.min(1, amt(FX.layer)),
    uFb: S.freeze ? 1 : fbA, uFbZoom: S.freeze ? 1 : 1 + S.fbZoom + S.tunnel * 0.05 + (fbV === 1 ? 0.025 : fbV === 2 ? 0.006 : fbV === 3 ? 0.012 : 0),
    uFbRot: S.fbRot + (fbV === 2 ? 0.025 : 0), uFbMode: fbV,
    uBass: bass, uMid: mid, uHigh: high, uLevel: audio.level.full, uKick: S.kick, uHue: S.hue,
    uOverOp: ovl >= 0 ? Math.min(1, amt(FX.overlay) + 0.2) : 0,
  });
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  cur = 1 - cur;
  const sceneTex = dst.tex;

  // ---------------- pass 2: bokeh (half res)
  const lensOn = FX.lens.level > 0;
  const lensCommon = {
    uRes: [W, H], uTime: S.time, uL: lensU,
    uMaxCoc: H * (0.006 + 0.014 * Math.min(1.6, amt(FX.bokeh))) * (0.6 + 0.4 * Math.min(1, amt(FX.lens))),
    uBgDefocus: FX.lens.variant === 0 ? 0.25 * Math.min(1, amt(FX.bokeh)) : 0.55 + 0.45 * Math.min(1, LV[FX.lens.level]),
    uShowLens: S.showLens || (FX.lens.variant === 0 && performance.now() - S.mouseT < 2500) ? 1 : 0,
  };
  if (lensOn) {
    gl.bindFramebuffer(gl.FRAMEBUFFER, bok.fb);
    gl.viewport(0, 0, bok.w, bok.h);
    gl.useProgram(progBokeh.p);
    bindTex(0, sceneTex);
    setU(progBokeh, {
      ...lensCommon, uSrc: 0,
      uBokehShape: FX.bokeh.variant, uBlades: 6, uBladeRot: S.time * 0.3, uShapeAmt: 0.8,
      uHighlight: 0.35 + 0.5 * Math.min(1, amt(FX.bokeh)) + bass * 0.3, uHighlightThr: 0.55,
    });
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  // ---------------- pass 3: post
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.viewport(0, 0, W, H);
  gl.useProgram(progPost.p);
  bindTex(0, sceneTex); bindTex(1, bok.tex);
  const e = S.energy;
  const kal = FX.kaleido;
  const strobeBeat = FX.strobe.level ? LV[FX.strobe.level] * audio.flash.bass * (audio.flash.bass > 0.6 ? 1 : 0) : 0;
  const rapid = S.strobeRapid > 0 ? ((t * 16) % 1 < 0.5 ? 1 : 0) : 0;
  const invBeat = FX.invert.variant === 1 ? (audio.flash.bass > 0.5 ? 1 : 0) * LV[FX.invert.level] : LV[FX.invert.level];
  setU(progPost, {
    ...lensCommon, uScene: 0, uBokeh: 1, uLensOn: lensOn ? 1 : 0,
    uCrt: amt(FX.crt), uCrtMode: FX.crt.variant,
    uMix: mixUniforms(),
    uMirror: FX.mirror.level ? FX.mirror.variant + 1 : 0,
    uKal: kal.level || kal.burst > 0.05 ? Math.max(0.7, amt(kal)) : 0, uKalSeg: [3, 4, 6, 8, 12][kal.variant], uKalRot: S.time * 0.25 * amt(kal),
    uGlitch: amt(FX.glitch) + e * 0.15 + (FX.glitch.level ? audio.flash.high * 0.3 : 0), uGlitchMode: FX.glitch.variant,
    uVhs: amt(FX.vhs), uVhsMode: FX.vhs.variant,
    uSmear: amt(FX.smear), uSmearMode: FX.smear.variant,
    uPixel: amt(FX.pixel), uPixelMode: FX.pixel.variant,
    uAberr: amt(FX.aberr) + e * 0.3, uAberrMode: FX.aberr.variant,
    uBloom: amt(FX.bloom), uBloomMode: FX.bloom.variant,
    uEdge: 0,
    uPoster: amt(FX.poster), uPalette: FX.palette.level ? FX.palette.variant + 1 : 0,
    uNoise: amt(FX.noise), uNoiseMode: FX.noise.variant,
    uInvert: Math.min(1, invBeat + FX.invert.burst), uInvertMode: FX.invert.variant,
    uStrobe: Math.min(1, FX.strobe.burst * 0.8 + strobeBeat + rapid), uStrobeMode: FX.strobe.variant, uStrobeCol: hsl2rgb(Math.random(), 1, 0.5),
    uHueShift: 0, uKick: S.kick, uSeed: S.seed, uEnergy: e,
  });
  gl.drawArrays(gl.TRIANGLES, 0, 3);

  if (!firstFrame) { firstFrame = true; loader.step('gl'); }
  if (nowMs - hudTick > 250) { hudTick = nowMs; renderHud(nowMs, fps); }
}

function bindTex(unit, t) { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t); }
function hsl2rgb(h, s, l) {
  const f = (n) => { const k = (n + h * 12) % 12; const a = s * Math.min(l, 1 - l); return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)); };
  return [f(0), f(8), f(4)];
}

requestAnimationFrame(frame);
window.__vj = { FX, S, audio, tracker, progScene, gl, layers };
