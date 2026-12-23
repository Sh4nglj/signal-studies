/* ride.js
   Between the hand and the sound. A hand trembles, hesitates and is never on the beat, so it only says where
   things should go. This decides how they get there:
     tremor      does nothing
     force       rises within a beat and sinks over two bars, like a Lag CHOP with two different values
     a flip      while the palm turns, the fingers are not read
     a fist      counts after a tenth of a second, and the force from before it closed is kept. A hand that is
                 on its way in or out of the picture is no fist, however much it curls
     two fists   closed together and opened together: another picture
     no hand     nothing moves, as on a mixer when the DJ lets go
   What has to be on the beat waits for it in sound.js. */
(function () {
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x)), near = (dt, s) => 1 - Math.exp(-dt / s);
  function make() {
    const R = { force: .5, colour: 0, apart: 0, tilt: 0, on: false, two: false, shut: false, away: 1e9, used: false, armed: false, turns: 0, aim: { force: .5, colour: 0, apart: 0, tilt: 0 } };
    let past = [], clock = 0, face = 0, closing = 0, opening = 0, settle = 0, gone = 0, band = .5, first = true, held = 0, both2 = 0, wide2 = 0, lone = 0, lost = 0;
    // list: hands from left to right, each with gap, facing and shut
    R.step = (dt, list, both, knob) => {
      clock += dt; held = R.shut ? held + dt : 0;
      for (const h of list) { h.age = (h.age || 0) + dt; if (h.lx !== undefined) h.v = (h.v || 0) + (Math.hypot(h.x - h.lx, h.y - h.ly) / dt - (h.v || 0)) * near(dt, .09); h.lx = h.x; h.ly = h.y; }
      const l = list.filter(h => h.age > .12), A = R.aim; R.on = l.length > 0; settle = Math.max(0, settle - dt);
      if (R.on) {
        if (first || R.away > 2) { face = l[0].facing; settle = Math.max(settle, .10); first = false; } R.away = 0; R.used = true;
        // a second hand gets a job of its own after it has stayed for a moment; when it leaves, the other one takes over just as calmly
        const pair = l.length > 1 && l.every(h => h.age > .4); if (pair) { R.two = true; gone = 0; } else if (R.two && (gone += dt) > .6) { R.two = false; gone = 0; }
        const old = l.reduce((a, b) => b.age > a.age ? b : a), L = pair ? l[0] : old, H = pair ? l[l.length - 1] : old, wait = R.two && !pair, seen = pair ? l : [old];
        // both hands closed, then both open. If only one of them opens it was an ordinary fist
        both2 = pair && l.every(h => h.shut && !(h.v > 1.2)) ? both2 + dt : 0; if (both2 > .07) { R.armed = true; lone = lost = 0; }
        if (R.armed) {
          wide2 = pair && l.every(h => h.wide) ? wide2 + dt : 0; lone = pair && l.some(h => h.wide) && l.some(h => h.shut) ? lone + dt : 0; lost = pair ? 0 : lost + dt;
          if (wide2 > .05) { R.armed = false; R.turns++; } else if (lone > .8 || lost > 1.5) R.armed = false;
        } else wide2 = 0;
        if (!R.shut) { closing = seen.some(h => h.shut && !(h.v > .9)) ? closing + dt : 0; if (closing > .10) { R.shut = true; opening = 0; const p = past.find(q => q[0] > clock - .50); if (p) A.force = band = p[1]; } }
        else { opening = seen.every(h => h.wide) ? opening + dt : 0; if (opening > .07) { R.shut = false; closing = 0; settle = .30; past = []; } }
        face += (L.facing - face) * near(dt, .20); const turning = Math.abs(L.facing - face) > .38;
        if (!R.shut && !closing && !turning && !settle && !wait) { const f = H.gap; if (f < .03 || f > .97) band = f < .5 ? 0 : 1; else if (Math.abs(f - band) > .05) band = f - .05 * Math.sign(f - band); A.force = band; }
        if (!R.shut) { past.push([clock, A.force]); if (past.length > 90) past.shift(); }
        if (!wait) A.colour = Math.abs(L.facing) < .22 ? 0 : L.facing;                      // also inside a fist: turning it chooses what is left to hear
        if (!wait) { A.apart = pair ? both.apart : 0; A.tilt = pair ? both.tilt : 0; }
        knob.force = A.force; knob.colour = A.colour;                                  // the sliders follow, and stay where the hand left them
      } else {
        R.away += dt; if (R.away > 1.5) R.armed = false; R.two = false; gone = closing = 0; if (R.shut && R.away > (held - R.away < 1 ? .4 : 7.5)) R.shut = false;      // a fist that left the picture lets go by itself
        A.force = knob.force; A.colour = knob.colour; if (R.away > 15) { A.apart = 0; A.tilt = 0; }
      }
      R.force += (A.force - R.force) * near(dt, A.force > R.force ? .20 : .85); if (A.force === 0 && R.force < .02) R.force = 0;
      R.colour += (A.colour - R.colour) * near(dt, .28); R.apart += (A.apart - R.apart) * near(dt, A.apart > R.apart ? .35 : .9); R.tilt += (A.tilt - R.tilt) * near(dt, .40);
      return R;
    };
    return R;
  }
  const api = { make }; if (typeof window !== 'undefined') window.Ride = api; if (typeof module !== 'undefined') module.exports = api;
})();
