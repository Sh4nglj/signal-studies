/* sound.js
   Everything is made here, from a mains hum, clicks, noise and one minor chord. No samples.
   Pitch and tempo both come out of the wall socket: 60 Hz, seven cycles to a sixteenth, is 128.57 bpm;
   50 Hz, six cycles to a sixteenth, is 125 bpm. Because every sixteenth holds whole cycles, each hit starts on the same phase.
   The rim of the jellyfish has 19 segments and each owns a sound, so a loop of 19 turns against a bar of 16
   and only meets it again after 19 bars.
   Two values play it: force (how hard and how dense) and colour (-1 heavy kick and noise, +1 thin and crisp).
   Level closes the source but never the echo.
   Quantized (S.quant), drums come in on the half bar and leave on the bar, and S.sink takes the music under.
   There is no riser, no roll, no fill and no silence before anything: parts are only taken away and put back. */
(function () {
  const TAU = Math.PI * 2, clamp = (x, a, b) => Math.max(a, Math.min(b, x)), mix = (a, b, t) => a + (b - a) * t, soft = (a, b, x) => { x = clamp((x - a) / (b - a), 0, 1); return x * x * (3 - 2 * x); };
  function rng(seed) { let a = (seed * 2654435761) >>> 0; return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
  // levels of each part for the three ways of looking: metal, tissue, trace
  const MIX = [
    { kick: .92, rumble: .46, hum: .62, tick: .60, chord: .42, hiss: .20, drone: .16, arc: 1 },
    { kick: .74, rumble: .74, hum: .10, tick: .26, chord: .92, hiss: .55, drone: .42, arc: .7 },
    { kick: .40, rumble: .24, hum: .34, tick: .80, chord: .0, hiss: .30, drone: .22, arc: 1.1 }];
  const HUM = [[1, 0, 0, .7, 0, 0, .85, 0, 0, .6, 0, 0, .9, 0, .55, 0], [1, .5, 0, 0, 0, .5, 0, 0, 1, .5, 0, 0, 0, 0, .6, 0], [1, 0, .4, 0, 1, 0, .4, 0, 1, 0, .4, 0, 1, 0, .4, .3]];
  const STAB = [[3, 11], [3, 6, 14], []];

  function make(ctx, opt) {
    opt = opt || {}; const sr = ctx.sampleRate, S = { on: true, auto: false, mode: 0, force: .5, colour: 0, mains: 60, step: 0, seed: 3, events: [], density: .42, lanes: {}, level: 1, want: 0, quant: true, sink: 0, grid: 0, push: 0, hue: 0, bar: -1, zero: 0, tap: 3, free: false, last: null };
    const G = v => { const g = ctx.createGain(); g.gain.value = v; return g; }, F = (type, f, q) => { const b = ctx.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = q === undefined ? .7 : q; return b; };
    const shape = (k, n) => { const w = ctx.createWaveShaper(), c = new Float32Array(1025); for (let i = 0; i < 1025; i++) { const x = (i - 512) / 512 * 1.0; c[i] = Math.tanh(x * k) / Math.tanh(k); } w.curve = c; w.oversample = n || '2x'; return w; };
    const chain = (...n) => { for (let i = 0; i + 1 < n.length; i++) n[i].connect(n[i + 1]); return n[n.length - 1]; };
    const buffer = (sec, ch, fn) => { const b = ctx.createBuffer(ch, Math.max(1, Math.round(sec * sr)), sr); for (let c = 0; c < ch; c++) fn(b.getChannelData(c), c); return b; };
    const loop = (b, out, off) => { const s = ctx.createBufferSource(); s.buffer = b; s.loop = true; s.connect(out); s.start(0, off || 0); return s; };

    /* ---- desk ---- */
    const vol = G(opt.volume === undefined ? .8 : opt.volume), limit = ctx.createDynamicsCompressor(), clip = shape(1.15), sum = G(.62), dry = G(1), wet = G(1), air = F('highpass', 24, .5);
    limit.threshold.value = -7; limit.knee.value = 5; limit.ratio.value = 14; limit.attack.value = .002; limit.release.value = .14; chain(sum, air, limit, clip, vol, ctx.destination); dry.connect(sum); wet.connect(sum);
    const ear = ctx.createAnalyser(); ear.fftSize = 1024; ear.smoothingTimeConstant = .5; sum.connect(ear); S.ear = ear;
    const tone = F('lowpass', 9000, .6), tone2 = F('lowpass', 9000, .6), upper = G(1); const near = G(1); chain(upper, tone, tone2, near, dry);                       // the hand's filter, for everything above the drum
    const crushOn = G(0), crushOff = G(1);                                                                                                // coarse steps, the sound of the characters
    const steps = ctx.createWaveShaper(); { const c = new Float32Array(2049); for (let i = 0; i < 2049; i++) { const x = (i - 1024) / 1024; c[i] = Math.round(x * 14) / 14; } steps.curve = c; } const pre = G(1); pre.connect(crushOff); crushOff.connect(upper); chain(pre, steps, crushOn, F('lowpass', 7000, .6), upper);
    const pump = G(1); pump.connect(dry);                                                                                                  // ducked by the kick

    /* ---- tape: two loops, one in time and one that is not (264 ms), each darker with every turn ---- */
    const send = G(1), tape = [], extIn = F('lowpass', sr / 2, .5); extIn.connect(sum);
    [[3, -.55], [0, .55]].forEach(([n, pan], i) => { const d = ctx.createDelay(2), fb = G(.4), hp = F('highpass', 170, .5), lp = F('lowpass', 2300, .4), sat = shape(1.6), p = ctx.createStereoPanner(), g = G(i ? .55 : .75); chain(send, d, hp, lp, sat, fb, d); chain(lp, g, p, wet); p.pan.value = pan; const wow = ctx.createOscillator(), wd = G(i ? .0011 : .0006); wow.frequency.value = i ? .31 : .47; wow.connect(wd); wd.connect(d.delayTime); wow.start(); tape.push({ d, fb, lp, g, n }); });
    /* ---- room ---- */
    const room = ctx.createConvolver(); room.normalize = true; { const R = rng(91); room.buffer = buffer(3.4, 2, d => { let l = 0, m = 0; for (let i = 0; i < d.length; i++) { const t = i / sr, k = .34 * Math.exp(-t * 1.25) + .02; l += ((R() * 2 - 1) - l) * k; m += (l - m) * .0045; d[i] = (l - m) * Math.exp(-t * 1.75) * Math.min(1, t / .012); } }); }
    const roomIn = G(1), roomOut = G(.85); chain(roomIn, F('highpass', 210, .5), room, roomOut, wet); tape[0].g.connect(roomIn); tape[1].g.connect(roomIn); const toRoom = G(.25); send.connect(toRoom); toRoom.connect(roomIn);

    /* ---- raw matter ---- */
    const R0 = rng(17), noise = buffer(3.1, 2, d => { for (let i = 0; i < d.length; i++) d[i] = R0() * 2 - 1; });
    // tape hiss is not flat: it thins out below 1 kHz and carries a little dust
    const hiss = buffer(5.3, 2, d => { let a = 0, dust = 0; for (let i = 0; i < d.length; i++) { const w = R0() * 2 - 1; a += (w - a) * .16; if (R0() < 5 / sr) dust = (R0() - .5) * 2.4; dust *= .90; d[i] = (w - a) * .30 + dust * .5; } });
    // a spark gap: bursts bunch together, each one rings for a moment
    const crackle = buffer(4.1, 2, d => { let y1 = 0, y2 = 0, live = 0; for (let i = 0; i < d.length; i++) { if (R0() < 9 / sr) live = .5 + R0(); live *= 1 - 26 / sr; let x = 0; if (R0() < live * 900 / sr) x = (R0() * 2 - 1) * (.4 + R0()); const f = 2 * Math.cos(TAU * 3100 / sr) * .93, y = x + f * y1 - .8649 * y2; y2 = y1; y1 = y; d[i] = clamp(y * .55 + x * .6, -1, 1); } });

    let kickB, heavyB, hatB, openB, rumbleB, ticks = [], arcB, zapB;
    function cook() {
      const f0 = S.mains, cyc = f0 === 50 ? 6 : 7; S.sixteenth = cyc / f0; S.bpm = 15 / S.sixteenth; const beat = S.sixteenth * 4;
      // kick: falls onto the mains frequency and stays there
      kickB = buffer(.46, 1, d => { let ph = 0; const R = rng(5); for (let i = 0; i < d.length; i++) { const t = i / sr, f = f0 * (.86 + 4.6 * Math.exp(-t / .011) + 1.25 * Math.exp(-t / .046)); ph += TAU * f / sr; const e = Math.min(1, t / .0008) * Math.exp(-Math.pow(t / .150, 1.5)), c = (R() * 2 - 1) * Math.exp(-t / .0016) * .34; d[i] = Math.tanh((Math.sin(ph) * e * 1.5 + c)) * 1.05; } });
      // the heavy one: longer, driven until it is nearly square, with dirt on the front
      heavyB = buffer(.62, 1, d => { let ph = 0, l = 0; const R = rng(6); for (let i = 0; i < d.length; i++) { const t = i / sr, f = f0 * (.80 + 3.4 * Math.exp(-t / .014) + 1.1 * Math.exp(-t / .070)); ph += TAU * f / sr; const e = Math.min(1, t / .0008) * Math.exp(-Math.pow(t / .270, 1.9)), w = R() * 2 - 1; l += (w - l) * .22; d[i] = Math.tanh(Math.sin(ph) * e * 3.4 + l * Math.exp(-t / .030) * 1.5) * 1.0; } });
      hatB = buffer(.12, 2, (d, c) => { const R = rng(81 + c); let a = 0, b = 0; for (let i = 0; i < d.length; i++) { const t = i / sr, w = R() * 2 - 1, r = Math.sign(Math.sin(TAU * f0 * 91.3 * t)) + Math.sign(Math.sin(TAU * f0 * 131.7 * t)) + Math.sign(Math.sin(TAU * f0 * 163.1 * t)); a += (w + r * .30 - a) * .62; b += (a - b) * .62; d[i] = (w + r * .30 - a - b * .25) * .42 * Math.min(1, t / .0003); } });
      // an open hat for the off-beat, dark enough to sit behind the chord
      openB = buffer(.42, 2, (d, c) => { const R = rng(85 + c); let a = 0, b = 0, l = 0; for (let i = 0; i < d.length; i++) { const t = i / sr, w = R() * 2 - 1, r = Math.sign(Math.sin(TAU * f0 * 87.1 * t)) + Math.sign(Math.sin(TAU * f0 * 119.3 * t)) + Math.sign(Math.sin(TAU * f0 * 146.7 * t)); a += (w + r * .22 - a) * .55; b += (a - b) * .55; l += ((w + r * .22 - a - b * .2) - l) * .62; d[i] = l * .46 * Math.min(1, t / .0012) * (.80 * Math.exp(-t / .062) + .34 * Math.exp(-t / .15)); } });
      // rumble: what a long dark room gives back between the kicks
      rumbleB = buffer(beat * 4, 2, (d, c) => { const R = rng(40 + c); let a = 0, b = 0, h = 0; const k = 1 - Math.exp(-TAU * 105 / sr), n = d.length; for (let pass = 0; pass < 2; pass++) for (let i = 0; i < n; i++) { const t = i / sr, w = (t % beat) / beat, e = Math.pow(clamp((w - .12) / .28, 0, 1), 1.4) * Math.exp(-Math.max(0, w - .42) * 2.1), x = (R() * 2 - 1); a += (x - a) * k; b += (a - b) * k; h += (b - h) * .0024; d[i] = Math.tanh(((b - h) * 6.0 + .34 * Math.sin(TAU * f0 * t) + .10 * Math.sin(TAU * f0 * 2 * t + 1)) * e * 1.5) * .62; } });
      // buzz: noise let through twice per mains cycle
      arcB = buffer(Math.round(1.5 * f0) / f0, 2, d => { const R = rng(60); let l = 0; for (let i = 0; i < d.length; i++) { const t = i / sr, g = Math.pow(Math.abs(Math.sin(TAU * f0 * t)), 9), w = R() * 2 - 1; l += (w - l) * .55; d[i] = clamp((w - l * .5) * g * .75 + Math.sign(Math.sin(TAU * f0 * t)) * .10 * g, -1, 1); } });
      zapB = buffer(.55, 2, (d, c) => { const R = rng(70 + c); let y1 = 0, y2 = 0; for (let i = 0; i < d.length; i++) { const t = i / sr, f = 300 + 7200 * Math.exp(-t / .045), r = .992, k = 2 * r * Math.cos(TAU * f / sr), x = (R() * 2 - 1) * Math.exp(-t / .03) * .16 + (R() < 260 * Math.exp(-t / .13) / sr ? (R() * 2 - 1) * .9 : 0), y = x + k * y1 - r * r * y2; y2 = y1; y1 = y; d[i] = Math.tanh(y * .5 + x) * .8 * Math.exp(-t / .19); } });
      kit();
    }
    /* nineteen small sounds, one per segment of the rim */
    function kit() {
      const R = rng(S.seed * 31 + 7), f0 = S.mains; S.score = []; ticks = [];
      for (let i = 0; i < 19; i++) {
        const kind = [0, 1, 2, 0, 3, 1, 0, 4, 2, 1][(R() * 10) | 0], oct = [12, 16, 24, 96, 128, 144][(R() * 6) | 0], f = f0 * oct * (kind === 3 ? .125 : 1), len = [.015, .014, .010, .070, .030][kind], r2 = rng(i + S.seed * 100);
        ticks.push(buffer(len * 3, 1, d => { let l = 0; for (let n = 0; n < d.length; n++) { const t = n / sr, e = Math.exp(-t / len * 2.4), w = r2() * 2 - 1; l += (w - l) * .5; d[n] = Math.min(1, t / .00012) * (kind === 0 ? Math.sin(TAU * f * t) * e : kind === 1 ? (Math.sin(TAU * f0 * 13.3 * t) * .5 + Math.sin(TAU * f0 * 21.7 * t) * .35 + Math.sin(TAU * f0 * 88 * t) * .3) * Math.exp(-t / len * 4) : kind === 2 ? (w - l) * 1.1 * Math.exp(-t / .0022) : kind === 3 ? Math.sin(TAU * f * t * (1 + .7 * Math.exp(-t / .006))) * e * .9 : ((w - l) * Math.exp(-t / .0012) + (t > .0105 ? (w - l) * Math.exp(-(t - .0105) / .0012) : 0))); } }));
        S.score.push({ gate: R(), level: .35 + .65 * R(), late: (R() - .35) * .010 });
      }
    }

    /* ---- voices that never stop ---- */
    // hum: the spectrum of a bad transformer, even harmonics strongest
    const humG = G(0), humOut = G(0), humF = F('lowpass', 420, 3.2), humD = shape(3.4), humPre = G(.7); const hum = ctx.createOscillator(); { const r = [0, .30, 1, .30, .80, .26, .62, .20, .52, .17, .40, .14, .34, .12, .28, .10, .24, .08, .20, .07, .16, 0, .13, 0, .10], a = new Float32Array(r.length), b = Float32Array.from(r); hum.setPeriodicWave(ctx.createPeriodicWave(a, b)); }
    chain(hum, humG, humPre, humD, humF, humOut, pre); const humSend = G(.10); humOut.connect(humSend); humSend.connect(send); hum.start();
    // chord: minor seventh with a ninth, pure ratios, so it stands still
    const RATIO = [1, 1.2, 1.5, 1.8, 2.25], osc = [], chordIn = G(.16), chuff = G(0), stab = G(0), f1 = F('lowpass', 300, 1.6), f2 = F('lowpass', 300, .8), chHP = F('highpass', 150, .6), chOut = G(0), chDry = G(.42), chSend = G(.95);
    RATIO.forEach((r, i) => [-1, 1].forEach(s => { const o = ctx.createOscillator(), g = G([.30, .27, .24, .22, .13][i]); o.type = s < 0 ? 'sawtooth' : 'square'; o.detune.value = s * (3 + i * 1.3); o.connect(g); g.connect(chordIn); o.start(); osc.push([o, r]); })); loop(noise, chuff, .3); chuff.connect(chordIn);
    chain(chordIn, stab, f1, f2, chHP, chOut, chDry, pre); chain(chOut, chSend, send);
    // the same chord, held, far away
    const drG = G(0), drF = F('lowpass', 260, 1.2), drP = G(.5); chain(chordIn, drF, drP, drG, pump); const drSend = G(.5); drG.connect(drSend); drSend.connect(roomIn);
    const hissF = F('bandpass', 3200, .35), hissG = G(0); loop(hiss, hissF); hissF.connect(hissG); hissG.connect(pump);
    const wallF = F('bandpass', 180, 1.1), wallD = shape(4), wallG = G(0), wallGate = G(1); loop(noise, wallF, 1.1); chain(wallF, wallD, wallG, wallGate, pump);      // a wall of low noise
    const crG = G(0), buG = G(0); let arcSrc; loop(crackle, crG); const arcOut = G(1), arcP = ctx.createStereoPanner(); crG.connect(arcOut); buG.connect(arcOut); chain(arcOut, F('highpass', 320, .5), arcP, dry); const arcSend = G(.16); arcOut.connect(arcSend); arcSend.connect(send);
    const rumG = G(0), rumF = F('lowpass', 150, .6); let rumSrc; chain(rumG, rumF, pump); const kickG = G(0), kickF = F('lowpass', 3400, .5); chain(kickG, kickF, dry); const tickG = G(0), tickF = F('lowpass', 12000, .5); chain(tickG, tickF, near); const tickSend = G(.17); tickG.connect(tickSend); tickSend.connect(send);

    function tune() { const t = ctx.currentTime, f0 = S.mains; hum.frequency.setValueAtTime(f0, t); osc.forEach(([o, r]) => o.frequency.setValueAtTime(f0 * 4 * r * (S.key || 1), t)); if (arcSrc) { arcSrc.stop(); arcSrc.disconnect(); } arcSrc = loop(arcB, buG); }
    cook(); tune();

    const to = (p, v, t, k) => p.setTargetAtTime(v, t, k);
    /* hypnotic form: nothing changes but which parts are there. 64 bars, then again */
    const PLAN = { hum: [[0, 1]], tick: [[0, 1]], kick: [[4, 1], [28, 0], [32, 1], [60, 0]], chord: [[0, 0], [8, 1], [40, 0], [48, 1]] };
    const plan = (k, bar) => { const b = bar % 64, p = PLAN[k]; if (!p) return 1; let v = bar >= 64 ? 1 : k === 'kick' ? 0 : 1; if (k === 'kick' && bar >= 64 && b < 4) v = 1; for (const [at, x] of p) if (b >= at && !(bar >= 64 && at === 0)) v = x; return v; };
    S.plan = k => S.auto ? plan(k, Math.max(0, S.bar)) : 1;
    // quantized, the piece on its own never loses its kick: every 28 bars it goes under for four instead
    const calm = (k, bar) => k === 'kick' ? (bar >= 4 ? 1 : 0) : plan(k, bar), tide = () => S.auto && S.bar % 32 >= 28;

    /* ---- which drums play. A step up needs a little more than the mark and a step down a little less, so a trembling hand changes nothing ---- */
    const MARK = [.06, .20, .40, .80], raw = F => F > .80 ? 4 : F > .40 ? 3 : F > .20 ? 2 : F > .06 ? 1 : 0, latch = (F, k) => { while (k < 4 && F > MARK[k] + .03) k++; while (k > 0 && F < MARK[k - 1] - .035) k--; return k; };

    /* ---- going under ----
       A fist never adds a sound. It takes away, slowly, and the room keeps what was there. With the back of the hand the
       top goes first and then the bodies of the sounds, until a pulse behind a wall and one long chord are left. With the
       palm it is the floor that goes, and the light parts stay in the echo. Opening the hand puts everything back on the
       next half bar, and nothing announces it. A bar later the off-beat hat comes in, and that is the whole reward.
       Depth is one slow number, so short or repeated fists cannot pile up: they only move it a little. */
    const sea = { g: 0, z: 0, seen: 0, at: -99, from: 0, rising: false, hat: -999, hov: 0, out: false }, bars = n => n * 16 * S.sixteenth;
    S.depth = t => !S.quant || sea.rising && t >= sea.at ? 0 : sea.z;
    S.where = t => ({ z: S.depth(t), hov: sea.hov, wait: S.quant && !S.sink && !tide() && !sea.rising && sea.z > .25 ? 1 : 0, since: t - sea.at });
    S.beat = t => (t - S.zero) / (4 * S.sixteenth);
    S.calm = () => { sea.g = sea.z = 0; sea.rising = sea.out = false; };
    /* another picture brings another mix. It starts on a beat and has crossed over by the next one;
       what played before stays behind in the echo */
    const swap = { from: 0, at: -9, step: -1, mode: 0 };
    const mixAt = t => { const b = MIX[S.mode]; if (!S.quant || swap.from === S.mode) return b; const u = soft(0, 1, (t - swap.at) / (4 * S.sixteenth)); if (u >= 1) { swap.from = S.mode; return b; } const a = MIX[swap.from], o = {}; for (const k in b) o[k] = mix(a[k], b[k], u); return o; };
    S.change = (mode, grid, lead) => { const t = ctx.currentTime; if (S.free) { S.mode = S.want = swap.from = mode; return t + lead; } let m = S.step, at = next; while (m % grid || at < t + lead) { m++; at += S.sixteenth; } swap.step = m; swap.mode = mode; return at; };
    // how far the hats have come forward after a return: they wait a bar, fade in over one, stay for eight and fade out again
    const roll = t => { const u = (t - sea.hat) / bars(1); return u < 1 || u > 13 ? 0 : Math.min(1, u - 1, (13 - u) / 4); };
    function drift(t, colour) {
      const dt = clamp(t - sea.seen, 0, .1), k = s => 1 - Math.exp(-dt / s), want = S.sink || tide(); sea.seen = t; sea.hov += (soft(.25, .75, colour) - sea.hov) * k(.8);
      if (sea.rising) { if (t >= sea.at) { sea.rising = sea.out = false; sea.g = sea.z = 0; } return; }
      if (want) { const goal = t < sea.at + bars(2) ? .22 : 1; sea.g += (goal - sea.g) * k(.45); sea.z += (sea.g - sea.z) * k(1.25); }          // two bars of floor after every return
      else if (S.free && sea.z > .03) surface(t); else if (sea.z <= .25) { sea.g += (0 - sea.g) * k(.12); sea.z += (0 - sea.z) * k(.45); if (sea.z < .004) sea.z = 0; }
    }
    function surface(t) { sea.at = t; sea.from = sea.z; sea.rising = true; if (sea.from > .55 && t > sea.hat + bars(12)) sea.hat = t; if (S.last) desk(S.last, t, 0, true); S.events.push({ type: 'surface', t, v: sea.from }); }
    const play = (b, out, v, t, rate) => { const s = ctx.createBufferSource(), g = G(v); s.buffer = b; if (rate) s.playbackRate.value = rate; s.connect(g); g.connect(out); s.start(t); return g; };
    /* one sixteenth */
    function hit(n, t) {
      const Q = S.quant, L = S.lanes, bar = Math.floor(n / 16), q = n % 16, seg = n % 19, s16 = S.sixteenth, E = (type, d) => S.events.push(Object.assign({ type, t, n }, d)); if (S.auto && q === 0) S.bar++;
      if (swap.step >= 0 && n >= swap.step) { swap.from = S.mode; S.mode = S.want = swap.mode; swap.at = t; swap.step = -1; if (Q) S.thrown = t; }
      if (Q && q % 8 === 0) {
        if (!S.sink && !tide() && !sea.rising && sea.z > .25) surface(t); const h = S.depth(t) * sea.hov; sea.out = h > .34 || sea.out && h > .20;
        const to = latch(S.force, S.grid); if (q === 0 && to < S.grid) S.thrown = t; if (to > S.grid || q === 0) { S.grid = to; S.push = S.force; } S.hue = S.colour;
      } else if (!Q) { S.grid = raw(S.force); S.push = S.force; S.hue = S.colour; }
      const z = S.depth(t), d = z * (1 - sea.hov), m = MIX[S.mode], live = k => (L[k] === undefined ? 1 : L[k]) * (S.auto ? (Q ? calm(k, S.bar) : plan(k, bar)) : 1), P = S.push;
      if (q === 0 && live('kick') > .01 && P > .15 && m.rumble) { if (rumSrc) rumSrc.stop(t + .02); rumSrc = ctx.createBufferSource(); rumSrc.buffer = rumbleB; rumSrc.loop = true; rumSrc.connect(rumG); rumSrc.start(t); }
      const heavy = Math.max(0, -S.hue), crisp = Math.max(0, S.hue), four = q % 4 === 0, lvl = live('kick') < .02 || Q && sea.out ? 0 : S.grid;
      if (lvl > 0 && (q === 0 || q === 8 && lvl > 1 || four && lvl > 2 || !four && lvl > 3 && z < .3 && (q === 14 && bar % 2 === 1 || q === 11 && bar % 4 === 3))) {
        const v = (q === 0 ? 1 : .94) * (four ? 1 : .7); for (const [bf, x] of [[kickB, 1 - heavy], [heavyB, heavy]]) if (x > .02) play(bf, kickG, v * Math.sqrt(x), t);
        pump.gain.cancelScheduledValues(t); pump.gain.setValueAtTime(1, t); pump.gain.linearRampToValueAtTime(mix(.22, .62, d), t + .008); pump.gain.setTargetAtTime(1, t + .05, .085); E('kick', { v: v * (1 - .7 * d) });
        if (S.mode === 0) { upper.gain.cancelScheduledValues(t); upper.gain.setValueAtTime(1, t); upper.gain.linearRampToValueAtTime(mix(.55, .85, d), t + .008); upper.gain.setTargetAtTime(1, t + .04, .05); }
      }
      // crisp: short metal noise between the kicks, sixteenths when it gets hard
      const back = Q ? roll(t) * (1 - soft(.05, .4, d)) : 0, brush = Math.max(crisp, P > .35 ? .16 * (1 - heavy) : 0) * (1 - soft(.05, .5, d)); if (back > .02 && live('tick') > .01) { if (q % 4 === 2) { play(openB, tickG, back * (.62 + .20 * P), t); E('hat', { v: back }); } else play(hatB, tickG, back * [.10, .19, 0, .25][q % 4] * (.7 + .5 * P), t, 1.12); }
      if (brush > .05 && back < .5 && live('tick') > .01 && (q % 4 === 2 || crisp > .3 && (P > .55 && q % 2 === 0 || P > .78))) { const long = q % 4 === 2, v = brush * (long ? .80 : .34 + .2 * ((n * 7) % 3 === 0)) * (.45 + .55 * P), b = ctx.createBufferSource(), g = G(0); b.buffer = hatB; b.playbackRate.value = long ? 1 : 1.18; chain(b, g, tickG); g.gain.setValueAtTime(v, t); g.gain.setTargetAtTime(0, t + .001, long ? .026 : .008); b.start(t); E('hat', { v }); }
      // heavy: the wall of noise is cut into the rhythm
      if (heavy > .05) { const on = four ? .25 : q % 2 === 0 ? 1 : .55; wallGate.gain.setTargetAtTime(on, t, .012); }
      const k = S.score[seg], accent = n % 304 === 0;
      if (k.gate < S.density * live('tick') * (1 - .7 * d) || accent && z < .2) { const b = ctx.createBufferSource(), v = k.level * (accent ? 1.3 : 1), g = G(v), p = ctx.createStereoPanner(), a = seg / 19 * TAU; p.pan.value = Math.cos(a) * .85; b.buffer = ticks[seg]; chain(b, g, p, tickG); b.start(Math.max(t, t + k.late)); E('tick', { seg, v }); }
      const h = HUM[S.mode][q] * (live('hum') > .01 ? 1 : 0), cy = 1 / S.mains; if (h) { const len = (S.mode === 1 ? 5 : 3 + (seg % 3)) * cy; humG.gain.cancelScheduledValues(t); humG.gain.setValueAtTime(0, t); humG.gain.linearRampToValueAtTime(h, t + .0012); humG.gain.setValueAtTime(h, t + len - .0015); humG.gain.linearRampToValueAtTime(0, t + len); E('hum', { v: h, len }); }
      if (STAB[S.mode].includes(q) && live('chord') > .01) { const skip = q === 14 && bar % 4 !== 3 || q === 6 && bar % 2 === 0; if (!skip) chord(t, q === 3 ? 1 : .72); }
      // parallel motion: the whole chord slides down a tone for two bars out of eight
      if (q === 0) { const key = bar % 8 >= 6 ? 8 / 9 : 1; if (key !== S.key) { S.key = key; osc.forEach(([o, r]) => o.frequency.setValueAtTime(S.mains * 4 * r * key, t)); } if (bar % 8 === 7 && bar) { const R = rng(bar + S.seed * 9), i = (R() * 19) | 0; S.score[i].gate = R(); } }
    }
    function chord(t, v) {
      const c = S.cut || (S.quant ? 0 : .5), z = S.depth(t) * (1 - .6 * sea.hov), w = 1 + 1.9 * z, top = 340 + 3000 * c * c * (.75 + .25 * v); stab.gain.cancelScheduledValues(t); stab.gain.setValueAtTime(0, t); stab.gain.linearRampToValueAtTime(v, t + .004 + .030 * z); stab.gain.setTargetAtTime(0, t + .055 * w, .062 * w);
      chuff.gain.cancelScheduledValues(t); chuff.gain.setValueAtTime(.5 * (1 - z), t); chuff.gain.setTargetAtTime(0, t + .004, .012);
      // the filter opens late, after the attack: that slow onset is what makes it a dub chord
      for (const f of [f1, f2]) { f.frequency.cancelScheduledValues(t); f.frequency.setValueAtTime(240, t); f.frequency.linearRampToValueAtTime(top, t + .038 * w); f.frequency.setTargetAtTime(230, t + .05 * w, .075 * w); } S.events.push({ type: 'chord', t, v });
    }
    /* contact broken: the spark and the glitch */
    S.zap = (v, pan) => { const t = ctx.currentTime + .002, b = ctx.createBufferSource(), g = G(.62 * v), p = ctx.createStereoPanner(); p.pan.value = clamp(pan || 0, -.9, .9); b.buffer = zapB; b.playbackRate.value = .8 + Math.random() * .5; chain(b, g, p, dry); const s = G(.5); g.connect(s); s.connect(send); b.start(t); };
    S.stab = v => chord(ctx.currentTime + .004, v);

    let next = 0; S.start = t => { if (swap.step >= 0) S.mode = S.want = swap.from = swap.mode; swap.step = -1; next = t; S.step = 0; S.bar = -1; S.zero = t; S.grid = 0; sea.rising = false; };
    S.run = until => { if (!S.on) return; while (next < until) { hit(S.step, next); S.step++; next += S.sixteenth; } };
    S.late = () => { if (next < ctx.currentTime) { S.zero += ctx.currentTime + .03 - next; next = ctx.currentTime + .03; } };
    /* force, level, echo, filter, hiss, crush, cut: 0..1. colour, turn: -1..1 */
    S.set = (c, t) => { t = t === undefined ? ctx.currentTime : t; S.last = c; if (S.quant) drift(t, c.colour); desk(c, t, S.depth(t)); };
    // z: how deep. d is the part of it behind the wall (no top), h the part above the floor (no bottom)
    function desk(c, t, z, back) {
      const Q = S.quant, d = z * (1 - sea.hov), h = z * sea.hov, put = back ? (p, v, at) => p.setTargetAtTime(v, at, .022) : to, m = mixAt(t), k = .045, L = n => S.lanes[n] === undefined ? 1 : S.lanes[n], F = c.force, heavy = Math.max(0, -c.colour), crisp = Math.max(0, c.colour), lv = c.level, open = clamp(c.filter + (c.turn || 0) * .30 + crisp * .22 - heavy * .20 - .46 * d - .10 * h, 0, 1), thr = Q && S.thrown !== undefined && t >= S.thrown && t < S.thrown + 8 * S.sixteenth ? 1 : 0;
      S.cut = open; S.force = F * (lv > .12 ? 1 : 0); S.colour = c.colour; S.density = clamp(.06 + .58 * F + .16 * crisp - .14 * heavy, 0, 1) * (lv > .12 ? 1 : 0); const wall = mix(700, 7500, open);
      put(kickG.gain, m.kick * L('kick') * (.42 + .32 * F - .02 * heavy - .20 * crisp) * lv * (1 - .40 * d), t, .02); put(kickF.frequency, wall * Math.pow(96 / wall, soft(.05, .85, d)), t, k); put(rumG.gain, m.rumble * L('kick') * (.12 + .28 * F) * (1 + .5 * heavy) * (1 - .8 * crisp) * lv * (Q && !S.grid ? 0 : 1) * (1 - .72 * d) * (1 - h), t, Q && !S.grid ? .4 : k); put(rumF.frequency, 150 - 62 * d, t, k);
      put(humOut.gain, m.hum * L('hum') * (.50 + .60 * F) * (1 + .35 * heavy) * (1 - .55 * crisp) * 1.15 * mix(.10, 1, lv) * (1 - .35 * z), t, k); put(humPre.gain, .75 + .9 * F + 1.5 * heavy * (1 - .7 * z), t, k); put(humF.frequency, 260 * Math.pow(2, open * 3.6 + F * .7), t, k);
      put(tickG.gain, m.tick * L('tick') * (1.0 + 1.0 * F) * (1 + .7 * crisp) * (1 - .45 * heavy) * lv, t, k); put(tickF.frequency, 2500 + 15000 * open - 1700 * d, t, k); put(chOut.gain, m.chord * L('chord') * 2.3 * (.55 + .45 * F) * lv, t, k); put(drG.gain, (m.drone * L('chord') * .55 + (1 - lv) * .10 + (c.apart || 0) * .16 + (.13 * d + .04 * h) * L('chord')) * .9, t, .15); put(drF.frequency, 180 + 700 * open * open + 120 * d + 420 * h, t, .1);
      put(hissG.gain, m.hiss * c.hiss * 1.25 * (.6 + .8 * heavy + .4 * crisp) * mix(.25, 1, lv) * (1 - .35 * d), t, k); put(hissF.frequency, 900 + 5200 * open, t, .2); put(wallG.gain, heavy * (.10 + .26 * F) * m.arc * lv * (1 - .85 * z), t, k); put(wallF.frequency, 130 + 520 * F + 420 * open, t, k);
      put(crG.gain, m.arc * lv * clamp(heavy * (.15 + .55 * F) + F * F * .10, 0, 1) * .85 * (1 - .9 * z), t, .02); put(buG.gain, m.arc * lv * heavy * F * F * .085 * (1 - z), t, .02); put(arcP.pan, clamp(c.pan || 0, -.9, .9), t, .03);
      put(tone.frequency, 320 * Math.pow(2, open * 5.6), t, k); put(tone2.frequency, 500 * Math.pow(2, open * 5.2), t, k); put(crushOn.gain, c.crush * (1 - z), t, k); put(crushOff.gain, 1 - c.crush * .85 * (1 - z), t, k);
      // hands apart lengthen the tape. Quantized, the first loop only stops at lengths that sit on the beat, and the second keeps its own 264 ms
      const ap = c.apart || 0, warp = 1 + .5 * ap; if (Q) { if (S.tap === 3 && ap > .36) S.tap = 4; if (S.tap === 4 && ap > .72) S.tap = 6; if (S.tap === 6 && ap < .60) S.tap = 4; if (S.tap === 4 && ap < .26) S.tap = 3; }
      let fb = clamp(c.echo * .62 + ap * .26, 0, .90); fb = Math.max(fb, .50 * thr, mix(fb, .44, d), mix(fb, .35, h)); to(tape[0].d.delayTime, S.sixteenth * (Q ? S.tap : 3 * warp), t, .09); to(tape[1].d.delayTime, Q ? .264 : .264 * warp, t, .13);
      put(tape[0].fb.gain, fb * .82, t, .05); put(tape[1].fb.gain, fb, t, .05); put(send.gain, (.35 + c.echo * .75) * (1 + .40 * thr), t, k); if (Q) put(wet.gain, 1 - .38 * d - .06 * h, t, back ? .25 : k); put(sum.gain, .62 * (1 - .20 * d - .04 * h), t, k); tape.forEach(q => put(q.lp.frequency, 1100 + 4200 * open, t, .1)); put(roomOut.gain, .35 + .75 * c.echo + .25 * z, t, back ? .3 : .1);
      // further away: less of the thing itself, as much of the room as before
      put(near.gain, 1 - .62 * d - .04 * h, t, k); put(air.frequency, 24 * Math.pow(150 / 24, h), t, k); put(extIn.frequency, sr / 2 * Math.pow(340 / (sr / 2), d), t, k); put(dry.gain, 1 - c.cut, t, c.cut > .5 ? .008 : .004);
    }
    S.setMains = hz => { S.mains = hz; const was = ctx.currentTime; cook(); tune(); S.start(was + .05); };
    S.reseed = v => { S.seed = v; kit(); }; S.volume = (v, t) => to(vol.gain, v, t === undefined ? ctx.currentTime : t, .03); S.input = extIn; S.ctx = ctx;
    return S;
  }
  const api = { make, MIX }; if (typeof window !== 'undefined') window.Sound = api; if (typeof module !== 'undefined') module.exports = api;
})();
