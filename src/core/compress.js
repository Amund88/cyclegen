// Compressed view of a simulated run, so a month-long test reads at a glance:
// - every loop shows only its first `keep` runs; the runs in between are cut;
// - steps longer than LONG (aging, long rests) keep their first and last EDGE
//   and lose the middle.
// Each cut becomes a break (drawn as // on the time axis). Loop brackets say how
// many runs each loop has and how many are shown. tReal maps every sample back
// to real test time.

import { loopSpans } from './protocol.js';
import { sampleAt } from './simulate.js';

export const LONG = 12 * 3600;
export const EDGE = 2 * 3600;

export function compressSim(sim, steps, keep = 2) {
  if (!sim) return null;
  const cutsLoops = sim.execs.some((e) => (e.loopIter ?? 0) >= keep);
  const cutsLong = sim.execs.some((e) => e.t1 - e.t0 > LONG);
  if (!cutsLoops && !cutsLong) return null;

  const T = [];
  const V = [];
  const C = [];
  const Q = [];
  const R = [];
  const execs = [];
  const breaks = [];
  const shifts = []; // [realFrom, realTo, shift]
  const n = sim.t.length;
  // t + shift can come out a few ns below the previous sample far into a long run
  // (cancellation); keep the axis monotonic for the binary searches on it.
  const pushT = (t) => T.push(T.length ? Math.max(t, T[T.length - 1]) : t);
  const push = (k, shift) => { pushT(sim.t[k] + shift); V.push(sim.v[k]); C.push(sim.c[k]); Q.push(sim.soc[k]); R.push(sim.t[k]); };
  // value at an arbitrary real time (linear between samples)
  const pushAt = (t, shift) => {
    const k = Math.min(sampleAt(sim, t), n - 2);
    const f = sim.t[k + 1] > sim.t[k] ? Math.min(1, Math.max(0, (t - sim.t[k]) / (sim.t[k + 1] - sim.t[k]))) : 0;
    const lerp = (a) => a[k] + (a[k + 1] - a[k]) * f;
    pushT(t + shift); V.push(lerp(sim.v)); C.push(sim.c[k + 1]); Q.push(lerp(sim.soc)); R.push(t);
  };

  let end = 0;
  push(0, 0);
  let skipped = null;
  for (const e of sim.execs) {
    if ((e.loopIter ?? 0) >= keep) {
      if (!skipped) skipped = { runs: 0, time: 0 };
      skipped.runs += 1;
      skipped.time += e.t1 - e.t0;
      continue;
    }
    if (skipped) { breaks.push({ t: end, kind: 'runs', ...skipped }); skipped = null; }
    const start = T.length;
    const dur = e.t1 - e.t0;
    const s1 = end - e.t0;
    let s2 = s1;
    if (dur > LONG) {
      const a = e.t0 + EDGE;
      const b = e.t1 - EDGE;
      for (let k = e.sampleStart; k < Math.min(e.sampleEnd, n) && sim.t[k] < a; k += 1) push(k, s1);
      pushAt(a, s1);
      s2 = a + s1 - b;
      breaks.push({ t: a + s1, kind: 'time', time: b - a, runs: 0 });
      pushAt(b, s2);
      for (let k = e.sampleStart; k < Math.min(e.sampleEnd, n); k += 1) if (sim.t[k] > b) push(k, s2);
      shifts.push([e.t0, a, s1], [b, e.t1, s2]);
    } else {
      for (let k = e.sampleStart; k < Math.min(e.sampleEnd, n); k += 1) push(k, s1);
      shifts.push([e.t0, e.t1, s1]);
    }
    execs.push({ ...e, t0: e.t0 + s1, t1: e.t1 + s2, sampleStart: start, sampleEnd: T.length });
    end = e.t1 + s2;
  }
  if (skipped) breaks.push({ t: end, kind: 'runs', ...skipped });

  // Loop brackets: one per stretch of shown runs of a loop's body.
  const spans = loopSpans(steps).filter((l) => l.valid);
  const depthOf = (l) => spans.filter((o) => o !== l && o.start <= l.start && l.cycleIndex <= o.cycleIndex
    && (o.cycleIndex - o.start) > (l.cycleIndex - l.start)).length;
  const loops = [];
  for (const l of spans) {
    let group = null;
    const close = () => {
      if (!group) return;
      const shown = new Set(group.map((e) => e.iters?.[l.cycleIndex])).size;
      loops.push({ t0: group[0].t0, t1: group[group.length - 1].t1, count: l.count, shown, depth: depthOf(l), cycleIndex: l.cycleIndex });
      group = null;
    };
    for (const e of execs) {
      if (e.stepIndex >= l.start && e.stepIndex < l.cycleIndex) (group ??= []).push(e);
      else close();
    }
    close();
  }

  return {
    ...sim,
    t: Float64Array.from(T),
    v: Float32Array.from(V),
    c: Float32Array.from(C),
    soc: Float32Array.from(Q),
    tReal: Float64Array.from(R),
    execs,
    breaks,
    loops,
    duration: end,
    realDuration: sim.duration,
    keep,
    // compressed time -> real test time
    realT(t) {
      const k = sampleAt(this, t);
      return k < 0 ? t : this.tReal[k] + (t - this.t[k]);
    },
    // real time -> compressed time, or null when that moment was cut out
    mapT(t) {
      for (const [a, b, sh] of shifts) if (t >= a - 1e-6 && t <= b + 1e-6) return t + sh;
      return null;
    },
  };
}
