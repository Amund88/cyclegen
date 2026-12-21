// Time-domain simulation of a protocol on the cell model.
//
// Each step runs with adaptive time steps until one of its limits fires; the
// limit that fired is recorded as the step's end reason. Loops follow Neware
// semantics: a Cycle step with count N runs its block N times in total, and
// its counter resets when the loop exits so nested loops work.
//
// The point is not accurate electrochemistry. It is to get durations, the
// order of events and the end reason of every step right enough that a broken
// protocol (cutoff already met, safety limit at the charge voltage, SOC
// walking away over a loop, ...) is visible on a time axis before it hits a
// real channel.

import { ocvFor, startSoc } from './cell.js';
import { indexOfId, isCharge, isPower, usesCV, loopSpans, loopCount } from './protocol.js';

export const SIM_LIMITS = {
  maxExecs: 200_000,
  maxSamples: 3_000_000,
  maxTime: 5 * 365 * 86400,
  maxStepTime: 60 * 86400,
};

const CV_DEFAULT_LIMIT = 10; // C, stands in for "channel max" when a CV step has no current limit
const RUNAWAY_SOC = 0.3;     // stop simulating once SOC is 30 % outside [0, 1]
const CV_STEP = 0.05;        // max relative change of the CV current per step (accuracy of the taper)

export function simulate(protocol, cell, options = {}) {
  const lim = { ...SIM_LIMITS, ...options };
  const steps = protocol.steps;
  // Sample buffers, grown by doubling (typed arrays: no per-sample allocation).
  let cap = 4096;
  let n = 0;
  let T = new Float64Array(cap);
  let V = new Float32Array(cap);
  let I = new Float32Array(cap);
  let Q = new Float32Array(cap);
  const execs = [];
  const events = [];
  const passes = new Array(steps.length).fill(0);
  const loopHits = new Array(steps.length).fill(0); // times each loop step was reached = passes of its block
  const st = { t: 0, soc: startSoc(cell), vrc: 0 };
  let throughput = 0; // in units of nominal capacity
  let stopped = 'end';

  const ocv = ocvFor(cell);
  const ocvSlope = (soc) => (ocv(soc + 1e-3) - ocv(soc - 1e-3)) / 2e-3;
  const vTerm = (soc, i, vrc) => ocv(soc) + i * cell.r0 + vrc;
  const grow = () => {
    cap *= 2;
    const g = (A, B) => { const x = new B(cap); x.set(A); return x; };
    T = g(T, Float64Array); V = g(V, Float32Array); I = g(I, Float32Array); Q = g(Q, Float32Array);
  };
  const push = (t, v, i, soc) => {
    if (n === cap) grow();
    T[n] = t; V[n] = v; I[n] = i; Q[n] = soc;
    n += 1;
  };

  push(0, vTerm(st.soc, 0, 0), 0, st.soc);

  const safetyFor = (step) => step.safety ?? protocol.safety ?? {};

  function runStep(step, index, loopIter, iters) {
    const chg = isCharge(step.type);
    const sign = chg ? 1 : -1;
    const pause = step.type === 'Pause';
    const mode = step.type === 'Rest' || pause ? 'rest' : usesCV(step.type) ? 'cv' : isPower(step.type) ? 'cp' : 'cc';
    const power = mode === 'cp' && step.power > 0 ? step.power : 0; // W per Ah: V × C-rate
    const hasVolt = Number.isFinite(step.volt);
    const hasStop = step.stopRate > 0;
    // A pause without a duration still has to end: assume 2 h off the tester.
    const timeLim = step.time > 0 ? step.time : pause ? 2 * 3600 : Infinity;
    const capLim = step.cap > 0 ? step.cap : Infinity;
    const rateLim = step.rate > 0 ? step.rate : mode === 'cv' || mode === 'cp' ? CV_DEFAULT_LIMIT : 0;
    const safety = pause ? {} : safetyFor(step); // off the channel: no protection to trip
    const tau = Math.max(cell.tau, 1e-6); // tau <= 0 would make exp(-h/tau) NaN

    const t0 = st.t;
    // Absolute end time: comparing elapsed time against the limit stalls once
    // st.t is large enough that tiny remainders no longer change it (~194 days).
    const tEnd = t0 + timeLim;
    const soc0 = st.soc;
    const sampleStart = n;
    const exec = {
      loopIter, // highest iteration index (0-based) among the loops this run sits in
      iters,    // { [loop step index]: iteration } for every loop this run sits in
      stepIndex: index, pass: passes[index], t0, t1: t0, reason: null,
      socStart: soc0, socEnd: soc0, vEnd: null, sampleStart, sampleEnd: sampleStart,
      inrush: false, peakRate: 0, peakSoc: soc0, minSoc: soc0, safetyHit: null,
    };

    const finish = (reason) => {
      exec.reason = pause && reason === 'time' ? 'pause' : reason;
      exec.t1 = st.t;
      exec.socEnd = st.soc;
      exec.vEnd = V[n - 1];
      exec.sampleEnd = n;
      execs.push(exec);
      return exec;
    };

    if (mode === 'rest' && timeLim === Infinity) return finish('no-limit');
    if (mode === 'cc' && !(rateLim > 0)) return finish('invalid');
    if (mode === 'cp' && !(power > 0)) return finish('invalid');
    if (mode === 'cv' && !hasVolt) return finish('invalid');
    if ((mode === 'cc' || mode === 'cp') && !hasVolt && timeLim === Infinity && capLim === Infinity) return finish('no-limit');
    if (mode === 'cv' && !hasStop && timeLim === Infinity && capLim === Infinity) return finish('no-limit');

    // Over an interval of length h the current goes linearly from a (its value at the
    // start) to b. For CC and rest a = b; in a CV taper this is second-order accurate,
    // where holding the end current over the whole interval made tapers run long.
    // q is the RC response factor for a linear current ramp.
    const rcQ = (h, e) => (h > 1e-9 * tau ? (tau / h) * (1 - e) : 1);
    const currentFor = (s, h, a = 0) => {
      if (mode === 'rest') return 0;
      if (mode === 'cc') return sign * rateLim;
      // CV: solve V(t+h) = Vhold for b (OCV linearised over the interval, implicit so
      // stiff OCV regions don't oscillate); then clamp to the current limit.
      const e = Math.exp(-h / tau);
      const q = rcQ(h, e);
      const o0 = ocv(s.soc);
      const solve = (k) => {
        const known = o0 + (k * a * h) / 7200 + s.vrc * e + cell.r1 * a * (q - e);
        if (mode === 'cp') {
          // CP: (known + g·x)·x = ±power, the root that goes to ±power/known without resistance.
          // No root: more than the cell can give; take the current of its highest power.
          const g = Math.max(cell.r0 + (k * h) / 7200 + cell.r1 * (1 - q), 1e-9);
          const d = known * known + 4 * g * sign * power;
          const x = d >= 0 ? (2 * sign * power) / (known + Math.sqrt(d)) : -known / (2 * g);
          return chg ? (x > 0 ? Math.min(x, rateLim) : rateLim) : Math.max(Math.min(x, 0), -rateLim);
        }
        const x = (step.volt - known) / (cell.r0 + (k * h) / 7200 + cell.r1 * (1 - q));
        return chg ? Math.min(Math.max(x, 0), rateLim) : Math.max(Math.min(x, 0), -rateLim);
      };
      let i = solve(Math.max(ocvSlope(s.soc), 0));
      // Re-solve with the OCV's actual slope over the interval (secant): the slope at
      // the start is wrong across a kink, which matters when R0 is small.
      for (let it = 0; it < 2 && h > 0; it += 1) {
        const ds = ((a + i) / 2) * (h / 3600);
        if (Math.abs(ds) < 1e-12) break;
        i = solve(Math.max((ocv(s.soc + ds) - o0) / ds, 0));
      }
      return i;
    };
    const advance = (s, a, b, h) => {
      const e = Math.exp(-h / tau);
      const q = rcQ(h, e);
      return { t: s.t + h, soc: s.soc + ((a + b) / 2) * (h / 3600), vrc: cell.r1 * b - cell.r1 * (b - a) * q + (s.vrc - cell.r1 * a) * e };
    };

    // End conditions as g(state) >= 0. Ordered by priority when several fire together.
    const conds = [];
    const safetyConds = [];
    if (Number.isFinite(safety.vUpper)) safetyConds.push(['safety-upper', (s, v) => v - safety.vUpper]);
    if (Number.isFinite(safety.vLower)) safetyConds.push(['safety-lower', (s, v) => safety.vLower - v]);
    if (Number.isFinite(safety.cUpper)) safetyConds.push(['safety-current', (s, v, i) => Math.abs(i) - safety.cUpper]);
    // Normally a safety trip ends the run like it would on the channel. With
    // ignoreSafety the run continues and the first trip per step is only noted.
    if (!lim.ignoreSafety) conds.push(...safetyConds);
    const noteSafety = (v, i) => {
      if (!lim.ignoreSafety || exec.safetyHit) return;
      for (const [kind, fn] of safetyConds) {
        if (fn(st, v, i) >= 0) { exec.safetyHit = { kind, t: st.t }; return; }
      }
    };
    if ((mode === 'cc' || mode === 'cp') && hasVolt) conds.push(['voltage', (s, v) => (chg ? v - step.volt : step.volt - v)]);
    if (mode === 'cv' && hasStop) conds.push(['current', (s, v, i) => step.stopRate - Math.abs(i)]);
    // after the cutoff: a cell that collapses under the load usually meets its cutoff first
    if (mode === 'cp') conds.push(['power', (s, v, i) => 0.99 * power - Math.abs(i * v)]);
    if (capLim < Infinity) conds.push(['capacity', (s) => Math.abs(s.soc - soc0) - capLim]);
    conds.push(['runaway', (s) => Math.max(s.soc - (1 + RUNAWAY_SOC), -RUNAWAY_SOC - s.soc)]);

    const evalAll = (s, i) => {
      const v = vTerm(s.soc, i, s.vrc);
      return { v, g: conds.map(([, fn]) => fn(s, v, i)) };
    };

    // Step start: the current changes instantly, so draw the jump at the same t.
    let i = currentFor(st, 0);
    let ev = evalAll(st, i);
    push(st.t, ev.v, i, st.soc);
    if (!Number.isFinite(i) || !Number.isFinite(ev.v)) return finish('invalid');
    noteSafety(ev.v, i);
    if (mode === 'cv' && Math.abs(i) >= CV_DEFAULT_LIMIT - 1e-9 && !(step.rate > 0)) exec.inrush = true;
    exec.peakRate = Math.abs(i);
    const startHit = ev.g.findIndex((g) => g >= 0);
    if (startHit >= 0) return finish(conds[startHit][0]);

    let dt = 0.5;
    for (;;) {
      if (n >= lim.maxSamples) return finish('budget');
      const elapsed = st.t - t0;
      let dtMax;
      if (mode === 'rest') dtMax = Math.min(600, Math.max(60, elapsed / 20));
      else {
        // Bound both SOC and voltage change per sample so knees stay resolved.
        const rate = Math.max(Math.abs(i), 0.01);
        const slope = Math.max(ocvSlope(st.soc), 0.05);
        // CC is linear in SOC between samples, so it can step coarser than CV, whose
        // current is solved on a linearised OCV and overshoots if the step is too long.
        const f = mode === 'cc' ? 2 : 1;
        dtMax = Math.min(60, (18 * f) / rate, (36 * f) / (slope * rate));
      }
      let h = Math.min(dt, dtMax, tEnd - st.t);
      let toEnd = h === tEnd - st.t;
      if (mode === 'cc' && capLim < Infinity) {
        h = Math.min(h, Math.max(((capLim - Math.abs(st.soc - soc0)) * 3600) / rateLim, 1e-3));
      }
      dt = Math.min(dt * 1.5, dtMax);

      const iPrev = i;
      const vBefore = V[n - 1];
      const prev = { ...st };
      const gPrev = ev.g;
      i = currentFor(prev, h, iPrev);
      // CV: a step over which the current changes a lot (e.g. the moment a stiff cell
      // reaches the hold voltage) is retried shorter rather than accepted.
      while (mode === 'cv' && h > 0.5) {
        const r = Math.abs(i - iPrev) / Math.max(Math.abs(iPrev), step.stopRate || 0, 1e-3);
        if (r <= 4 * CV_STEP) break;
        h = Math.max(0.5, h * Math.min(0.5, (2 * CV_STEP) / r));
        toEnd = false;
        dt = h;
        i = currentFor(prev, h, iPrev);
      }
      let next = advance(prev, iPrev, i, h);
      ev = evalAll(next, i);

      // Find the earliest condition crossing inside this interval and land on it.
      let hit = -1;
      let frac = 1;
      ev.g.forEach((g, k) => {
        if (g >= 0) {
          const f = gPrev[k] < 0 ? gPrev[k] / (gPrev[k] - g) : 0;
          if (hit < 0 || f < frac) { hit = k; frac = f; }
        }
      });
      if (hit >= 0 && frac < 1) {
        // Bisect on the interval so the step ends on its limit, not past it.
        const g = conds[hit][1];
        let lo = 0;
        let hi = h;
        for (let it = 0; it < 30 && hi - lo > 1e-3; it += 1) {
          const mid = it === 0 ? Math.max(h * frac, 1e-6) : (lo + hi) / 2;
          const im = currentFor(prev, mid, iPrev);
          const sm = advance(prev, iPrev, im, mid);
          if (g(sm, vTerm(sm.soc, im, sm.vrc), im) >= 0) hi = mid; else lo = mid;
        }
        i = currentFor(prev, hi, iPrev);
        next = advance(prev, iPrev, i, hi);
        ev = evalAll(next, i);
      }

      if (hit < 0 && toEnd) next.t = tEnd;
      if (!Number.isFinite(i) || !Number.isFinite(ev.v)) return finish('invalid');
      if (hit < 0 && !(next.t > prev.t)) return finish(timeLim < Infinity ? 'time' : 'stuck');

      throughput += Math.abs(next.soc - prev.soc);
      Object.assign(st, next);
      // CV taper: the current is held constant over each interval, so let it change
      // only ~2 % per step; a fixed bound let the taper run long (checked against an
      // independent fine-step simulation).
      if (mode === 'cv') {
        const r = Math.abs(i - iPrev) / Math.max(Math.abs(iPrev), step.stopRate || 0, 1e-3);
        if (r > 0) dt = Math.min(dt, Math.max(0.5, (next.t - prev.t) * Math.min(1.5, CV_STEP / r)));
        // Still at the current limit (the CC part): approach the hold voltage in
        // shrinking steps so the switch to the taper isn't smeared over a long step.
        if (Math.abs(i) >= rateLim - 1e-12) {
          const speed = Math.abs(ev.v - vBefore) / (next.t - prev.t);
          if (speed > 0) dt = Math.min(dt, Math.max(0.5, (0.5 * Math.abs(step.volt - ev.v)) / speed));
        }
      }
      if (mode === 'cv' && Math.abs(i) >= CV_DEFAULT_LIMIT - 1e-9 && !(step.rate > 0)) exec.inrush = true;
      exec.peakRate = Math.max(exec.peakRate, Math.abs(i));
      exec.peakSoc = Math.max(exec.peakSoc, st.soc);
      exec.minSoc = Math.min(exec.minSoc, st.soc);
      push(st.t, ev.v, i, st.soc);
      noteSafety(ev.v, i);

      if (hit >= 0) return finish(conds[hit][0]);
      if (st.t >= tEnd) return finish('time');
      // Only steps without a time limit can be stuck; long rests are legitimate.
      if (timeLim === Infinity && st.t - t0 >= lim.maxStepTime) return finish('stuck');
    }
  }

  const fatal = new Set(['no-limit', 'invalid', 'power', 'safety-upper', 'safety-lower', 'safety-current', 'runaway', 'stuck', 'budget']);
  const counters = new Map();
  const spans = loopSpans(steps).filter((l) => l.valid);
  // A file can name its first step (Head_Info Start_Step); a dangling one starts at step 1, as the writer does.
  const startAt = protocol.startId != null ? indexOfId(steps, protocol.startId) : -1;
  let pc = startAt >= 0 ? startAt : 0;
  let execTotal = 0;
  let jumps = 0; // loop/skip passes, so a loop over only unsupported steps can't spin forever
  const skipped = new Set();

  while (pc < steps.length) {
    const step = steps[pc];
    if (step.type === 'End') { stopped = 'end-step'; break; }
    // An End step in the middle of an opened file: the channel stops there. Only with
    // restartAfterEnd does the run go on, as if someone restarted from the next step.
    if (step.type === 'Pause' && step.fromEnd && !lim.restartAfterEnd) {
      stopped = 'end-mid';
      events.push({ kind: 'end-mid', t: st.t, stepIndex: pc });
      break;
    }
    if ((jumps += 1) > lim.maxExecs * 5) { stopped = 'budget'; break; }
    if (step.type === 'Unknown') {
      if (!skipped.has(pc)) events.push({ kind: 'skipped', t: st.t, stepIndex: pc });
      skipped.add(pc);
      pc += 1;
      continue;
    }
    if (step.type === 'Cycle') {
      const target = indexOfId(steps, step.target);
      const count = loopCount(step);
      if (target < 0 || target >= pc || count == null) {
        if (!skipped.has(pc)) events.push({ kind: 'bad-loop', t: st.t, stepIndex: pc });
        skipped.add(pc);
        pc += 1;
        continue;
      }
      loopHits[pc] += 1;
      const done = (counters.get(pc) ?? 0) + 1;
      if (done < count) {
        counters.set(pc, done);
        pc = target;
      } else {
        counters.set(pc, 0);
        pc += 1;
      }
      continue;
    }

    if (execTotal >= lim.maxExecs || st.t >= lim.maxTime) { stopped = 'budget'; break; }
    passes[pc] += 1;
    execTotal += 1;
    let loopIter = 0;
    const iters = {};
    for (const sp of spans) {
      if (sp.start <= pc && pc < sp.cycleIndex) {
        iters[sp.cycleIndex] = counters.get(sp.cycleIndex) ?? 0;
        loopIter = Math.max(loopIter, iters[sp.cycleIndex]);
      }
    }
    const ex = runStep(step, pc, loopIter, iters);
    if (fatal.has(ex.reason)) {
      stopped = ex.reason;
      events.push({ kind: ex.reason, t: st.t, stepIndex: pc });
      break;
    }
    pc += 1;
  }

  return {
    t: T.slice(0, n),
    v: V.slice(0, n),
    c: I.slice(0, n),
    soc: Q.slice(0, n),
    execs,
    events,
    passes,
    loopHits,
    stopped,
    duration: st.t,
    throughput,
  };
}

// Index of the last sample with t <= time.
export function sampleAt(sim, time) {
  const t = sim.t;
  let lo = 0;
  let hi = t.length - 1;
  if (hi < 0) return -1;
  if (time <= t[0]) return 0;
  if (time >= t[hi]) return hi;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (t[mid] <= time) lo = mid; else hi = mid;
  }
  return lo;
}

// Execution running at a given time (last one starting at or before it).
export function execAt(sim, time) {
  const ex = sim.execs;
  let lo = 0;
  let hi = ex.length - 1;
  if (hi < 0) return null;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (ex[mid].t0 <= time) lo = mid; else hi = mid - 1;
  }
  return ex[lo].t0 <= time ? ex[lo] : null;
}
