/* Night Guard sound engine.
   Every sound is a recipe, not a recording: a few numbers go in and the same samples
   come out, in the browser and in Node. Nothing here is game audio. The three music-box
   tunes are public-domain melodies taken from published scores: Bizet's Toreador March
   (1875), Henry Clay Work's My Grandfather's Clock (1876) and Pop Goes the Weasel. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.NightGuard = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const TAU = Math.PI * 2;

  // ---------- randomness: seeded, so a take always sounds the same ----------
  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function makeCtx(sr, seed, pitch) {
    const rnd = mulberry32(Math.imul(seed | 0, 2654435761) ^ 0x5bd1e995);
    const X = { sr, pitch, rnd };
    X.n = (s) => Math.max(1, Math.round(s * sr));
    X.buf = (s) => new Float32Array(X.n(s));
    X.r = (a, b) => a + (b - a) * rnd();
    X.pick = (arr) => arr[Math.floor(rnd() * arr.length)];
    return X;
  }

  // ---------- buffers ----------
  function add(dst, src, at, g) {
    at = at | 0;
    if (g === undefined) g = 1;
    const n = Math.min(src.length, dst.length - at);
    for (let i = Math.max(0, -at); i < n; i++) dst[i + at] += src[i] * g;
    return dst;
  }
  function mulArr(x, e) { for (let i = 0; i < x.length; i++) x[i] *= e[i]; return x; }
  function scale(x, g) { for (let i = 0; i < x.length; i++) x[i] *= g; return x; }
  function peak(x) { let m = 0; for (let i = 0; i < x.length; i++) { const a = Math.abs(x[i]); if (a > m) m = a; } return m; }
  function normalize(x, to) { const p = peak(x); if (p > 0) scale(x, to / p); return x; }
  function pad(x, extra) { const o = new Float32Array(x.length + Math.max(0, extra | 0)); o.set(x); return o; }

  // piecewise-linear curve over time: points [[seconds, value], ...]
  function curve(X, points, n) {
    const out = new Float32Array(n), sr = X.sr, last = points.length - 1;
    let j = 0;
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      while (j < last && t > points[j + 1][0]) j++;
      const p0 = points[j];
      if (j === last || t <= p0[0]) { out[i] = p0[1]; continue; }
      const p1 = points[j + 1], span = p1[0] - p0[0];
      out[i] = span > 0 ? p0[1] + (p1[1] - p0[1]) * (t - p0[0]) / span : p1[1];
    }
    return out;
  }

  // attack, then exponential decay
  function decayEnv(X, n, attack, tau) {
    const out = new Float32Array(n), sr = X.sr;
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      out[i] = t < attack ? t / attack : Math.exp(-(t - attack) / tau);
    }
    return out;
  }

  // ---------- sources ----------
  function polyblep(t, dt) {
    if (t < dt) { t /= dt; return t + t - t * t - 1; }
    if (t > 1 - dt) { t = (t - 1) / dt; return t * t + t + t + 1; }
    return 0;
  }
  function osc(X, type, freq, n, phase) {
    const out = new Float32Array(n), sr = X.sr, fa = typeof freq === "number" ? null : freq;
    let ph = phase || 0;
    for (let i = 0; i < n; i++) {
      const f = fa ? fa[i] : freq, dt = Math.min(0.49, Math.abs(f) / sr);
      let v;
      if (type === "sine") v = Math.sin(TAU * ph);
      else if (type === "saw") v = 2 * ph - 1 - polyblep(ph, dt);
      else if (type === "square") v = (ph < 0.5 ? 1 : -1) + polyblep(ph, dt) - polyblep((ph + 0.5) % 1, dt);
      else v = 1 - 4 * Math.abs(ph - 0.5);
      out[i] = v;
      ph += dt;
      if (ph >= 1) ph -= Math.floor(ph);
    }
    return out;
  }
  function noise(X, n) { const o = new Float32Array(n); for (let i = 0; i < n; i++) o[i] = X.rnd() * 2 - 1; return o; }
  // smooth random motion in [-1, 1], a new target `rate` times a second
  function wander(X, rate, n) {
    const o = new Float32Array(n), step = X.sr / rate;
    let a = X.rnd() * 2 - 1, b = X.rnd() * 2 - 1, next = step, start = 0;
    for (let i = 0; i < n; i++) {
      if (i >= next) { a = b; b = X.rnd() * 2 - 1; start = next; next += step; }
      const u = (i - start) / step, s = (1 - Math.cos(Math.PI * u)) / 2;
      o[i] = a + (b - a) * s;
    }
    return o;
  }

  // ---------- filters ----------
  function biquad(X, x, type, freq, q, gainDb) {
    const n = x.length, out = new Float32Array(n), sr = X.sr;
    const fa = typeof freq === "number" ? null : freq;
    if (q === undefined) q = 0.707;
    const qa = typeof q === "number" ? null : q;
    let b0 = 0, b1 = 0, b2 = 0, a1 = 0, a2 = 0, x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    const set = (f, Q) => {
      f = Math.min(Math.max(f, 10), sr * 0.45);
      Q = Math.max(0.1, Q);
      const w = TAU * f / sr, cw = Math.cos(w), al = Math.sin(w) / (2 * Q);
      let B0, B1, B2, A0, A1, A2;
      if (type === "lp") { B0 = (1 - cw) / 2; B1 = 1 - cw; B2 = B0; A0 = 1 + al; A1 = -2 * cw; A2 = 1 - al; }
      else if (type === "hp") { B0 = (1 + cw) / 2; B1 = -(1 + cw); B2 = B0; A0 = 1 + al; A1 = -2 * cw; A2 = 1 - al; }
      else if (type === "bp") { B0 = al; B1 = 0; B2 = -al; A0 = 1 + al; A1 = -2 * cw; A2 = 1 - al; }
      else { const A = Math.pow(10, (gainDb || 0) / 40); B0 = 1 + al * A; B1 = -2 * cw; B2 = 1 - al * A; A0 = 1 + al / A; A1 = -2 * cw; A2 = 1 - al / A; }
      b0 = B0 / A0; b1 = B1 / A0; b2 = B2 / A0; a1 = A1 / A0; a2 = A2 / A0;
    };
    set(fa ? fa[0] : freq, qa ? qa[0] : q);
    const varying = fa || qa;
    for (let i = 0; i < n; i++) {
      if (varying && (i & 15) === 0) set(fa ? fa[i] : freq, qa ? qa[i] : q);
      const xi = x[i], yi = b0 * xi + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      x2 = x1; x1 = xi; y2 = y1; y1 = yi;
      out[i] = yi;
    }
    return out;
  }
  const lp = (X, x, f, q) => biquad(X, x, "lp", f, q);
  const hp = (X, x, f, q) => biquad(X, x, "hp", f, q);
  const bp = (X, x, f, q) => biquad(X, x, "bp", f, q);

  // ---------- effects ----------
  function drive(x, amt) {
    if (amt <= 0) return x;
    const pk = peak(x) || 1, k = 1 + amt, nrm = Math.tanh(k);
    for (let i = 0; i < x.length; i++) x[i] = Math.tanh((x[i] / pk) * k) / nrm * pk;
    return x;
  }
  function crush(x, bits, hold) {
    const q = Math.pow(2, bits - 1), pk = peak(x) || 1;
    let h = 0;
    for (let i = 0; i < x.length; i++) {
      if (i % hold === 0) h = Math.round((x[i] / pk) * q) / q * pk;
      x[i] = h;
    }
    return x;
  }
  function ringmod(X, x, f, mix) {
    const sr = X.sr;
    for (let i = 0; i < x.length; i++) x[i] = x[i] * (1 - mix) + x[i] * Math.sin(TAU * f * i / sr) * mix;
    return x;
  }
  function echo(X, x, time, fb, mix, tail) {
    const d = X.n(time), out = pad(x, X.n(tail));
    const line = new Float32Array(out.length);
    for (let i = 0; i < out.length; i++) {
      const del = i >= d ? line[i - d] : 0;
      line[i] = out[i] + del * fb;
      out[i] = out[i] + del * mix;
    }
    return out;
  }
  // Freeverb, mono
  function reverb(X, x, mix, size, damp, tail) {
    if (mix <= 0) return x;
    const sr = X.sr, sc = sr / 44100, n = x.length + X.n(tail);
    const combs = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617].map((l) => ({ b: new Float32Array(Math.round(l * sc)), i: 0, f: 0 }));
    const aps = [556, 441, 341, 225].map((l) => ({ b: new Float32Array(Math.round(l * sc)), i: 0 }));
    const fb = 0.7 + 0.28 * size, d1 = damp, d2 = 1 - damp;
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const dry = i < x.length ? x[i] : 0, inp = dry * 0.015;
      let acc = 0;
      for (let c = 0; c < 8; c++) {
        const cb = combs[c], o = cb.b[cb.i];
        cb.f = o * d2 + cb.f * d1;
        cb.b[cb.i] = inp + cb.f * fb;
        if (++cb.i >= cb.b.length) cb.i = 0;
        acc += o;
      }
      for (let a = 0; a < 4; a++) {
        const ap = aps[a], bo = ap.b[ap.i], o = bo - acc;
        ap.b[ap.i] = acc + bo * 0.5;
        if (++ap.i >= ap.b.length) ap.i = 0;
        acc = o;
      }
      out[i] = dry * (1 - mix * 0.45) + acc * 3 * mix;
    }
    return out;
  }
  function resample(x, ratio) {
    const n = Math.max(1, Math.floor(x.length / ratio)), out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const pos = i * ratio, j = Math.floor(pos), f = pos - j;
      const a = x[j] || 0, b = x[j + 1] || 0;
      out[i] = a + (b - a) * f;
    }
    return out;
  }
  function fadeEdges(x, sr, fin, fout) {
    const a = Math.min(x.length, Math.round(fin * sr)), b = Math.min(x.length, Math.round(fout * sr));
    for (let i = 0; i < a; i++) x[i] *= i / a;
    for (let i = 0; i < b; i++) x[x.length - 1 - i] *= i / b;
    return x;
  }
  function trimHead(x, sr) {
    const pk = peak(x), floor = pk * 0.01;
    let start = 0;
    while (start < x.length - 1 && Math.abs(x[start]) < floor) start++;
    start = Math.max(0, start - Math.round(0.005 * sr));
    return start > 0 ? x.slice(start) : x;
  }
  function trimTail(x, sr) {
    const pk = peak(x), floor = pk * 0.004;
    let end = x.length;
    while (end > 1 && Math.abs(x[end - 1]) < floor) end--;
    end = Math.min(x.length, end + Math.round(0.03 * sr));
    return end < x.length ? x.slice(0, end) : x;
  }

  // ---------- instruments ----------
  // music-box tine: a cantilever beam, so its overtones sit at 6.27x and 17.55x, not at harmonics
  function tine(X, f, dur, vel) {
    const n = X.n(dur), o = new Float32Array(n), sr = X.sr;
    const tau = 1.4 * Math.pow(440 / f, 0.35);
    const parts = [[1, 1, tau], [1.0023, 0.3, tau * 0.85], [6.267, 0.3, tau / 4], [17.55, 0.1, tau / 12]];
    for (let p = 0; p < parts.length; p++) {
      const ff = f * parts[p][0];
      if (ff > sr * 0.45) continue;
      const w = TAU * ff / sr, dec = Math.exp(-1 / (parts[p][2] * sr));
      let a = parts[p][1] * vel;
      for (let i = 0; i < n; i++) { o[i] += Math.sin(w * i) * a; a *= dec; }
    }
    const ck = Math.min(n, X.n(0.004));
    for (let i = 0; i < ck; i++) o[i] += (X.rnd() * 2 - 1) * 0.2 * vel * (1 - i / ck);
    fadeEdges(o, sr, 0.0008, 0.03);
    return o;
  }

  // church/clock bell: hum, prime, minor-third tierce, quint, nominal...
  function bell(X, f, dur, vel) {
    const n = X.n(dur), o = new Float32Array(n), sr = X.sr;
    const parts = [[0.5, 0.35, 1], [1, 1, 0.7], [1.003, 0.5, 0.68], [1.19, 0.45, 0.5], [1.5, 0.3, 0.42], [2, 0.5, 0.36], [2.52, 0.2, 0.26], [3.01, 0.14, 0.2], [4.07, 0.1, 0.14], [5.21, 0.06, 0.1]];
    for (let p = 0; p < parts.length; p++) {
      const ff = f * parts[p][0];
      if (ff > sr * 0.45) continue;
      const w = TAU * ff / sr, dec = Math.exp(-1 / (parts[p][2] * dur * 0.5 * sr));
      let a = parts[p][1] * vel;
      for (let i = 0; i < n; i++) { o[i] += Math.sin(w * i) * a; a *= dec; }
    }
    const strike = mulArr(bp(X, noise(X, n), 2800, 1.2), decayEnv(X, n, 0.001, 0.012));
    add(o, strike, 0, 0.6 * vel);
    fadeEdges(o, sr, 0.001, 0.05);
    return o;
  }

  // metal plate / pot: plate-mode ratios, short decays
  function clang(X, f, dur, vel, bright) {
    const n = X.n(dur), o = new Float32Array(n), sr = X.sr;
    const ratios = [1, 1.59, 2.14, 2.3, 2.65, 2.92, 3.16, 3.5, 4.2];
    for (let k = 0; k < ratios.length; k++) {
      const ff = f * ratios[k] * (1 + (X.rnd() - 0.5) * 0.01);
      if (ff > sr * 0.45) continue;
      const w = TAU * ff / sr, dec = Math.exp(-1 / (dur * (0.5 / (1 + k * 0.35)) * sr));
      let a = vel * (0.9 / (1 + k * (1.2 - bright)));
      const ph = X.rnd() * TAU;
      for (let i = 0; i < n; i++) { o[i] += Math.sin(w * i + ph) * a; a *= dec; }
    }
    add(o, mulArr(hp(X, noise(X, n), 1500), decayEnv(X, n, 0.0005, 0.01)), 0, 0.5 * vel);
    fadeEdges(o, sr, 0.0005, 0.02);
    return o;
  }

  // a body hitting something: pitch-dropping thud, a dull noise burst, and a metal ring
  function impact(X, o) {
    const n = X.n(o.dur || 1.2), sr = X.sr, out = new Float32Array(n);
    let ph = 0;
    for (let i = 0; i < n; i++) {
      const t = i / sr, f = o.thud * (1 + (o.drop - 1) * Math.exp(-t / 0.03));
      ph += f / sr;
      out[i] = Math.sin(TAU * ph) * Math.exp(-t / o.thudDecay) * (t < 0.002 ? t / 0.002 : 1);
    }
    add(out, mulArr(lp(X, noise(X, n), o.cut || 1400), decayEnv(X, n, 0.0005, o.noiseDecay || 0.05)), 0, o.noise || 0.6);
    if (o.metal) {
      const ratios = [1, 1.47, 2.09, 2.56, 3.91, 4.12, 5.4], decays = [1, 0.8, 0.6, 0.55, 0.4, 0.38, 0.3];
      for (let k = 0; k < ratios.length; k++) {
        const w = TAU * o.metal * ratios[k] / sr, dec = Math.exp(-1 / (o.metalDecay * decays[k] * sr));
        let a = (o.metalAmp || 0.4) / (1 + k * 0.6);
        for (let i = 0; i < n; i++) { out[i] += Math.sin(w * i) * a; a *= dec; }
      }
    }
    fadeEdges(out, sr, 0.0005, 0.03);
    return out;
  }

  // ---------- voice: a buzzing source shaped by four moving resonances ----------
  const VOWELS = {
    a: [[730, 1090, 2440, 3400], [1, 0.55, 0.22, 0.1]],
    ae: [[660, 1720, 2410, 3400], [1, 0.55, 0.22, 0.1]],
    e: [[530, 1840, 2480, 3500], [1, 0.5, 0.25, 0.1]],
    i: [[280, 2250, 3000, 3700], [1, 0.3, 0.22, 0.1]],
    y: [[250, 2300, 3050, 3700], [0.8, 0.3, 0.2, 0.08]],
    o: [[570, 840, 2410, 3400], [1, 0.6, 0.08, 0.04]],
    u: [[310, 870, 2250, 3300], [1, 0.35, 0.05, 0.03]],
    uh: [[640, 1190, 2390, 3400], [1, 0.5, 0.14, 0.06]],
    l: [[360, 1050, 2700, 3500], [0.7, 0.15, 0.05, 0.02]],
  };
  const BW = [70, 95, 140, 190];

  function voice(X, o) {
    const sr = X.sr, n = X.n(o.dur), ps = X.pitch, sc = o.scale || 1, fsh = sc * Math.sqrt(ps);
    const f0 = curve(X, o.f0, n), amp = curve(X, o.amp, n), br = curve(X, o.breath || [[0, 0]], n);
    const jit = o.jitter ? wander(X, o.jitterRate || 22, n) : null;
    for (let i = 0; i < n; i++) {
      let m = 1;
      if (jit) m += jit[i] * o.jitter;
      if (o.vib) m += o.vib[1] * Math.sin(TAU * o.vib[0] * i / sr);
      f0[i] *= ps * m;
    }
    const src = osc(X, o.wave || "saw", f0, n), nz = noise(X, n), exc = new Float32Array(n);
    for (let i = 0; i < n; i++) exc[i] = src[i] * amp[i] + nz[i] * br[i] * 0.8;
    const out = new Float32Array(n), Q = new Float32Array(n);
    for (let k = 0; k < 4; k++) {
      const F = curve(X, o.vowels.map((v) => [v[0], VOWELS[v[1]][0][k] * fsh]), n);
      const A = curve(X, o.vowels.map((v) => [v[0], VOWELS[v[1]][1][k]]), n);
      const bw = BW[k] * (o.bw || 1) * sc;
      for (let i = 0; i < n; i++) Q[i] = Math.max(0.6, F[i] / bw);
      const y = biquad(X, exc, "bp", F, Q), s = k % 2 ? -1 : 1;
      for (let i = 0; i < n; i++) out[i] += y[i] * A[i] * s;
    }
    return out;
  }

  // keyframes for a run of "ha" syllables
  function laughFrames(o) {
    const f0 = [], amp = [], breath = [], vowels = [];
    let t = o.start || 0;
    const T = 1 / o.rate;
    for (let s = 0; s < o.count; s++) {
      const u = o.count > 1 ? s / (o.count - 1) : 0;
      const f = o.f0a + (o.f0b - o.f0a) * u;
      const len = Math.min(T * 0.92, T * (o.syl || 0.72) * (1 + 0.15 * u));
      const loud = 1 - (o.fall || 0.3) * u;
      breath.push([t, 0], [t + 0.012, o.breathy], [t + 0.045, o.breathy * 0.3], [t + len, 0.04], [t + len + 0.005, 0]);
      amp.push([t, 0], [t + 0.028, 0], [t + 0.06, loud], [t + len * 0.7, loud * 0.7], [t + len, 0]);
      f0.push([t, f * 1.12], [t + len, f * 0.88]);
      vowels.push([t, o.vowel], [t + len, o.vowel2 || o.vowel]);
      t += T * (1 + (o.slow || 0.12) * u);
    }
    return { f0, amp, breath, vowels, end: t };
  }

  // ---------- music box ----------
  const NOTE = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
  function parseTune(str) {
    const events = [];
    let beat = 0;
    const tokens = String(str || "").replace(/\|/g, " ").trim().split(/\s+/).filter(Boolean);
    for (const tok of tokens) {
      const [head, durStr] = tok.split(":");
      const d = durStr ? parseFloat(durStr) : 1;
      if (!(d > 0)) continue;
      if (/^r$/i.test(head)) { beat += d; continue; }
      const midis = [];
      for (const nm of head.split("+")) {
        const m = /^([A-Ga-g])([#b]?)(-?\d)$/.exec(nm);
        if (!m) continue;
        midis.push(12 * (parseInt(m[3], 10) + 1) + NOTE[m[1].toUpperCase()] + (m[2] === "#" ? 1 : m[2] === "b" ? -1 : 0));
      }
      if (midis.length) events.push({ beat, dur: d, midis });
      beat += d;
    }
    return { events, beats: beat };
  }
  // Melodies from the published scores. A phrase is [melody, bass]; notes after "~" are
  // pickups into the next phrase, played only when another phrase follows.
  const TUNES = {
    // Bizet, Carmen (1874), the refrain as it appears in the Prelude (Schirmer 1895 edition,
    // engraved by the Mutopia Project). The score marks the song's refrain at quarter = 108.
    toreador: {
      name: "Toreador March", tempo: 108, shift: 0,
      phrases: [
        ["C5 D5:.75 C5:.25 A4 A4 | A4:.75 G4:.25 A4:.75 Bb4:.25 A4:1.5 r:.5 | Bb4 G4:.75 C5:.25 A4:1.5 r:.5 | F4 D4:.75 G4:.25 C4:1.5 r:.5",
         "F3:2 C3:2 | F3:2 C3:2 | C3:2 F3:2 | G2:2 C3:2"],
        ["G4:2 G4:.5 D5:.5 C5:.5 Bb4:.5 | A4:.5 G4:.5 A4:.5 Bb4:.5 A4:1.5 r:.5 | E4 A4 A4 G#4:.75 B4:.25 | E5:4",
         "C3:2 C3:2 | F3:2 C3:2 | A2:2 E3:2 | E3:2 A2:2"],
        ["E5:.5 D5:.1667 E5:.1667 D5:.1666 C5:.5 D5:.5 G4:.5 A4:.5 Bb4 | Bb4:.5 A4:.1667 Bb4:.1667 A4:.1666 F4:.5 D5:.5 C5:1.5 r:.5",
         "C3:2 G2:2 | C3:2 C3:2"],
      ],
    },
    // Henry Clay Work, My Grandfather's Clock (1876), in its original B-flat, from the
    // score on Wikipedia: two verse lines, the bridge, then "it stopped short".
    grandfather: {
      name: "My Grandfather's Clock", tempo: 104, shift: 12,
      phrases: [
        ["F4 | Bb4 A4:.5 Bb4:.5 C5 Bb4:.5 C5:.5 | D5 Eb5:.75 D5:.25 G4 C5:.5 C5:.5 | Bb4 Bb4:.5 Bb4:.5 A4 A4:.5 A4:.5 | Bb4:3 ~ F4:.5 F4:.5",
         "r | Bb2:2 F3:2 | Eb3:2 F3:2 | Bb2:2 F2:2 | Bb2:3"],
        ["Bb4 A4:.5 Bb4:.5 C5 Bb4:.5 C5:.5 | D5 Eb5:.75 D5:.25 G4 C5:.5 C5:.5 | Bb4 Bb4:.5 Bb4:.5 A4 A4:.5 A4:.5 | Bb4:3 ~ Bb4:.5 D5:.5",
         "Bb2:2 F3:2 | Eb3:2 F3:2 | Bb2:2 F2:2 | Bb2:3"],
        ["F5 D5:.75 C5:.25 Bb4 A4:.5 Bb4:.5 | C5:.5 Bb4:.5 A4:.5 G4:.5 F4 Bb4:.5 D5:.5 | F5 D5:.75 C5:.25 Bb4 A4:.5 Bb4:.5 | C5:3 ~ F4:.5 F4:.5",
         "Bb2:2 D3:2 | F2:2 Bb2:2 | Bb2:2 D3:2 | F2:2 F2:2"],
        ["Bb4:.5 r:1.5 C5:.5 r:1.5 | D5:.25 D5:.25 D5:.5 Eb5:.75 D5:.25 G4 C5:.5 C5:.5 | Bb4:2 A4:2 | Bb4:3",
         "Bb2:2 F2:2 | Bb2 Eb3 C3:2 | F2:4 | Bb2:3"],
      ],
    },
    // Pop Goes the Weasel in 6/8 (a dotted quarter is 1.5 beats here), from the score on Wikipedia.
    weasel: {
      name: "Pop Goes the Weasel", tempo: 150, shift: 12,
      phrases: [
        ["C4 C4:.5 D4 D4:.5 | E4:.5 G4:.5 E4:.5 C4:1.5 | C4 C4:.5 D4 D4:.5 | E4:1.5 C4:.5 r:1",
         "C3:1.5 G3:1.5 | C3:1.5 E3:1.5 | G2:1.5 B2:1.5 | C3:1.5 G2:1.5"],
        ["C4 C4:.5 D4 D4:.5 | E4:.5 G4:.5 E4:.5 C4:1.5 | A4:.5 r:1 D4 F4:.5 | E4:1.5 C4:.5 r:1",
         "C3:1.5 G3:1.5 | C3:1.5 E3:1.5 | F3:1.5 G3:1.5 | C3:3"],
      ],
    },
  };

  function sproing(X, dur) {
    const n = X.n(dur), sr = X.sr, out = new Float32Array(n);
    let ph = 0;
    for (let i = 0; i < n; i++) {
      const t = i / sr, depth = 0.45 * Math.exp(-t / 0.25);
      const f = 170 * X.pitch * (1 + depth * Math.sin(TAU * 17 * t));
      ph += f / sr;
      out[i] = Math.sin(TAU * ph) * Math.exp(-t / 0.35);
    }
    add(out, impact(X, { thud: 90, drop: 2, thudDecay: 0.08, noise: 0.5, cut: 2500, noiseDecay: 0.03, dur: 0.3 }), 0, 0.7);
    return out;
  }

  function musicBox(X, p) {
    const tune = TUNES[p.tune] || TUNES.toreador;
    const tempo = p.tempo || tune.tempo;
    const beatSec = 60 / tempo;
    let mel = [], bas = [], beats = 0;
    if (p.tune === "custom" && String(p.notes || "").trim()) {
      const m = parseTune(p.notes);
      mel = m.events; beats = m.beats;
    } else {
      for (let k = 0; k < p.phrases; k++) {
        const ph = tune.phrases[k % tune.phrases.length];
        const parts = ph[0].split("~"), last = k === p.phrases - 1;
        const m = parseTune(last ? parts[0] : parts.join(" ")), b = parseTune(ph[1]);
        m.events.forEach((e) => mel.push({ beat: e.beat + beats, dur: e.dur, midis: e.midis }));
        b.events.forEach((e) => bas.push({ beat: e.beat + beats, dur: e.dur, midis: e.midis }));
        beats += Math.max(m.beats, b.beats);
      }
    }
    const shift = p.tune === "custom" ? 0 : tune.shift;
    const rundown = p.ending === "rundown";
    const B = Math.max(beats, 1), k = 2.6;
    const warp = (b) => { const u = b / B, w = Math.max(0, (u - 0.6) / 0.4); return w; };
    const timeOf = (b) => {
      if (!rundown) return b * beatSec;
      const w = warp(b);
      return beatSec * (b + k * B * 0.4 * (w * w * w) / 3);
    };
    const total = timeOf(B) + 3;
    const out = X.buf(total);
    const wow = wander(X, 0.6, X.n(total));
    const place = (e, vel) => {
      const t0 = Math.max(0, timeOf(e.beat) + (X.rnd() - 0.5) * 0.024 * p.wobble);
      const i0 = X.n(t0);
      const sag = rundown ? 1 - 0.07 * Math.pow(warp(e.beat), 2) : 1;
      const w = 1 + 0.006 * p.wobble * (wow[Math.min(i0, wow.length - 1)] || 0);
      const dur = Math.min(3, 1.1 + e.dur * beatSec);
      for (const m of e.midis) {
        const cents = (X.rnd() - 0.5) * 12 * p.wobble;
        const f = 440 * Math.pow(2, (m + shift - 69) / 12) * X.pitch * sag * w * Math.pow(2, cents / 1200);
        add(out, tine(X, f, dur, vel * (0.9 + X.rnd() * 0.15)), i0);
      }
    };
    mel.forEach((e) => place(e, 1));
    bas.forEach((e) => place(e, 0.5));
    let y = out;
    if (p.ending === "fade") {
      const n = y.length, f0 = X.n(timeOf(B * 0.55)), f1 = X.n(timeOf(B));
      for (let i = f0; i < n; i++) y[i] *= Math.max(0, 1 - (i - f0) / Math.max(1, f1 - f0));
    }
    if (p.ending === "pop") {
      const at = X.n(timeOf(B) + 0.35);
      y = pad(y, X.n(1.2));
      add(y, sproing(X, 1.1), at, 1.4);
    }
    return y;
  }

  // ---------- the sounds ----------
  const G = {};

  G.honk = (X, p) => {
    const d = 0.26 * p.squeeze;
    const one = (vel) => {
      const n = X.n(d), ps = X.pitch;
      const f0 = curve(X, [[0, 360 * ps], [0.025, 440 * ps], [d * 0.7, 425 * ps], [d, 375 * ps]], n);
      const sq = osc(X, "square", f0, n), sw = osc(X, "saw", f0, n), src = new Float32Array(n);
      for (let i = 0; i < n; i++) src[i] = sq[i] * 0.6 + sw[i] * 0.4;
      const y = new Float32Array(n);
      add(y, bp(X, src, 950 * ps, 3));
      add(y, bp(X, src, 2300 * ps, 4), 0, 0.6);
      add(y, lp(X, src, 600), 0, 0.35);
      const sk = osc(X, "sine", curve(X, [[0, 1700 * ps], [0.05, 2150 * ps]], n), n);
      const e = curve(X, [[0, 0], [0.008, 1], [d * 0.75, 0.85], [d, 0]], n);
      const es = curve(X, [[0, 0], [0.004, 1], [0.06, 0]], n);
      for (let i = 0; i < n; i++) y[i] = y[i] * e[i] * vel + sk[i] * es[i] * 0.3 * p.squeak;
      return y;
    };
    const gap = d + 0.07;
    const out = X.buf(gap * (p.honks - 1) + d + 0.05);
    for (let k = 0; k < p.honks; k++) add(out, one(1 - 0.08 * k), X.n(gap * k));
    return drive(out, 0.8);
  };

  G.phone = (X, p) => {
    const ringLen = p.ring, gap = 0.55, strikeRate = 20;
    const total = p.rings * (ringLen + gap) + 0.6;
    const out = X.buf(total);
    const fA = 1020 * X.pitch, fB = 1180 * X.pitch;
    const strike = (f) => {
      const dur = 0.35, n = X.n(dur), o = new Float32Array(n), sr = X.sr;
      const parts = [[1, 1, 0.22], [2.76, 0.45, 0.12], [5.4, 0.2, 0.06]];
      for (const [r, a, tau] of parts) {
        const w = TAU * f * r / sr, dec = Math.exp(-1 / (tau * sr));
        let amp = a;
        for (let i = 0; i < n; i++) { o[i] += Math.sin(w * i) * amp; amp *= dec; }
      }
      add(o, mulArr(hp(X, noise(X, n), 2000), decayEnv(X, n, 0.0003, 0.004)), 0, 0.4);
      return o;
    };
    const sA = strike(fA), sB = strike(fB);
    for (let r = 0; r < p.rings; r++) {
      const t0 = r * (ringLen + gap);
      const hits = Math.floor(ringLen * strikeRate);
      for (let h = 0; h < hits; h++) {
        const swell = Math.min(1, (h + 1) / 4) * (h > hits - 3 ? 0.7 : 1);
        add(out, h % 2 ? sB : sA, X.n(t0 + h / strikeRate), 0.5 * swell);
      }
    }
    return hp(X, out, 250);
  };

  // Phone Guy: an adult voice, two hellos (the second a question), heard down a phone line
  // c stretches the timing: 1 is the default pace, 1.3 is slower words
  function hello(F, t, f, rise, c) {
    const T = (x) => t + x * c;
    F.breath.push([T(0), 0], [T(0.01), 0.55], [T(0.06), 0.35], [T(0.075), 0.06]);
    F.amp.push([T(0), 0], [T(0.05), 0], [T(0.085), 0.9], [T(0.16), 0.8], [T(0.19), 0.45], [T(0.24), 0.5], [T(0.29), 1], [T(0.48), 0.75], [T(0.56), 0]);
    F.vowels.push([T(0), "e"], [T(0.15), "e"], [T(0.2), "l"], [T(0.24), "l"], [T(0.31), "o"], [T(0.5), "o"], [T(0.56), "u"]);
    F.f0.push([T(0.05), f * 1.04], [T(0.17), f], [T(0.25), f * 1.06], [T(0.33), f * 1.12], [T(0.55), f * (1 + rise)]);
    F.breath.push([T(0.5), 0.04], [T(0.56), 0]);
    return T(0.56);
  }
  function uh(F, t, f, c) {
    const T = (x) => t + x * c;
    F.breath.push([T(0), 0], [T(0.02), 0.12], [T(0.3), 0.05], [T(0.32), 0]);
    F.amp.push([T(0), 0], [T(0.05), 0.75], [T(0.24), 0.65], [T(0.34), 0]);
    F.vowels.push([T(0), "uh"], [T(0.34), "uh"]);
    F.f0.push([T(0.02), f * 1.02], [T(0.34), f * 0.88]);
    return T(0.34);
  }
  G.phoneguy = (X, p) => {
    const f = 118, c = p.pace, F = { f0: [], amp: [], breath: [], vowels: [] };
    let t = 0.02;
    if (p.line === "hello") t = hello(F, t, f, p.rise2, c);
    else {
      t = hello(F, t, f, p.rise1, c);
      t = hello(F, t + p.gap, f * 1.04, p.rise2, c);
      if (p.line === "uh") t = uh(F, t + 0.38 * c, f * 0.95, c);
    }
    let y = voice(X, { dur: t + 0.15, f0: F.f0, amp: F.amp, breath: F.breath, vowels: F.vowels, scale: 1, jitter: 0.015 });
    normalize(y, 1);
    // the phone: 300 Hz to 3.4 kHz, a little crunch, hiss on the line
    y = lp(X, hp(X, y, 320, 0.8), 3300, 0.8);
    drive(y, 0.8);
    normalize(y, 1);
    if (p.hiss > 0) add(y, normalize(bp(X, noise(X, y.length), 2000, 0.5), 1), 0, 0.06 * p.hiss);
    const lead = (p.ring === "on" ? 1.5 : 0) + (p.click > 0 ? 0.12 : 0);
    const out = new Float32Array(y.length + X.n(lead));
    if (p.ring === "on") add(out, normalize(G.phone(X, { ring: 0.9, rings: 1 }), 1), 0, 0.8);
    if (p.click > 0) {
      const cn = X.n(0.04), at = X.n(lead - 0.12);
      add(out, mulArr(bp(X, noise(X, cn), 1800, 1.5), decayEnv(X, cn, 0.0005, 0.006)), at, 0.9 * p.click);
      add(out, mulArr(osc(X, "sine", 150 * X.pitch, cn), decayEnv(X, cn, 0.001, 0.015)), at, 0.5 * p.click);
    }
    add(out, y, X.n(lead));
    return out;
  };

  G.monitor = (X, p) => {
    const total = 0.25 + p.staticLen + 0.1, n = X.n(total), out = new Float32Array(n);
    const ps = X.pitch;
    const sweep = curve(X, [[0, 400 * ps], [0.16, 2800 * ps]], n);
    add(out, mulArr(biquad(X, noise(X, n), "bp", sweep, 1.2), curve(X, [[0, 0], [0.1, 1], [0.165, 0.2], [0.2, 0]], n)), 0, 0.9);
    const at = X.n(0.16);
    const cn = X.n(0.05);
    add(out, mulArr(bp(X, noise(X, cn), 3500 * ps, 2), decayEnv(X, cn, 0.0005, 0.008)), at, 1.2);
    add(out, mulArr(osc(X, "sine", 180 * ps, cn), decayEnv(X, cn, 0.001, 0.02)), at, 0.6);
    if (p.static > 0) {
      const sn = X.n(p.staticLen);
      const st = crush(lp(X, noise(X, sn), 7000), 6, 3);
      mulArr(st, curve(X, [[0, 0], [0.02, 1], [p.staticLen * 0.6, 0.6], [p.staticLen, 0]], sn));
      add(out, st, X.n(0.18), 0.45 * p.static);
    }
    const bn = X.n(0.05);
    const blip = osc(X, "sine", curve(X, [[0, 1250 * ps], [0.025, 1250 * ps], [0.026, 1650 * ps], [0.05, 1650 * ps]], bn), bn);
    fadeEdges(blip, X.sr, 0.002, 0.005);
    add(out, blip, X.n(0.21), 0.25);
    return out;
  };

  G.light = (X, p) => {
    const L = p.length, n = X.n(L + 0.05), ps = X.pitch;
    const buzz = new Float32Array(n);
    add(buzz, osc(X, "saw", 120 * ps, n), 0, 0.6);
    add(buzz, osc(X, "square", 60 * ps, n), 0, 0.25);
    let y = bp(X, buzz, 1500 * ps, 0.5);
    add(y, osc(X, "sine", 120 * ps, n), 0, 0.25);
    add(y, lp(X, buzz, 400), 0, 0.3);
    const gate = new Float32Array(n), clicks = [];
    let t = 0, on = true;
    while (t < L) {
      const seg = on ? X.r(0.06, 0.3) * (1.3 - p.flicker) : X.r(0.02, 0.09) * (0.2 + p.flicker);
      if (on) clicks.push(t);
      const a = X.n(t), b = Math.min(n, X.n(Math.min(L, t + seg)));
      for (let i = a; i < b; i++) gate[i] = on ? 1 : 0.06;
      t += seg;
      if (p.flicker > 0.02) on = !on;
    }
    const ramp = curve(X, [[0, 0], [0.004, 1]], n);
    const sm = new Float32Array(n);
    let g = 0;
    for (let i = 0; i < n; i++) { g += (gate[i] - g) * 0.02; sm[i] = g * ramp[i]; }
    mulArr(y, sm);
    const cn = X.n(0.01);
    const click = mulArr(hp(X, noise(X, cn), 2000), decayEnv(X, cn, 0.0003, 0.002));
    clicks.forEach((c) => add(y, click, X.n(c), 0.5));
    fadeEdges(y, X.sr, 0, 0.03);
    return y;
  };

  G.door = (X, p) => {
    const ps = X.pitch, slide = p.slide > 0 ? 0.13 : 0;
    const out = X.buf(slide + 1.4);
    if (slide) {
      const sn = X.n(slide + 0.02);
      const sw = curve(X, [[0, 700 * ps], [slide, 2600 * ps]], sn);
      const s = biquad(X, noise(X, sn), "bp", sw, 1.5);
      mulArr(s, curve(X, [[0, 0], [slide * 0.8, 1], [slide + 0.02, 0.3]], sn));
      ringmod(X, s, 60, 0.5);
      add(out, s, 0, 0.5 * p.slide);
    }
    add(out, impact(X, { thud: 52 * ps / Math.sqrt(p.weight), drop: 1.9, thudDecay: 0.22 * p.weight, noise: 0.8, cut: 1600, noiseDecay: 0.05, metal: 170 * ps / p.weight, metalAmp: 0.35, metalDecay: 0.55, dur: 1.3 }), X.n(slide));
    return drive(out, 0.6);
  };

  G.kitchen = (X, p) => {
    const L = p.length, out = X.buf(L + 1);
    const hits = Math.max(1, Math.round(L * p.density));
    for (let h = 0; h < hits; h++) {
      const t = X.r(0, L), kind = X.rnd();
      let f, dur, bright;
      if (kind < 0.4) { f = X.r(220, 480); dur = X.r(0.5, 1.1); bright = 0.6; }
      else if (kind < 0.8) { f = X.r(500, 1100); dur = X.r(0.3, 0.7); bright = 0.8; }
      else { f = X.r(1500, 3200); dur = X.r(0.12, 0.3); bright = 1; }
      f *= X.pitch;
      const vel = X.r(0.35, 1);
      add(out, clang(X, f, dur, vel, bright), X.n(t));
      if (X.rnd() < 0.3) {
        let tt = t, gap = X.r(0.1, 0.16), v = vel * 0.6;
        for (let b = 0; b < 4; b++) {
          tt += gap; gap *= 0.7; v *= 0.65;
          add(out, clang(X, f * X.r(0.98, 1.02), dur * 0.6, v, bright), X.n(tt));
        }
      }
    }
    return out;
  };

  G.foxy = (X, p) => {
    const ps = X.pitch, runLen = p.run === "on" ? 1.7 : 0;
    const out = X.buf(runLen + 0.15 + p.bangs * 0.32 + 1.4);
    if (runLen) {
      let t = 0, gap = 0.27, v = 0.25;
      while (t < runLen) {
        add(out, impact(X, { thud: X.r(65, 80) * ps, drop: 2.2, thudDecay: 0.06, noise: 0.5, cut: 500, noiseDecay: 0.03, metal: X.r(380, 460) * ps, metalAmp: 0.08, metalDecay: 0.08, dur: 0.3 }), X.n(t), v);
        t += gap; gap = Math.max(0.12, gap * 0.9); v = Math.min(1, v * 1.18);
      }
    }
    for (let b = 0; b < p.bangs; b++) {
      const t = runLen + 0.15 + b * X.r(0.27, 0.34);
      add(out, impact(X, { thud: 48 * ps, drop: 2, thudDecay: 0.2, noise: 1, cut: 1800, noiseDecay: 0.06, metal: 140 * ps, metalAmp: 0.5, metalDecay: 0.7, dur: 1.3 }), X.n(t), 1 - b * 0.05);
    }
    return drive(out, 1.2);
  };

  G.freddylaugh = (X, p) => {
    const vowel = { ha: ["a", "uh"], ho: ["o", "o"], heh: ["e", "uh"] }[p.vowel] || ["a", "uh"];
    const f = laughFrames({ count: p.count, rate: p.rate, f0a: 150, f0b: 92, vowel: vowel[0], vowel2: vowel[1], breathy: 0.9, syl: 0.7, slow: 0.25, fall: 0.25 });
    let y = voice(X, { dur: f.end + 0.2, f0: f.f0, amp: f.amp, breath: f.breath, vowels: f.vowels, scale: 0.95, jitter: 0.025 });
    y = drive(y, 0.8);
    if (p.echo > 0) y = echo(X, y, 0.19, 0.4 * p.echo, 0.55 * p.echo, 1.2);
    return y;
  };

  G.groan = (X, p) => {
    const L = p.length;
    const y = voice(X, {
      dur: L, scale: 0.85, jitter: 0.07, jitterRate: 12,
      f0: [[0, 68], [L * 0.25, 82], [L * 0.6, 64], [L, 50]],
      amp: [[0, 0], [0.25, 1], [L - 0.4, 0.8], [L, 0]],
      breath: [[0, 0.25], [L, 0.15]],
      vowels: [[0, "o"], [L * 0.3, "a"], [L * 0.7, "u"], [L, "u"]],
    });
    ringmod(X, y, 47, 0.45 * p.metal);
    const n = y.length;
    const whine = osc(X, "sine", curve(X, [[0, 1800 * X.pitch], [L, 1500 * X.pitch]], n), n);
    mulArr(whine, curve(X, [[0, 0], [0.3, 0.6], [L, 0]], n));
    add(y, whine, 0, 0.02 * p.metal);
    return crush(drive(y, 1.5), 9, 2);
  };

  G.powerout = (X, p) => {
    const W = p.winddown, sr = X.sr, ps = X.pitch;
    const out = X.buf(W + 0.8);
    add(out, impact(X, { thud: 45 * ps, drop: 2.2, thudDecay: 0.3, noise: 0.9, cut: 2500, noiseDecay: 0.04, metal: 260 * ps, metalAmp: 0.25, metalDecay: 0.35, dur: 1.2 }), 0, 1);
    const n = X.n(W);
    const hum = new Float32Array(n);
    let ph = 0;
    for (let i = 0; i < n; i++) {
      const t = i / sr, f = 120 * ps * Math.exp(-t / (W * 0.45));
      ph += f / sr;
      let v = 0;
      for (let k = 1; k <= 14; k++) v += Math.sin(TAU * ph * k) * (k % 2 ? 1 : 0.55) / k;
      hum[i] = v * Math.pow(1 - t / W, 1.5);
    }
    add(out, lp(X, hum, 3000), X.n(0.02), 0.5);
    const fan = lp(X, noise(X, n), 700);
    let bph = 0;
    for (let i = 0; i < n; i++) {
      const t = i / sr, rate = 26 * Math.exp(-t / (W * 0.4));
      bph += rate / sr;
      fan[i] *= Math.pow(Math.abs(Math.sin(Math.PI * bph)), 4) * (1 - t / W);
    }
    add(out, fan, X.n(0.02), 0.6);
    if (p.tune === "on") {
      const box = musicBox(X, { tune: "toreador", phrases: 1, tempo: 108, wobble: 0.35, ending: "cut" });
      const y = pad(out, X.n(1.2) + box.length);
      add(y, box, X.n(W + 1.4), 0.55);
      return y;
    }
    return out;
  };

  G.musicbox = (X, p) => musicBox(X, p);

  G.jumpscare = (X, p) => {
    const L = p.length, sr = X.sr, n = X.n(L + 0.05), base = 500 * X.pitch;
    const jit = wander(X, 45, n);
    const scr = new Float32Array(n);
    const det = [[1, 1], [1.011, 0.8], [0.989, 0.8], [1.498, 0.5], [0.502, 0.6]];
    for (const [d, a] of det) {
      const f = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const t = i / sr;
        f[i] = base * d * (1 + 0.4 * Math.exp(-t / 0.05)) * (1 - 0.1 * t / L) * (1 + 0.05 * jit[i]);
      }
      add(scr, osc(X, "saw", f, n), 0, a);
    }
    ringmod(X, scr, 1450 * X.pitch, 0.3);
    const vox = voice(X, {
      dur: L + 0.05, scale: 1.25, jitter: 0.08, jitterRate: 30, bw: 1.6,
      f0: [[0, 330], [0.06, 270], [L, 230]],
      amp: [[0, 1], [L, 0.9]], breath: [[0, 0.6], [L, 0.5]],
      vowels: [[0, "a"], [L * 0.5, "ae"], [L, "a"]],
    });
    // each layer at unit peak first, so the knobs mean the same thing at any pitch
    normalize(scr, 1); normalize(vox, 1);
    const mix = new Float32Array(n);
    add(mix, scr, 0, 0.25 + 0.75 * p.screech);
    add(mix, vox, 0, 0.8);
    add(mix, normalize(bp(X, noise(X, n), 3200, 0.7), 1), 0, 0.12);
    add(mix, normalize(lp(X, noise(X, n), 220), 1), 0, 0.45 * p.roar);
    drive(mix, 2 + 4 * p.screech);
    let y = lp(X, mix, 9500);
    const env = curve(X, [[0, 0], [0.006, 1], [L - 0.15, 0.85], [L, 0]], n);
    for (let i = 0; i < n; i++) y[i] *= env[i] * (1 - 0.15 * (0.5 + 0.5 * Math.sin(TAU * 16 * i / sr)));
    if (p.static > 0) {
      const sl = 0.7 * p.static, sn = X.n(sl);
      const st = crush(noise(X, sn), 5, 2);
      mulArr(st, curve(X, [[0, 0.7], [sl, 0]], sn));
      y = pad(y, sn);
      add(y, st, X.n(L - 0.05), 0.35);
    }
    return y;
  };

  G.sixam = (X, p) => {
    const iv = p.interval, strikes = p.strikes;
    const cheerAt = (strikes - 1) * iv + 0.3;
    const out = X.buf(cheerAt + 3.5);
    for (let s = 0; s < strikes; s++) add(out, bell(X, 392 * X.pitch, 3, 1 - s * 0.03), X.n(s * iv), 0.8);
    if (p.cheer > 0) {
      const voices = Math.round(4 + 8 * p.cheer);
      const crowd = new Float32Array(X.n(2.4));
      for (let v = 0; v < voices; v++) {
        const d = X.r(1.3, 1.9), b = X.r(260, 420), at = X.r(0, 0.25);
        const yv = voice(X, {
          dur: d, scale: X.r(1.25, 1.4), jitter: 0.02, vib: [X.r(5, 6.5), X.r(0.02, 0.04)],
          f0: [[0, b * 0.9], [d * 0.3, b * 1.15], [d, b * 0.8]],
          amp: [[0, 0], [X.r(0.05, 0.15), 1], [d * 0.7, 0.8], [d, 0]],
          breath: [[0, 0.3], [0.1, 0.12], [d, 0.1]],
          vowels: [[0, "y"], [0.1, "e"], [d * 0.7, "e"], [d, "i"]],
        });
        add(crowd, yv, X.n(at), X.r(0.6, 1));
      }
      const cn = crowd.length;
      normalize(crowd, 1);
      const air = mulArr(normalize(bp(X, noise(X, cn), 1400, 0.6), 1), curve(X, [[0, 0], [0.3, 1], [1.6, 0.6], [2.3, 0]], cn));
      add(crowd, air, 0, 0.12);
      add(out, crowd, X.n(cheerAt), 0.9 * p.cheer);
    }
    return out;
  };

  function toy(X, y, amt) {
    y = hp(X, y, 330);
    y = lp(X, y, 3800 - 1200 * amt);
    drive(y, 0.4 + 1.5 * amt);
    if (amt > 0.2) crush(y, Math.round(12 - 5 * amt), 1 + Math.round(amt));
    return y;
  }

  G.bb = (X, p) => {
    let y;
    if (p.line === "hi") {
      y = voice(X, {
        dur: 0.5, scale: 1.3, jitter: 0.012,
        f0: [[0.06, 330], [0.15, 350], [0.42, 270]],
        amp: [[0, 0], [0.06, 0], [0.1, 1], [0.3, 0.9], [0.44, 0]],
        breath: [[0, 0], [0.01, 0.7], [0.07, 0.5], [0.09, 0.08], [0.4, 0.04], [0.45, 0]],
        vowels: [[0, "a"], [0.13, "a"], [0.3, "i"], [0.5, "i"]],
      });
    } else if (p.line === "hello") {
      y = voice(X, {
        dur: 0.78, scale: 1.3, jitter: 0.012,
        f0: [[0.05, 290], [0.2, 285], [0.27, 330], [0.36, 365], [0.72, 255]],
        amp: [[0, 0], [0.05, 0], [0.09, 0.9], [0.18, 0.8], [0.21, 0.45], [0.27, 0.5], [0.33, 1], [0.6, 0.8], [0.73, 0]],
        breath: [[0, 0], [0.01, 0.6], [0.06, 0.4], [0.08, 0.08], [0.7, 0.04], [0.75, 0]],
        vowels: [[0, "e"], [0.18, "e"], [0.23, "l"], [0.28, "l"], [0.34, "o"], [0.55, "o"], [0.72, "u"]],
      });
    } else {
      const f = laughFrames({ count: p.laughs, rate: 7, f0a: 380, f0b: 300, vowel: "a", breathy: 0.7, syl: 0.7, slow: 0.1, fall: 0.2 });
      y = voice(X, { dur: f.end + 0.1, f0: f.f0, amp: f.amp, breath: f.breath, vowels: f.vowels, scale: 1.3, jitter: 0.015 });
    }
    return toy(X, y, p.toy);
  };

  G.mangle = (X, p) => {
    const L = p.length, n = X.n(L), sr = X.sr;
    const st = bp(X, noise(X, n), 2400, 0.5);
    const crackle = wander(X, 28, n);
    for (let i = 0; i < n; i++) st[i] *= 0.3 + 0.7 * Math.max(0, crackle[i]);
    for (let k = 0; k < L * 14; k++) {
      const at = Math.floor(X.rnd() * n), len = X.n(0.004), a = X.r(0.5, 1.2) * (X.rnd() < 0.5 ? -1 : 1);
      for (let i = 0; i < len && at + i < n; i++) st[at + i] += a * (1 - i / len);
    }
    const vk = [], fk = [], ak = [];
    let t = 0;
    while (t < L) { vk.push([t, X.pick(["a", "e", "i", "o", "u", "uh", "ae"])]); fk.push([t, X.r(95, 210)]); t += X.r(0.05, 0.11); }
    vk.push([L, "a"]);
    t = 0;
    while (t < L) {
      const on = X.r(0.08, 0.35), a = X.r(0.5, 1);
      ak.push([t, 0], [t + 0.01, a], [t + on, a * 0.8], [t + on + 0.01, 0]);
      t += on + X.r(0.03, 0.15);
    }
    let v = voice(X, { dur: L, f0: fk, amp: ak, breath: [[0, 0.15]], vowels: vk, scale: X.r(0.95, 1.15), jitter: 0.04 });
    v = lp(X, hp(X, v, 450), 2600);
    normalize(v, 1);
    ringmod(X, v, 70, 0.3);
    const wf = wander(X, 2.5, n);
    for (let i = 0; i < n; i++) wf[i] = (1750 + 850 * wf[i]) * X.pitch;
    const w = osc(X, "sine", wf, n);
    add(w, osc(X, "sine", wf.map((f) => f + 7), n));
    const wa = wander(X, 3, n);
    for (let i = 0; i < n; i++) w[i] *= Math.max(0, wa[i]) * 0.5;
    normalize(st, 1);
    const out = new Float32Array(n);
    add(out, st, 0, 0.55 * p.static);
    add(out, v, 0, 0.8 * p.voice);
    add(out, w, 0, 0.3 * p.whistle);
    for (let k = 0; k < L * 2; k++) {
      const at = Math.floor(X.rnd() * n), len = X.n(X.r(0.05, 0.15));
      for (let i = 0; i < len && at + i < n; i++) out[at + i] *= 0.06;
    }
    fadeEdges(out, sr, 0.005, 0.05);
    return drive(crush(out, 7, 2), 0.6);
  };

  G.breathing = (X, p) => {
    const cycle = 2.3, out = X.buf(p.breaths * cycle + 0.3);
    for (let b = 0; b < p.breaths; b++) {
      const t0 = b * cycle;
      const inN = X.n(0.9);
      const inh = biquad(X, noise(X, inN), "bp", curve(X, [[0, 700], [0.9, 1300]], inN), 1.2);
      mulArr(inh, curve(X, [[0, 0], [0.5, 0.6], [0.9, 0]], inN));
      add(out, inh, X.n(t0), 0.6);
      const exN = X.n(1.15);
      const exh = biquad(X, noise(X, exN), "bp", curve(X, [[0, 1200], [1.1, 600]], exN), 0.9);
      mulArr(exh, curve(X, [[0, 0], [0.15, 1], [1.1, 0]], exN));
      add(out, exh, X.n(t0 + 1.05), 1);
      if (p.rasp > 0) {
        const r = voice(X, { dur: 1.1, f0: [[0, 58], [1.1, 50]], amp: [[0, 0], [0.15, 1], [1.05, 0]], vowels: [[0, "uh"], [1.1, "o"]], scale: 0.9, jitter: 0.1, jitterRate: 40 });
        normalize(r, 1);
        add(out, r, X.n(t0 + 1.05), 0.35 * p.rasp);
      }
    }
    return lp(X, biquad(X, out, "peak", 900, 1.2, 6), 5000);
  };

  G.kids = (X, p) => {
    const out = X.buf(p.length + 1.2);
    for (let k = 0; k < p.kids; k++) {
      const vowel = X.pick(["i", "a", "e"]), f0 = X.r(330, 460);
      const f = laughFrames({ count: Math.round(X.r(4, 7)), rate: X.r(6, 8), f0a: f0, f0b: f0 * 0.82, vowel, breathy: 0.6, syl: 0.65, slow: 0.15, fall: 0.3 });
      const y = voice(X, { dur: f.end + 0.1, f0: f.f0, amp: f.amp, breath: f.breath, vowels: f.vowels, scale: X.r(1.3, 1.45), jitter: 0.015 });
      add(out, normalize(y, 1), X.n(X.r(0, Math.max(0.01, p.length - f.end))), X.r(0.6, 1));
    }
    return lp(X, out, 4000);
  };

  // ---------- catalog ----------
  const GLOBAL = [
    { k: "pitch", label: "Pitch", min: -12, max: 12, step: 1, def: 0, unit: "st" },
    { k: "tape", label: "Tape speed", min: 0.5, max: 1.5, step: 0.05, def: 1, unit: "x" },
    { k: "reverb", label: "Room", min: 0, max: 1, step: 0.05, def: 0.15 },
    { k: "grit", label: "Grit", min: 0, max: 1, step: 0.05, def: 0 },
    { k: "volume", label: "Volume", min: 0.1, max: 1, step: 0.05, def: 0.85 },
    { k: "take", label: "Take", min: 1, max: 40, step: 1, def: 1 },
  ];
  const range = (k, label, min, max, step, def, unit) => ({ k, label, min, max, step, def, unit });
  const select = (k, label, options, def) => ({ k, label, options, def });
  const BOX = [
    select("tune", "Tune", [["toreador", "Toreador March"], ["grandfather", "Grandfather's Clock"], ["weasel", "Pop Goes the Weasel"], ["custom", "Your notes"]], "toreador"),
    range("phrases", "Phrases", 1, 4, 1, 1),
    range("tempo", "Tempo", 60, 200, 2, 108, "bpm"),
    range("wobble", "Worn box", 0, 1, 0.05, 0.3),
    select("ending", "Ending", [["cut", "Cut"], ["fade", "Fade"], ["rundown", "Spring runs down"], ["pop", "Pop"]], "cut"),
    { k: "notes", label: "Notes", text: true, def: "C5 D5:.75 C5:.25 A4 A4 | A4:.75 G4:.25 A4:.75 Bb4:.25 A4:1.5" },
  ];
  const SCARE = [range("length", "Length", 0.4, 3, 0.1, 1.2, "s"), range("screech", "Screech", 0, 1, 0.05, 0.7), range("roar", "Roar", 0, 1, 0.05, 0.5), range("static", "Static tail", 0, 1, 0.05, 0.4)];

  const SOUNDS = [
    { id: "honk", name: "Freddy's nose", game: 1, cam: "Office · poster", blurb: "The honk you get for booping the poster on the office wall.", gen: "honk",
      params: [range("honks", "Honks", 1, 4, 1, 1), range("squeeze", "Squeeze", 0.6, 1.6, 0.05, 1, "x"), range("squeak", "Squeak", 0, 1, 0.05, 0.5)] },
    { id: "phone", name: "Phone call", game: 1, cam: "Office · desk phone", blurb: "The desk phone ringing before the night's recorded message.", gen: "phone",
      params: [range("rings", "Rings", 1, 3, 1, 1), range("ring", "Ring length", 0.4, 1.6, 0.05, 1, "s")], defaults: { reverb: 0.2 } },
    { id: "phoneguy", name: "Phone Guy: \"Hello, hello?\"", game: 1, cam: "Office · desk phone", blurb: "The recorded call that opens every night, down a phone line.", gen: "phoneguy",
      params: [select("line", "Line", [["hellohello", "Hello, hello?"], ["uh", "Hello, hello? Uh..."], ["hello", "Hello?"]], "hellohello"), range("pace", "Word length", 0.6, 1.5, 0.05, 1, "x"), range("gap", "Pause between", 0, 0.6, 0.02, 0.16, "s"), range("rise1", "First hello rise", -0.3, 0.6, 0.05, 0.2, "pct"), range("rise2", "Second hello rise", 0, 0.9, 0.05, 0.5, "pct"), select("ring", "Ring first", [["off", "Off"], ["on", "On"]], "off"), range("hiss", "Line hiss", 0, 1, 0.05, 0.5), range("click", "Pickup click", 0, 1, 0.05, 0.7)], defaults: { reverb: 0.05 } },
    { id: "monitor", name: "Monitor flip", game: 1, cam: "Office · camera tablet", blurb: "Pulling up the camera tablet, then a beat of static.", gen: "monitor",
      params: [range("static", "Static", 0, 1, 0.05, 0.6), range("staticLen", "Static length", 0.1, 1.5, 0.05, 0.5, "s")], defaults: { reverb: 0.05 } },
    { id: "light", name: "Hall light", game: 1, cam: "Office · door light", blurb: "The door light's buzz on a failing ballast.", gen: "light",
      params: [range("length", "Length", 0.3, 3, 0.05, 1.2, "s"), range("flicker", "Flicker", 0, 1, 0.05, 0.5)], defaults: { reverb: 0.1 } },
    { id: "door", name: "Door slam", game: 1, cam: "Office · doors", blurb: "The steel security door dropping shut.", gen: "door",
      params: [range("weight", "Weight", 0.5, 2, 0.05, 1, "x"), range("slide", "Slide", 0, 1, 0.05, 1)], defaults: { reverb: 0.25 } },
    { id: "kitchen", name: "Kitchen clatter", game: 1, cam: "CAM 6 · Kitchen (audio only)", blurb: "Pots and pans on the one camera with no picture.", gen: "kitchen",
      params: [range("length", "Length", 1, 6, 0.1, 2.5, "s"), range("density", "Hits per second", 1, 10, 0.5, 4)], defaults: { reverb: 0.35 } },
    { id: "foxy", name: "Pirate's sprint", game: 1, cam: "CAM 1C → 2A · West Hall", blurb: "Footsteps down the west hall, then fists on the door.", gen: "foxy",
      params: [select("run", "Run", [["on", "On"], ["off", "Off"]], "on"), range("bangs", "Bangs", 1, 6, 1, 3)], defaults: { reverb: 0.3 } },
    { id: "freddylaugh", name: "Freddy's laugh", game: 1, cam: "CAM 1A · Show Stage", blurb: "A low laugh from a stage that should be empty.", gen: "freddylaugh",
      params: [range("count", "Laughs", 2, 9, 1, 5), range("rate", "Speed", 2.5, 7, 0.1, 4.2, "/s"), select("vowel", "Vowel", [["ha", "Ha"], ["ho", "Ho"], ["heh", "Heh"]], "ha"), range("echo", "Echo", 0, 1, 0.05, 0.35)], defaults: { reverb: 0.4, pitch: -2 } },
    { id: "groan", name: "Robot groan", game: 1, cam: "CAM 4B · East Hall corner", blurb: "The deep, broken voice that comes from the doorway.", gen: "groan",
      params: [range("length", "Length", 0.8, 4, 0.1, 2, "s"), range("metal", "Metal", 0, 1, 0.05, 0.5)], defaults: { reverb: 0.35 } },
    { id: "powerout", name: "Power out", game: 1, cam: "Office · 0% power", blurb: "Lights, fan and doors all die at once.", gen: "powerout",
      params: [range("winddown", "Wind-down", 0.8, 5, 0.1, 2.5, "s"), select("tune", "Then the music box", [["off", "Off"], ["on", "On"]], "off")], defaults: { reverb: 0.3 } },
    { id: "toreador", name: "Freddy's music box", game: 1, cam: "Office · left doorway", blurb: "The Toreador March in the dark, after the power is gone.", gen: "musicbox",
      params: BOX, defaults: { reverb: 0.35, tune: "toreador", tempo: 108, wobble: 0.35 } },
    { id: "jumpscare", name: "Jumpscare", game: 1, cam: "Office", blurb: "The screech. It is loud on purpose.", gen: "jumpscare",
      params: SCARE, defaults: { reverb: 0.1 } },
    { id: "golden", name: "Golden Freddy", game: 1, cam: "CAM 2B · the poster", blurb: "Lower, crushed and full of static.", gen: "jumpscare",
      params: SCARE, defaults: { pitch: -8, grit: 0.7, length: 1.8, static: 1, roar: 0.9, reverb: 0.2 } },
    { id: "sixam", name: "6 AM", game: 1, cam: "Office · clock", blurb: "The clock strikes six and the kids cheer. You made it.", gen: "sixam",
      params: [range("strikes", "Strikes", 1, 6, 1, 6), range("interval", "Between strikes", 0.25, 1, 0.05, 0.45, "s"), range("cheer", "Cheer", 0, 1, 0.05, 0.8)], defaults: { reverb: 0.3 } },
    { id: "bbhi", name: "Balloon Boy: \"Hi!\"", game: 2, cam: "CAM 10 · Game Area", blurb: "A cheerful greeting from inside the vent.", gen: "bb",
      params: [range("toy", "Toy speaker", 0, 1, 0.05, 0.5)], fixed: { line: "hi" }, defaults: { reverb: 0.15 } },
    { id: "bbhello", name: "Balloon Boy: \"Hello\"", game: 2, cam: "CAM 10 · Game Area", blurb: "Same kid, two syllables, closer.", gen: "bb",
      params: [range("toy", "Toy speaker", 0, 1, 0.05, 0.5)], fixed: { line: "hello" }, defaults: { reverb: 0.15 } },
    { id: "bblaugh", name: "Balloon Boy: laugh", game: 2, cam: "Office · left vent", blurb: "Ha ha ha, and your flashlight just stopped working.", gen: "bb",
      params: [range("laughs", "Laughs", 2, 8, 1, 5), range("toy", "Toy speaker", 0, 1, 0.05, 0.5)], fixed: { line: "laugh" }, defaults: { reverb: 0.2 } },
    { id: "mangle", name: "Mangle's radio", game: 2, cam: "CAM 12 · Kid's Cove", blurb: "Garbled radio static from somewhere on the ceiling.", gen: "mangle",
      params: [range("length", "Length", 0.8, 5, 0.1, 2, "s"), range("static", "Static", 0, 1, 0.05, 0.8), range("voice", "Voices", 0, 1, 0.05, 0.7), range("whistle", "Tuning whistle", 0, 1, 0.05, 0.5)], defaults: { reverb: 0.1 } },
    { id: "grandfather", name: "Prize Corner music box", game: 2, cam: "CAM 11 · Prize Corner", blurb: "My Grandfather's Clock, as long as you keep it wound.", gen: "musicbox",
      params: BOX, defaults: { reverb: 0.3, tune: "grandfather", tempo: 104, wobble: 0.25 } },
    { id: "weasel", name: "Music box runs out", game: 2, cam: "CAM 11 · Prize Corner", blurb: "Pop Goes the Weasel, faster. Then the lid opens.", gen: "musicbox",
      params: BOX, defaults: { reverb: 0.25, tune: "weasel", tempo: 150, wobble: 0.2, ending: "pop" } },
    { id: "breathing", name: "Mask breathing", game: 2, cam: "Office · Freddy mask", blurb: "Your own breath inside the mask. Probably your own.", gen: "breathing",
      params: [range("breaths", "Breaths", 1, 4, 1, 2), range("rasp", "Rasp", 0, 1, 0.05, 0.4)], defaults: { reverb: 0.05 } },
    { id: "kids", name: "Kids laughing", game: 2, cam: "CAM 01–04 · Party Rooms", blurb: "Giggles from across the party rooms.", gen: "kids",
      params: [range("kids", "Kids", 1, 4, 1, 2), range("length", "Spread", 1, 4, 0.1, 2, "s")], defaults: { reverb: 0.45 } },
  ];
  const BY_ID = {};
  SOUNDS.forEach((s) => { BY_ID[s.id] = s; });

  function paramsOf(id) {
    const s = BY_ID[id];
    return GLOBAL.concat(s.params).map((d) => {
      const def = s.defaults && s.defaults[d.k] !== undefined ? s.defaults[d.k] : d.def;
      return Object.assign({}, d, { def });
    });
  }
  function resolve(id, given) {
    const s = BY_ID[id];
    const out = {};
    for (const d of paramsOf(id)) {
      let v = given && given[d.k] !== undefined ? given[d.k] : d.def;
      if (d.options) { if (!d.options.some((o) => o[0] === v)) v = d.def; }
      else if (d.text) v = String(v);
      else { v = Number(v); if (!isFinite(v)) v = d.def; v = Math.min(d.max, Math.max(d.min, v)); }
      out[d.k] = v;
    }
    return Object.assign(out, s.fixed || {});
  }
  // only the knobs that differ from the sound's defaults
  function diff(id, given) {
    const full = resolve(id, given), out = {};
    for (const d of paramsOf(id)) if (full[d.k] !== d.def) out[d.k] = full[d.k];
    return out;
  }

  function render(id, given, opts) {
    const s = BY_ID[id];
    if (!s) throw new Error("Unknown sound: " + id);
    opts = opts || {};
    const p = resolve(id, given), sr = opts.sr || 44100;
    const X = makeCtx(sr, p.take, Math.pow(2, p.pitch / 12));
    let y = G[s.gen](X, p);
    for (let i = 0; i < y.length; i++) if (!isFinite(y[i])) y[i] = 0;
    normalize(y, 1);
    if (p.grit > 0) { drive(y, p.grit * 6); if (p.grit > 0.3) crush(y, Math.round(14 - p.grit * 8), 1 + Math.round(p.grit * 3)); }
    if (p.reverb > 0) {
      // the tail grows with the room and fades out, so a short sound stays short
      const dryLen = y.length, tail = 0.25 + 1.6 * p.reverb;
      y = reverb(X, y, p.reverb, s.room || 0.72, 0.35, tail);
      const tn = y.length - dryLen;
      for (let i = 0; i < tn; i++) y[dryLen + i] *= Math.pow(1 - i / tn, 2);
    }
    if (p.tape !== 1) y = resample(y, p.tape);
    if (opts.maxSeconds && y.length > opts.maxSeconds * sr) { y = y.slice(0, Math.round(opts.maxSeconds * sr)); fadeEdges(y, sr, 0, 0.25); }
    y = trimTail(trimHead(y, sr), sr);
    normalize(y, 0.95 * p.volume);
    fadeEdges(y, sr, 0.001, 0.02);
    return { sr, data: y, seconds: y.length / sr, params: p };
  }

  function wav(data, sr) {
    const n = data.length, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
    const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    w(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); w(8, "WAVE"); w(12, "fmt ");
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    w(36, "data"); v.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) { const s = Math.max(-1, Math.min(1, data[i])); v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true); }
    return new Uint8Array(buf);
  }

  // ---------- themes: which sound plays on which Claude Code event ----------
  const EVENTS = [
    { key: "prompt", hook: "UserPromptSubmit", label: "Prompt", when: "You send a message" },
    { key: "notification", hook: "Notification", label: "Alert", when: "Claude needs you" },
    { key: "done", hook: "TaskCompleted", label: "Done", when: "A background task finishes" },
    { key: "response", hook: "Stop", label: "Reply", when: "Claude finishes replying" },
  ];
  const PRESETS = [
    { id: "night1", name: "Night 1", blurb: "The first game, start to finish.",
      slots: { prompt: { id: "honk" }, notification: { id: "phoneguy" }, done: { id: "powerout", p: { tune: "on", winddown: 1.6 } }, response: { id: "sixam", p: { strikes: 3 } } } },
    { id: "night2", name: "Night 2", blurb: "Vents, radios and a box to keep wound.",
      slots: { prompt: { id: "bbhi" }, notification: { id: "mangle", p: { length: 1.4 } }, done: { id: "grandfather", p: { ending: "rundown" } }, response: { id: "bblaugh", p: { laughs: 4 } } } },
    { id: "quiet", name: "Quiet shift", blurb: "Short office noises. Nothing jumps.",
      slots: { prompt: { id: "monitor", p: { staticLen: 0.3 } }, notification: { id: "light", p: { length: 0.8 } }, done: { id: "powerout" }, response: { id: "door" } } },
    { id: "nightmare", name: "Nightmare", blurb: "Every event is a scare. Turn your volume down.",
      slots: { prompt: { id: "freddylaugh", p: { count: 3 } }, notification: { id: "foxy" }, done: { id: "golden" }, response: { id: "jumpscare", p: { length: 0.9 } } } },
  ];

  function b64urlEncode(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = "";
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }
  function b64urlDecode(code) {
    const s = code.replace(/-/g, "+").replace(/_/g, "/");
    const bin = atob(s + "===".slice((s.length + 3) % 4));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }
  // slots: { prompt: {id, p} | null, ... } -> short code for the installer
  function encodeTheme(slots) {
    const s = {};
    for (const e of EVENTS) {
      const slot = slots[e.key];
      if (!slot || !BY_ID[slot.id]) continue;
      const p = diff(slot.id, slot.p || {});
      s[e.key] = Object.keys(p).length ? [slot.id, p] : [slot.id];
    }
    return b64urlEncode(JSON.stringify({ v: 1, s }));
  }
  function decodeTheme(code) {
    const preset = PRESETS.find((x) => x.id === code);
    if (preset) return JSON.parse(JSON.stringify(preset.slots));
    const obj = JSON.parse(b64urlDecode(String(code).trim()));
    if (!obj || obj.v !== 1 || !obj.s) throw new Error("Not a Night Guard theme code");
    const slots = {};
    for (const e of EVENTS) {
      const v = obj.s[e.key];
      if (v && BY_ID[v[0]]) slots[e.key] = { id: v[0], p: v[1] || {} };
    }
    return slots;
  }

  return {
    SOUNDS, BY_ID, GLOBAL, EVENTS, PRESETS, TUNES,
    paramsOf, resolve, diff, render, wav, parseTune,
    encodeTheme, decodeTheme,
  };
});
