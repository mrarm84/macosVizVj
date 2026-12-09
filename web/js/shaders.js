// GLSL for the three passes: scene -> bokeh (half res) -> post.
// Region FX + blend modes are ported from obsFxMediaPipe (face-fx.effect),
// the lens / bokeh code from obsFxLens (beat-lens.effect).

export const VERT = `#version 300 es
in vec2 aPos;
out vec2 vUv;
void main(){ vUv = aPos * 0.5 + 0.5; gl_Position = vec4(aPos, 0.0, 1.0); }`;

const COMMON = `#version 300 es
precision highp float;
precision highp int;
in vec2 vUv;
out vec4 fragColor;
uniform vec2 uRes;
uniform float uTime;

float hash12(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
vec3 hue3(float h){ return clamp(abs(fract(h + vec3(0.0, 2.0/3.0, 1.0/3.0)) * 6.0 - 3.0) - 1.0, 0.0, 1.0); }
float luma(vec3 c){ return dot(c, vec3(0.299, 0.587, 0.114)); }
float bayer2(vec2 a){ a = floor(a); return fract(a.x * 0.5 + a.y * a.y * 0.75); }
float bayer4(vec2 a){ return bayer2(0.5 * a) * 0.25 + bayer2(a); }
float bayer8(vec2 a){ return bayer4(0.5 * a) * 0.25 + bayer2(a); }
mat2 rot(float a){ float c = cos(a), s = sin(a); return mat2(c, -s, s, c); }
vec3 thermal(float t){
  t = clamp(t, 0.0, 1.0) * 5.0;
  vec3 c0 = vec3(0.0,0.0,0.05), c1 = vec3(0.15,0.0,0.6), c2 = vec3(0.8,0.0,0.55), c3 = vec3(1.0,0.35,0.0), c4 = vec3(1.0,0.9,0.1), c5 = vec3(1.0);
  if (t < 1.0) return mix(c0, c1, t);
  if (t < 2.0) return mix(c1, c2, t - 1.0);
  if (t < 3.0) return mix(c2, c3, t - 2.0);
  if (t < 4.0) return mix(c3, c4, t - 3.0);
  return mix(c4, c5, t - 4.0);
}
vec3 toLin(vec3 c){ return pow(max(c, 0.0), vec3(2.2)); }
vec3 toGam(vec3 c){ return pow(max(c, 0.0), vec3(1.0/2.2)); }
float bitop(float a, float b, int op){
  float x = floor(clamp(a, 0.0, 1.0) * 255.0 + 0.5), y = floor(clamp(b, 0.0, 1.0) * 255.0 + 0.5);
  float r = 0.0, p = 1.0;
  for (int i = 0; i < 8; i++){
    float xa = mod(x, 2.0), yb = mod(y, 2.0);
    float bit = op == 0 ? abs(xa - yb) : (op == 1 ? xa * yb : max(xa, yb));
    r += bit * p; x = floor(x * 0.5); y = floor(y * 0.5); p *= 2.0;
  }
  return r / 255.0;
}
vec3 bitop3(vec3 a, vec3 b, int op){ return vec3(bitop(a.r, b.r, op), bitop(a.g, b.g, op), bitop(a.b, b.b, op)); }
vec3 overlay3(vec3 a, vec3 b){
  return vec3(a.r < 0.5 ? 2.0*a.r*b.r : 1.0 - 2.0*(1.0-a.r)*(1.0-b.r),
              a.g < 0.5 ? 2.0*a.g*b.g : 1.0 - 2.0*(1.0-a.g)*(1.0-b.g),
              a.b < 0.5 ? 2.0*a.b*b.b : 1.0 - 2.0*(1.0-a.b)*(1.0-b.b));
}
vec3 blendRgb(vec3 a, vec3 b, int m){
  if (m == 1) return clamp(a + b, 0.0, 1.0);
  if (m == 2) return clamp(a - b, 0.0, 1.0);
  if (m == 3) return a * b;
  if (m == 4) return 1.0 - (1.0 - a) * (1.0 - b);
  if (m == 5) return overlay3(a, b);
  if (m == 6) return (1.0 - 2.0*b) * a * a + 2.0 * b * a;
  if (m == 7) return overlay3(b, a);
  if (m == 8) return abs(a - b);
  if (m == 9) return a + b - 2.0 * a * b;
  if (m == 10) return bitop3(a, b, 0);
  if (m == 11) return bitop3(a, b, 1);
  if (m == 12) return bitop3(a, b, 2);
  if (m == 13) return max(a, b);
  if (m == 14) return min(a, b);
  if (m == 15) return clamp(a / max(1.0 - b, 0.001), 0.0, 1.0);
  if (m == 16) return 1.0 - clamp((1.0 - a) / max(b, 0.001), 0.0, 1.0);
  if (m == 17) return 1.0 - a;
  return b;
}
// an effect layered over what was there before it, with its own mix mode (0 = plain replace)
vec3 fxMix(vec3 before, vec3 after, int m){
  if (m == 0) return after;
  vec3 r = blendRgb(clamp(before, 0.0, 1.0), clamp(after, 0.0, 1.0), m);
  // keep part of the effect itself so a mix can never cancel the picture out (e.g. difference of near-equal images)
  return max(mix(after, r, 0.8), after * 0.35);
}
`;

// ---------------------------------------------------------------- lens (obsFxLens)
const LENS = `
uniform vec4 uL[16];        // per lens: a(cx,cy,r,feather) b(aspect,angle,shape,mode) c(focus,mag,dist,ca) d(rim,hue,0,0)
uniform float uMaxCoc;
uniform float uBgDefocus;
uniform float uShowLens;

float lens_dn(vec2 uv, vec4 a, vec4 b){
  vec2 q = (uv - a.xy) * vec2(uRes.x / uRes.y, 1.0);
  float s = sin(b.y), c = cos(b.y);
  q = vec2(c*q.x + s*q.y, -s*q.x + c*q.y);
  float r = max(a.z, 1e-4);
  if (b.z > 1.5) return abs(q.y) / r;
  return length(q / vec2(r * max(b.x, 0.05), r));
}
float lens_w(float dn, float feather){ return 1.0 - smoothstep(1.0 - max(feather, 0.002), 1.0, dn); }

float coc_at(vec2 uv){
  float focus = 0.0, spot = 0.0;
  for (int i = 0; i < 4; i++){
    vec4 a = uL[i*4], b = uL[i*4+1], c = uL[i*4+2];
    if (b.z < 0.5) continue;
    float w = lens_w(lens_dn(uv, a, b), a.w);
    if (b.w > 0.0) focus = max(focus, w * c.x); else spot = max(spot, w * (1.0 - c.x));
  }
  return uMaxCoc * max(uBgDefocus * (1.0 - focus), spot);
}

vec2 warp_all(vec2 uv, out vec2 ca){
  vec2 src = uv; ca = vec2(0.0);
  for (int i = 0; i < 4; i++){
    vec4 a = uL[i*4], b = uL[i*4+1], c = uL[i*4+2];
    if (b.z < 0.5) continue;
    float dn = lens_dn(uv, a, b);
    float w = lens_w(dn, a.w);
    if (w <= 0.0) continue;
    float d2 = min(dn*dn, 1.0);
    float sc = (1.0 + c.z * d2) / max(c.y, 0.1);
    src = a.xy + (src - a.xy) * mix(1.0, sc, w);
    ca += (uv - a.xy) * (c.w * 0.04 * w * d2);
  }
  return src;
}

void deco_all(vec2 uv, inout vec3 col){
  for (int i = 0; i < 4; i++){
    vec4 a = uL[i*4], b = uL[i*4+1], c = uL[i*4+2], d = uL[i*4+3];
    if (b.z < 0.5) continue;
    float dn = lens_dn(uv, a, b);
    float epx = (dn - 1.0) * a.z * uRes.y;
    if (d.x > 0.0){
      float inside = 1.0 - smoothstep(-1.0, 1.0, epx);
      col *= 1.0 - d.x * 0.45 * smoothstep(0.55, 1.0, dn) * inside;
      col += d.x * 0.55 * exp(-epx*epx/3.0);
      // thick glass: bevel band, specular arcs, cast shadow outside
      vec2 q = (uv - a.xy) * vec2(uRes.x / uRes.y, 1.0);
      float ang = atan(q.y, q.x);
      float band = smoothstep(0.74, 0.96, dn) * (1.0 - smoothstep(0.985, 1.0, dn));
      col *= 1.0 - 0.4 * d.x * band * (0.6 + 0.4 * sin(ang * 2.0 + 1.0));
      col += d.x * 1.1 * band * pow(max(cos(ang - 2.2), 0.0), 8.0);
      col += d.x * 0.45 * exp(-pow((dn - 0.83) * 28.0, 2.0)) * pow(max(cos(ang + 0.95), 0.0), 5.0);
      if (dn > 1.0) col *= 1.0 - 0.3 * min(d.x, 1.0) * exp(-(dn - 1.0) * 9.0) * (0.5 + 0.5 * max(cos(ang + 0.9), 0.0));
    }
    if (uShowLens > 0.5){
      float ln = 1.0 - smoothstep(0.6, 1.6, abs(epx));
      col = mix(col, hue3(d.y) * (0.35 + 0.65 * c.x), ln * 0.9);
    }
  }
}
`;

// ---------------------------------------------------------------- pass 1: scene
export const SCENE = COMMON + `
uniform sampler2D uCam, uPrev, uAudio, uMask, uOver, uFaceL, uHandL, uFaceL2, uFaceL3, uHandL2, uHandL3;
uniform float uFaceOp, uHandOp, uHandsAbove;
uniform int uFaceBlend, uHandBlend;
uniform int uFaceN, uHandN, uFaceM2, uFaceM3, uHandM2, uHandM3; // stacked copies + their merge modes
uniform float uCamAspect, uHasCam, uCamOn;
uniform int uCamMode;
uniform int uRFx; uniform float uRAmt, uRStr, uRInv;
uniform vec3 uFxCol;
uniform vec4 uHandA, uHandB;
uniform float uWarp; uniform int uWarpMode;
uniform float uObjScale;
uniform int uViz; uniform float uVizAmt; uniform vec4 uFrL[3]; uniform float uFrN;
uniform vec4 uFo[8], uFoB[8]; uniform float uFoN, uFoAmt;
uniform int uBlend; uniform float uLayerOp;
uniform float uFb, uFbZoom, uFbRot; uniform int uFbMode;
uniform float uBass, uMid, uHigh, uLevel, uKick, uHue, uOverOp;

float ASP;

vec2 camUV(vec2 uv){
  vec2 p = uv - 0.5;
  if (ASP > uCamAspect) p.y *= uCamAspect / ASP; else p.x *= ASP / uCamAspect;
  return vec2(0.5 - p.x, 0.5 - p.y);
}

vec3 procBg(vec2 uv){
  vec2 q = (uv - 0.5) * vec2(ASP, 1.0);
  vec3 c = mix(vec3(0.0, 0.0, 0.012), vec3(0.03, 0.005, 0.05), exp(-dot(q, q) * 2.5));
  float st = step(0.998, hash12(floor(uv * uRes * 0.5)));
  c += st * 0.6 * (0.5 + 0.5 * sin(uTime * 2.0 + hash12(floor(uv*uRes)) * 40.0));
  return c;
}

vec3 camRaw(vec2 uv){
  if (uHasCam < 0.5) return procBg(uv);
  return texture(uCam, camUV(uv)).rgb;
}

vec2 warpUV(vec2 uv){
  if (uWarp <= 0.0) return uv;
  vec2 asp = vec2(ASP, 1.0);
  for (int i = 0; i < 2; i++){
    vec4 h = i == 0 ? uHandA : uHandB;
    if (h.w < 0.5){
      if (i == 1) continue;
      h = vec4(0.5 + 0.25 * sin(uTime * 0.7), 0.5 + 0.2 * cos(uTime * 0.53), 0.5, 1.0);
    }
    vec2 d = (uv - h.xy) * asp;
    float r = length(d);
    float rad = 0.08 + 0.25 * (1.0 - h.z);
    float fall = exp(-r*r / (rad*rad));
    if (uWarpMode == 0) d = rot(uWarp * 4.0 * fall * (1.0 + uBass)) * d;
    else if (uWarpMode == 1) d *= 1.0 - uWarp * 0.7 * fall * (0.8 + 0.4 * uBass);
    else d += (r > 1e-4 ? d / r : vec2(0.0)) * sin(r * 70.0 - uTime * 9.0) * 0.012 * uWarp * fall;
    uv = h.xy + d / asp;
  }
  return uv;
}

vec3 camPx(vec2 px){ return camRaw(px / uRes); }

// ---- obsFxMediaPipe region effects
vec3 regionFx(vec2 uv, vec3 c){
  vec2 px = uv * uRes;
  float a = max(uRAmt, 1.0);
  int f = uRFx;
  if (f == 1 || f == 15){
    vec3 s = vec3(0.0);
    float r = a * 0.6;
    for (int i = 0; i < 16; i++){
      float fi = float(i);
      float th = fi * 2.39996;
      s += camPx(px + vec2(cos(th), sin(th)) * sqrt((fi + 0.5) / 16.0) * r);
    }
    s /= 16.0;
    return f == 1 ? s : 1.0 - (1.0 - c) * (1.0 - s);
  }
  if (f == 2){ vec2 b = floor(px / a) * a + a * 0.5; return camPx(b); }
  if (f == 3){
    float ln = floor(px.y / 6.0); float t = floor(uTime * 15.0);
    float j = hash12(vec2(ln, t)) > 0.8 ? (hash12(vec2(t, ln * 1.7)) - 0.5) * a * 4.0 : 0.0;
    float o = a * 0.5 + 1.0;
    return vec3(camPx(px + vec2(j + o, 0.0)).r, camPx(px + vec2(j, 0.0)).g, camPx(px + vec2(j - o, 0.0)).b);
  }
  if (f == 4){
    float sc = max(1.0, floor(a / 10.0));
    vec2 q = floor(px / sc) * sc + sc * 0.5;
    return luma(camPx(q)) > bayer8(px / sc) ? uFxCol : vec3(0.0);
  }
  if (f == 5){
    float sc = max(1.0, floor(a / 10.0));
    vec2 q = floor(px / sc) * sc + sc * 0.5;
    float l = clamp(luma(camPx(q)) + (bayer4(px / sc) - 0.5) * 0.3, 0.0, 1.0);
    float idx = floor(l * 3.999);
    if (idx < 1.0) return vec3(0.06, 0.22, 0.06);
    if (idx < 2.0) return vec3(0.19, 0.38, 0.19);
    if (idx < 3.0) return vec3(0.55, 0.67, 0.06);
    return vec3(0.61, 0.74, 0.06);
  }
  if (f == 6){ float lv = 2.0 + floor((100.0 - min(a, 100.0)) / 8.0); return floor(c * lv + 0.5) / lv; }
  if (f == 7) return thermal(luma(c));
  if (f == 8) return 1.0 - c;
  if (f == 9){
    vec2 st = vec2(max(1.0, a / 20.0));
    float tl = luma(camPx(px + st*vec2(-1,-1))), tm = luma(camPx(px + st*vec2(0,-1))), tr = luma(camPx(px + st*vec2(1,-1)));
    float ml = luma(camPx(px + st*vec2(-1,0))), mr = luma(camPx(px + st*vec2(1,0)));
    float bl = luma(camPx(px + st*vec2(-1,1))), bm = luma(camPx(px + st*vec2(0,1))), br = luma(camPx(px + st*vec2(1,1)));
    float gx = -tl - 2.0*ml - bl + tr + 2.0*mr + br;
    float gy = -tl - 2.0*tm - tr + bl + 2.0*bm + br;
    return uFxCol * clamp(sqrt(gx*gx + gy*gy) * 3.0, 0.0, 1.0) + c * 0.12;
  }
  if (f == 10){
    float cell = 4.0 + a * 0.3;
    vec2 cen = (floor(px / cell) + 0.5) * cell;
    vec3 s = camPx(cen);
    float d = length(px - cen) / (cell * 0.5);
    float r = sqrt(luma(s)) * 1.1;
    return s * (1.0 - smoothstep(r - 0.15, r, d));
  }
  if (f == 11){
    float o = 1.0 + a * 0.03;
    vec3 g = vec3(camPx(px + vec2(o, 0.0)).r, c.g, camPx(px - vec2(o, 0.0)).b);
    float per = max(2.0, floor(a / 12.0) + 2.0);
    float scan = 0.65 + 0.35 * sin(px.y * 6.2831853 / per);
    float m = mod(floor(px.x), 3.0);
    vec3 grille = m < 1.0 ? vec3(1.0, 0.75, 0.75) : (m < 2.0 ? vec3(0.75, 1.0, 0.75) : vec3(0.75, 0.75, 1.0));
    return g * scan * grille * 1.35;
  }
  if (f == 12) return uFxCol;
  if (f == 13) return clamp(uFxCol * luma(c) * 1.6, 0.0, 1.0);
  if (f == 14){
    float wob = sin(uv.y * 40.0 + uTime * 4.0) * a * 0.08 + (hash12(vec2(floor(px.y / 2.0), floor(uTime * 30.0))) - 0.5) * a * 0.06;
    float o = 2.0 + a * 0.05;
    vec3 g = vec3(camPx(px + vec2(wob + o, 0.0)).r, camPx(px + vec2(wob, 0.0)).g, camPx(px + vec2(wob - o, 0.0)).b);
    g = mix(vec3(luma(g)), g, 0.7);
    return g + (hash12(px + uTime * 60.0) - 0.5) * 0.12;
  }
  return c;
}

// ---- obsFxMediaPipe blend modes (bitwise ops on 8-bit channels included)
// premultiplied layer over base with a blend mode (as PSBlendLayer in face-fx.effect)
vec3 layerOver(vec3 base, vec4 lay, int mode, float op){
  float la = clamp(lay.a * op, 0.0, 1.0);
  if (la <= 0.0) return base;
  vec3 lc = clamp(lay.rgb / max(lay.a, 1e-4), 0.0, 1.0);
  return mix(base, blendRgb(clamp(base, 0.0, 1.0), lc, mode), la);
}

// ---- geometric forms: neon outlines, fills, concentric echoes, wireframe 3D solids
// uFo[i] = (x, y, size, rot)   uFoB[i] = (type, hue, style 0 line / 1 fill / 2 concentric, band 0..2)
float sdBox2(vec2 p, vec2 b){ vec2 d = abs(p) - b; return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0); }
float sdTri(vec2 p, float r){
  const float k = 1.7320508; p.x = abs(p.x) - r; p.y = p.y + r / k;
  if (p.x + k * p.y > 0.0) p = vec2(p.x - k * p.y, -k * p.x - p.y) / 2.0;
  p.x -= clamp(p.x, -2.0 * r, 0.0); return -length(p) * sign(p.y);
}
float sdHex(vec2 p, float r){
  const vec3 k = vec3(-0.866025404, 0.5, 0.577350269);
  p = abs(p); p -= 2.0 * min(dot(k.xy, p), 0.0) * k.xy; p -= vec2(clamp(p.x, -k.z * r, k.z * r), r);
  return length(p) * sign(p.y);
}
float sdStar5(vec2 p, float r, float rf){
  const vec2 k1 = vec2(0.809016994375, -0.587785252292); const vec2 k2 = vec2(-k1.x, k1.y);
  p.x = abs(p.x); p -= 2.0 * max(dot(k1, p), 0.0) * k1; p -= 2.0 * max(dot(k2, p), 0.0) * k2;
  p.x = abs(p.x); p.y -= r;
  vec2 ba = rf * vec2(-k1.y, k1.x) - vec2(0.0, 1.0);
  float h = clamp(dot(p, ba) / dot(ba, ba), 0.0, r);
  return length(p - ba * h) * sign(p.y * ba.x - p.x * ba.y);
}
float sdSeg(vec2 p, vec2 a, vec2 b){ vec2 pa = p - a, ba = b - a; float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0); return length(pa - ba * h); }
vec2 proj3(vec3 v, float ax, float ay){
  float c = cos(ax), s = sin(ax); v.yz = mat2(c, s, -s, c) * v.yz;
  c = cos(ay); s = sin(ay); v.xz = mat2(c, s, -s, c) * v.xz;
  return v.xy * (2.2 / (3.2 + v.z));
}
float wireCube(vec2 p, float r, float ax, float ay){
  vec2 P[8];
  for (int i = 0; i < 8; i++) P[i] = proj3(vec3(i & 1, (i >> 1) & 1, (i >> 2) & 1) * 2.0 - 1.0, ax, ay) * r;
  float d = 1e3;
  for (int i = 0; i < 8; i++){
    if ((i & 1) == 0) d = min(d, sdSeg(p, P[i], P[i + 1]));
    if ((i & 2) == 0) d = min(d, sdSeg(p, P[i], P[i + 2]));
    if ((i & 4) == 0) d = min(d, sdSeg(p, P[i], P[i + 4]));
  }
  return d;
}
float wireOcta(vec2 p, float r, float ax, float ay){
  vec2 P[6];
  P[0] = proj3(vec3( 1.4, 0, 0), ax, ay) * r; P[1] = proj3(vec3(-1.4, 0, 0), ax, ay) * r;
  P[2] = proj3(vec3(0,  1.4, 0), ax, ay) * r; P[3] = proj3(vec3(0, -1.4, 0), ax, ay) * r;
  P[4] = proj3(vec3(0, 0,  1.4), ax, ay) * r; P[5] = proj3(vec3(0, 0, -1.4), ax, ay) * r;
  float d = 1e3;
  for (int i = 0; i < 2; i++) for (int j = 2; j < 6; j++) d = min(d, sdSeg(p, P[i], P[j]));
  d = min(d, min(min(sdSeg(p, P[2], P[4]), sdSeg(p, P[4], P[3])), min(sdSeg(p, P[3], P[5]), sdSeg(p, P[5], P[2]))));
  return d;
}
vec4 forms(vec2 q){
  if (uFoN <= 0.0) return vec4(0.0);
  vec3 acc = vec3(0.0); float al = 0.0;
  float band[3]; band[0] = uBass; band[1] = uMid; band[2] = uHigh;
  float aa = 1.5 / uRes.y;
  for (int i = 0; i < 8; i++){
    if (float(i) >= uFoN) break;
    vec4 A = uFo[i], B = uFoB[i];
    int ty = int(B.x + 0.5), st = int(B.z + 0.5);
    float bnd = band[int(B.w + 0.5)];
    float r = A.z * uObjScale;
    vec2 p = q - A.xy;
    float c = cos(A.w), s = sin(A.w); p = mat2(c, s, -s, c) * p;
    float d; bool wire = false;
    if (ty == 0) d = length(p) - r;
    else if (ty == 1) d = abs(length(p) - r) - r * 0.06;
    else if (ty == 2) d = sdTri(p, r * 0.9);
    else if (ty == 3) d = sdBox2(p, vec2(r * 0.8));
    else if (ty == 4) d = sdHex(p, r * 0.85);
    else if (ty == 5) d = sdStar5(p, r, 0.45);
    else if (ty == 6) d = min(sdBox2(p, vec2(r, r * 0.22)), sdBox2(p, vec2(r * 0.22, r)));
    else if (ty == 7) d = sdBox2(p, vec2(r * 1.6, r * 0.05));
    else if (ty == 8){ d = wireCube(p, r * 0.6, A.w * 0.7 + 0.5, A.w * 1.1); wire = true; }
    else { d = wireOcta(p, r * 0.6, A.w * 0.9, A.w * 0.6 + 0.3); wire = true; }
    float w = 0.0025 + 0.004 * bnd;
    float line = 1.0 - smoothstep(w, w + aa, abs(d));
    float glow = exp(-abs(d) * 45.0) * (0.15 + 0.35 * bnd);
    float inside = wire ? 0.0 : 1.0 - smoothstep(-aa, aa, d);
    float fill = st == 1 ? inside * 0.22 : 0.0;
    if (st == 2) fill = inside * (1.0 - smoothstep(0.08, 0.2, abs(fract(d * 22.0 - uTime * 0.6) - 0.5))) * 0.55;
    vec3 col = hue3(uHue + B.y);
    float v = (line * (0.9 + 0.8 * bnd) + glow + fill) * uFoAmt;
    acc = 1.0 - (1.0 - acc) * (1.0 - clamp(col * v, 0.0, 1.0));
    al = max(al, clamp((line + fill) * uFoAmt, 0.0, 1.0));
  }
  return vec4(acc, al);
}

// ---- layered 2D fractals (randomized; replaces the spectrum visualizer)
// each layer: x = kind (0 julia, 1 kali, 2 apollonian, 3 fold IFS), y = seed, z = zoom, w = spin
vec2 cmul(vec2 a, vec2 b){ return vec2(a.x*b.x - a.y*b.y, a.x*b.y + a.y*b.x); }
vec2 frJulia(vec2 p, float s){
  float ph = s * 6.2831853 + uTime * 0.07 + uMid * 0.25;
  vec2 c = vec2(cos(ph), sin(ph * 1.3)) * (0.72 + 0.06 * sin(s * 40.0)) + vec2(-0.05, 0.0);
  vec2 z = p * 1.25; float trap = 1e3; float n = 0.0;
  for (int i = 0; i < 40; i++){
    z = cmul(z, z) + c;
    trap = min(trap, abs(length(z) - 0.6 - 0.2 * uBass));
    if (dot(z, z) > 16.0) break;
    n += 1.0;
  }
  float v = n >= 40.0 ? 0.0 : n / 40.0;
  return vec2(exp(-trap * 18.0) * 0.8 + v * v * 0.6, trap * 2.0 + v);
}
vec2 frKali(vec2 p, float s){
  vec2 k = vec2(0.45 + 0.4 * fract(s * 7.3), 0.35 + 0.45 * fract(s * 3.1)) + vec2(0.03, 0.02) * sin(uTime * 0.2 + s * 9.0);
  float trap = 1e3, glow = 0.0;
  p *= 0.8;
  for (int i = 0; i < 12; i++){
    p = abs(p) / max(dot(p, p), 1e-3) - k;
    trap = min(trap, min(abs(p.x), abs(p.y)));
    glow += exp(-dot(p, p) * 6.0);
  }
  return vec2(exp(-trap * 40.0) * 1.4 + glow * 0.006, trap * 3.0);
}
vec2 frApollo(vec2 p, float s){
  float sc = 1.0, trap = 1e3;
  float k0 = 1.1 + 0.25 * fract(s * 5.7) + 0.05 * uBass;
  p *= 0.9;
  for (int i = 0; i < 8; i++){
    p = -1.0 + 2.0 * fract(0.5 * p + 0.5);
    float r2 = max(dot(p, p), 1e-4);
    float k = k0 / r2;
    p *= k; sc *= k;
    trap = min(trap, r2);
  }
  float d = 0.25 * abs(p.y) / sc;
  return vec2(exp(-d * 200.0) * 1.1, trap);
}
vec2 frFold(vec2 p, float s){
  // burning-ship style julia: fold to the first quadrant before squaring
  float ph = s * 6.2831853 + uTime * 0.05;
  vec2 c = vec2(-0.55 + 0.25 * cos(ph), -0.6 + 0.25 * sin(ph * 0.7)) + vec2(0.02 * uMid, 0.0);
  vec2 z = p * 1.6; float trap = 1e3; float n = 0.0;
  for (int i = 0; i < 40; i++){
    z = abs(z);
    z = cmul(z, z) + c;
    trap = min(trap, min(abs(z.x), abs(z.y)));
    if (dot(z, z) > 16.0) break;
    n += 1.0;
  }
  float v = n >= 40.0 ? 0.0 : n / 40.0;
  return vec2(exp(-trap * 30.0) * 0.8 + v * v * 0.5, trap * 3.0 + v);
}
vec2 fracKind(int k, vec2 p, float s){
  if (k == 0) return frJulia(p, s);
  if (k == 1) return frKali(p, s);
  if (k == 2) return frApollo(p, s);
  return frFold(p, s);
}
vec4 fractals(vec2 q){
  if (uViz == 0 || uVizAmt <= 0.0) return vec4(0.0);
  vec3 acc = vec3(0.0); float al = 0.0;
  float fall = 0.25 + 0.75 * exp(-dot(q, q) * 2.2); // strongest in the middle, fading to the edges
  float band[3]; band[0] = uBass; band[1] = uMid; band[2] = uHigh;
  for (int i = 0; i < 3; i++){
    if (float(i) >= uFrN) break;
    vec4 L = uFrL[i];
    float fi = float(i);
    vec2 p = rot(uTime * L.w + L.y * 6.2831853 + uKick * 0.12 * (fi - 1.0)) * q;
    p /= L.z * uObjScale * (1.0 + band[i] * 0.35 + uKick * 0.22);
    vec2 f = fracKind(int(L.x + 0.5), p, L.y);
    float v = clamp(f.x, 0.0, 1.5) * (0.35 + 1.4 * band[i] + 0.6 * uKick) * (1.0 - fi * 0.22) * fall;
    vec3 c = hue3(uHue + L.y + f.y * 0.35 + fi * 0.33 + uTime * 0.02);
    // layers stack screen-style so each stays readable through the others
    vec3 lc = c * v * uVizAmt;
    acc = 1.0 - (1.0 - acc) * (1.0 - clamp(lc, 0.0, 1.0));
    al = max(al, clamp(v * uVizAmt, 0.0, 1.0));
  }
  return vec4(acc, al);
}
// a model and its stacked copies: copy 1 with its blend mode, copies 2-3 merged on top (xor, difference, add…)
vec3 faceStack(vec3 col, vec4 fl){
  col = layerOver(col, fl, uFaceBlend, uFaceOp);
  if (uFaceN > 1) col = layerOver(col, texture(uFaceL2, vUv), uFaceM2, uFaceOp);
  if (uFaceN > 2) col = layerOver(col, texture(uFaceL3, vUv), uFaceM3, uFaceOp);
  return col;
}
vec3 handStack(vec3 col, vec4 hl){
  col = layerOver(col, hl, uHandBlend, uHandOp);
  if (uHandN > 1) col = layerOver(col, texture(uHandL2, vUv), uHandM2, uHandOp);
  if (uHandN > 2) col = layerOver(col, texture(uHandL3, vUv), uHandM3, uHandOp);
  return col;
}

float maskAt(vec2 uv){
  vec2 m = vec2(uv.x, 1.0 - uv.y);
  vec2 o = 2.0 / vec2(textureSize(uMask, 0));
  float s = texture(uMask, m).r * 0.4 + 0.15 * (texture(uMask, m + vec2(o.x, 0.0)).r + texture(uMask, m - vec2(o.x, 0.0)).r + texture(uMask, m + vec2(0.0, o.y)).r + texture(uMask, m - vec2(0.0, o.y)).r);
  return uRInv > 0.5 ? 1.0 - s : s;
}

void main(){
  ASP = uRes.x / uRes.y;
  vec2 uv = warpUV(vUv);
  vec3 bg = camRaw(uv);
  if (uRFx > 0){
    float m = maskAt(vUv);
    if (m * uRStr > 0.001) bg = mix(bg, regionFx(uv, bg), clamp(m * uRStr, 0.0, 1.0));
  }
  if (uCamMode == 1) bg = vec3(luma(bg)) * vec3(0.9, 1.0, 1.1);
  else if (uCamMode == 2) bg = bg * 0.35;
  vec3 col = uHasCam > 0.5 ? mix(procBg(uv) * 0.6, bg, uCamOn) : bg;

  // fractal layer sits behind the tracked models
  vec2 q = (vUv - 0.5) * vec2(ASP, 1.0);
  vec4 fr = fractals(q);
  vec4 fo = forms(q);
  fr = vec4(1.0 - (1.0 - fr.rgb) * (1.0 - fo.rgb), max(fr.a, fo.a));
  col = mix(col, blendRgb(clamp(col, 0.0, 1.0), clamp(fr.rgb, 0.0, 1.0), uBlend), fr.a * uLayerOp);
  col += fr.rgb * (1.0 - fr.a) * 0.25 * uLayerOp;

  // tracked 3D layers (face mesh, hand models), each with its own blend mode
  if (uFaceOp > 0.0 || uHandOp > 0.0){
    vec4 fl = texture(uFaceL, vUv), hl = texture(uHandL, vUv);
    // soft drop shadows give the models depth
    float sh = 0.0;
    for (int i = 0; i < 5; i++){
      vec2 o = vec2(-0.010, 0.016) + vec2(float(i - 2) * 0.004, float(i % 2) * 0.004);
      sh += texture(uHandL, vUv + o * vec2(1.0 / ASP, 1.0)).a * uHandOp + texture(uFaceL, vUv + o * 0.6 * vec2(1.0 / ASP, 1.0)).a * uFaceOp * 0.6;
    }
    col *= 1.0 - 0.5 * clamp(sh / 5.0, 0.0, 1.0);
    if (uHandsAbove > 0.5){ col = faceStack(col, fl); col = handStack(col, hl); }
    else { col = handStack(col, hl); col = faceStack(col, fl); }
  }


  vec4 ov = texture(uOver, vec2(vUv.x, 1.0 - vUv.y));
  col = mix(col, ov.rgb, ov.a * uOverOp);

  if (uFb > 0.0){
    vec2 c = vec2(0.5);
    vec2 d = (vUv - c) * vec2(ASP, 1.0);
    d = rot(uFbRot) * d / uFbZoom;
    vec2 pu = c + d / vec2(ASP, 1.0);
    vec3 pr = texture(uPrev, pu).rgb;
    if (uFbMode == 3){
      vec3 yiq = mat3(0.299, 0.596, 0.211, 0.587, -0.274, -0.523, 0.114, -0.322, 0.312) * pr;
      float hh = 0.15; yiq.yz = mat2(cos(hh), -sin(hh), sin(hh), cos(hh)) * yiq.yz;
      pr = mat3(1.0, 1.0, 1.0, 0.956, -0.272, -1.106, 0.621, -0.647, 1.703) * yiq;
    }
    col = max(col, pr * uFb);
  }
  fragColor = vec4(clamp(col, 0.0, 4.0), 1.0);
}
`;

// ---------------------------------------------------------------- pass 2: bokeh gather (half res)
export const BOKEH = COMMON + LENS + `
uniform sampler2D uSrc;
uniform int uBokehShape;
uniform float uBlades, uBladeRot, uShapeAmt, uHighlight, uHighlightThr;

void main(){
  vec2 uv = vUv;
  float coc = coc_at(uv);
  vec2 ca;
  vec2 base = warp_all(uv, ca);
  if (coc < 0.6){ fragColor = vec4(toLin(texture(uSrc, base).rgb), 1.0); return; }
  vec2 rd = (uv - 0.5) * vec2(uRes.x / uRes.y, 1.0);
  float rl = length(rd);
  vec2 rdir = rl > 1e-4 ? rd / rl : vec2(1.0, 0.0);
  float jitter = hash12(uv * uRes) * 6.2831853;
  float seg = 6.2831853 / max(uBlades, 3.0);
  float polyK = cos(3.14159265 / max(uBlades, 3.0));
  vec2 stepUv = coc / uRes;
  const int N = 28;
  vec3 acc = vec3(0.0); float wsum = 0.0;
  for (int i = 0; i < N; i++){
    float fi = (float(i) + 0.5) / float(N);
    float th = float(i) * 2.39996323 + jitter;
    float rr = uBokehShape == 4 ? sqrt(mix(0.42, 1.0, fi)) : sqrt(fi);
    float w = 1.0;
    if (uBokehShape == 1){ float aa = (fract((th - uBladeRot) / seg) - 0.5) * seg; rr *= polyK / cos(aa); }
    vec2 o = vec2(cos(th), sin(th)) * rr;
    if (uBokehShape == 2) o.x *= 1.0 - 0.55 * uShapeAmt;
    else if (uBokehShape == 3) o -= rdir * dot(o, rdir) * (uShapeAmt * clamp(rl * 1.4, 0.0, 1.0));
    else if (uBokehShape == 4) w = mix(0.6, 1.2, rr);
    else if (uBokehShape == 5) w = exp(-rr * rr * 3.0);
    vec3 s = toLin(texture(uSrc, base + o * stepUv).rgb);
    float lum = dot(s, vec3(0.2126, 0.7152, 0.0722));
    float x = clamp((lum - uHighlightThr) / max(1.0 - uHighlightThr, 0.01), 0.0, 1.0);
    w *= 1.0 + uHighlight * 24.0 * x * x;
    acc += s * w; wsum += w;
  }
  fragColor = vec4(acc / max(wsum, 1e-5), 1.0);
}
`;

// ---------------------------------------------------------------- pass 3: post FX
export const POST = COMMON + LENS + `
uniform int uMix[12]; // per-FX mix mode: 0 mirror 1 kaleido 2 glitch 3 vhs 4 pixel 5 smear 6 bloom 7 palette 8 poster 9 invert 10 noise 11 crt
uniform sampler2D uScene, uBokeh;
uniform float uLensOn;
uniform float uCrt, uKal, uKalRot, uGlitch, uVhs, uSmear, uPixel, uAberr, uBloom, uEdge, uPoster, uNoise, uInvert, uStrobe, uHueShift, uKick, uSeed, uEnergy;
uniform int uMirror, uKalSeg, uPalette, uVhsMode, uGlitchMode, uAberrMode, uCrtMode, uSmearMode, uNoiseMode, uEdgeMode, uInvertMode, uStrobeMode, uBloomMode, uPixelMode;
uniform vec3 uStrobeCol;

float ASP;
float T_BLUR;

vec3 sc(vec2 p){
  vec3 s = texture(uScene, p).rgb;
  if (T_BLUR > 0.0) s = mix(s, toGam(texture(uBokeh, p).rgb), T_BLUR);
  return s;
}
vec3 rgb2yiq(vec3 c){ return mat3(0.299, 0.596, 0.211, 0.587, -0.274, -0.523, 0.114, -0.322, 0.312) * c; }
vec3 yiq2rgb(vec3 c){ return mat3(1.0, 1.0, 1.0, 0.956, -0.272, -1.106, 0.621, -0.647, 1.703) * c; }

vec3 nearest4(vec3 c, vec3 a, vec3 b, vec3 d, vec3 e){
  float da = distance(c, a), db = distance(c, b), dd = distance(c, d), de = distance(c, e);
  float m = min(min(da, db), min(dd, de));
  return m == da ? a : (m == db ? b : (m == dd ? d : e));
}

void main(){
  ASP = uRes.x / uRes.y;
  vec2 uv = vUv;
  vec2 fc = gl_FragCoord.xy;

  // CRT curvature
  float outside = 0.0;
  if (uCrt > 0.0 && uCrtMode != 1){
    vec2 cc = uv * 2.0 - 1.0;
    float k = (uCrtMode == 2 ? 0.25 : 0.09) * uCrt;
    cc *= 1.0 + dot(cc, cc) * k * vec2(0.8, 1.0);
    cc /= 1.0 + k * 0.9;
    uv = cc * 0.5 + 0.5;
    if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) outside = 1.0;
  }

  // geometry FX: each stage is sampled and layered over the composite so far with its mix mode
  vec3 R = vec3(0.0), Rprev = vec3(0.0); int mLast = 0; bool geo = false;
  #define GEO(k) { if (uMix[k] != 0 || geo){ if (!geo){ R = sc(uv0); geo = true; } Rprev = R; R = fxMix(R, sc(uv), uMix[k]); mLast = uMix[k]; } }
  vec2 uv0 = uv;
  // mirror
  if (uMirror == 1) uv.x = uv.x > 0.5 ? 1.0 - uv.x : uv.x;
  else if (uMirror == 2) uv.y = uv.y > 0.5 ? 1.0 - uv.y : uv.y;
  else if (uMirror == 3){ uv = 0.5 - abs(uv - 0.5); }
  else if (uMirror == 4){ if (uv.x > uv.y) uv = uv.yx; }
  if (uMirror > 0) GEO(0)

  // kaleidoscope
  if (uKal > 0.0){
    vec2 q = (uv - 0.5) * vec2(ASP, 1.0);
    float r = length(q) * (1.0 - 0.25 * uKal * uKick);
    float seg = 6.2831853 / float(uKalSeg);
    float a = atan(q.y, q.x) + uKalRot;
    a = mod(a, seg); a = abs(a - seg * 0.5);
    vec2 k = vec2(cos(a), sin(a)) * r;
    uv = mix(uv, k / vec2(ASP, 1.0) + 0.5, clamp(uKal * 1.5, 0.0, 1.0));
    GEO(1)
  }

  float tq = floor(uTime * (8.0 + uGlitch * 20.0));
  // digital glitch (uv)
  vec2 blk = vec2(0.0); float inBlk = 0.0;
  if (uGlitch > 0.0){
    blk = floor(uv * vec2(6.0, 14.0 + uGlitch * 30.0));
    float h = hash12(blk + tq * 1.3 + uSeed);
    if (h < uGlitch * 0.35){ inBlk = 1.0; if (uGlitchMode != 2) uv.x += (hash12(blk * 1.7 + tq) - 0.5) * 0.3 * uGlitch; }
    float ln = floor(uv.y * uRes.y / 3.0);
    if (uGlitchMode == 1 && hash12(vec2(ln, tq)) > 1.0 - uGlitch * 0.25) uv.x += (hash12(vec2(tq, ln)) - 0.5) * 0.15;
    if (uGlitchMode == 3 && inBlk > 0.5){ float qz = 6.0 + 30.0 * hash12(blk); uv = (floor(uv * uRes / qz) + 0.5) * qz / uRes; }
    GEO(2)
  }
  // VHS (uv)
  float vhsLine = floor(uv.y * uRes.y / 2.0);
  if (uVhs > 0.0){
    float m = 1.0 + float(uVhsMode) * 1.2;
    uv.x += sin(uv.y * 40.0 + uTime * 4.0) * 0.0015 * uVhs * m + (hash12(vec2(vhsLine, floor(uTime * 30.0))) - 0.5) * 0.004 * uVhs * m;
    float bandY = 1.0 - fract(uTime * (0.11 + 0.05 * float(uVhsMode)));
    float bd = abs(uv.y - bandY);
    if (bd < 0.025 * uVhs * m) uv.x += (hash12(vec2(vhsLine, uTime)) - 0.5) * 0.06 * uVhs;
    if (uVhsMode == 2) uv.y += step(0.97, hash12(vec2(floor(uTime * 6.0), 1.0))) * 0.08 * sin(uTime * 50.0);
    GEO(3)
  }
  // pixelate
  if (uPixel > 0.0){
    vec2 ps = vec2(1.0 + uPixel * 28.0);
    if (uPixelMode == 1) ps.x = 1.0;
    if (uPixelMode == 2) ps *= 2.5;
    uv = (floor(uv * uRes / ps) + 0.5) * ps / uRes;
    GEO(4)
  }

  // lens (obsFxLens composite)
  vec2 base = uv; vec2 lca = vec2(0.0);
  T_BLUR = 0.0;
  if (uLensOn > 0.0){
    float coc = coc_at(vUv);
    T_BLUR = smoothstep(0.4, 2.5, coc);
    base = warp_all(uv, lca);
  }

  // chromatic aberration
  vec2 ab = lca;
  if (uAberr > 0.0){
    if (uAberrMode == 0) ab += (uv - 0.5) * uAberr * 0.03 * (1.0 + uKick);
    else if (uAberrMode == 1) ab += vec2(uAberr * 0.012 * (1.0 + uKick * 2.0), 0.0);
    else ab += vec2(sin(uTime * 3.0 + uv.y * 10.0), cos(uTime * 2.3 + uv.x * 8.0)) * uAberr * 0.01;
  }
  if (uGlitch > 0.0 && (uGlitchMode == 1 || inBlk > 0.5)) ab.x += uGlitch * 0.012;
  vec3 col;
  if (dot(ab, ab) > 0.0){
    // lens CA on sharp parts, blurred part sampled at uv as in the plugin
    col = vec3(sc(base + ab).r, sc(base).g, sc(base - ab).b);
  } else col = sc(base);
  // the last geometry stage gets the lens / aberration sample instead of its plain one
  if (geo) col = fxMix(Rprev, col, mLast);

  // glitch block corruption
  if (uGlitch > 0.0 && inBlk > 0.5 && uGlitchMode == 2){
    float h = hash12(blk + tq);
    col = h < 0.33 ? col.brg : (h < 0.66 ? 1.0 - col : col.ggr);
  }

  // VHS colour: chroma bleed in YIQ, noise, tracking snow
  vec3 pre;
  if (uVhs > 0.0){
    vec3 bl = vec3(0.0);
    for (int i = 1; i <= 4; i++) bl += sc(base - vec2(float(i) * 0.0035 * uVhs, 0.0));
    bl *= 0.25;
    vec3 y = rgb2yiq(col), by = rgb2yiq(bl);
    y.yz = mix(y.yz, by.yz, 0.85) * (1.0 + 0.3 * uVhs);
    col = yiq2rgb(y);
    col += (hash12(vec2(vhsLine, floor(uTime * 30.0))) - 0.5) * 0.06 * uVhs;
    float bandY = 1.0 - fract(uTime * (0.11 + 0.05 * float(uVhsMode)));
    float snow = step(0.75, hash12(vec2(floor(fc.x / 2.0), floor(fc.y / 2.0)) + fract(uTime * 7.0) * 100.0));
    col += snow * exp(-abs(uv.y - bandY) * 120.0 / max(uVhs, 0.1)) * 0.7 * uVhs;
    col = mix(col, col * vec3(1.05, 0.95, 1.1), 0.5 * uVhs);
  }

  // datamosh smear
  if (uSmear > 0.0){
    float row = floor((uSmearMode == 1 ? uv.x * uRes.x : uv.y * uRes.y) / (2.0 + 8.0 * uSmear));
    float rh = hash12(vec2(row, floor(uTime * 4.0)));
    float dir = rh > 0.5 ? 1.0 : -1.0;
    vec3 m = col;
    for (int i = 1; i < 8; i++){
      vec2 off = uSmearMode == 1 ? vec2(0.0, dir * float(i) * 0.012) : vec2(dir * float(i) * 0.012, 0.0);
      if (uSmearMode == 2) off = vec2(0.0, float(i) * 0.015 * rh);
      vec3 s = texture(uScene, base + off * uSmear * (0.3 + hash12(vec2(row, 3.0)))).rgb;
      if (luma(s) > luma(m)) m = s;
    }
    pre = col;
    col = fxMix(pre, mix(col, m, clamp(uSmear, 0.0, 1.0)), uMix[5]);
  }

  // bloom
  if (uBloom > 0.0){
    vec3 b = vec3(0.0);
    float rad = uBloomMode == 2 ? 0.08 : 0.03;
    for (int i = 0; i < 12; i++){
      float a = float(i) * 2.39996;
      float r = sqrt(float(i) + 0.5) / 3.46 * rad * (1.0 + uBloom);
      vec2 o = vec2(cos(a), sin(a)) * r * vec2(1.0 / ASP, 1.0);
      if (uBloomMode == 1) o = vec2((float(i) - 5.5) * 0.02 * (1.0 + uBloom), 0.0);
      b += max(texture(uScene, base + o).rgb - 0.45, 0.0);
    }
    col = fxMix(col, col + b / 12.0 * uBloom * (uBloomMode == 1 ? 4.0 : 2.5) * (1.0 + uKick), uMix[6]);
  }

  // edges
  if (uEdge > 0.0){
    vec2 st = 1.5 / uRes;
    float l = luma(texture(uScene, base - vec2(st.x, 0.0)).rgb), r = luma(texture(uScene, base + vec2(st.x, 0.0)).rgb);
    float d = luma(texture(uScene, base - vec2(0.0, st.y)).rgb), u = luma(texture(uScene, base + vec2(0.0, st.y)).rgb);
    float e = clamp(length(vec2(r - l, u - d)) * 4.0, 0.0, 1.0);
    vec3 ec = uEdgeMode == 0 ? hue3(uHueShift + uv.y * 0.5 + uTime * 0.1) * e * 1.5 + col * 0.1
            : (uEdgeMode == 1 ? vec3(e) : col * (1.0 - e));
    col = mix(col, ec, clamp(uEdge, 0.0, 1.0));
  }

  // hue shift
  if (uHueShift != 0.0){
    vec3 y = rgb2yiq(col); float h = uHueShift * 6.2831853;
    y.yz = mat2(cos(h), -sin(h), sin(h), cos(h)) * y.yz;
    col = yiq2rgb(y);
  }

  // palettes
  if (uPalette > 0){
    pre = col;
    float l = clamp(luma(col), 0.0, 1.0);
    float bd = bayer4(fc / 2.0) - 0.5;
    if (uPalette == 1){
      float idx = floor(clamp(l + bd * 0.3, 0.0, 1.0) * 3.999);
      col = idx < 1.0 ? vec3(0.06, 0.22, 0.06) : (idx < 2.0 ? vec3(0.19, 0.38, 0.19) : (idx < 3.0 ? vec3(0.55, 0.67, 0.06) : vec3(0.61, 0.74, 0.06)));
    } else if (uPalette == 2){
      col = nearest4(clamp(col + bd * 0.35, 0.0, 1.0), vec3(0.0), vec3(0.33, 1.0, 1.0), vec3(1.0, 0.33, 1.0), vec3(1.0));
    } else if (uPalette == 3) col = thermal(l);
    else if (uPalette == 4) col = vec3(l) * vec3(1.07, 0.74, 0.43) * 1.15;
    else if (uPalette == 5) col = mix(hue3(uHueShift + 0.75) * 0.25, hue3(uHueShift + 0.45) * 1.2, smoothstep(0.1, 0.9, l));
    else if (uPalette == 6) col = vec3(step(bayer8(fc / 2.0), l));
    else if (uPalette == 7) col = vec3(1.0, 0.65, 0.1) * floor((l + bd * 0.2) * 6.0) / 5.0;
    col = fxMix(pre, col, uMix[7]);
  }
  // posterize
  if (uPoster > 0.0){
    float lv = mix(12.0, 2.0, clamp(uPoster, 0.0, 1.0));
    col = fxMix(col, floor(col * lv + bayer8(fc) * 0.9) / lv, uMix[8]);
  }

  // lens rim / overlay
  if (uLensOn > 0.0) deco_all(vUv, col);

  // CRT scanlines + grille + vignette
  if (uCrt > 0.0){
    pre = col;
    float scan = 0.75 + 0.25 * sin(fc.y * 3.14159 * 0.9);
    float m = mod(fc.x, 3.0);
    vec3 grille = m < 1.0 ? vec3(1.0, 0.8, 0.8) : (m < 2.0 ? vec3(0.8, 1.0, 0.8) : vec3(0.8, 0.8, 1.0));
    col = mix(col, col * scan * grille * 1.3, clamp(uCrt, 0.0, 1.0));
    vec2 vv = uv * (1.0 - uv.yx);
    col *= mix(1.0, pow(clamp(vv.x * vv.y * 18.0, 0.0, 1.0), 0.3), clamp(uCrt, 0.0, 1.0));
    col = fxMix(pre, col, uMix[11]);
  }

  // noise
  if (uNoise > 0.0){
    pre = col;
    if (uNoiseMode == 0) col += (hash12(fc + fract(uTime * 13.7) * 500.0) - 0.5) * 0.25 * uNoise;
    else if (uNoiseMode == 1) col = mix(col, vec3(hash12(floor(fc / 2.0) + fract(uTime * 9.1) * 300.0)), 0.35 * uNoise);
    else {
      float d = step(0.9985 - 0.002 * uNoise, hash12(floor(fc / 3.0) + floor(uTime * 12.0) * 17.0));
      col = mix(col, vec3(0.9, 0.85, 0.7) * step(0.5, hash12(fc + uTime)), d);
      col *= 1.0 - 0.12 * uNoise * hash12(vec2(floor(uTime * 24.0), 1.0));
    }
    col = fxMix(pre, col, uMix[10]);
  }

  // invert
  if (uInvert > 0.0){
    vec3 inv = 1.0 - col;
    if (uInvertMode == 2) inv = col * (1.0 - luma(col)) * 2.0 + (1.0 - luma(col)) * 0.2;
    col = fxMix(col, mix(col, inv, clamp(uInvert, 0.0, 1.0)), uMix[9]);
  }
  // strobe
  if (uStrobe > 0.0){
    vec3 sc2 = uStrobeMode == 1 ? 1.0 - col : (uStrobeMode == 2 ? uStrobeCol : vec3(1.0));
    col = mix(col, sc2, clamp(uStrobe, 0.0, 1.0));
  }

  col = mix(col, vec3(0.0), outside);
  fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`;
