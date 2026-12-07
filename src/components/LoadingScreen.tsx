import { useEffect, useRef } from 'react';
import { FACE_W, FACE_H, FACE_B64 } from './faceASCII';

/**
 * Pure-ASCII loading screen — full-bleed on every device.
 *
 *   black hole ─▶ you (light sweeps over the portrait)
 *                         ─▶ you dissolve DOWNWARD like fine sand, the black lifts
 *                            top → bottom, and the hero is revealed underneath.
 *
 * One <canvas>, drawn from a pre-rendered glyph atlas, so thousands of characters
 * per frame stay smooth.
 */

type Props = {
  /** Called once the dissolve has finished — unmount the loader here. */
  onComplete: () => void;
  /** Called the moment the dissolve begins — start the hero reveal here. */
  onDissolveStart?: () => void;
  /** Overrides the SPEED constant. 1 = base pace, higher = faster. */
  speed?: number;
};

// ───────────────────────── tweakables ─────────────────────────
const RAMP = ' .:-=+/*3T4O08@'; // sparse → dense, index 0 = empty
const INK = '#ffffff';
const MONO = 'ui-monospace, "JetBrains Mono", "SFMono-Regular", Menlo, Consolas, monospace';

// ★ MASTER SPEED — the one knob. 1 = original pace, 1.25 = default, 1.6 = quick, 2 = very fast.
//   (Also settable per use:  <LoadingScreen speed={1.5} ... />)
const SPEED = 1.25;

// Timeline in "virtual" ms (real time = virtual / speed). Target k starts morphing at
// STARTS[k] and takes DURS[k]. Targets: 0 black hole, 1 portrait.
const STARTS = [100, 1600];         // when each stage begins
const DURS = [700, 1300];           // how long each morph takes
const PORTRAIT = 1;
const PORTRAIT_DONE = STARTS[PORTRAIT] + DURS[PORTRAIT];
const HOLD_MS = 700;                // how long the portrait sits before dissolving
const DISSOLVE_AT = PORTRAIT_DONE + HOLD_MS;
const DISSOLVE_MS = 2000;           // length of the downward dissolve
const END_AT = DISSOLVE_AT + DISSOLVE_MS + 150;
// ───────────────────────────────────────────────────────────────

const RAMP_LEN = RAMP.length;
const ALPHA_LEVELS = 12;
const BG_STOPS = 16;
const VEIL = Array.from({ length: 101 }, (_, i) => `rgba(0,0,0,${i / 100})`);

const clamp = (v: number, lo = 0, hi = 1) => (v < lo ? lo : v > hi ? hi : v);
const smooth = (x: number) => x * x * (3 - 2 * x);
const easeInOut = (x: number) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);

function hash(n: number) {
  n = (n ^ 61) ^ (n >>> 16);
  n = n + (n << 3);
  n = n ^ (n >>> 4);
  n = Math.imul(n, 0x27d4eb2d);
  n = n ^ (n >>> 15);
  return (n >>> 0) / 4294967296;
}

function decodePortrait(): Uint8Array {
  const bin = atob(FACE_B64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

interface BH { A: Float32Array; B: Float32Array; ph: Float32Array; sq: Float32Array }

interface Layout {
  w: number;
  h: number;
  dpr: number;
  cols: number;
  rows: number;
  cellW: number;
  cellH: number;
  unit: number;
  portrait: Float32Array;
  rad: Float32Array | null; // radial reveal order for the black hole — freed afterwards
  bh: BH | null; // black-hole lookup, freed once that scene is over
  r1: Float32Array;
  r2: Float32Array;
  bufA: Float32Array;
  // per-frame ambient helpers (separable noise → very cheap)
  cs1: Float32Array; cs2: Float32Array; cc2: Float32Array;
  rs1: Float32Array; rs2: Float32Array; rc2: Float32Array;
  atlas: HTMLCanvasElement;
  aw: number;
  ah: number;
}

// ───────────────────────── animated scenes (fill the whole screen) ─────────────────────────
function buildBH(L: Layout): BH {
  const { cols, rows, cellW, cellH, w, h, unit } = L;
  const n = cols * rows;
  const A = new Float32Array(n), B = new Float32Array(n), ph = new Float32Array(n), sq = new Float32Array(n);
  const outer = (Math.hypot(w, h) / 2 / unit) * 1.02;
  const horizon = 0.2;
  for (let r = 0; r < rows; r++) {
    const Y = ((r + 0.5) * cellH - h / 2) / unit;
    for (let c = 0; c < cols; c++) {
      const X = ((c + 0.5) * cellW - w / 2) / unit;
      const i = r * cols + c;
      const rho = Math.hypot(X, Y);
      if (rho < horizon || rho >= outer) continue;
      if (rho < horizon + 0.04) { B[i] = 0.97; continue; } // photon ring
      const k = clamp((rho - horizon) / (outer - horizon));
      const glow = Math.exp(-(rho - horizon) * 9);
      A[i] = Math.pow(1 - k, 1.1) * (0.55 + 0.45 * glow);
      B[i] = 0.55 * glow;
      ph[i] = Math.atan2(Y, X) * 2 - 6 * Math.log(rho);
      sq[i] = 0.0032 / Math.sqrt(rho);
    }
  }
  return { A, B, ph, sq };
}

/** Black hole: dark horizon, bright photon ring, shearing spiral disk (per frame: one cos per cell). */
function sceneBlackHole(buf: Float32Array, t: number, L: Layout) {
  const bh = L.bh || (L.bh = buildBH(L));
  const { A, B, ph, sq } = bh;
  const n = buf.length;
  for (let i = 0; i < n; i++) {
    const a = A[i];
    buf[i] = a === 0 ? B[i] : clamp((0.16 + 0.42 * (1 + Math.cos(ph[i] + t * sq[i]))) * a + B[i]);
  }
}

const SCENES = [sceneBlackHole];

// ───────────────────────── layout ─────────────────────────
function buildLayout(canvas: HTMLCanvasElement, host: HTMLElement, portraitBytes: Uint8Array, lowQ: boolean): Layout {
  const rect = host.getBoundingClientRect();
  const w = Math.round(rect.width || window.innerWidth);
  const h = Math.round(rect.height || window.innerHeight);
  // Canvas memory scales with dpr² — 1.5 looks identical for ASCII and uses ~44% less than 2.
  const maxPx = lowQ ? 1.1e6 : 2.2e6; // hard cap on canvas pixels → bounded memory on 2K/4K screens
  const dpr = clamp(Math.min(window.devicePixelRatio || 1, 1.5, Math.sqrt(maxPx / (w * h))), 1, 1.5);
  const tall = w < h; // phones / portrait

  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  canvas.style.width = `${w}px`;
  canvas.style.height = `${h}px`;

  // Finer characters on phones so the portrait keeps its detail edge-to-edge.
  const q = lowQ ? 1.3 : 1;
  const fs = (tall ? clamp(w / 72, 5, 7.5) : clamp(Math.min(w / 150, h / 90), 6, 10)) * q;
  const cellW = fs * 0.6;
  const cellH = fs * 1.1;
  const cols = Math.ceil(w / cellW);
  const rows = Math.ceil(h / cellH);
  const n = cols * rows;
  const unit = Math.min(w, h) * (tall ? 0.62 : 0.5);

  const r1 = new Float32Array(n);
  const r2 = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    r1[i] = Math.random();
    r2[i] = Math.random();
  }

  // ── portrait → density map. Portrait screens fill edge to edge. ──
  const rowTop = Math.round(rows * 0.02);
  const availRows = rows - rowTop;
  const sH = availRows / FACE_H;
  const sW = (cols * 0.99) / FACE_W;
  const s = tall ? Math.max(sH, sW) : sH;
  const fr = Math.round(FACE_H * s);
  const fc = Math.round(FACE_W * s);
  const fr0 = rowTop;
  const fc0 = Math.floor((cols - fc) / 2);
  const portrait = new Float32Array(n);
  for (let rr = 0; rr < fr; rr++) {
    for (let cc = 0; cc < fc; cc++) {
      const r = fr0 + rr;
      const c = fc0 + cc;
      if (r < 0 || r >= rows || c < 0 || c >= cols) continue;
      const x0 = Math.floor(cc / s);
      const x1 = Math.min(FACE_W - 1, Math.max(x0, Math.ceil((cc + 1) / s) - 1));
      const y0 = Math.floor(rr / s);
      const y1 = Math.min(FACE_H - 1, Math.max(y0, Math.ceil((rr + 1) / s) - 1));
      let sum = 0;
      let cnt = 0;
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          sum += portraitBytes[y * FACE_W + x];
          cnt++;
        }
      }
      const v = cnt ? sum / cnt / 255 : 0;
      portrait[r * cols + c] = v < 0.06 ? 0 : clamp((v - 0.05) / 0.85) ** 0.9;
    }
  }

  // ── radial reveal order (portrait order is computed from the row on the fly) ──
  const rad = new Float32Array(n);
  const maxDist = Math.hypot(cols / 2, rows / 2);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      rad[r * cols + c] = Math.hypot(c - cols / 2, (r - rows / 2) * 1.8) / maxDist;
    }
  }

  // ── glyph atlas ──
  const aw = Math.ceil(cellW * dpr);
  const ah = Math.ceil(cellH * dpr);
  const atlas = document.createElement('canvas');
  atlas.width = aw * RAMP_LEN;
  atlas.height = ah * ALPHA_LEVELS;
  const a = atlas.getContext('2d')!;
  a.font = `${fs * dpr}px ${MONO}`;
  a.textAlign = 'center';
  a.textBaseline = 'middle';
  a.fillStyle = INK;
  for (let l = 0; l < ALPHA_LEVELS; l++) {
    a.globalAlpha = 0.18 + 0.82 * (l / (ALPHA_LEVELS - 1));
    for (let j = 1; j < RAMP_LEN; j++) {
      a.fillText(RAMP[j], j * aw + aw / 2, l * ah + ah / 2 + fs * dpr * 0.04);
    }
  }

  return {
    w, h, dpr, cols, rows, cellW, cellH, unit, portrait, rad, bh: null, r1, r2,
    bufA: new Float32Array(n),
    cs1: new Float32Array(cols), cs2: new Float32Array(cols), cc2: new Float32Array(cols),
    rs1: new Float32Array(rows), rs2: new Float32Array(rows), rc2: new Float32Array(rows),
    atlas, aw, ah,
  };
}

export default function LoadingScreen({ onComplete, onDissolveStart, speed }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const cb = useRef({ onComplete, onDissolveStart, speed });
  cb.current = { onComplete, onDissolveStart, speed };

  useEffect(() => {
    const host = hostRef.current;
    const canvas = canvasRef.current;
    if (!host || !canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    // no scrolling behind the loader
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    const portraitBytes = decodePortrait();
    const nav = navigator as Navigator & { deviceMemory?: number };
    let lowQ = (nav.deviceMemory ?? 8) <= 2 || (navigator.hardwareConcurrency ?? 8) <= 2;
    let L = buildLayout(canvas, host, portraitBytes, lowQ);
    const spd = Math.max(0.3, cb.current.speed ?? SPEED);

    // Rebuild only on real size changes (ignore mobile address-bar jitter).
    let resizeTimer: number | undefined;
    const onResize = () => {
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        const r = host.getBoundingClientRect();
        if (Math.abs(r.width - L.w) > 2 || Math.abs(r.height - L.h) / L.h > 0.12) {
          L.atlas.width = L.atlas.height = 0;
          L = buildLayout(canvas, host, portraitBytes, lowQ);
        }
      }, 150);
    };
    window.addEventListener('resize', onResize);

    let raf = 0;
    let t0 = 0;
    let last = 0;
    let nFrames = 0;
    let dtSum = 0;
    let dissolveFired = false;
    let done = false;

    const draw = (x: number, y: number, j: number, lvl: number, sc = 1) => {
      ctx.drawImage(
        L.atlas, j * L.aw, lvl * L.ah, L.aw, L.ah,
        Math.round(x * L.dpr) / L.dpr,
        Math.round(y * L.dpr) / L.dpr,
        L.cellW * sc, L.cellH * sc
      );
    };
    const level = (d: number) => Math.round((0.12 + 0.88 * Math.min(1, d * 1.3)) * (ALPHA_LEVELS - 1));
    const glyph = (d: number) => clamp(Math.round(d * (RAMP_LEN - 1)), 1, RAMP_LEN - 1);

    const step = (now: number) => {
      if (!t0) t0 = now;
      const t = (reduced ? PORTRAIT_DONE : 0) + (now - t0) * spd;

      // Adaptive quality: if the device struggles early on, drop to fewer/larger characters
      // and 1× resolution (less CPU, far less memory) — before the portrait appears.
      if (last) {
        nFrames++;
        if (nFrames > 4 && nFrames <= 28) dtSum += now - last;
        if (nFrames === 28 && !lowQ && dtSum / 24 > 24 && t < STARTS[PORTRAIT]) {
          lowQ = true;
          L.atlas.width = L.atlas.height = 0;
          L = buildLayout(canvas, host, portraitBytes, true);
        }
      }
      last = now;

      const { cols, rows, cellW, cellH, portrait, rad, r1, r2, w, h } = L;
      ctx.setTransform(L.dpr, 0, 0, L.dpr, 0, 0);
      ctx.globalAlpha = 1;
      ctx.clearRect(0, 0, w, h);

      // ── ambient drifting dust that fills the space around the portrait ──
      const ambOn = !reduced && t > STARTS[PORTRAIT];
      const ambIn = ambOn ? smooth(clamp((t - STARTS[PORTRAIT]) / 1400)) : 0;
      if (ambOn) {
        for (let c = 0; c < cols; c++) {
          L.cs1[c] = Math.sin(c * 0.09 + t * 0.0006);
          const a2 = c * 0.05 + t * 0.0004;
          L.cs2[c] = Math.sin(a2);
          L.cc2[c] = Math.cos(a2);
        }
        for (let r = 0; r < rows; r++) {
          L.rs1[r] = Math.sin(r * 0.13 - t * 0.0008);
          const b2 = r * 0.05;
          L.rs2[r] = Math.sin(b2);
          L.rc2[r] = Math.cos(b2);
        }
      }
      const ambAt = (c: number, r: number) => {
        const v = 0.5 + 0.25 * L.cs1[c] * L.rs1[r] + 0.25 * (L.cs2[c] * L.rc2[r] + L.cc2[c] * L.rs2[r]);
        return clamp((v - 0.62) * 2.4) * 0.4;
      };

      if (t < DISSOLVE_AT) {
        ctx.fillStyle = '#000';
        ctx.fillRect(0, 0, w, h);

        let k = 0;
        for (let j = 0; j < STARTS.length; j++) if (t >= STARTS[j]) k = j;
        const mRaw = clamp((t - STARTS[k]) / DURS[k]);
        const m = easeInOut(mRaw);

        let to: Float32Array;
        if (k === PORTRAIT) to = portrait;
        else {
          SCENES[k](L.bufA, t, L);
          to = L.bufA;
        }
        let from: Float32Array | null = null;
        if (k > 0 && mRaw < 1) {
          SCENES[k - 1](L.bufA, t, L); // portrait doesn't use bufA, so one buffer serves both
          from = L.bufA;
        }

        if (k >= PORTRAIT && mRaw >= 1 && (L.bh || L.rad)) {
          L.bh = null; // black hole is over → free its tables
          L.rad = null;
        }
        const invRows = 1 / rows;
        const tick = Math.floor(t / 75);
        const stable = k === PORTRAIT && mRaw >= 1;
        const sweepP = clamp((t - PORTRAIT_DONE + 350) / (HOLD_MS + 350));
        const sweepRow = sweepP * 1.4 - 0.2;

        for (let r = 0; r < rows; r++) {
          const rowFrac = r * invRows;
          const sweepGlow = stable ? Math.exp(-Math.pow(rowFrac - sweepRow, 2) * 160) * 0.3 : 0;
          for (let c = 0; c < cols; c++) {
            const i = r * cols + c;
            let local = 1;
            if (mRaw < 1) {
              const th = k === PORTRAIT ? 0.3 * r1[i] + 0.7 * rowFrac : 0.5 * r1[i] + 0.5 * rad![i];
              local = smooth(clamp((m - th * 0.62) / 0.38));
            }
            const d0 = from ? from[i] : 0;
            let d = d0 + (to[i] - d0) * local;
            const scrambling = local > 0.001 && local < 0.999 && mRaw < 1;
            if (scrambling) d = Math.max(d, 0.5 * Math.sin(Math.PI * local));
            else if (k === PORTRAIT && portrait[i] > 0.1) {
              d += 0.04 * Math.sin(t * 0.004 + c * 0.4 + r * 0.6) + sweepGlow;
            }
            // ambient dust, only where the portrait is empty
            if (ambIn > 0 && k === PORTRAIT && portrait[i] < 0.04 && d < 0.04) d = ambAt(c, r) * ambIn;

            if (d < 0.04) continue;
            const j = scrambling
              ? 1 + Math.floor(hash(i * 13 + tick) * (RAMP_LEN - 1))
              : glyph(d);
            draw(c * cellW, r * cellH, j, level(d));
          }
        }
      } else {
        // ── DISSOLVE DOWNWARD ──
        if (!dissolveFired) {
          dissolveFired = true;
          cb.current.onDissolveStart?.();
        }
        const raw = clamp((t - DISSOLVE_AT) / DISSOLVE_MS);

        // black veil lifts top → bottom (just behind the falling characters)
        if (reduced) {
          ctx.fillStyle = VEIL[Math.round((1 - raw) * 100)];
          ctx.fillRect(0, 0, w, h);
        } else {
          const g = ctx.createLinearGradient(0, 0, 0, h);
          for (let s = 0; s <= BG_STOPS; s++) {
            const p = s / BG_STOPS;
            const a = 1 - smooth(clamp((raw - (p * 0.52 + 0.06)) / 0.34));
            g.addColorStop(p, VEIL[Math.round(a * 100)]);
          }
          ctx.fillStyle = g;
          ctx.fillRect(0, 0, w, h);
        }

        const tick = Math.floor(t / 70);

        for (let r = 0; r < rows; r++) {
          const p = (r + 0.5) / rows;
          for (let c = 0; c < cols; c++) {
            const i = r * cols + c;
            let d = portrait[i];
            if (d < 0.04) {
              if (!ambOn) continue;
              d = ambAt(c, r) * ambIn;
              if (d < 0.04) continue;
            }

            if (reduced) {
              ctx.globalAlpha = 1 - raw;
              draw(c * cellW, r * cellH, glyph(d), level(d));
              continue;
            }

            const delay = p * 0.52 + 0.1 * r1[i];
            const local = clamp((raw - delay) / 0.36);
            if (local <= 0) {
              ctx.globalAlpha = 1;
              draw(c * cellW, r * cellH, glyph(d), level(d));
              continue;
            }

            // fall like fine sand: accelerate down, drift a touch sideways, shrink, fade
            const fall = local * local * h * (0.03 + 0.17 * r2[i]);
            const sway = Math.sin(r1[i] * 6.283 + local * 3.2) * cellW * 2.2 * local;
            const sc = 1 - 0.4 * local;
            const cx = (c + 0.5) * cellW + sway;
            const cy = (r + 0.5) * cellH + fall;
            const j = local < 0.55 ? 1 + Math.floor(hash(i * 17 + tick) * (RAMP_LEN - 1)) : glyph(d);
            ctx.globalAlpha = Math.pow(1 - local, 1.5);
            const lvl = local < 0.22 ? ALPHA_LEVELS - 1 : level(d);
            draw(cx - (cellW * sc) / 2, cy - (cellH * sc) / 2, j, lvl, sc);
          }
        }
        ctx.globalAlpha = 1;
      }

      if (t >= END_AT) {
        if (!done) {
          done = true;
          cb.current.onComplete();
        }
        return;
      }
      raf = requestAnimationFrame(frame);
    };

    // Never let an error (or a throttled tab) leave the app stuck on "loading":
    // whatever happens, the reveal + onComplete are guaranteed to fire.
    const finish = () => {
      if (!dissolveFired) {
        dissolveFired = true;
        cb.current.onDissolveStart?.();
      }
      if (!done) {
        done = true;
        cb.current.onComplete();
      }
    };
    const frame = (now: number) => {
      try {
        step(now);
      } catch (err) {
        console.error('[LoadingScreen]', err);
        finish();
      }
    };
    const failsafe = window.setTimeout(finish, END_AT / spd + 2500);

    raf = requestAnimationFrame(frame);

    return () => {
      window.clearTimeout(failsafe);
      cancelAnimationFrame(raf);
      window.clearTimeout(resizeTimer);
      window.removeEventListener('resize', onResize);
      // release the big buffers right away
      L.bh = null;
      L.atlas.width = L.atlas.height = 0;
      canvas.width = canvas.height = 0;
    };
  }, []);

  return (
    <div
      ref={hostRef}
      aria-hidden="true"
      className="fixed inset-0 z-[9999] select-none overflow-hidden pointer-events-none [backface-visibility:hidden]"
      style={{ width: '100vw', height: '100lvh', minHeight: '100dvh', background: 'transparent' }}
    >
      <canvas ref={canvasRef} className="absolute left-0 top-0" />
    </div>
  );
}