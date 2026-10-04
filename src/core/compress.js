// Compressed view of a simulated run: every loop shows only its first `keep`
// runs; the runs in between are cut out and replaced by a break that says what
// was skipped. One-off steps (aging, formation) stay as they are. Times in the
// result are "compressed"; tReal maps each sample back to real test time.

export function compressSim(sim, keep = 2) {
  if (!sim) return null;
  const n = sim.t.length;
  if (!sim.execs.some((e) => (e.loopIter ?? 0) >= keep)) return null; // nothing to cut
  const T = [];
  const V = [];
  const C = [];
  const Q = [];
  const R = [];
  const execs = [];
  const breaks = [];
  const shifts = []; // [realT0, realT1, shift] for kept runs, to map issue times
  const push = (k, shift) => { T.push(sim.t[k] + shift); V.push(sim.v[k]); C.push(sim.c[k]); Q.push(sim.soc[k]); R.push(sim.t[k]); };

  let end = 0; // compressed time so far
  push(0, 0);
  let skipped = null;
  for (const e of sim.execs) {
    if ((e.loopIter ?? 0) >= keep) {
      if (!skipped) skipped = { runs: 0, time: 0 };
      skipped.runs += 1;
      skipped.time += e.t1 - e.t0;
      continue;
    }
    if (skipped) {
      breaks.push({ t: end, ...skipped });
      skipped = null;
    }
    const shift = end - e.t0;
    const start = T.length;
    for (let k = e.sampleStart; k < Math.min(e.sampleEnd, n); k += 1) push(k, shift);
    execs.push({ ...e, t0: e.t0 + shift, t1: e.t1 + shift, sampleStart: start, sampleEnd: T.length, realT0: e.t0 });
    shifts.push([e.t0, e.t1, shift]);
    end = e.t1 + shift;
  }
  if (skipped) breaks.push({ t: end, ...skipped });

  return {
    ...sim,
    t: Float64Array.from(T),
    v: Float32Array.from(V),
    c: Float32Array.from(C),
    soc: Float32Array.from(Q),
    tReal: Float64Array.from(R),
    execs,
    breaks,
    duration: end,
    realDuration: sim.duration,
    keep,
    // real time -> compressed time, or null when that moment was cut out
    mapT(t) {
      for (const [a, b, sh] of shifts) if (t >= a - 1e-6 && t <= b + 1e-6) return t + sh;
      return null;
    },
  };
}
