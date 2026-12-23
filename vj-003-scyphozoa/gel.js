/* gel.js
   The drop of metal: it flows, and it remembers its shape. 1387 particles hold a pressure and a memory.
   Pressure is measured against the resting arrangement, so at rest every force is zero and the outline
   is a circle again. Only the muscle moves it, and the muscle follows the sound. Resting radius = 1. */
(function () {
  const TAU = Math.PI * 2;
  function make(M) {
    // M even rings around one centre: the outermost ring carries 6M particles, so the edge at rest is round
    const RMAX = .945, N = 1 + 3 * M * (M + 1), gap = Math.sqrt(Math.PI * RMAX * RMAX / N), h = gap * 2.75, h2 = h * h;
    const x = new Float32Array(N), y = new Float32Array(N), px = new Float32Array(N), py = new Float32Array(N), vx = new Float32Array(N), vy = new Float32Array(N);
    const qx = new Float32Array(N), qy = new Float32Array(N), qu = new Float32Array(N), qa = new Float32Array(N), rho0 = new Float32Array(N), near0 = new Float32Array(N), rho = new Float32Array(N), near = new Float32Array(N);
    for (let k = 1, i = 1; k <= M; k++) for (let j = 0; j < 6 * k; j++, i++) { const r = RMAX * k / M, a = (j + k * .381966) / (6 * k) * TAU; qx[i] = x[i] = Math.cos(a) * r; qy[i] = y[i] = Math.sin(a) * r; qu[i] = r / RMAX; qa[i] = Math.atan2(qy[i], qx[i]); }

    // neighbour pairs, found on a grid that follows the particles
    const GW = 96, cell = new Int32Array(GW * GW), next = new Int32Array(N); let pairs = new Int32Array(N * 40), np = 0;
    const gi = v => { const k = (v / h + GW / 2) | 0; return k < 1 ? 1 : k > GW - 2 ? GW - 2 : k; };
    function find() {
      cell.fill(-1); for (let i = 0; i < N; i++) { const c = gi(y[i]) * GW + gi(x[i]); next[i] = cell[c]; cell[c] = i; }
      np = 0; const max = pairs.length - 2;
      for (let i = 0; i < N; i++) { const cx = gi(x[i]), cy = gi(y[i]); for (let b = cy - 1; b <= cy + 1; b++) for (let a = cx - 1; a <= cx + 1; a++) for (let j = cell[b * GW + a]; j >= 0; j = next[j]) if (j > i) { const dx = x[j] - x[i], dy = y[j] - y[i]; if (dx * dx + dy * dy < h2 && np < max) { pairs[np++] = i; pairs[np++] = j; } } }
    }
    function density() {
      rho.fill(0); near.fill(0);
      for (let k = 0; k < np; k += 2) { const i = pairs[k], j = pairs[k + 1], dx = x[j] - x[i], dy = y[j] - y[i], r2 = dx * dx + dy * dy; if (r2 >= h2) continue; const w = 1 - Math.sqrt(r2) / h, a = w * w, b = a * w; rho[i] += a; rho[j] += a; near[i] += b; near[j] += b; }
    }
    find(); density(); rho0.set(rho); near0.set(near); const mean0 = rho0.reduce((a, b) => a + b) / N;

    const G = {
      N, x, y, qx, qy, qu, vx, vy, gap, h, RMAX,
      angle: 0, cx: 0, cy: 0, energy: 0,
      muscle: null,
      step(dt) { const n = dt > .02 ? 2 : 1; for (let s = 0; s < n; s++) sub(dt / n); let e = 0; for (let i = 0; i < N; i++) e += vx[i] * vx[i] + vy[i] * vy[i]; G.energy = Math.sqrt(e / N); },
      reset() { for (let i = 0; i < N; i++) { x[i] = qx[i]; y[i] = qy[i]; vx[i] = vy[i] = 0; } G.angle = 0; }
    };

    function sub(dt) {
      // where the memory wants every particle: the resting disc, turned and squeezed by the muscle
      let cx = 0, cy = 0; for (let i = 0; i < N; i++) { cx += x[i]; cy += y[i]; } cx /= N; cy /= N; G.cx = cx; G.cy = cy;
      let a = 0, b = 0; for (let i = 0; i < N; i++) { const dx = x[i] - cx, dy = y[i] - cy; a += dx * qx[i] + dy * qy[i]; b += dy * qx[i] - dx * qy[i]; }
      G.angle = Math.atan2(b, a); const c = Math.cos(G.angle), s = Math.sin(G.angle), m = G.muscle, kM = 74 * dt, kC = 7 * dt, damp = Math.exp(-dt * 2.6), visc = Math.min(.5, 9 * dt), stiff = .04 * h * (dt * 60), lim = h * .16;
      for (let i = 0; i < N; i++) {
        const f = m ? m(qu[i], qa[i] + G.angle) : 1, gx = cx + (c * qx[i] - s * qy[i]) * f, gy = cy + (s * qx[i] + c * qy[i]) * f;
        vx[i] = (vx[i] + (gx - x[i]) * kM - cx * kC) * damp; vy[i] = (vy[i] + (gy - y[i]) * kM - cy * kC) * damp;
      }
      find();
      // viscosity: neighbours share their speed
      for (let k = 0; k < np; k += 2) { const i = pairs[k], j = pairs[k + 1], dx = x[j] - x[i], dy = y[j] - y[i], r2 = dx * dx + dy * dy, w = visc * .16 * (1 - Math.sqrt(r2) / h), ux = (vx[j] - vx[i]) * w, uy = (vy[j] - vy[i]) * w; vx[i] += ux; vy[i] += uy; vx[j] -= ux; vy[j] -= uy; }
      for (let i = 0; i < N; i++) { px[i] = x[i]; py[i] = y[i]; x[i] += vx[i] * dt; y[i] += vy[i] * dt; }
      // pressure, measured against the resting arrangement
      density();
      for (let k = 0; k < np; k += 2) {
        const i = pairs[k], j = pairs[k + 1], dx = x[j] - x[i], dy = y[j] - y[i], r2 = dx * dx + dy * dy; if (r2 >= h2 || r2 < 1e-12) continue; const r = Math.sqrt(r2), w = 1 - r / h;
        let D = stiff / mean0 * ((rho[i] - rho0[i] + rho[j] - rho0[j]) * w + 1.9 * (near[i] - near0[i] + near[j] - near0[j]) * w * w); D = D > lim ? lim : D < -lim * .8 ? -lim * .8 : D; const ex = dx / r * D * .5, ey = dy / r * D * .5; x[i] -= ex; y[i] -= ey; x[j] += ex; y[j] += ey;
      }
      for (let i = 0; i < N; i++) { let ux = (x[i] - px[i]) / dt, uy = (y[i] - py[i]) / dt; const l = Math.hypot(ux, uy); if (l > 9) { ux *= 9 / l; uy *= 9 / l; } vx[i] = ux; vy[i] = uy; }
    }
    return G;
  }
  const api = { make }; if (typeof window !== 'undefined') window.Gel = api; if (typeof module !== 'undefined') module.exports = api;
})();
