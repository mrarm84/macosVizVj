// 3D tracked layers (port of obsFxMediaPipe's Face layer + Hands layer):
//  - face: the 468-point MediaPipe mesh with canonical UVs, lit in 3D
//  - hands: a 3D model per hand (tapered tubes per bone, joint spheres, palm slab)
// Each renders with depth into its own RGBA target (premultiplied). The scene pass blends
// them over the camera with their own blend mode / opacity / order.
import { FACE_UV, FACE_TRIS } from './meshdata.js';

export const MATERIALS = ['mediapipe mesh', 'UV grid', 'wireframe', 'hologram', 'chrome', 'toon', 'checker', 'dots', 'tron grid'];
const MAT_IDS = [7, 0, 1, 2, 3, 4, 5, 6, 8];
export const STACK = 3; // up to 3 stacked copies of each model, merged in the scene pass

const HAND_BONES = [[0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [5, 9], [9, 10], [10, 11], [11, 12], [9, 13], [13, 14], [14, 15], [15, 16], [13, 17], [0, 17], [17, 18], [18, 19], [19, 20]];
// joint radius relative to palm length (wrist -> middle knuckle)
const HAND_R = [0.2, 0.17, 0.15, 0.13, 0.115, 0.15, 0.12, 0.105, 0.09, 0.155, 0.125, 0.11, 0.095, 0.145, 0.12, 0.105, 0.09, 0.13, 0.1, 0.09, 0.08];

const VS = `#version 300 es
in vec3 aPos; in vec2 aUv; in vec3 aNrm; in vec3 aBary;
uniform float uAsp;
uniform vec3 uXf; uniform vec2 uCen; // copy transform: x = scale, y = angle, z = depth push
out vec2 vUv; out vec3 vN; out vec3 vB; out vec2 vScr;
void main(){
  vec2 q = aPos.xy - uCen;
  float cs = cos(uXf.y), sn = sin(uXf.y);
  q = mat2(cs, sn, -sn, cs) * q * uXf.x + uCen;
  vec3 P = vec3(q, aPos.z + uXf.z);
  vec2 c = vec2(P.x / uAsp, P.y) * 2.0 - 1.0;
  gl_Position = vec4(c, clamp(P.z * 1.5, -0.99, 0.99), 1.0);
  vUv = aUv; vN = aNrm; vB = aBary; vScr = c * 0.5 + 0.5;
}`;

const FS = `#version 300 es
precision highp float;
in vec2 vUv; in vec3 vN; in vec3 vB; in vec2 vScr;
out vec4 o;
uniform int uMat, uIsHand;
uniform vec2 uGrid;
uniform float uHue, uTime, uBass, uKick, uGlow, uAsp, uCamAspect, uHasCam;
uniform sampler2D uCam, uGlyph;
uniform float uSeed, uSymbols;
float hash12(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
vec3 hue3(float h){ return clamp(abs(fract(h + vec3(0.0, 2.0/3.0, 1.0/3.0)) * 6.0 - 3.0) - 1.0, 0.0, 1.0); }
vec3 cam(vec2 uv){
  if (uHasCam < 0.5) return hue3(uv.x + uTime * 0.1) * 0.5;
  vec2 p = uv - 0.5;
  if (uAsp > uCamAspect) p.y *= uCamAspect / uAsp; else p.x *= uAsp / uCamAspect;
  return texture(uCam, vec2(0.5 - p.x, 0.5 - p.y)).rgb;
}
float gridL(vec2 g, float w){ vec2 f = abs(fract(g - 0.5) - 0.5) / max(fwidth(g) * w, vec2(1e-4)); return 1.0 - min(min(f.x, f.y), 1.0); }
void main(){
  vec3 n = normalize(vN);
  if (n.z > 0.0) n = -n;                     // two-sided, viewer looks down +z
  float facing = clamp(-n.z, 0.0, 1.0);
  float fre = pow(1.0 - facing, 2.0);
  vec3 L = normalize(vec3(0.45, 0.6, -0.7));
  float dif = max(dot(n, L), 0.0);
  float spec = pow(max(dot(reflect(-L, n), vec3(0.0, 0.0, -1.0)), 0.0), 24.0);
  vec3 c1 = hue3(uHue), c2 = hue3(uHue + 0.5);
  vec3 col; float a;
  float pulse = 1.0 + uKick * 0.8 + uGlow;
  // opaque lit skin under the grids, so the real face/hand never shows through
  vec3 surf = c1 * (0.05 + 0.2 * dif) + vec3(spec * 0.45) + c2 * fre * 0.35;
  if (uMat == 0){
    // thin grid + a dot on every node with a random Wingdings symbol in it
    vec2 g = vUv * uGrid;
    float l = gridL(g, 2.2) * 0.85;
    col = surf + c1 * l * 1.3 * pulse;
    a = 1.0;
    vec2 nd = floor(g + 0.5);
    vec2 lc = g - nd;
    float d = length(lc);
    float r = (0.42 + 0.05 * uKick) * uSymbols;
    float aa = max(fwidth(d), 1e-4);
    float disc = 1.0 - smoothstep(r - aa, r, d);
    float ring = 1.0 - smoothstep(0.0, aa * 1.2, abs(d - r + aa));
    float gi = floor(hash12(nd * 1.37 + floor(uSeed) * 7.1) * 64.0);
    vec2 gu = clamp(lc / (r * 1.5) * 0.5 + 0.5, 0.0, 1.0);
    vec2 au = (vec2(mod(gi, 8.0), floor(gi / 8.0)) + vec2(gu.x, 1.0 - gu.y)) / 8.0;
    float sym = texture(uGlyph, au).a * disc;
    vec3 dc = mix(c2, c1, hash12(nd + 3.3));
    col = mix(col, vec3(0.01) + dc * 0.08, disc);
    col += dc * ring * 1.3 * pulse + (dc * 0.6 + 0.6) * sym * 2.2 * pulse;
  } else if (uMat == 7){
    // MediaPipe tessellation: thin triangle edges over the lit surface
    float w;
    if (uIsHand == 1) w = gridL(vUv * uGrid * vec2(1.0, 2.0), 2.0);
    else { float e = min(min(vB.x, vB.y), vB.z); w = 1.0 - smoothstep(0.0, fwidth(e) * 1.1, e); }
    col = surf + mix(c1, c2, vUv.y * 0.6) * w * 1.35 * pulse;
    a = 1.0;
  } else if (uMat == 8){
    // tron: near-black glossy body, crisp neon grid with a soft halo, bright rim, a scan pulse on the beat
    vec2 g = uIsHand == 1 ? vUv * uGrid * vec2(2.0, 3.0) : vUv * uGrid * 0.7;
    float core = gridL(g, 1.4), halo = gridL(g, 7.0);
    vec3 neon = hue3(uHue + 0.5);
    float scan = exp(-abs(fract(vUv.y * 0.5 - uTime * 0.35) - 0.5) * 30.0) * (0.4 + uKick * 1.6);
    col = vec3(0.004, 0.01, 0.02) + vec3(spec * 0.3) * vec3(0.6, 0.9, 1.0);
    col += neon * (core * 1.6 + halo * 0.25) * pulse;
    col += neon * fre * 0.9 + vec3(1.0) * core * scan;
    a = 1.0;
  } else if (uMat == 1){
    float w;
    if (uIsHand == 1) w = gridL(vUv * uGrid * vec2(1.0, 2.0), 1.2);
    else { float e = min(min(vB.x, vB.y), vB.z); w = 1.0 - smoothstep(0.0, fwidth(e) * 1.4, e); }
    col = mix(c1, c2, vUv.y) * 1.4 * pulse;
    a = clamp(w + fre * 0.15, 0.0, 1.0);
  } else if (uMat == 2){
    float scan = 0.5 + 0.5 * sin(vScr.y * 420.0 - uTime * 12.0);
    col = mix(c1, c2, vUv.y + fre) * (fre * 1.6 + 0.25) * pulse + scan * 0.08;
    a = clamp(fre * 1.3 + 0.18, 0.0, 1.0) * (0.65 + 0.35 * scan);
  } else if (uMat == 3){
    col = cam(vScr + n.xy * 0.18) * (0.7 + 0.5 * dif) + spec * 1.2 + fre * c1 * 0.6;
    a = 1.0;
  } else if (uMat == 4){
    float d = floor((dif * 0.85 + 0.15) * 4.0) / 4.0;
    col = c1 * (0.25 + d) * pulse + spec * 0.6;
    col *= 1.0 - smoothstep(0.55, 0.75, fre);
    a = 1.0;
  } else if (uMat == 5){
    float ch = mod(floor(vUv.x * uGrid.x) + floor(vUv.y * uGrid.y), 2.0);
    col = mix(c1, c2, ch) * (0.35 + 0.75 * dif) * pulse + spec * 0.5;
    a = 0.95;
  } else {
    vec2 cell = fract(vUv * uGrid) - 0.5;
    float r = 0.16 + 0.22 * uBass + 0.15 * uKick;
    float dt = 1.0 - smoothstep(r - 0.06, r, length(cell));
    col = mix(c1, c2, fre) * 1.5;
    a = dt;
  }
  o = vec4(col * a, a);
}`;

// Wingdings dots on mesh nodes (face landmarks, hand joints) as point sprites
const PVS = `#version 300 es
in vec3 aPos; in float aId;
uniform float uAsp, uSize, uSeed;
out float vG; out float vH;
float hash11(float p){ p = fract(p * 0.1031); p *= p + 33.33; p *= p + p; return fract(p); }
void main(){
  vec2 c = vec2(aPos.x / uAsp, aPos.y) * 2.0 - 1.0;
  gl_Position = vec4(c, clamp(aPos.z * 1.5 - 0.02, -0.99, 0.99), 1.0);
  gl_PointSize = uSize;
  vG = floor(hash11(aId * 1.37 + floor(uSeed) * 7.1) * 64.0);
  vH = hash11(aId + 3.3);
}`;
const PFS = `#version 300 es
precision highp float;
in float vG; in float vH;
out vec4 o;
uniform sampler2D uGlyph;
uniform float uHue, uKick;
vec3 hue3(float h){ return clamp(abs(fract(h + vec3(0.0, 2.0/3.0, 1.0/3.0)) * 6.0 - 3.0) - 1.0, 0.0, 1.0); }
void main(){
  vec2 pc = gl_PointCoord;
  float d = length(pc - 0.5) * 2.0;
  if (d > 1.0) discard;
  float aa = fwidth(d) * 1.5;
  float ring = 1.0 - smoothstep(0.0, aa * 1.5, abs(d - 0.92));
  vec2 gu = (pc - 0.5) * 1.35 + 0.5;
  float sym = texture(uGlyph, (vec2(mod(vG, 8.0), floor(vG / 8.0)) + clamp(gu, 0.0, 1.0)) / 8.0).a;
  vec3 dc = mix(hue3(uHue), hue3(uHue + 0.5), vH);
  vec3 col = vec3(0.01) + dc * 0.08 + dc * ring * 1.3 + (dc * 0.6 + 0.6) * sym * 2.0 * (1.0 + uKick * 0.6);
  o = vec4(col, 1.0);
}`;
// a spread-out subset of face landmarks so dots don't pile up on eyes / lips
const FACE_NODES = [];
for (let i = 0; i < 468; i += 3) FACE_NODES.push(i);

function compile(gl, type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error('layers shader: ' + gl.getShaderInfoLog(s));
  return s;
}

const STRIDE = 11; // pos3 uv2 nrm3 bary3

export class Layers {
  constructor(gl) {
    this.gl = gl;
    const p = gl.createProgram();
    gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, VS));
    gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, FS));
    gl.bindAttribLocation(p, 0, 'aPos');
    gl.bindAttribLocation(p, 1, 'aUv');
    gl.bindAttribLocation(p, 2, 'aNrm');
    gl.bindAttribLocation(p, 3, 'aBary');
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('layers link: ' + gl.getProgramInfoLog(p));
    this.p = p;
    const pp = gl.createProgram();
    gl.attachShader(pp, compile(gl, gl.VERTEX_SHADER, PVS));
    gl.attachShader(pp, compile(gl, gl.FRAGMENT_SHADER, PFS));
    gl.bindAttribLocation(pp, 0, 'aPos');
    gl.bindAttribLocation(pp, 1, 'aId');
    gl.linkProgram(pp);
    if (!gl.getProgramParameter(pp, gl.LINK_STATUS)) throw new Error('points link: ' + gl.getProgramInfoLog(pp));
    this.pp = pp;
    this.pu = {};
    for (const n of ['uAsp', 'uSize', 'uSeed', 'uGlyph', 'uHue', 'uKick']) this.pu[n] = gl.getUniformLocation(pp, n);
    this.pvao = gl.createVertexArray();
    gl.bindVertexArray(this.pvao);
    this.pvbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.pvbo);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 16, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 1, gl.FLOAT, false, 16, 12);
    gl.bindVertexArray(null);
    this.ptsV = new Float32Array(4 * 600);
    this.u = {};
    for (const n of ['uAsp', 'uMat', 'uIsHand', 'uGrid', 'uHue', 'uTime', 'uBass', 'uKick', 'uGlow', 'uCamAspect', 'uHasCam', 'uCam', 'uGlyph', 'uSeed', 'uSymbols', 'uXf', 'uCen']) this.u[n] = gl.getUniformLocation(p, n);

    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);
    this.vbo = gl.createBuffer();
    this.ibo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.ibo);
    const sizes = [3, 2, 3, 3];
    let off = 0;
    sizes.forEach((sz, i) => {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, sz, gl.FLOAT, false, STRIDE * 4, off * 4);
      off += sz;
    });
    gl.bindVertexArray(null);

    this.faceV = new Float32Array(FACE_TRIS.length * STRIDE);
    this.handV = new Float32Array(40000 * STRIDE);
    this.handI = new Uint16Array(120000);
    this.face = null; this.hand = null; this.faceT = []; this.handT = [];
    this.W = 0; this.H = 0;
    this.glyphs = this.makeGlyphs();
  }

  // 8x8 atlas of random dingbats (Wingdings / Webdings ship with macOS; Unicode dingbats as fallback)
  makeGlyphs() {
    const gl = this.gl, N = 8, C = 64;
    const c = document.createElement('canvas');
    c.width = c.height = N * C;
    const x = c.getContext('2d');
    const has = (font) => {
      const probe = 'ABCabc123%&';
      return ['monospace', 'serif'].every(fb => {
        x.font = `40px ${fb}`; const w0 = x.measureText(probe).width;
        x.font = `40px "${font}", ${fb}`; return x.measureText(probe).width !== w0;
      });
    };
    const fonts = ['Wingdings', 'Webdings', 'Wingdings 2', 'Wingdings 3'].filter(has);
    const uni = Array.from('✈☎✂✉✎✒✔✖✚✜✞✠✡✣✤✥✦✧★✩✪✬✭✯✰✱✲✴✵✶✷✸✹✺✻✼✽✾✿❀❁❂❃❄❅❆❈❉❊❋❍❏❖❘☀☁☂☃☄☘☚☛☠☢☣☤☥☦☧☨☩☪☫☬☭☮☯☸☹☺☻☼☽☾♀♂♈♉♊♋♌♍♎♏♐♑♒♓♔♕♖♗♘♙♚♛♜♝♞♟♠♡♢♣♤♥♦♧♨♩♪♫♬⚐⚑⚒⚓⚔⚕⚖⚗⚘⚙⚛⚜⚡');
    x.fillStyle = '#fff';
    x.textAlign = 'center';
    x.textBaseline = 'middle';
    for (let i = 0; i < N * N; i++) {
      const cx = (i % N) * C + C / 2, cy = Math.floor(i / N) * C + C / 2;
      if (fonts.length && Math.random() < 0.8) {
        x.font = `44px "${fonts[(Math.random() * fonts.length) | 0]}"`;
        x.fillText(String.fromCharCode(0x21 + ((Math.random() * 94) | 0)), cx, cy + 2);
      } else {
        x.font = '42px "Apple Symbols", "Zapf Dingbats", sans-serif';
        x.fillText(uni[(Math.random() * uni.length) | 0] + '\uFE0E', cx, cy + 2);
      }
    }
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c);
    return t;
  }

  target(w, h) {
    const gl = this.gl;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    const rb = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, rb);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, w, h);
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, rb);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    return { tex, fb, rb };
  }

  resize(W, H) {
    const gl = this.gl;
    for (const t of [...this.faceT, ...this.handT]) { gl.deleteTexture(t.tex); gl.deleteFramebuffer(t.fb); gl.deleteRenderbuffer(t.rb); }
    this.W = W; this.H = H;
    this.faceT = []; this.handT = [];
    for (let k = 0; k < STACK; k++) { this.faceT.push(this.target(W, H)); this.handT.push(this.target(W, H)); }
    this.face = this.faceT[0];
    this.hand = this.handT[0];
  }

  // landmark -> layer space: x in frame heights (0..asp), y up 0..1, z depth (frame heights, + = away)
  p3(tr, lm) {
    const u = tr.uv(lm);
    return [u[0] * this.asp, u[1], (lm.z || 0) * this.kz];
  }

  buildFace(tr, f) {
    const n = 468;
    const P = new Float32Array(n * 3), N = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { const q = this.p3(tr, f[i]); P[i * 3] = q[0]; P[i * 3 + 1] = q[1]; P[i * 3 + 2] = q[2]; }
    const T = FACE_TRIS;
    for (let t = 0; t < T.length; t += 3) {
      const a = T[t] * 3, b = T[t + 1] * 3, c = T[t + 2] * 3;
      const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2];
      const vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      for (const k of [a, b, c]) { N[k] += nx; N[k + 1] += ny; N[k + 2] += nz; }
    }
    const V = this.faceV;
    let o = 0;
    for (let t = 0; t < T.length; t++) {
      const i = T[t], k = t % 3;
      const nl = Math.hypot(N[i * 3], N[i * 3 + 1], N[i * 3 + 2]) || 1;
      V[o++] = P[i * 3]; V[o++] = P[i * 3 + 1]; V[o++] = P[i * 3 + 2];
      V[o++] = 1 - FACE_UV[i * 2]; V[o++] = 1 - FACE_UV[i * 2 + 1];
      V[o++] = N[i * 3] / nl; V[o++] = N[i * 3 + 1] / nl; V[o++] = N[i * 3 + 2] / nl;
      V[o++] = k === 0 ? 1 : 0; V[o++] = k === 1 ? 1 : 0; V[o++] = k === 2 ? 1 : 0;
    }
    return T.length;
  }

  buildHands(tr, hands) {
    const V = this.handV, I = this.handI;
    let nv = 0, ni = 0;
    const vert = (p, uv, nr) => {
      const o = nv * STRIDE;
      V[o] = p[0]; V[o + 1] = p[1]; V[o + 2] = p[2];
      V[o + 3] = uv[0]; V[o + 4] = uv[1];
      V[o + 5] = nr[0]; V[o + 6] = nr[1]; V[o + 7] = nr[2];
      V[o + 8] = 1; V[o + 9] = 1; V[o + 10] = 1;
      return nv++;
    };
    const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
    const add = (a, b, s = 1) => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
    const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const norm = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
    const M = 18;

    this.handPts = [];
    hands.forEach((h, hi) => {
      const W = tr.handsWorld && tr.handsWorld[hi];
      let P = h.map(lm => this.p3(tr, lm));
      let palm = Math.hypot(...sub(P[9], P[0])) || 0.1;
      if (W && W.length === 21) {
        // real 3D: depth from world landmarks (metres), scaled to the hand's on-screen size
        let s2 = 0, s3 = 0;
        for (const [a, b] of HAND_BONES) {
          s2 += Math.hypot(P[b][0] - P[a][0], P[b][1] - P[a][1]);
          s3 += Math.hypot(W[b].x - W[a].x, W[b].y - W[a].y);
        }
        const k = s2 / Math.max(s3, 1e-5);
        const z0 = P[0][2];
        P = P.map((q, j) => [q[0], q[1], z0 + (W[j].z - W[0].z) * k]);
        palm = Math.hypot(W[9].x - W[0].x, W[9].y - W[0].y, W[9].z - W[0].z) * k || palm;
      }
      const R = HAND_R.map(r => r * palm * 1.05);
      this.handPts.push(P);

      // tapered tubes
      for (const [a, b] of HAND_BONES) {
        const d = norm(sub(P[b], P[a]));
        const ref = Math.abs(d[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
        const n1 = norm(cross(d, ref)), n2 = cross(d, n1);
        const base = nv;
        for (let ring = 0; ring < 2; ring++) {
          const C = ring ? P[b] : P[a], r = ring ? R[b] : R[a];
          for (let s = 0; s <= M; s++) {
            const ang = s / M * Math.PI * 2;
            const nr = add(n1.map(x => x * Math.cos(ang)), n2, Math.sin(ang));
            vert(add(C, nr, r), [s / M, ring], nr);
          }
        }
        for (let s = 0; s < M; s++) {
          const i0 = base + s, i1 = base + s + 1, j0 = base + M + 1 + s, j1 = j0 + 1;
          I[ni++] = i0; I[ni++] = i1; I[ni++] = j0;
          I[ni++] = i1; I[ni++] = j1; I[ni++] = j0;
        }
      }
      // joint spheres
      const LA = 9, LO = 16;
      for (let j = 0; j < 21; j++) {
        const base = nv;
        for (let la = 0; la <= LA; la++) {
          const th = la / LA * Math.PI;
          for (let lo = 0; lo <= LO; lo++) {
            const ph = lo / LO * Math.PI * 2;
            const nr = [Math.sin(th) * Math.cos(ph), Math.cos(th), Math.sin(th) * Math.sin(ph)];
            vert(add(P[j], nr, R[j]), [lo / LO, la / LA], nr);
          }
        }
        for (let la = 0; la < LA; la++) for (let lo = 0; lo < LO; lo++) {
          const a = base + la * (LO + 1) + lo, b = a + LO + 1;
          I[ni++] = a; I[ni++] = b; I[ni++] = a + 1;
          I[ni++] = a + 1; I[ni++] = b; I[ni++] = b + 1;
        }
      }
      // palm slab
      const ring = [0, 1, 5, 9, 13, 17];
      const pn = norm(cross(sub(P[5], P[0]), sub(P[17], P[0])));
      const th = palm * 0.13;
      let cx = [0, 0, 0];
      for (const k of ring) cx = add(cx, P[k], 1 / ring.length);
      const ax = norm(sub(P[17], P[5])), ay = norm(sub(P[9], P[0]));
      const puv = (q) => { const d = sub(q, cx); return [0.5 + (d[0] * ax[0] + d[1] * ax[1] + d[2] * ax[2]) / palm, 0.5 + (d[0] * ay[0] + d[1] * ay[1] + d[2] * ay[2]) / palm]; };
      for (const side of [1, -1]) {
        const nr = pn.map(x => x * side);
        const c = vert(add(cx, pn, th * side), puv(cx), nr);
        const first = nv;
        ring.forEach((k) => vert(add(P[k], pn, th * side), puv(P[k]), nr));
        for (let i = 0; i < ring.length; i++) { I[ni++] = c; I[ni++] = first + i; I[ni++] = first + (i + 1) % ring.length; }
      }
      for (let i = 0; i < ring.length; i++) {
        const A = P[ring[i]], B = P[ring[(i + 1) % ring.length]];
        const out = norm(sub(add(A, B), add(cx, cx)));
        const a0 = vert(add(A, pn, th), [i / 6, 0], out), a1 = vert(add(A, pn, -th), [i / 6, 1], out);
        const b0 = vert(add(B, pn, th), [(i + 1) / 6, 0], out), b1 = vert(add(B, pn, -th), [(i + 1) / 6, 1], out);
        I[ni++] = a0; I[ni++] = b0; I[ni++] = a1;
        I[ni++] = b0; I[ni++] = b1; I[ni++] = a1;
      }
    });
    return { nv, ni };
  }

  reshuffleGlyphs() { this.gl.deleteTexture(this.glyphs); this.glyphs = this.makeGlyphs(); }

  // o: { face: {on, mat, glow, grid}, hand: {...}, hue, time, bass, kick, camTex, camAsp, hasCam }
  render(tr, o) {
    const gl = this.gl;
    this.asp = this.W / this.H;
    this.kz = this.asp > o.camAsp ? this.asp : o.camAsp;
    gl.useProgram(this.p);
    gl.bindVertexArray(this.vao);
    gl.viewport(0, 0, this.W, this.H);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, o.camTex);
    const U = this.u;
    gl.uniform1i(U.uCam, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.glyphs);
    gl.uniform1i(U.uGlyph, 1);
    gl.uniform1f(U.uSeed, o.seed || 0);
    gl.uniform1f(U.uSymbols, o.symbols ? 1 : 0);
    gl.uniform1f(U.uAsp, this.asp);
    gl.uniform1f(U.uTime, o.time);
    gl.uniform1f(U.uBass, o.bass);
    gl.uniform1f(U.uKick, o.kick);
    gl.uniform1f(U.uCamAspect, o.camAsp);
    gl.uniform1f(U.uHasCam, o.hasCam ? 1 : 0);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.clearColor(0, 0, 0, 0);

    // L.stack = [{ mat }, ...] (copy 0 uses L.mat); copies k>0 spread by L.spread around cen
    const stackPass = (Ts, L, isHand, build, draw, symbols, cen) => {
      const n = L.on ? Math.min(STACK, (L.stack && L.stack.length) || 1) : 0;
      let built = false;
      for (let k = 0; k < STACK; k++) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, Ts[k].fb);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        if (k >= n) continue;
        if (!built) { if (!build()) return; built = true; }
        const mat = k === 0 ? L.mat : L.stack[k].mat;
        gl.uniform1i(U.uMat, MAT_IDS[mat] ?? 7);
        gl.uniform1i(U.uIsHand, isHand ? 1 : 0);
        gl.uniform2fv(U.uGrid, isHand ? [3 * L.grid, 2 * L.grid] : [16 * L.grid, 16 * L.grid]);
        gl.uniform1f(U.uHue, o.hue + (isHand ? 0.33 : 0) + k * 0.17);
        gl.uniform1f(U.uGlow, L.glow);
        const sp = (L.spread || 0) * k;
        const c = cen();
        gl.uniform2fv(U.uCen, c);
        gl.uniform3fv(U.uXf, [1 + sp * (0.07 + 0.03 * o.kick), sp * 0.06 * Math.sin(o.time * 0.7 + k * 2.1), sp * 0.02]);
        draw();
        if (k === 0 && o.symbols && mat === 0) symbols();
      }
      gl.uniform3fv(U.uXf, [1, 0, 0]);
    };

    let fN = 0, hN = 0;
    const f = tr.face;
    stackPass(this.faceT, o.face, false, () => {
      if (!f || f.length < 468) return false;
      fN = this.buildFace(tr, f);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
      gl.bufferData(gl.ARRAY_BUFFER, this.faceV.subarray(0, fN * STRIDE), gl.DYNAMIC_DRAW);
      return true;
    }, () => gl.drawArrays(gl.TRIANGLES, 0, fN), () => {
      const a = this.p3(tr, f[234]), b = this.p3(tr, f[454]);
      const fw = Math.hypot(a[0] - b[0], a[1] - b[1]) * this.H;
      this.points(FACE_NODES.map(i => { const q = this.p3(tr, f[i]); return [q[0], q[1], q[2], i]; }), Math.max(9, fw * 0.055 * (1 + o.kick * 0.25)), o, 0);
    }, () => { const q = this.p3(tr, f[1]); return [q[0], q[1]]; });

    stackPass(this.handT, o.hand, true, () => {
      if (!tr.hands.length) return false;
      const r = this.buildHands(tr, tr.hands);
      hN = r.ni;
      gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
      gl.bufferData(gl.ARRAY_BUFFER, this.handV.subarray(0, r.nv * STRIDE), gl.DYNAMIC_DRAW);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.ibo);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, this.handI.subarray(0, r.ni), gl.DYNAMIC_DRAW);
      return true;
    }, () => gl.drawElements(gl.TRIANGLES, hN, gl.UNSIGNED_SHORT, 0), () => {
      const pts = [];
      this.handPts.forEach((P, hi) => P.forEach((q, j) => pts.push([q[0], q[1], q[2] - 0.03, hi * 21 + j])));
      const P0 = this.handPts[0];
      const pw = Math.hypot(P0[9][0] - P0[0][0], P0[9][1] - P0[0][1]) * this.H;
      this.points(pts, Math.max(10, pw * 0.3 * (1 + o.kick * 0.25)), o, 0.33);
    }, () => { let x = 0, y = 0; for (const P of this.handPts) { x += P[9][0]; y += P[9][1]; } const n = this.handPts.length || 1; return [x / n, y / n]; });
    gl.disable(gl.DEPTH_TEST);
    gl.bindVertexArray(null);
  }

  // symbols on nodes: into the currently bound target, depth-tested against its mesh
  points(pts, size, o, hueOff) {
    const gl = this.gl;
    const n = Math.min(pts.length, 600);
    if (!n) return;
    for (let i = 0; i < n; i++) { const q = pts[i]; this.ptsV.set([q[0], q[1], q[2], q[3]], i * 4); }
    gl.useProgram(this.pp);
    gl.bindVertexArray(this.pvao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.pvbo);
    gl.bufferData(gl.ARRAY_BUFFER, this.ptsV.subarray(0, n * 4), gl.DYNAMIC_DRAW);
    const U = this.pu;
    gl.uniform1f(U.uAsp, this.asp);
    gl.uniform1f(U.uSize, size);
    gl.uniform1f(U.uSeed, o.seed || 0);
    gl.uniform1f(U.uHue, o.hue + hueOff);
    gl.uniform1f(U.uKick, o.kick);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.glyphs);
    gl.uniform1i(U.uGlyph, 1);
    gl.drawArrays(gl.POINTS, 0, n);
    gl.useProgram(this.p);
    gl.bindVertexArray(this.vao);
  }
}
