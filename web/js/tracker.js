// MediaPipe face + hands (same models as obsFxMediaPipe), run round-robin on the webcam,
// plus the region mask and the overlay layer (dots, mesh, skeletons, HUD brackets) drawn in screen space.
import { FilesetResolver, HandLandmarker, FaceLandmarker } from '../vendor/vision_bundle.mjs';

// ordered loops (canonical MediaPipe face mesh indices)
const OVAL = [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109];
const EYE_L = [33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246];
const EYE_R = [263, 249, 390, 373, 374, 380, 381, 382, 362, 398, 384, 385, 386, 387, 388, 466];
const LIPS = [61, 146, 91, 181, 84, 17, 314, 405, 321, 375, 291, 409, 270, 269, 267, 0, 37, 39, 40, 185];
const KEYPTS = [1, 33, 263, 61, 291, 199, 10, 152, 234, 454, 468, 473];
const HAND_BONES = [[0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [5, 9], [9, 10], [10, 11], [11, 12], [9, 13], [13, 14], [14, 15], [15, 16], [13, 17], [0, 17], [17, 18], [18, 19], [19, 20]];

export const REGIONS = ['whole frame', 'face (oval)', 'face skin', 'eyes', 'mouth', 'eyes + mouth', 'eye bar', 'hands', 'face + hands'];
export const OVERLAYS = ['skeleton', 'mesh dots', 'tessellation', 'HUD brackets', 'everything'];

export class Tracker {
  constructor() {
    this.ready = false;
    this.face = null; this.hands = []; this.handsWorld = [];
    this.tFace = 0; this.tHands = 0;
    this.turn = 0; this.lastVideoTime = -1;
    this.mask = document.createElement('canvas');
    this.mask.width = 320; this.mask.height = 180;
    this.mctx = this.mask.getContext('2d');
    this.over = document.createElement('canvas');
    this.octx = this.over.getContext('2d');
    this.tess = null;
    this.pinch = [0, 0];
    this.onPinch = null;
    this.onProgress = null;
    this.status = 'loading';
    // locks: a snapshot that stops following the camera and floats gently in space
    this.lock = { face: null, hands: null, world: null, t0: 0 };
  }

  get faceLocked() { return !!this.lock.face; }
  get handsLocked() { return !!this.lock.hands; }
  // returns the new state; locking needs something tracked right now
  toggleLock(what, now) {
    const L = this.lock;
    if (what === 'face') {
      if (L.face) { L.face = null; return false; }
      if (!this.face) return false;
      L.face = this.face.map(p => ({ x: p.x, y: p.y, z: p.z }));
    } else {
      if (L.hands) { L.hands = null; L.world = null; return false; }
      if (!this.hands.length) return false;
      L.hands = this.hands.map(h => h.map(p => ({ x: p.x, y: p.y, z: p.z })));
      L.world = this.handsWorld.map(h => h.map(p => ({ x: p.x, y: p.y, z: p.z })));
    }
    L.t0 = now / 1000;
    return true;
  }

  // slow drift, bob, tilt and yaw around the snapshot's centre (normalised coords + world metres)
  static float(pts, t, ph, cen, world) {
    const yaw = Math.sin(t * 0.21 + ph) * 0.35, tilt = Math.sin(t * 0.17 + ph * 2) * 0.12, roll = Math.sin(t * 0.13 + ph * 3) * 0.1;
    const dx = world ? 0 : Math.sin(t * 0.11 + ph) * 0.03, dy = world ? 0 : Math.sin(t * 0.19 + ph * 1.7) * 0.025;
    const sc = world ? 1 : 1 + Math.sin(t * 0.23 + ph) * 0.04;
    const cy = Math.cos(yaw), sy = Math.sin(yaw), ct = Math.cos(tilt), st = Math.sin(tilt), cr = Math.cos(roll), sr = Math.sin(roll);
    return pts.map(p => {
      let x = p.x - cen.x, y = p.y - cen.y, z = p.z - cen.z;
      let x1 = x * cy + z * sy, z1 = -x * sy + z * cy;          // yaw
      let y1 = y * ct - z1 * st, z2 = y * st + z1 * ct;         // tilt
      let x2 = x1 * cr - y1 * sr, y2 = x1 * sr + y1 * cr;       // roll
      return { x: cen.x + x2 * sc + dx, y: cen.y + y2 * sc + dy, z: cen.z + z2 * sc };
    });
  }

  applyLocks(now) {
    const L = this.lock, t = now / 1000 - L.t0;
    const centre = (pts) => { let x = 0, y = 0, z = 0; for (const p of pts) { x += p.x; y += p.y; z += p.z; } const n = pts.length || 1; return { x: x / n, y: y / n, z: z / n }; };
    if (L.face) this.face = Tracker.float(L.face, t, 0.0, centre(L.face));
    if (L.hands) {
      this.hands = L.hands.map((h, i) => Tracker.float(h, t, 1.3 + i * 2.1, h[9]));
      this.handsWorld = L.world.map((h, i) => Tracker.float(h, t, 1.3 + i * 2.1, h[9], true));
    }
  }

  async init() {
    try {
      const fs = await FilesetResolver.forVisionTasks('./vendor');
      const mk = async (Cls, file, extra) => {
        for (const delegate of ['GPU', 'CPU']) {
          try {
            return await Cls.createFromOptions(fs, { baseOptions: { modelAssetPath: './vendor/' + file, delegate }, runningMode: 'VIDEO', ...extra });
          } catch (e) { console.warn(file, delegate, e); }
        }
        return null;
      };
      const prog = (k) => this.onProgress && this.onProgress(k);
      prog('wasm');
      this.handLm = await mk(HandLandmarker, 'hand_landmarker.task', { numHands: 2, minHandDetectionConfidence: 0.5, minTrackingConfidence: 0.4 });
      prog('hands');
      this.faceLm = await mk(FaceLandmarker, 'face_landmarker.task', { numFaces: 1, minTrackingConfidence: 0.4 });
      prog('face');
      this.tess = FaceLandmarker.FACE_LANDMARKS_TESSELATION;
      this.ready = true;
      this.status = 'tracking';
    } catch (e) {
      console.warn('mediapipe failed', e);
      this.status = 'no tracking';
      if (this.onProgress) this.onProgress('models');
    }
  }

  // need = { face, hands }
  update(video, now, need) {
    if (!this.ready || !video || video.readyState < 2) return;
    if (video.currentTime === this.lastVideoTime) return;
    this.lastVideoTime = video.currentTime;
    const order = ['hands', 'face'].filter(k => need[k] && !(k === 'face' ? this.lock.face : this.lock.hands));
    if (!order.length) return;
    const k = order[this.turn++ % order.length];
    try {
      if (k === 'hands' && this.handLm) {
        const r = this.handLm.detectForVideo(video, now);
        this.hands = r.landmarks || [];
        this.handsWorld = r.worldLandmarks || [];
        this.tHands = now;
        this.checkPinch();
      } else if (k === 'face' && this.faceLm) {
        const r = this.faceLm.detectForVideo(video, now);
        this.face = r.faceLandmarks && r.faceLandmarks[0] || null;
        this.tFace = now;
      }
    } catch (e) { /* skip a frame */ }
    if (now - this.tHands > 600 && !this.lock.hands) { this.hands = []; this.handsWorld = []; }
    if (now - this.tFace > 600 && !this.lock.face) this.face = null;
  }

  checkPinch() {
    for (let i = 0; i < 2; i++) {
      const h = this.hands[i];
      let p = 0;
      if (h) {
        const sz = Math.hypot(h[0].x - h[9].x, h[0].y - h[9].y) + 1e-4;
        const d = Math.hypot(h[4].x - h[8].x, h[4].y - h[8].y) / sz;
        p = Math.max(0, Math.min(1, 1.3 - d * 2.2));
      }
      if (p > 0.8 && this.pinch[i] <= 0.8 && this.onPinch) this.onPinch(i);
      this.pinch[i] = p;
    }
  }

  // video-normalised landmark -> screen uv (GL, y up), mirrored, cover-fit
  setView(sa, ca) { this.sa = sa; this.ca = ca; }
  uv(p) {
    let px = p.x - 0.5, py = p.y - 0.5;
    if (this.sa > this.ca) py /= this.ca / this.sa; else px /= this.sa / this.ca;
    return [0.5 - px, 0.5 - py];
  }
  // screen-space canvas coords (y down)
  sp(p, w, h) { const u = this.uv(p); return [u[0] * w, (1 - u[1]) * h]; }

  handInfo(i) {
    const h = this.hands[i];
    if (!h) return [0, 0, 0, 0];
    const u = this.uv(h[9]);
    return [u[0], u[1], this.pinch[i], 1];
  }
  faceInfo() {
    if (!this.face) return null;
    const f = this.face;
    const c = this.uv(f[1]);
    const a = this.uv(f[234]), b = this.uv(f[454]);
    const t = this.uv(f[10]), d = this.uv(f[152]);
    const asp = this.sa;
    const w = Math.hypot((a[0] - b[0]) * asp, a[1] - b[1]);
    const hgt = Math.hypot((t[0] - d[0]) * asp, t[1] - d[1]);
    return { x: c[0], y: c[1], r: Math.max(w, hgt) * 0.62, ang: Math.atan2(b[1] - a[1], (b[0] - a[0]) * asp) };
  }
  handSize(i) {
    const h = this.hands[i];
    if (!h) return 0.1;
    const a = this.uv(h[0]), b = this.uv(h[12]);
    return Math.hypot((a[0] - b[0]) * this.sa, a[1] - b[1]);
  }

  // ---------------- region mask
  poly(ctx, pts, idx, w, h, scale = 1) {
    const P = idx.map(i => this.sp(pts[i], w, h));
    let cx = 0, cy = 0;
    for (const p of P) { cx += p[0]; cy += p[1]; }
    cx /= P.length; cy /= P.length;
    ctx.beginPath();
    P.forEach((p, i) => {
      const x = cx + (p[0] - cx) * scale, y = cy + (p[1] - cy) * scale;
      i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
    });
    ctx.closePath();
    ctx.fill();
  }

  drawMask(region, scale = 1) {
    const ctx = this.mctx, w = this.mask.width, h = this.mask.height;
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#fff';
    ctx.strokeStyle = '#fff';
    ctx.lineCap = ctx.lineJoin = 'round';
    if (region === 0) { ctx.fillRect(0, 0, w, h); return; }
    const f = this.face;
    const wantFace = [1, 2, 8].includes(region);
    if (f && wantFace) this.poly(ctx, f, OVAL, w, h, 1.05 * scale);
    if (f && region === 2) {
      ctx.fillStyle = '#000';
      this.poly(ctx, f, EYE_L, w, h, 1.5); this.poly(ctx, f, EYE_R, w, h, 1.5); this.poly(ctx, f, LIPS, w, h, 1.2);
      ctx.fillStyle = '#fff';
    }
    if (f && (region === 3 || region === 5)) { this.poly(ctx, f, EYE_L, w, h, 1.7 * scale); this.poly(ctx, f, EYE_R, w, h, 1.7 * scale); }
    if (f && (region === 4 || region === 5)) this.poly(ctx, f, LIPS, w, h, 1.25 * scale);
    if (f && region === 6) {
      const a = this.sp(f[33], w, h), b = this.sp(f[263], w, h);
      const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
      ctx.save();
      ctx.translate((a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
      ctx.rotate(Math.atan2(b[1] - a[1], b[0] - a[0]));
      ctx.fillRect(-d * scale, -d * 0.22 * scale, d * 2 * scale, d * 0.44 * scale);
      ctx.restore();
    }
    if (region === 7 || region === 8) {
      for (const hd of this.hands) {
        const a = this.sp(hd[0], w, h), b = this.sp(hd[9], w, h);
        ctx.lineWidth = Math.hypot(a[0] - b[0], a[1] - b[1]) * 0.42 * scale;
        for (const [i, j] of HAND_BONES) {
          const A = this.sp(hd[i], w, h), B = this.sp(hd[j], w, h);
          ctx.beginPath(); ctx.moveTo(A[0], A[1]); ctx.lineTo(B[0], B[1]); ctx.stroke();
        }
        this.poly(ctx, hd, [0, 1, 5, 9, 13, 17], w, h, 1.1);
      }
    }
  }

  // ---------------- overlay layer
  drawOverlay(mode, w, h, t, hue) {
    const c = this.over;
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    const ctx = this.octx;
    ctx.clearRect(0, 0, w, h);
    if (mode < 0) return;
    const col = (k) => `hsl(${((hue * 360 + k * 360 + t * 40) % 360 + 360) % 360},100%,60%)`;
    const all = mode === 4;
    const f = this.face;
    ctx.lineCap = ctx.lineJoin = 'round';
    if (f && (mode === 2 || all) && this.tess) {
      ctx.strokeStyle = col(0.1);
      ctx.globalAlpha = 0.55;
      ctx.lineWidth = Math.max(1, h / 900);
      ctx.beginPath();
      for (const e of this.tess) {
        const A = this.sp(f[e.start], w, h), B = this.sp(f[e.end], w, h);
        ctx.moveTo(A[0], A[1]); ctx.lineTo(B[0], B[1]);
      }
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
    if (f && (mode === 1 || all)) {
      const r = Math.max(1.2, h / 500);
      for (let i = 0; i < f.length; i += (all ? 3 : 1)) {
        const P = this.sp(f[i], w, h);
        ctx.fillStyle = col((f[i].z || 0) * 4 + i / f.length * 0.5);
        ctx.fillRect(P[0] - r / 2, P[1] - r / 2, r, r);
      }
      ctx.fillStyle = '#fff';
      for (const i of KEYPTS) { if (!f[i]) continue; const P = this.sp(f[i], w, h); ctx.beginPath(); ctx.arc(P[0], P[1], r * 1.8, 0, 7); ctx.fill(); }
    }
    if (mode === 0 || all) {
      ctx.lineWidth = Math.max(2, h / 260);
      this.hands.forEach((hd, k) => {
        ctx.strokeStyle = col(0.3 + k * 0.3);
        ctx.shadowColor = ctx.strokeStyle; ctx.shadowBlur = 12;
        ctx.beginPath();
        for (const [i, j] of HAND_BONES) {
          const A = this.sp(hd[i], w, h), B = this.sp(hd[j], w, h);
          ctx.moveTo(A[0], A[1]); ctx.lineTo(B[0], B[1]);
        }
        ctx.stroke();
        ctx.shadowBlur = 0;
        ctx.fillStyle = '#fff';
        hd.forEach((p, i) => {
          const P = this.sp(p, w, h);
          const rr = [4, 8, 12, 16, 20].includes(i) ? ctx.lineWidth * 1.8 : ctx.lineWidth * 0.9;
          ctx.beginPath(); ctx.arc(P[0], P[1], rr, 0, 7); ctx.fill();
        });
      });
    }
    if (mode === 3 || all) {
      ctx.strokeStyle = col(0.5);
      ctx.fillStyle = ctx.strokeStyle;
      ctx.lineWidth = Math.max(2, h / 400);
      const box = (pts) => {
        let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
        for (const p of pts) { const P = this.sp(p, w, h); x0 = Math.min(x0, P[0]); y0 = Math.min(y0, P[1]); x1 = Math.max(x1, P[0]); y1 = Math.max(y1, P[1]); }
        const m = 12, L = Math.min(x1 - x0, y1 - y0) * 0.25 + 10;
        x0 -= m; y0 -= m; x1 += m; y1 += m;
        ctx.beginPath();
        ctx.moveTo(x0, y0 + L); ctx.lineTo(x0, y0); ctx.lineTo(x0 + L, y0);
        ctx.moveTo(x1 - L, y0); ctx.lineTo(x1, y0); ctx.lineTo(x1, y0 + L);
        ctx.moveTo(x1, y1 - L); ctx.lineTo(x1, y1); ctx.lineTo(x1 - L, y1);
        ctx.moveTo(x0 + L, y1); ctx.lineTo(x0, y1); ctx.lineTo(x0, y1 - L);
        ctx.stroke();
      };
      if (f) box(OVAL.map(i => f[i]));
      this.hands.forEach((hd) => box(hd));
    }
  }
}
