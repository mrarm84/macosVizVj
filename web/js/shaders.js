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
uniform sampler2D uCam, uPrev, uAudio, uMask, uOver, uFaceL, uHandL;
uniform float uFaceOp, uHandOp, uHandsAbove;
uniform int uFaceBlend, uHandBlend;
uniform float uCamAspect, uHasCam, uCamOn;
uniform int uCamMode;
uniform int uRFx; uniform float uRAmt, uRStr, uRInv;
uniform vec3 uFxCol;
uniform vec4 uHandA, uHandB;
uniform float uWarp; uniform int uWarpMode;
uniform int uShapeA, uShapeB; uniform float uMorph, uDisp, uWire, uObjScale, uObjOn, uChrome;
uniform int uDispMode, uChromeMode;
uniform vec3 uRot;
uniform int uViz; uniform float uVizAmt;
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
  vec3 c = mix(vec3(0.01, 0.0, 0.04), vec3(0.12, 0.02, 0.18), smoothstep(-0.1, 0.5, q.y));
  float st = step(0.997, hash12(floor(uv * uRes * 0.5)));
  c += st * (0.5 + 0.5 * sin(uTime * 3.0 + hash12(floor(uv*uRes)) * 40.0)) * step(0.0, q.y);
  float hz = -0.06;
  if (q.y < hz){
    float d = hz - q.y;
    float z = 0.35 / d;
    float x = q.x * z;
    float zz = z + uTime * (1.2 + uBass * 3.0);
    float gx = abs(fract(x) - 0.5) / max(fwidth(x), 1e-4);
    float gz = abs(fract(zz) - 0.5) / max(fwidth(zz), 1e-4);
    float l = 1.0 - min(min(gx, gz), 1.0);
    c += l * mix(vec3(1.0, 0.1, 0.8), vec3(0.1, 0.9, 1.0), 0.5 + 0.5 * sin(uHue * 6.28 + z * 0.1)) * exp(-z * 0.05) * (0.7 + uKick);
  }
  c += vec3(0.9, 0.2, 0.6) * exp(-abs(q.y - hz) * 40.0) * 0.4;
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

// premultiplied layer over base with a blend mode (as PSBlendLayer in face-fx.effect)
vec3 layerOver(vec3 base, vec4 lay, int mode, float op){
  float la = clamp(lay.a * op, 0.0, 1.0);
  if (la <= 0.0) return base;
  vec3 lc = clamp(lay.rgb / max(lay.a, 1e-4), 0.0, 1.0);
  return mix(base, blendRgb(clamp(base, 0.0, 1.0), lc, mode), la);
}

// ---- center object (raymarched SDF)
float sdBox(vec3 p, vec3 b){ vec3 q = abs(p) - b; return length(max(q, 0.0)) + min(max(q.x, max(q.y, q.z)), 0.0); }
float smin(float a, float b, float k){ float h = clamp(0.5 + 0.5*(b - a)/k, 0.0, 1.0); return mix(b, a, h) - k*h*(1.0 - h); }
float menger(vec3 p){
  float d = sdBox(p, vec3(1.0)); float s = 1.0;
  for (int m = 0; m < 3; m++){
    vec3 a = mod(p * s, 2.0) - 1.0; s *= 3.0;
    vec3 r = abs(1.0 - 3.0 * abs(a));
    float da = max(r.x, r.y), db = max(r.y, r.z), dc = max(r.z, r.x);
    d = max(d, (min(da, min(db, dc)) - 1.0) / s);
  }
  return d;
}
float sdShape(int id, vec3 p){
  float t = uTime;
  if (id == 0) return length(p) - 1.0;
  if (id == 1) return length(vec2(length(p.xz) - 0.85, p.y)) - 0.32;
  if (id == 2) return sdBox(p, vec3(0.68)) - 0.12;
  if (id == 3){ vec3 q = abs(p); return (q.x + q.y + q.z - 1.2) * 0.57735; }
  if (id == 4){ float s = length(p) - 1.05; float g = abs(dot(sin(p * 5.0 + t), cos(p.yzx * 5.0))) / 5.0 - 0.03; return max(s, g) * 0.8; }
  if (id == 5) return menger(p / 0.85) * 0.85;
  if (id == 6){ vec3 q = p; q.xz = rot(q.y * 1.6 + sin(t) * 0.8) * q.xz; return sdBox(q, vec3(0.55, 1.0, 0.55)) * 0.6 - 0.05; }
  if (id == 7){
    float d = 1e9;
    for (int i = 0; i < 5; i++){
      float fi = float(i);
      vec3 c = 0.55 * vec3(sin(t * 0.9 + fi * 1.7), cos(t * 1.1 + fi * 2.3), sin(t * 0.7 + fi * 3.1));
      d = smin(d, length(p - c) - 0.38 - 0.12 * uBass, 0.35);
    }
    return d;
  }
  if (id == 8){
    vec3 n = normalize(p + 1e-5);
    float sp = pow(abs(sin(6.0 * atan(n.z, n.x)) * sin(6.0 * acos(clamp(n.y, -1.0, 1.0)))), 3.0);
    return (length(p) - 0.75 - 0.45 * sp * (0.6 + uBass)) * 0.5;
  }
  vec2 q1 = vec2(length(p.xy) - 0.7, p.z);
  vec3 p2 = p - vec3(0.7, 0.0, 0.0);
  vec2 q2 = vec2(length(p2.xz) - 0.7, p2.y);
  return min(length(q1) - 0.2, length(q2) - 0.2);
}
vec3 objP(vec3 p){
  p.yz = rot(uRot.x) * p.yz;
  p.xz = rot(uRot.y) * p.xz;
  p.xy = rot(uRot.z) * p.xy;
  return p / uObjScale;
}
float map(vec3 p){
  vec3 q = objP(p);
  float d = uMorph >= 0.999 ? sdShape(uShapeB, q) : mix(sdShape(uShapeA, q), sdShape(uShapeB, q), uMorph);
  if (uDisp > 0.0){
    float k = 0.5 + uBass * 1.5;
    if (uDispMode == 0) d += uDisp * 0.14 * k * sin(q.x * 4.0 + uTime * 2.0) * sin(q.y * 4.0 + uTime * 1.7) * sin(q.z * 4.0 + uTime * 1.3);
    else if (uDispMode == 1) d -= uDisp * 0.2 * k * pow(abs(sin(q.x * 9.0) * sin(q.y * 9.0) * sin(q.z * 9.0)), 2.0);
    else d += uDisp * 0.08 * k * sin(length(q) * 18.0 - uTime * 6.0);
  }
  return d * uObjScale;
}
vec3 calcN(vec3 p){
  vec2 e = vec2(0.002, -0.002);
  return normalize(e.xyy * map(p + e.xyy) + e.yyx * map(p + e.yyx) + e.yxy * map(p + e.yxy) + e.xxx * map(p + e.xxx));
}
vec4 object(vec2 q){
  if (uObjOn <= 0.0) return vec4(0.0);
  vec3 ro = vec3(0.0, 0.0, 6.0);
  vec3 rd = normalize(vec3(q, -1.75));
  float R = 1.9 * uObjScale * (1.0 + uDisp * 0.25);
  float b = dot(ro, rd), c = dot(ro, ro) - R * R, h = b * b - c;
  if (h < 0.0) return vec4(0.0);
  float t = max(-b - sqrt(h), 0.0), tmax = -b + sqrt(h);
  bool hit = false;
  for (int i = 0; i < 80; i++){
    vec3 p = ro + rd * t;
    float d = map(p);
    if (d < 0.0015 * t){ hit = true; break; }
    t += d * 0.7;
    if (t > tmax) break;
  }
  if (!hit) return vec4(0.0);
  vec3 p = ro + rd * t;
  vec3 n = calcN(p);
  vec3 l = normalize(vec3(0.6, 0.8, 0.7));
  float dif = max(dot(n, l), 0.0);
  float spec = pow(max(dot(reflect(rd, n), l), 0.0), 32.0);
  float fre = pow(1.0 - max(dot(-rd, n), 0.0), 3.0);
  vec3 base = mix(hue3(uHue + 0.1 * n.y + uTime * 0.03), hue3(uHue + 0.45 + 0.1 * n.x), 0.5 + 0.5 * n.z);
  vec3 col = base * (0.18 + 0.85 * dif) + spec * 0.9 + fre * hue3(uHue + 0.6) * (0.6 + uKick * 1.5);
  if (uChrome > 0.0){
    vec3 r = reflect(rd, n);
    vec3 env;
    if (uChromeMode == 0) env = camRaw(vec2(0.5) + r.xy * vec2(0.5 / ASP, 0.5)) * 1.25 + spec;
    else if (uChromeMode == 1) env = camRaw(vUv + refract(rd, n, 0.7).xy * 0.25) * (0.7 + fre) + spec * 0.6;
    else env = vec3(fre * 1.4) * hue3(uHue + 0.5) + camRaw(vUv) * (1.0 - fre) * 0.3;
    col = mix(col, env, clamp(uChrome, 0.0, 1.0));
  }
  float alpha = 1.0;
  if (uWire > 0.0){
    vec3 lp = objP(p) * 4.0;
    vec3 g = abs(fract(lp) - 0.5);
    float w = fwidth(lp.x) + fwidth(lp.y) + fwidth(lp.z);
    float line = 1.0 - smoothstep(0.0, max(w * 0.6, 0.02), min(min(g.x, g.y), g.z));
    alpha = mix(1.0, line, clamp(uWire, 0.0, 1.0));
    col = mix(col, hue3(uHue + 0.3) * 1.4 + 0.2, clamp(uWire, 0.0, 1.0) * line);
  }
  return vec4(col, alpha * clamp(uObjOn, 0.0, 1.0));
}

// ---- audio visualizer
float fft(float x){ return texture(uAudio, vec2(clamp(x, 0.0, 1.0), 0.25)).r; }
float wav(float x){ return texture(uAudio, vec2(clamp(x, 0.0, 1.0), 0.75)).r; }
vec4 viz(vec2 q){
  if (uViz == 0 || uVizAmt <= 0.0) return vec4(0.0);
  float r = length(q), a = atan(q.y, q.x);
  float a01 = abs(a) / 3.14159265;
  vec3 acc = vec3(0.0); float al = 0.0;
  float r0 = 0.3 * uObjScale + 0.05;
  if (uViz == 1 || uViz == 3){
    float nb = 72.0;
    float id = floor(a01 * nb);
    float bin = (id + 0.5) / nb;
    float v = fft(bin * 0.6);
    float fr = fract(a01 * nb);
    float bar = smoothstep(0.15, 0.25, fr) * smoothstep(0.85, 0.75, fr);
    float hgt = v * v * 0.45 * uVizAmt * (1.0 + uKick * 0.6) + 0.004;
    float inb = smoothstep(r0 - 0.002, r0, r) * (1.0 - smoothstep(r0 + hgt, r0 + hgt + 0.004, r));
    vec3 c = hue3(uHue + bin * 0.6 + uTime * 0.05) * (0.6 + 0.8 * (r - r0) / max(hgt, 0.01));
    acc += c * bar * inb; al = max(al, bar * inb);
    float glow = exp(-max(r - r0 - hgt, 0.0) * 40.0) * step(r0, r) * bar * 0.25 * v;
    acc += c * glow;
  }
  if (uViz == 2 || uViz == 3){
    float w = wav(a01);
    float rr = r0 + 0.2 + (w - 0.5) * 0.3 * uVizAmt;
    float d = abs(r - rr);
    float line = 1.0 - smoothstep(0.002, 0.005, d);
    vec3 c = hue3(uHue + 0.5 + a01 * 0.3);
    acc += c * (line + exp(-d * 70.0) * 0.35); al = max(al, line);
  }
  if (uViz == 4){
    vec2 uv = vUv;
    float nb = 48.0;
    float id = floor(abs(uv.x - 0.5) * 2.0 * nb);
    float bin = (id + 0.5) / nb;
    float v = fft(bin * 0.65);
    float fr = fract(abs(uv.x - 0.5) * 2.0 * nb);
    float bar = step(0.12, fr) * step(fr, 0.88);
    float hgt = v * v * 0.35 * uVizAmt;
    float yy = min(uv.y, 1.0 - uv.y);
    float seg = step(0.3, fract(yy * 60.0));
    float inb = step(yy, hgt) * bar * seg;
    vec3 c = mix(vec3(0.1, 1.0, 0.4), vec3(1.0, 0.15, 0.2), smoothstep(0.05, 0.3, yy)) * (0.8 + uKick);
    acc += c * inb; al = max(al, inb);
  }
  if (uViz == 5){
    for (int k = 0; k < 3; k++){
      float fk = float(k);
      float band = k == 0 ? uBass : (k == 1 ? uMid : uHigh);
      float rr = r0 + 0.08 + fk * 0.11 + band * 0.08 * uVizAmt;
      float n = 24.0 + fk * 16.0;
      float aa = a + uTime * (0.3 - fk * 0.25) * (1.0 + band);
      float cell = (fract(aa / 6.2831853 * n) - 0.5) * 6.2831853 / n * rr;
      float d = length(vec2(cell, r - rr));
      float dd = 1.0 - smoothstep(0.004 + band * 0.008, 0.007 + band * 0.008, d);
      vec3 c = hue3(uHue + fk * 0.25);
      acc += c * (dd + exp(-d * 90.0) * 0.4 * band); al = max(al, dd);
    }
  }
  return vec4(acc, clamp(al, 0.0, 1.0));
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
    if (uHandsAbove > 0.5){ col = layerOver(col, fl, uFaceBlend, uFaceOp); col = layerOver(col, hl, uHandBlend, uHandOp); }
    else { col = layerOver(col, hl, uHandBlend, uHandOp); col = layerOver(col, fl, uFaceBlend, uFaceOp); }
  }

  vec2 q = (vUv - 0.5) * vec2(ASP, 1.0);
  vec4 ob = object(q);
  vec4 vz = viz(q);
  vec3 lc = mix(vz.rgb, ob.rgb, ob.a) + vz.rgb * (1.0 - vz.a) * 0.0;
  float la = max(ob.a, vz.a);
  col = mix(col, blendRgb(col, clamp(lc, 0.0, 1.0), uBlend), la * uLayerOp);
  col += vz.rgb * (1.0 - vz.a) * uLayerOp; // viz glow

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

  // mirror
  if (uMirror == 1) uv.x = uv.x > 0.5 ? 1.0 - uv.x : uv.x;
  else if (uMirror == 2) uv.y = uv.y > 0.5 ? 1.0 - uv.y : uv.y;
  else if (uMirror == 3){ uv = 0.5 - abs(uv - 0.5); }
  else if (uMirror == 4){ if (uv.x > uv.y) uv = uv.yx; }

  // kaleidoscope
  if (uKal > 0.0){
    vec2 q = (uv - 0.5) * vec2(ASP, 1.0);
    float r = length(q) * (1.0 - 0.25 * uKal * uKick);
    float seg = 6.2831853 / float(uKalSeg);
    float a = atan(q.y, q.x) + uKalRot;
    a = mod(a, seg); a = abs(a - seg * 0.5);
    vec2 k = vec2(cos(a), sin(a)) * r;
    uv = mix(uv, k / vec2(ASP, 1.0) + 0.5, clamp(uKal * 1.5, 0.0, 1.0));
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
  }
  // pixelate
  if (uPixel > 0.0){
    vec2 ps = vec2(1.0 + uPixel * 28.0);
    if (uPixelMode == 1) ps.x = 1.0;
    if (uPixelMode == 2) ps *= 2.5;
    uv = (floor(uv * uRes / ps) + 0.5) * ps / uRes;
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

  // glitch block corruption
  if (uGlitch > 0.0 && inBlk > 0.5 && uGlitchMode == 2){
    float h = hash12(blk + tq);
    col = h < 0.33 ? col.brg : (h < 0.66 ? 1.0 - col : col.ggr);
  }

  // VHS colour: chroma bleed in YIQ, noise, tracking snow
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
    col = mix(col, m, clamp(uSmear, 0.0, 1.0));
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
    col += b / 12.0 * uBloom * (uBloomMode == 1 ? 4.0 : 2.5) * (1.0 + uKick);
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
  }
  // posterize
  if (uPoster > 0.0){
    float lv = mix(12.0, 2.0, clamp(uPoster, 0.0, 1.0));
    col = floor(col * lv + bayer8(fc) * 0.9) / lv;
  }

  // lens rim / overlay
  if (uLensOn > 0.0) deco_all(vUv, col);

  // CRT scanlines + grille + vignette
  if (uCrt > 0.0){
    float scan = 0.75 + 0.25 * sin(fc.y * 3.14159 * 0.9);
    float m = mod(fc.x, 3.0);
    vec3 grille = m < 1.0 ? vec3(1.0, 0.8, 0.8) : (m < 2.0 ? vec3(0.8, 1.0, 0.8) : vec3(0.8, 0.8, 1.0));
    col = mix(col, col * scan * grille * 1.3, clamp(uCrt, 0.0, 1.0));
    vec2 vv = uv * (1.0 - uv.yx);
    col *= mix(1.0, pow(clamp(vv.x * vv.y * 18.0, 0.0, 1.0), 0.3), clamp(uCrt, 0.0, 1.0));
  }

  // noise
  if (uNoise > 0.0){
    if (uNoiseMode == 0) col += (hash12(fc + fract(uTime * 13.7) * 500.0) - 0.5) * 0.25 * uNoise;
    else if (uNoiseMode == 1) col = mix(col, vec3(hash12(floor(fc / 2.0) + fract(uTime * 9.1) * 300.0)), 0.35 * uNoise);
    else {
      float d = step(0.9985 - 0.002 * uNoise, hash12(floor(fc / 3.0) + floor(uTime * 12.0) * 17.0));
      col = mix(col, vec3(0.9, 0.85, 0.7) * step(0.5, hash12(fc + uTime)), d);
      col *= 1.0 - 0.12 * uNoise * hash12(vec2(floor(uTime * 24.0), 1.0));
    }
  }

  // invert
  if (uInvert > 0.0){
    vec3 inv = 1.0 - col;
    if (uInvertMode == 2) inv = col * (1.0 - luma(col)) * 2.0 + (1.0 - luma(col)) * 0.2;
    col = mix(col, inv, clamp(uInvert, 0.0, 1.0));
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
