/*
 * painter.js — a "human" painter.
 * Works on any Canvas 2D context (browser <canvas> or Node @napi-rs/canvas).
 * The reference image is only a guide: the painter tones the canvas, sketches,
 * blocks in big messy masses back to front, builds up form area by area
 * (with a few corrections), adds detail where it matters and finishes with highlights.
 *
 *   const an = HumanPainter.analyze(rgba, W, H);          // rgba: Uint8ClampedArray
 *   const plan = HumanPainter.plan(an, { seed: 7 });
 *   const r = new HumanPainter.Renderer(paintCtx, heightCtx, plan);
 *   r.advanceTo(seconds);                                   // draws everything due by then
 *   HumanPainter.composite(paintRGBA, heightRGBA, an.texture, outRGBA, W, H);
 */
(function (root) {
  'use strict';

  // ---------- small helpers ----------
  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const smooth = (e0, e1, x) => { const t = clamp((x - e0) / (e1 - e0), 0, 1); return t * t * (3 - 2 * t); };

  function boxPass(s, d, w, h, r, horiz) {
    const inv = 1 / (2 * r + 1);
    if (horiz) {
      for (let y = 0; y < h; y++) {
        const o = y * w; let acc = 0;
        for (let i = -r; i <= r; i++) acc += s[o + clamp(i, 0, w - 1)];
        for (let x = 0; x < w; x++) {
          d[o + x] = acc * inv;
          acc += s[o + Math.min(x + r + 1, w - 1)] - s[o + Math.max(x - r, 0)];
        }
      }
    } else {
      for (let x = 0; x < w; x++) {
        let acc = 0;
        for (let i = -r; i <= r; i++) acc += s[clamp(i, 0, h - 1) * w + x];
        for (let y = 0; y < h; y++) {
          d[y * w + x] = acc * inv;
          acc += s[Math.min(y + r + 1, h - 1) * w + x] - s[Math.max(y - r, 0) * w + x];
        }
      }
    }
  }
  function blur(src, w, h, r) {
    if (r < 1) return Float32Array.from(src);
    const a = Float32Array.from(src), b = new Float32Array(w * h);
    for (let p = 0; p < 3; p++) { boxPass(a, b, w, h, r, true); boxPass(b, a, w, h, r, false); }
    return a;
  }
  function blurRGB(rgb, w, h, r) { return [blur(rgb[0], w, h, r), blur(rgb[1], w, h, r), blur(rgb[2], w, h, r)]; }

  function sample(ch, W, H, x, y) {
    const xi = clamp(x | 0, 0, W - 1), yi = clamp(y | 0, 0, H - 1);
    return ch[yi * W + xi];
  }
  function sampleRGB(rgb, W, H, x, y) {
    const xi = clamp(x | 0, 0, W - 1), yi = clamp(y | 0, 0, H - 1), i = yi * W + xi;
    return [rgb[0][i], rgb[1][i], rgb[2][i]];
  }
  const cdiff = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  const lum = (c) => 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];

  function saturate(c, s) {
    const l = lum(c);
    return [clamp(l + (c[0] - l) * s, 0, 255), clamp(l + (c[1] - l) * s, 0, 255), clamp(l + (c[2] - l) * s, 0, 255)];
  }

  // structure-tensor flow field: angle along edges, blended toward a right-handed hatch where flat
  function flowField(L, W, H, r, handAngle) {
    const N = W * H, gx = new Float32Array(N), gy = new Float32Array(N);
    for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
      const i = y * W + x;
      gx[i] = (L[i - W + 1] + 2 * L[i + 1] + L[i + W + 1]) - (L[i - W - 1] + 2 * L[i - 1] + L[i + W - 1]);
      gy[i] = (L[i + W - 1] + 2 * L[i + W] + L[i + W + 1]) - (L[i - W - 1] + 2 * L[i - W] + L[i - W + 1]);
    }
    const jxx = new Float32Array(N), jxy = new Float32Array(N), jyy = new Float32Array(N);
    for (let i = 0; i < N; i++) { jxx[i] = gx[i] * gx[i]; jxy[i] = gx[i] * gy[i]; jyy[i] = gy[i] * gy[i]; }
    const Bxx = blur(jxx, W, H, r), Bxy = blur(jxy, W, H, r), Byy = blur(jyy, W, H, r);
    const ang = new Float32Array(N), coh = new Float32Array(N), mag = new Float32Array(N);
    const hx = Math.cos(2 * handAngle), hy = Math.sin(2 * handAngle);
    for (let i = 0; i < N; i++) {
      const a = Bxx[i] - Byy[i], b = 2 * Bxy[i], tr = Bxx[i] + Byy[i] + 1e-6;
      const d = Math.sqrt(a * a + b * b);
      const c = Math.min(1, d / tr);
      coh[i] = c; mag[i] = Math.sqrt(gx[i] * gx[i] + gy[i] * gy[i]);
      // doubled-angle of gradient -> tangent is +90deg (i.e. negate the doubled vector)
      const tx = -a / (d + 1e-6), ty = -b / (d + 1e-6);
      const w = smooth(0.05, 0.45, c);
      const vx = w * tx + (1 - w) * 0.8 * hx, vy = w * ty + (1 - w) * 0.8 * hy;
      ang[i] = 0.5 * Math.atan2(vy, vx);
    }
    return { ang, coh, mag };
  }

  function kmeans(rgb, N, k, rng) {
    const S = 6000, pts = [];
    for (let s = 0; s < S; s++) { const i = (rng() * N) | 0; pts.push([rgb[0][i], rgb[1][i], rgb[2][i]]); }
    const cent = [pts[(rng() * S) | 0]];
    while (cent.length < k) {
      let best = null, bd = -1;
      for (let t = 0; t < 40; t++) {
        const p = pts[(rng() * S) | 0]; let d = 1e9;
        for (const c of cent) d = Math.min(d, cdiff(p, c));
        if (d > bd) { bd = d; best = p; }
      }
      cent.push(best.slice());
    }
    for (let it = 0; it < 12; it++) {
      const acc = cent.map(() => [0, 0, 0, 0]);
      for (const p of pts) {
        let bi = 0, bd = 1e9;
        for (let j = 0; j < k; j++) { const d = cdiff(p, cent[j]); if (d < bd) { bd = d; bi = j; } }
        const a = acc[bi]; a[0] += p[0]; a[1] += p[1]; a[2] += p[2]; a[3]++;
      }
      for (let j = 0; j < k; j++) if (acc[j][3]) cent[j] = [acc[j][0] / acc[j][3], acc[j][1] / acc[j][3], acc[j][2] / acc[j][3]];
    }
    return cent;
  }
  function nearest(pal, c) {
    let bi = 0, bd = 1e9;
    for (let j = 0; j < pal.length; j++) { const d = cdiff(pal[j], c); if (d < bd) { bd = d; bi = j; } }
    return pal[bi];
  }

  // ---------- analysis ----------
  function analyze(rgba, W, H, opts) {
    opts = opts || {};
    const N = W * H, rgb = [new Float32Array(N), new Float32Array(N), new Float32Array(N)], L = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      rgb[0][i] = rgba[i * 4]; rgb[1][i] = rgba[i * 4 + 1]; rgb[2][i] = rgba[i * 4 + 2];
      L[i] = 0.299 * rgb[0][i] + 0.587 * rgb[1][i] + 0.114 * rgb[2][i];
    }
    const scale = Math.sqrt(N / (1080 * 1350));
    const R = (v) => Math.max(1, Math.round(v * scale));
    const ref = {
      block: blurRGB(rgb, W, H, R(16)),
      build: blurRGB(rgb, W, H, R(6)),
      detail: blurRGB(rgb, W, H, R(1.5)),
    };
    const Lb2 = blur(L, W, H, R(2)), Lb8 = blur(L, W, H, R(7)), Lb3 = blur(L, W, H, R(3));
    const hand = -0.75;
    const coarse = flowField(blur(L, W, H, R(4)), W, H, R(16), hand);
    const fine = flowField(Lb2, W, H, R(5), hand);
    const sketchF = flowField(Lb3, W, H, R(4), hand);
    // detail map: where small-scale structure lives
    const det = new Float32Array(N);
    for (let i = 0; i < N; i++) det[i] = Math.abs(Lb2[i] - Lb8[i]);
    const detB = blur(det, W, H, R(6));
    let mx = 0; for (let i = 0; i < N; i += 7) if (detB[i] > mx) mx = detB[i];
    for (let i = 0; i < N; i++) detB[i] = Math.min(1, detB[i] / (mx * 0.7 + 1e-6));
    const rng = mulberry32((opts.seed || 1) * 31 + 7);
    const palette = kmeans(ref.build, N, opts.paletteSize || 14, rng);
    // canvas weave texture
    const tex = new Float32Array(N);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const w = 0.5 + 0.5 * Math.sin(x * 1.7) * Math.sin(y * 1.7);
      tex[y * W + x] = 1 - 0.03 * w - 0.025 * rng();
    }
    return { W, H, scale, rgb, L, Lb2, Lb8, ref, coarse, fine, sketchF, detail: detB, palette, texture: tex };
  }

  // ---------- stroke planning ----------
  function traceStroke(an, field, refRGB, x0, y0, Rr, maxSteps, minSteps, color, tol, rng, curv) {
    const { W, H } = an, pts = [[x0, y0]];
    let x = x0, y = y0, ldx = 0, ldy = 0;
    const flip = rng() < 0.5 ? -1 : 1;
    for (let i = 1; i <= maxSteps; i++) {
      const th = sample(field.ang, W, H, x, y);
      let dx = Math.cos(th) * flip, dy = Math.sin(th) * flip;
      if (i > 1) {
        if (dx * ldx + dy * ldy < 0) { dx = -dx; dy = -dy; }
        dx = curv * dx + (1 - curv) * ldx; dy = curv * dy + (1 - curv) * ldy;
        const n = Math.hypot(dx, dy) || 1; dx /= n; dy /= n;
      }
      const step = Rr * 0.85;
      const nx = x + dx * step, ny = y + dy * step;
      if (nx < -Rr || ny < -Rr || nx > W + Rr || ny > H + Rr) break;
      if (i > minSteps) { const c = sampleRGB(refRGB, W, H, nx, ny); if (cdiff(c, color) > tol) break; }
      x = nx; y = ny; ldx = dx; ldy = dy; pts.push([x, y]);
    }
    if (pts.length === 1) {
      const th = sample(field.ang, W, H, x0, y0);
      pts.push([x0 + Math.cos(th) * Rr * 0.7, y0 + Math.sin(th) * Rr * 0.7]);
    }
    return pts;
  }

  // densify through a Catmull-Rom spline, add hand wobble, widths and paint load
  function buildPath(pts, Rr, rng, wobble, ds) {
    const dense = [];
    const P = (i) => pts[clamp(i, 0, pts.length - 1)];
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = P(i - 1), p1 = P(i), p2 = P(i + 1), p3 = P(i + 2);
      const segLen = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
      const n = Math.max(1, Math.ceil(segLen / ds));
      for (let k = 0; k < n; k++) {
        const t = k / n, t2 = t * t, t3 = t2 * t;
        const f = (a, b, c, d) => 0.5 * ((2 * b) + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
        dense.push([f(p0[0], p1[0], p2[0], p3[0]), f(p0[1], p1[1], p2[1], p3[1])]);
      }
    }
    dense.push(pts[pts.length - 1].slice());
    const n = dense.length;
    const px = new Float32Array(n), py = new Float32Array(n), nx = new Float32Array(n), ny = new Float32Array(n), s = new Float32Array(n);
    let acc = 0;
    for (let i = 0; i < n; i++) {
      if (i > 0) acc += Math.hypot(dense[i][0] - dense[i - 1][0], dense[i][1] - dense[i - 1][1]);
      s[i] = acc;
    }
    const total = Math.max(acc, 1e-3);
    const ph = rng() * 6.28, ph2 = rng() * 6.28, f1 = 0.6 + rng() * 1.2, amp = wobble * (0.4 + rng() * 0.8);
    for (let i = 0; i < n; i++) {
      const a = dense[Math.max(0, i - 1)], b = dense[Math.min(n - 1, i + 1)];
      let tx = b[0] - a[0], ty = b[1] - a[1]; const l = Math.hypot(tx, ty) || 1; tx /= l; ty /= l;
      nx[i] = -ty; ny[i] = tx;
      const u = s[i] / total;
      const wob = amp * (Math.sin(u * 6.28 * f1 + ph) + 0.4 * Math.sin(u * 17 + ph2)) * Math.sin(Math.PI * u);
      px[i] = dense[i][0] + nx[i] * wob; py[i] = dense[i][1] + ny[i] * wob;
    }
    return { px, py, nx, ny, s, n, len: total };
  }

  function makeStroke(kind, path, Rr, color, color2, opts, rng) {
    const n = path.n, hw = new Float32Array(n), ld = new Float32Array(n);
    const L0 = opts.load0, decay = opts.decayLen;
    for (let i = 0; i < n; i++) {
      const u = path.s[i] / path.len;
      const press = (0.45 + 0.55 * smooth(0, 0.14, u)) * (1 - 0.4 * smooth(0.72, 1, u)) * (0.92 + 0.08 * Math.sin(u * 9 + Rr));
      hw[i] = Rr * press;
      ld[i] = L0 * Math.exp(-path.s[i] / decay);
    }
    const k = clamp(Math.round((2 * Rr) / (opts.bristleSpacing || 2.6)), opts.minBristles || 3, opts.maxBristles || 26);
    const bristles = [];
    for (let j = 0; j < k; j++) {
      const o = (k === 1 ? 0 : (j / (k - 1)) * 2 - 1) + (rng() - 0.5) * (1.6 / k);
      const m = rng() < 0.3 ? rng() * 0.85 : rng() * 0.15;
      const vj = (rng() - 0.5) * opts.valueJitter;
      const c = mix(color, color2, m).map((v, ci) => clamp(v + vj + (rng() - 0.5) * opts.chromaJitter, 0, 255) | 0);
      const opa = opts.alpha + (1 - opts.alpha) * (1 - lum(c) / 255) * 0.9;
      bristles.push({ o, c, a: (0.55 + 0.45 * rng()) * opa, dry: rng() * 0.8, hv: (140 + rng() * 115) | 0 });
    }
    return { kind, bw: opts.bw || 1.75, px: path.px, py: path.py, nx: path.nx, ny: path.ny, n, hw, ld, bristles, k, height: opts.height, endLoad: ld[n - 1], len: path.len };
  }

  function clusterOrder(items, W, H, cell, rng, within) {
    const cols = Math.ceil(W / cell), rows = Math.ceil(H / cell), buckets = new Map();
    for (const it of items) {
      const cx = clamp((it.x / cell) | 0, 0, cols - 1), cy = clamp((it.y / cell) | 0, 0, rows - 1);
      const key = cy * cols + cx;
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key).push(it);
    }
    const order = [];
    for (let r = 0; r < rows; r++) {
      const line = [];
      for (let c = 0; c < cols; c++) line.push(r * cols + (r % 2 ? cols - 1 - c : c));
      // a painter doesn't move perfectly: swap some neighbours
      for (let i = 0; i < line.length - 1; i++) if (rng() < 0.3) { const t = line[i]; line[i] = line[i + 1]; line[i + 1] = t; }
      order.push(...line);
    }
    const out = [];
    for (const key of order) {
      const b = buckets.get(key); if (!b) continue;
      b.sort(within);
      out.push(...b);
    }
    return out;
  }

  function plan(an, opts) {
    opts = Object.assign({ seed: 7 }, opts || {});
    const { W, H, scale } = an, rng = mulberry32(opts.seed);
    const S = (v) => v * scale;
    const stages = [];
    const pal = an.palette;

    function painterColor(refRGB, x, y, palMix, sat) {
      const c = sampleRGB(refRGB, W, H, x, y);
      return saturate(mix(c, nearest(pal, c), palMix), sat);
    }

    // 1) toning wash
    {
      const strokes = [], Rr = S(120), tone = [168, 150, 138];
      let y = -S(40);
      while (y < H + S(60)) {
        const pts = [], dir = strokes.length % 2 ? -1 : 1;
        for (let i = 0; i <= 6; i++) {
          const x = dir > 0 ? -S(80) + i * (W + S(160)) / 6 : W + S(80) - i * (W + S(160)) / 6;
          pts.push([x, y + (rng() - 0.5) * S(40) + i * S(6)]);
        }
        const path = buildPath(pts, Rr, rng, S(10), S(8));
        strokes.push(makeStroke('wash', path, Rr, tone, [150, 120, 112], { load0: 1, decayLen: 4000, alpha: 0.05, valueJitter: 10, chromaJitter: 4, bristleSpacing: 10, maxBristles: 24, bw: 2.2, height: false }, rng));
        y += Rr * 1.5;
      }
      stages.push({ name: 'wash', strokes, cursor: 'brush' });
    }

    // 2) sketch: trace strong edges like quick charcoal lines
    {
      const F = an.sketchF, cand = [], step = Math.max(3, S(6) | 0);
      let mags = [];
      for (let y = 4; y < H - 4; y += step) for (let x = 4; x < W - 4; x += step) mags.push(F.mag[y * W + x]);
      mags.sort((a, b) => a - b);
      const thr = mags[(mags.length * 0.86) | 0];
      for (let y = 4; y < H - 4; y += step) for (let x = 4; x < W - 4; x += step) {
        const m = F.mag[y * W + x]; if (m > thr) cand.push([m, x, y]);
      }
      cand.sort((a, b) => b[0] - a[0]);
      const used = new Uint8Array(W * H), lines = [];
      const mark = (x, y, r) => {
        for (let yy = Math.max(0, (y - r) | 0); yy <= Math.min(H - 1, (y + r) | 0); yy++)
          for (let xx = Math.max(0, (x - r) | 0); xx <= Math.min(W - 1, (x + r) | 0); xx++) used[yy * W + xx] = 1;
      };
      const st = S(4), maxN = 70;
      for (const [m, x0, y0] of cand) {
        if (used[y0 * W + x0]) continue;
        const halves = [];
        for (const sgn of [1, -1]) {
          const pts = []; let x = x0, y = y0, ldx = 0, ldy = 0;
          for (let i = 0; i < maxN; i++) {
            const th = sample(F.ang, W, H, x, y);
            let dx = Math.cos(th) * sgn, dy = Math.sin(th) * sgn;
            if (i > 0 && dx * ldx + dy * ldy < 0) { dx = -dx; dy = -dy; }
            x += dx * st; y += dy * st;
            if (x < 2 || y < 2 || x > W - 3 || y > H - 3) break;
            if (sample(F.mag, W, H, x, y) < thr * 0.55) break;
            if (i > 2 && used[(y | 0) * W + (x | 0)]) break;
            pts.push([x, y]); ldx = dx; ldy = dy;
          }
          halves.push(pts);
        }
        const line = halves[1].reverse().concat([[x0, y0]], halves[0]);
        if (line.length * st < S(45)) { mark(x0, y0, S(3)); continue; }
        for (const p of line) mark(p[0], p[1], S(7));
        lines.push(line);
        if (lines.length > 260) break;
      }
      // long gesture lines first, then shorter ones, loosely grouped by area
      lines.sort((a, b) => b.length - a.length);
      const strokes = [];
      for (const line of lines) {
        // overshoot both ends a little, like a loose hand
        const a = line[0], b = line[1], y2 = line[line.length - 1], z = line[line.length - 2];
        const os = S(4 + rng() * 10);
        const ex = (p, q) => { const l = Math.hypot(p[0] - q[0], p[1] - q[1]) || 1; return [p[0] + (p[0] - q[0]) / l * os, p[1] + (p[1] - q[1]) / l * os]; };
        const pts = [ex(a, b)].concat(line.filter((_, i) => i % 2 === 0), [ex(y2, z)]);
        const passes = rng() < 0.3 ? 2 : 1;
        for (let p = 0; p < passes; p++) {
          const off = p ? S(1.5 + rng() * 2) : 0;
          const shifted = pts.map((q) => [q[0] + off * (rng() - 0.5) * 2, q[1] + off * (rng() - 0.5) * 2]);
          const path = buildPath(shifted, S(1.2), rng, S(1.8), S(2.5));
          strokes.push(makeStroke('sketch', path, S(1.0 + rng() * 0.8), [52, 44, 54], [70, 60, 70], { load0: 1, decayLen: 1e5, alpha: 0.55, valueJitter: 10, chromaJitter: 4, bristleSpacing: 2, minBristles: 1, maxBristles: 2, height: false }, rng));
        }
      }
      stages.push({ name: 'sketch', strokes, cursor: 'pencil' });
    }

    // painting layers
    function layer(name, refRGB, field, Rmin, Rmax, spacingMul, keep, palMix, sat, tol, maxSteps, minSteps, curv, sopts, cell, darkFirst) {
      const cand = [];
      const sp = Rmax * spacingMul;
      for (let y = sp * 0.5; y < H; y += sp) for (let x = sp * 0.5; x < W; x += sp) {
        const jx = x + (rng() - 0.5) * sp, jy = y + (rng() - 0.5) * sp;
        if (!keep(jx, jy)) continue;
        cand.push({ x: jx, y: jy, r: rng() });
      }
      let ordered;
      if (cell) ordered = clusterOrder(cand, W, H, cell, rng, (a, b) => (darkFirst ? lumAt(a) - lumAt(b) : 0) + (a.r - b.r) * 40);
      else ordered = cand.sort((a, b) => (a.y / H + (a.r - 0.5) * 0.18 + lumAt(a) / 255 * 0.12) - (b.y / H + (b.r - 0.5) * 0.18 + lumAt(b) / 255 * 0.12));
      function lumAt(p) { return lum(sampleRGB(refRGB, W, H, p.x, p.y)); }
      const strokes = [];
      let load = 1, since = 0;
      for (const p of ordered) {
        const Rr = Rmin + (Rmax - Rmin) * Math.pow(rng(), 1.5);
        const color = painterColor(refRGB, p.x, p.y, palMix, sat);
        const pts = traceStroke(an, field, refRGB, p.x, p.y, Rr, maxSteps, minSteps, sampleRGB(refRGB, W, H, p.x, p.y), tol, rng, curv);
        const end = pts[pts.length - 1];
        let color2 = painterColor(refRGB, end[0], end[1], palMix, sat);
        if (rng() < 0.25) color2 = nearest(pal, mix(color, pal[(rng() * pal.length) | 0], 0.3));
        const path = buildPath(pts, Rr, rng, Rr * 0.12 + S(0.6), Math.max(S(1.6), Rr * 0.14));
        const s = makeStroke(name, path, Rr, color, color2, Object.assign({}, sopts, { load0: load }), rng);
        s.imp = sample(an.detail, W, H, p.x, p.y);
        s.reload = since === 0;
        strokes.push(s);
        load = s.endLoad; since++;
        if (load < sopts.reloadAt || since >= sopts.reloadEvery) { load = 1; since = 0; }
      }
      return strokes;
    }

    const base = { valueJitter: 14, chromaJitter: 8, height: true, decayLen: 380, reloadAt: 0.35, reloadEvery: 3 };
    // 3) block-in: big messy masses, back to front, darks before lights
    stages.push({
      name: 'block', cursor: 'brush',
      strokes: layer('block', an.ref.block, an.coarse, S(30), S(52), 1.05, () => rng() > 0.05, 0.15, 1.0, 60, 9, 3, 0.55,
        Object.assign({}, base, { alpha: 0.86, bristleSpacing: 3.4, maxBristles: 28, decayLen: S(520), reloadEvery: 2 }), 0, false),
    });
    // 4) build-up: medium strokes, area by area, with a few corrections
    {
      let strokes = layer('build', an.ref.build, an.coarse, S(9), S(17), 1.0,
        (x, y) => { const d = sample(an.detail, W, H, x, y); return d > 0.18 || rng() < 0.55; },
        0.1, 1.0, 30, 8, 2, 0.65,
        Object.assign({}, base, { alpha: 0.9, bristleSpacing: 2.4, maxBristles: 16, decayLen: S(300), reloadEvery: 4 }), S(230), true);
      // corrections: some strokes first go on a little off, then get repainted a few moments later
      const out = [], pending = [];
      for (let i = 0; i < strokes.length; i++) {
        const s = strokes[i];
        while (pending.length && pending[0].at <= i) out.push(pending.shift().s);
        if (rng() < 0.05) {
          const wrong = Object.assign({}, s, { wrong: true,
            bristles: s.bristles.map((b) => Object.assign({}, b, { c: b.c.map((v, ci) => clamp(v * (ci === 0 ? 1.12 : 0.86) + 18, 0, 255) | 0) })),
          });
          out.push(wrong);
          const fix = Object.assign({}, s, { hw: s.hw.map((v) => v * 1.15), bristles: s.bristles.map((b) => Object.assign({}, b, { a: Math.min(1, b.a * 1.1) })) });
          pending.push({ at: i + 12 + ((rng() * 25) | 0), s: fix });
        } else out.push(s);
      }
      while (pending.length) out.push(pending.shift().s);
      stages.push({ name: 'build', strokes: out, cursor: 'brush' });
    }
    // 5) details: small strokes only where there is structure
    stages.push({
      name: 'detail', cursor: 'brush',
      strokes: layer('detail', an.ref.detail, an.fine, S(2.6), S(5.5), 1.3,
        (x, y) => { const d = sample(an.detail, W, H, x, y); return d > 0.35 || (d > 0.18 && rng() < 0.3); },
        0.05, 1.03, 22, 5, 1, 0.8,
        Object.assign({}, base, { alpha: 0.95, bristleSpacing: 1.8, maxBristles: 7, minBristles: 3, decayLen: S(160), reloadEvery: 8 }), S(170), false),
    });
    // 6) highlights: a few thick, bright dabs at the brightest local peaks
    {
      const cand = [], st = Math.max(2, S(4) | 0);
      for (let y = 10; y < H - 10; y += st) for (let x = 10; x < W - 10; x += st) {
        const i = y * W + x, v = an.Lb2[i] - an.Lb8[i];
        if (an.Lb2[i] > 150 && v > 14) cand.push([v + an.Lb2[i] * 0.1, x, y]);
      }
      cand.sort((a, b) => b[0] - a[0]);
      const picked = [];
      for (const c of cand) {
        if (picked.every((p) => Math.hypot(p[1] - c[1], p[2] - c[2]) > S(34))) picked.push(c);
        if (picked.length >= 70) break;
      }
      const strokes = [];
      for (const [, x, y] of picked) {
        const base3 = sampleRGB(an.ref.detail, W, H, x, y);
        const col = saturate(mix(base3, [250, 248, 244], 0.7), 1.1);
        const th = sample(an.fine.ang, W, H, x, y), l = S(6 + rng() * 10);
        const pts = [[x - Math.cos(th) * l / 2, y - Math.sin(th) * l / 2], [x, y + S(1)], [x + Math.cos(th) * l / 2, y + Math.sin(th) * l / 2]];
        const Rr = S(2.5 + rng() * 3.5);
        const path = buildPath(pts, Rr, rng, S(0.6), S(1.2));
        const s = makeStroke('high', path, Rr, col, [255, 255, 252], { load0: 1, decayLen: 1e4, alpha: 1, valueJitter: 6, chromaJitter: 3, bristleSpacing: 1.6, maxBristles: 6, minBristles: 3, height: true }, rng);
        s.thick = true; s.imp = 1;
        strokes.push(s);
      }
      stages.push({ name: 'high', strokes, cursor: 'brush' });
    }

    // ---------- timeline ----------
    const T = Object.assign({ start: 0.6, wash: 1.4, sketch: 4.0, block: 6.0, build: 8.0, detail: 5.8, high: 1.6, hold: 3.4 }, opts.timing || {});
    let t = T.start;
    for (const st of stages) {
      const dur = T[st.name];
      const slow = st.name === 'detail' ? 3 : st.name === 'build' ? 1 : 0;
      const w = st.strokes.map((s) => Math.pow(s.len + 4, 0.65) * (1 + slow * (s.imp || 0)) + (s.reload ? 6 : 0));
      const tot = w.reduce((a, b) => a + b, 0);
      let acc = t;
      st.strokes.forEach((s, i) => { s.t0 = acc; acc += (w[i] / tot) * dur; s.t1 = acc; });
      st.t0 = t; st.t1 = t + dur; st.rate = st.strokes.length / dur;
      t += dur;
    }
    const all = [];
    for (const st of stages) for (const s of st.strokes) { s.stage = st.name; all.push(s); }
    return { W, H, stages, strokes: all, duration: t + T.hold, paintEnd: t, ground: [236, 233, 227] };
  }

  // ---------- rendering ----------
  // makeCanvas(w, h) -> a canvas object with getContext('2d'); needed for the seamless toning wash
  function Renderer(ctx, hctx, plan, makeCanvas) {
    this.ctx = ctx; this.hctx = hctx; this.plan = plan;
    this.i = 0; this.drawn = 0; // index of current stroke, points drawn in it
    ctx.fillStyle = `rgb(${plan.ground.join(',')})`; ctx.fillRect(0, 0, plan.W, plan.H);
    hctx.fillStyle = '#000'; hctx.fillRect(0, 0, plan.W, plan.H);
    ctx.lineCap = hctx.lineCap = 'round'; ctx.lineJoin = hctx.lineJoin = 'round';
    this.tip = null;
    if (makeCanvas) {
      // the wash is painted whole on its own layer, then revealed by an opaque mask that follows the brush
      const { W, H } = plan;
      this.washC = makeCanvas(W, H); this.maskC = makeCanvas(W, H); this.tmpC = makeCanvas(W, H);
      const real = { ctx: this.ctx, hctx: this.hctx };
      this.ctx = this.washC.getContext('2d'); this.hctx = this.ctx;
      for (const s of plan.strokes) if (s.kind === 'wash') this.drawRange(s, 0, s.n - 1);
      this.ctx = real.ctx; this.hctx = real.hctx;
      const m = this.maskC.getContext('2d'); m.lineCap = 'round'; m.lineJoin = 'round'; m.strokeStyle = '#fff';
    }
  }
  Renderer.prototype.revealWash = function (s, a, b) {
    const m = this.maskC.getContext('2d');
    let mx = 0; for (let i = 0; i < s.n; i++) mx = Math.max(mx, s.hw[i]);
    m.lineWidth = 2 * mx + 10;
    m.beginPath();
    for (let i = a; i <= b; i++) { if (i === a) m.moveTo(s.px[i], s.py[i]); else m.lineTo(s.px[i], s.py[i]); }
    if (a === b) m.lineTo(s.px[a] + 0.1, s.py[a]);
    m.stroke();
    const t = this.tmpC.getContext('2d'), W = this.plan.W, H = this.plan.H;
    t.globalCompositeOperation = 'copy'; t.drawImage(this.washC, 0, 0);
    t.globalCompositeOperation = 'destination-in'; t.drawImage(this.maskC, 0, 0);
    t.globalCompositeOperation = 'source-over';
    this.ctx.fillStyle = `rgb(${this.plan.ground.join(',')})`; this.ctx.fillRect(0, 0, W, H);
    this.ctx.drawImage(this.tmpC, 0, 0);
  };
  Renderer.prototype.drawRange = function (s, a, b) {
    if (b <= a) return;
    const ctx = this.ctx, hctx = this.hctx, CH = s.kind === 'sketch' || s.kind === 'wash' ? 1e9 : 4;
    ctx.lineCap = hctx.lineCap = s.kind === 'sketch' ? 'round' : 'butt';
    for (let j = 0; j < s.bristles.length; j++) {
      const br = s.bristles[j];
      for (let c = a; c < b; c += CH) {
        const e = Math.min(b, c + CH);
        const load = s.ld[c];
        if (s.kind !== 'sketch' && load < br.dry * 0.6) continue;
        const hw = s.hw[c];
        const lw = s.kind === 'sketch' ? hw * 1.6 : Math.max(0.9, ((2 * hw) / s.k) * s.bw);
        const alpha = br.a * (s.kind === 'sketch' ? 1 : 0.45 + 0.55 * Math.min(1, load));
        ctx.strokeStyle = `rgba(${br.c[0]},${br.c[1]},${br.c[2]},${alpha.toFixed(3)})`;
        ctx.lineWidth = lw;
        ctx.beginPath();
        for (let i = c; i <= e; i++) {
          const off = br.o * s.hw[i];
          const x = s.px[i] + s.nx[i] * off, y = s.py[i] + s.ny[i] * off;
          if (i === c) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.stroke();
        if (s.height && (j % 2 === 0 || s.thick)) {
          hctx.strokeStyle = `rgba(${br.hv},${br.hv},${br.hv},${s.thick ? 1 : 0.75})`;
          hctx.lineWidth = lw * (s.thick ? 1.1 : 1.2);
          hctx.beginPath();
          for (let i = c; i <= e; i++) {
            const off = br.o * s.hw[i];
            const x = s.px[i] + s.nx[i] * off, y = s.py[i] + s.ny[i] * off;
            if (i === c) hctx.moveTo(x, y); else hctx.lineTo(x, y);
          }
          hctx.stroke();
        }
      }
    }
  };
  Renderer.prototype.advanceTo = function (t) {
    const S = this.plan.strokes;
    while (this.i < S.length) {
      const s = S[this.i];
      if (t < s.t0) break;
      const u = clamp((t - s.t0) / Math.max(1e-6, s.t1 - s.t0), 0, 1);
      const upto = Math.round(u * (s.n - 1));
      if (s.kind === 'wash' && this.washC) this.revealWash(s, Math.max(0, this.drawn - 1), upto);
      else this.drawRange(s, Math.max(0, this.drawn - 1), upto);
      this.drawn = Math.max(this.drawn, upto);
      this.tip = { x: s.px[upto], y: s.py[upto], stage: s.stage, color: s.bristles[0].c, r: s.hw[upto] };
      if (u >= 1) { this.i++; this.drawn = 0; } else break;
    }
    if (this.i >= S.length) this.tip = null;
  };
  Renderer.prototype.stageAt = function (t) {
    for (const st of this.plan.stages) if (t >= st.t0 && t < st.t1) return st;
    return null;
  };

  // shade paint with bristle ridges + canvas weave
  function composite(paint, height, tex, out, W, H, k) {
    k = k === undefined ? 0.0007 : k;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = y * W + x, p = i * 4;
        const ia = (Math.max(0, y - 1) * W + Math.max(0, x - 1)) * 4, ib = (Math.min(H - 1, y + 1) * W + Math.min(W - 1, x + 1)) * 4;
        const d = height[ia] - height[ib];
        const sh = (1 + clamp(d * k, -0.22, 0.22)) * tex[i];
        out[p] = clamp(paint[p] * sh, 0, 255);
        out[p + 1] = clamp(paint[p + 1] * sh, 0, 255);
        out[p + 2] = clamp(paint[p + 2] * sh, 0, 255);
        out[p + 3] = 255;
      }
    }
  }

  const api = { analyze, plan, Renderer, composite, mulberry32 };
  root.HumanPainter = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : globalThis);
