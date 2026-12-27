/* hands.js
   Hands are knobs. They never enter the picture and never touch the pattern.
   Read from each hand:
     gap    thumb tip to index tip, against the size of the hand      0 closed .. 1 wide
     facing which side the camera sees                                 1 palm .. -1 back
     open   the longest finger; one stretched finger is enough         0 fist .. 1 open hand
     shut   a fist, wide: clearly not one. Judged on the picture and in space together, so a hand that points
            at the camera, a claw, or a pinch with curled fingers is not taken for a fist
   Read from two hands: how far apart they are, and the angle of the line between them. */
(function () {
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x)), hyp = Math.hypot, LINES = [[0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [5, 9], [9, 10], [10, 11], [11, 12], [9, 13], [13, 14], [14, 15], [15, 16], [13, 17], [17, 18], [18, 19], [19, 20], [0, 17]];
  function make() {
    const H = { list: [], ms: 0, how: '', state: 'off', video: null, stream: null, aspect: 4 / 3, gpu: true, levels: [0, 1], apart: 0, tilt: 0 }; let work = null, busy = false, sent = 0, count = 0;

    // points arrive as shares of the frame; x is mirrored so the monitor behaves like a mirror
    function take(found, t) {
      const pool = H.list.filter(h => h.live), used = new Set();
      found.slice(0, 2).forEach(f => {
        const q = new Float32Array(42); for (let i = 0; i < 21; i++) { q[i * 2] = (1 - f.p[i * 3]) * H.aspect; q[i * 2 + 1] = f.p[i * 3 + 1]; }
        let best = null, bd = .45; pool.forEach(h => { if (used.has(h)) return; const d = hyp(h.p[18] - q[18], h.p[19] - q[19]); if (d < bd) { bd = d; best = h; } });
        if (!best) { best = { p: q.slice(), live: true, vote: 0, gap: .5, facing: 0, open: 1, grip: 1, pinch: .6, shut: false, wide: true, t: t - 33 }; H.list.push(best); }
        used.add(best); const dt = clamp((t - best.t) / 1000, .012, .2), sp = hyp(q[18] - best.p[18], q[19] - best.p[19]) / dt, al = clamp(1 - Math.exp(-dt * (12 + sp * 60)), .35, .97);
        for (let i = 0; i < 42; i++) best.p[i] += (q[i] - best.p[i]) * al; best.t = t; best.seen = performance.now(); best.vote = clamp(best.vote + (f.side === 'Right' ? 1 : -1), -14, 14); read(best, dt, f.w);
      });
    }
    function read(h, dt, w) {
      const p = h.p, d = (a, b) => hyp(p[a * 2] - p[b * 2], p[a * 2 + 1] - p[b * 2 + 1]), s = Math.max(d(0, 9), d(0, 5), d(0, 13), d(5, 17) * 1.45, .02), k = 1 - Math.exp(-dt / .045);
      const ax = p[10] - p[0], ay = p[11] - p[1], bx = p[34] - p[0], by = p[35] - p[1], cross = (ax * by - ay * bx) / (hyp(ax, ay) * hyp(bx, by) + 1e-6);       // mirrored frame: a right palm turns this positive
      const flat = clamp((Math.max(d(0, 8), d(0, 12), d(0, 16), d(0, 20)) / s - 1.22) / .34, 0, 1); let reach = flat, pinch = .6;
      if (w) { const D = (a, b) => hyp(w[a * 3] - w[b * 3], w[a * 3 + 1] - w[b * 3 + 1], w[a * 3 + 2] - w[b * 3 + 2]), m = [5, 9, 13, 17].map(i => D(0, i)); reach = clamp((Math.max(...[5, 9, 13, 17].map((i, n) => D(0, i + 3) / m[n])) - 1.16) / .40, 0, 1); pinch = D(4, 8) / (m[0] + m[1] + m[2] + m[3]) * 4; }
      h.grip += ((flat + reach) / 2 - h.grip) * k; h.pinch += (pinch - h.pinch) * k; h.shut = h.grip < .16 && h.pinch > .27; h.wide = h.grip > .38 || h.pinch < .20;
      h.size = s; h.open += (flat - h.open) * k; h.gap += (clamp((d(4, 8) / s - .20) / .78, 0, 1) - h.gap) * k; h.facing += (clamp(cross * (h.vote >= 0 ? 1 : -1) / .38, -1, 1) - h.facing) * k; h.x = p[18] / H.aspect; h.y = p[19]; h.turn = (h.turn || 0) + (clamp(cross / .38, -1, 1) - (h.turn || 0)) * k;
    }
    H.step = dt => {
      const now = performance.now(); H.list.forEach(h => { if (!h.held) h.live = now - h.seen < Math.max(320, 160 + H.ms * 3); }); H.list = H.list.filter(h => h.live).sort((a, b) => a.x - b.x); const k = 1 - Math.exp(-dt / .10);
      if (H.list.length > 1) { const a = H.list[0], b = H.list[1], dx = (b.x - a.x) * H.aspect, dy = b.y - a.y; H.apart += (clamp((hyp(dx, dy) - .28) / .72, 0, 1) - H.apart) * k; H.tilt += (clamp(Math.atan2(dy, Math.abs(dx)) / .9, -1, 1) - H.tilt) * k; }
    };
    /* what the player plays. One hand does everything; with two, the right one is force and the left one is colour */
    H.play = () => {
      const l = H.list; if (!l.length) return null; const L = l[0], R = l[l.length - 1]; return { force: R.gap * clamp(R.open * 3, 0, 1), colour: L.facing, level: L.open, fist: l.every(h => h.open < .16), two: l.length > 1, apart: H.apart, tilt: H.tilt };
    };

    /* ---- the monitor: a small mirror that shows what is being read ---- */
    const TW = 112, TH = 84, tiny = typeof document !== 'undefined' ? document.createElement('canvas') : null, tx = tiny ? tiny.getContext('2d', { willReadFrequently: true }) : null; if (tiny) { tiny.width = TW; tiny.height = TH; } const shot = tx ? tx.createImageData(TW, TH) : null; let drawn = 0;
    H.monitor = (canvas, t, neg) => {
      if (t - drawn < 40) return; drawn = t; const v = H.video, x = canvas.getContext('2d'), W = canvas.width, Hh = canvas.height, ink = neg ? '#0b0b0b' : '#ededed', k = W / TW;
      if (H.state === 'on' && v && v.readyState >= 2) {
        const a = v.videoWidth / v.videoHeight, sw = a > 4 / 3 ? v.videoHeight * 4 / 3 : v.videoWidth, sh = a > 4 / 3 ? v.videoHeight : v.videoWidth * 3 / 4; tx.save(); tx.translate(TW, 0); tx.scale(-1, 1); tx.drawImage(v, (v.videoWidth - sw) / 2, (v.videoHeight - sh) / 2, sw, sh, 0, 0, TW, TH); tx.restore();
        const d = tx.getImageData(0, 0, TW, TH).data, o = shot.data; let lo = 255, hi = 0; for (let i = 0; i < d.length; i += 52) { const g = d[i] * .3 + d[i + 1] * .6 + d[i + 2] * .1; if (g < lo) lo = g; if (g > hi) hi = g; } H.levels[0] += (lo - H.levels[0]) * .1; H.levels[1] += (Math.max(hi, lo + 50) - H.levels[1]) * .1;
        // four greys and an ordered pattern, printed like the rest
        const B = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5]; for (let j = 0; j < TH; j++) for (let i = 0; i < TW; i++) { const n = (j * TW + i) * 4; let g = clamp((d[n] * .3 + d[n + 1] * .6 + d[n + 2] * .1 - H.levels[0]) / (H.levels[1] - H.levels[0]), 0, 1); g = Math.floor(g * 3 + (B[(j & 3) * 4 + (i & 3)] + .5) / 16) / 3; if (neg) g = 1 - g; o[n] = o[n + 1] = o[n + 2] = 40 + g * 190; o[n + 3] = 255; } tx.putImageData(shot, 0, 0); x.imageSmoothingEnabled = false; x.drawImage(tiny, 0, 0, W, Hh);
      } else { x.fillStyle = neg ? '#dcdcdc' : '#1a1a1a'; x.fillRect(0, 0, W, Hh); }
      const cut = H.aspect > 4 / 3 ? (H.aspect - 4 / 3) / 2 : 0, sy = H.aspect < 4 / 3 ? H.aspect * .75 : 1, P = (h, i) => [(h.p[i * 2] - cut) / (Math.min(H.aspect, 4 / 3)) * W, ((h.p[i * 2 + 1] - .5) / sy + .5) * Hh];
      const paper = neg ? '#ececec' : '#090909', stroke = (w, c) => { x.lineWidth = w * k / 2; x.strokeStyle = c; x.stroke(); }; x.lineCap = 'round';
      H.list.forEach((h, n) => { x.beginPath(); LINES.forEach(([a, b]) => { const A = P(h, a), B = P(h, b); x.moveTo(A[0], A[1]); x.lineTo(B[0], B[1]); }); x.globalAlpha = .55; stroke(1, ink); x.globalAlpha = 1; if (n === H.list.length - 1) { const A = P(h, 4), B = P(h, 8); x.beginPath(); x.moveTo(A[0], A[1]); x.lineTo(B[0], B[1]); stroke(8, paper); stroke(4, ink); [A, B].forEach(q => { x.beginPath(); x.arc(q[0], q[1], 3.2 * k / 2 * 1.4, 0, 7); x.fillStyle = paper; x.fill(); stroke(2.4, ink); }); } });
      if (H.list.length > 1) { const A = P(H.list[0], 9), B = P(H.list[1], 9); x.beginPath(); x.setLineDash([3 * k / 2, 5 * k / 2]); x.moveTo(A[0], A[1]); x.lineTo(B[0], B[1]); stroke(1.4, ink); x.setLineDash([]); }
    };

    H.pump = t => { if (!work || H.state !== 'on') return; const v = H.video; if (!busy && v.readyState >= 2 && t - sent > 26) { busy = true; sent = t; const w = Math.min(512, v.videoWidth); createImageBitmap(v, { resizeWidth: w, resizeHeight: Math.round(w * v.videoHeight / v.videoWidth), resizeQuality: 'low' }).then(b => work.postMessage({ frame: b, t }, [b]), () => { busy = false; }); } };
    H.start = async () => {
      if (H.state === 'on' || H.state === 'opening') return true; H.state = 'opening';
      const st = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 60 }, facingMode: 'user' }, audio: false }).catch(e => { H.state = 'off'; throw e; });
      const v = H.video = document.createElement('video'); v.muted = true; v.playsInline = true; v.srcObject = st; H.stream = st; await v.play().catch(() => { }); if (!v.videoWidth) await new Promise(r => { v.onloadedmetadata = r; setTimeout(r, 3000); }); H.aspect = (v.videoWidth || 4) / (v.videoHeight || 3); st.getVideoTracks()[0].addEventListener('ended', () => H.stop());
      if (!work) await new Promise((ok, no) => {
        const w = new Worker('hand/worker.js'), safari = /^((?!chrome|android|crios|fxios).)*safari/i.test(navigator.userAgent); w.onerror = e => { no(new Error('worker ' + (e.message || ''))); };
        w.onmessage = e => {
          const d = e.data; if (d.ready) { H.how = d.ready; H.ms = count = 0; busy = false; work = w; ok(); } else if (d.fail) { busy = false; if (!work) no(new Error(d.fail)); }
          else if (d.hands) { busy = false; count++; if (count > 3) H.ms += (d.ms - H.ms) * (H.ms ? .1 : 1); take(d.hands, d.t); if (H.how === 'GPU' && count > 12 && H.ms > 70) { busy = true; H.gpu = false; w.postMessage({ open: 1, gpu: false }); } }      // a weak graphics card tracks faster on the processor
        };
        w.postMessage({ open: 1, gpu: H.gpu && !safari && typeof OffscreenCanvas !== 'undefined' });
      }).catch(e => { H.stop(); throw e; });
      H.state = 'on'; busy = false; return true;
    };
    H.stop = () => { if (H.stream) H.stream.getTracks().forEach(t => t.stop()); H.stream = null; H.state = 'off'; H.list.length = 0; };
    H.test = (found, t) => take(found, t);     // the same path, with given points
    return H;
  }
  const api = { make }; if (typeof window !== 'undefined') window.Hands = api; if (typeof module !== 'undefined') module.exports = api;
})();
