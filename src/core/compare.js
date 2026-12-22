// Compare what a tester did (runs from readNdax) with the step file it ran (from readNeware),
// and one step list with another. Both work on the file's own values (A, V, s, Ah), so no
// cell capacity is needed. Findings look like the lint issues: { severity, code, message, stepIndex? }.

import { STEP_TYPES, codeName, isCharge, isCurrentStep, usesCV } from './protocol.js';
import { describeKeep } from '../neware/format.js';
import { fmtAmps, fmtDuration, fmtVolt } from './format.js';

const V_TOL = 0.005; // end voltage counts as reached
const V_OVER = 0.02; // beyond a voltage limit by more than sampling explains
const I_TOL = 0.02;
const MAX_PLANNED = 200000;

export const fmtAh = (q) => (q == null ? '—' : q < 0.1 ? `${+(q * 1000).toPrecision(4)} mAh` : `${+q.toPrecision(4)} Ah`);
const dur = (t) => (t < 1 ? `${+(t * 1000).toPrecision(3)} ms` : fmtDuration(t, { precise: true }));
const typeName = (s) => STEP_TYPES[s.type]?.label ?? s.type;
const label = (s, i) => `Step ${i + 1} (${s.type === 'Unknown' ? codeName(s.code) : typeName(s)})`;
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

// The step runs the file asks for, in order (step indices); loops run count times in total.
// A mid-file End is passed: what follows only runs if someone restarts the channel there.
function* plannedRuns(steps, startStep) {
  const left = new Map();
  let i = startStep >= 1 && startStep <= steps.length ? startStep - 1 : 0;
  let idle = 0; // loops without any runnable step must not spin forever
  while (i < steps.length && idle < 1e5) {
    const s = steps[i];
    if (s.type === 'Cycle') {
      idle += 1;
      const to = (s.si.startStep ?? 0) - 1;
      const n = left.get(i) ?? s.si.count ?? 1;
      if (to >= 0 && to < i && n > 1) { left.set(i, n - 1); i = to; } else { left.delete(i); i += 1; }
    } else {
      if (s.type !== 'End') { idle = 0; yield i; }
      i += 1;
    }
  }
}

const timeTol = (t) => Math.max(0.005 * t, Math.min(1.5, 0.1 * t));
const overTol = (t) => Math.max(0.01 * t, Math.min(2, 0.2 * t)) + 0.005;
const UNKNOWN_END = 'end not recorded';

// Why the run ended, judged from its last values: the limits it had reached.
function endOf(s, r) {
  const { si } = s;
  const chg = isCharge(s.type);
  if (isCurrentStep(s.type)) {
    if (usesCV(s.type)) {
      const held = si.volt == null || (r.vEnd != null && Math.abs(r.vEnd - si.volt) <= V_OVER);
      if (held && si.stopCurr > 0 && r.iEnd != null && Math.abs(r.iEnd) <= si.stopCurr * (1 + I_TOL)) return 'stop current';
    } else if (si.stopVolt != null && r.vEnd != null && (chg ? r.vEnd >= si.stopVolt - V_TOL : r.vEnd <= si.stopVolt + V_TOL)) return 'cutoff voltage';
    if (si.capAh > 0 && r.capAh >= si.capAh * 0.99) return 'capacity limit';
  }
  if (si.time > 0 && r.duration >= si.time - timeTol(si.time)) return 'time limit';
  return null;
}

// The current of the constant-current part of a CC-CV run. A run that never came near its
// hold voltage was constant current all the way, also on a plateau too flat for iBefore.
const constantI = (s, r) => r.iBefore ?? (r.points > 2 && s.si.volt != null && (isCharge(s.type) ? r.vMax < s.si.volt - V_OVER : r.vMin > s.si.volt + V_OVER) ? r.iMedian : null);

// Everything wrong with one run of a known step: [code, severity, text].
// iRef: the largest current set in the file, to tell a real current from measurement noise.
function problems(s, r, iRef = 0) {
  const out = [];
  const { si, protect: p } = s;
  const cur = isCurrentStep(s.type);
  if (r.code !== s.code) out.push(['ran-as', 'error', `the tester ran it as ${STEP_TYPES[Object.keys(STEP_TYPES).find((k) => STEP_TYPES[k].code === r.code)]?.label ?? codeName(r.code)}`]);
  else if (cur && r.points > 0 && r.duration > 0) {
    const signed = r.points > 2 ? r.iMedian : r.iEnd; // a pulse with 1-2 records: its last one
    const i = Math.abs(signed);
    if (i > 0 && (signed > 0) !== isCharge(s.type)) out.push(['direction', 'error', 'the current ran in the opposite direction']);
    if (si.curr > 0 && !usesCV(s.type) && Math.abs(i - si.curr) > I_TOL * si.curr) out.push(['current', 'warn', `measured ${fmtAmps(i)} instead of the set ${fmtAmps(si.curr)}`]);
    if (si.curr > 0 && usesCV(s.type) && r.iAbsMax > si.curr * 1.05) out.push(['current', 'warn', `the current reached ${fmtAmps(r.iAbsMax)}, above the set ${fmtAmps(si.curr)}`]);
    if (si.curr > 0 && s.type.startsWith('CCCV_') && constantI(s, r) != null && Math.abs(constantI(s, r)) < si.curr * (1 - I_TOL)) out.push(['current-low', 'warn', `measured ${fmtAmps(Math.abs(constantI(s, r)))} before the hold voltage instead of the set ${fmtAmps(si.curr)}`]);
    if (si.capAh > 0 && r.capAh > si.capAh * 1.02) out.push(['past-cap', 'warn', `it moved ${fmtAh(r.capAh)}, past its capacity limit ${fmtAh(si.capAh)}`]);
    const limit = usesCV(s.type) ? si.volt : si.stopVolt;
    const past = limit == null || r.vMax == null ? 0 : isCharge(s.type) ? r.vMax - limit : limit - r.vMin;
    if (past > V_OVER) out.push(['past-volt', 'warn', `the voltage went ${(past * 1000).toFixed(0)} mV past ${fmtVolt(limit)}`]);
  }
  if (s.type === 'Rest' && r.code === s.code && r.points > 2 && iRef > 0 && Math.abs(r.iMedian) > I_TOL * iRef) out.push(['rest-current', 'error', `a current of ${fmtAmps(Math.abs(r.iMedian))} ran during the rest`]);
  if (si.time > 0 && r.duration > si.time + overTol(si.time)) out.push(['past-time', 'warn', `it ran ${dur(r.duration)}, past its time limit ${dur(si.time)}`]);
  if (p.vUpper != null && r.vMax > p.vUpper) out.push(['safety', 'error', `${fmtVolt(r.vMax)} is above the upper safety limit ${fmtVolt(p.vUpper)}`]);
  if (p.vLower != null && r.vMin != null && r.vMin < p.vLower) out.push(['safety', 'error', `${fmtVolt(r.vMin)} is below the lower safety limit ${fmtVolt(p.vLower)}`]);
  if (p.aUpper > 0 && r.iAbsMax > p.aUpper) out.push(['safety', 'error', `${fmtAmps(r.iAbsMax)} is above the current safety limit ${fmtAmps(p.aUpper)}`]);
  return out;
}

// file: from readNeware; runs: from readNdax; sim: optional simulation of the same steps.
export function compareRuns(file, runs, sim = null) {
  const steps = file.steps;
  const iRef = Math.max(0, ...steps.map((s) => s.si.curr ?? 0));
  const findings = [];
  const add = (severity, code, message, stepIndex) => findings.push({ severity, code, message, ...(stepIndex != null ? { stepIndex } : {}) });

  // ---- order ----
  const plan = plannedRuns(steps, file.meta.startStep);
  const planned = steps.map(() => 0);
  let total = 0;
  let inOrder = 0;
  let diverged = false;
  let more = false; // the file has more step runs than counted here
  for (const i of plan) {
    if (total >= MAX_PLANNED) { more = true; break; }
    planned[i] += 1;
    if (!diverged && total < runs.length) {
      if (runs[total].step === i + 1) inOrder += 1;
      else {
        diverged = true;
        add('error', 'order', `The order differs from the step file at step run ${total + 1}: the tester ran step ${runs[total].step ?? '?'}, the file says step ${i + 1}. It may have been skipped or restarted by hand.`);
      }
    }
    total += 1;
  }
  if (!diverged && !more && runs.length > total) add('error', 'extra-runs', `The tester ran ${runs.length} step runs, the file asks for ${total}.`);
  const allRan = !diverged && !more && runs.length === total;
  // The last run may have been stopped halfway, or still be running.
  const lastRun = runs[runs.length - 1];
  const lastStep = lastRun && steps[lastRun.step - 1];
  const finished = allRan && !!lastStep && (lastStep.type === 'Unknown' || !!endOf(lastStep, lastRun));

  // ---- each step ----
  const by = steps.map(() => []);
  runs.forEach((r, k) => {
    if (r.step >= 1 && r.step <= steps.length) by[r.step - 1].push({ ...r, isLast: k === runs.length - 1 });
  });
  const unknownStep = runs.filter((r) => !(r.step >= 1 && r.step <= steps.length)).length;
  if (unknownStep) add('error', 'no-such-step', `${plural(unknownStep, 'step run')} in the data belong${unknownStep === 1 ? 's' : ''} to no step of the file.`);

  const rows = [];
  const unchecked = [];
  let noEnd = 0;
  steps.forEach((s, i) => {
    if (s.type === 'Cycle' || s.type === 'End') return;
    const list = by[i];
    const seen = new Map();
    const ended = {};
    let unexplained = 0;
    for (const r of list) {
      for (const [code, severity, text] of problems(s, r, iRef)) {
        if (!seen.has(code)) seen.set(code, { severity, text, n: 0 });
        seen.get(code).n += 1;
      }
      let why = endOf(s, r);
      if (!why && r.isLast && !finished) {
        why = 'stopped or still running';
        const { vUpper, vLower } = s.protect;
        const at = isCharge(s.type) && vUpper != null && r.vEnd >= vUpper - V_TOL ? ['upper', vUpper] : !isCharge(s.type) && isCurrentStep(s.type) && vLower != null && r.vEnd != null && r.vEnd <= vLower + V_TOL ? ['lower', vLower] : null;
        if (at) add('warn', 'run-at-safety', `${label(s, i)}: the data ends at ${fmtVolt(r.vEnd)}, at the ${at[0]} safety limit ${fmtVolt(at[1])}. The channel probably tripped.`, i);
      }
      if (!why && !r.timed) { why = UNKNOWN_END; noEnd += 1; }
      if (!why) { why = 'no limit reached'; unexplained += 1; }
      ended[why] = (ended[why] ?? 0) + 1;
    }
    const of = (n) => (list.length > 1 ? ` (${n} of ${list.length} runs)` : '');
    for (const [code, x] of seen) add(x.severity, `run-${code}`, `${label(s, i)}: ${x.text}${of(x.n)}.`, i);
    if (s.type === 'Unknown' && list.length) unchecked.push(i + 1);
    if (unexplained && s.type !== 'Unknown') {
      add('warn', 'run-early', `${label(s, i)}: ended before any of its limits was reached${of(unexplained)}. Something else ended it: a protection, a setting this app doesn't check, or someone at the tester.`, i);
    }
    if (ended['capacity limit']) {
      const r = list.find((x) => endOf(s, x) === 'capacity limit');
      if (r.capAh <= s.si.capAh * 1.02) add('info', 'cap-confirmed', `${label(s, i)}: stopped at its capacity limit, ${fmtAh(r.capAh)} measured for ${fmtAh(s.si.capAh)} set, so the capacity unit is read correctly.`, i);
    }
    const cur = isCurrentStep(s.type);
    // a simulation that tripped or got stuck (often: the wrong cell row) says nothing about times
    const execs = sim && ['end', 'end-step', 'end-mid', 'budget'].includes(sim.stopped) ? sim.execs.filter((e) => e.stepIndex === i) : [];
    rows.push({
      step: i + 1,
      type: s.type === 'Unknown' ? codeName(s.code) : typeName(s),
      runs: list.length,
      planned: more ? null : planned[i],
      setCurrent: cur ? s.si.curr : null,
      current: cur && list.length ? Math.abs(usesCV(s.type) ? list[0].iAbsMax ?? 0 : list[0].iMedian ?? 0) : null,
      duration: list.length ? list[0].duration : null,
      simulated: execs.length ? execs[0].t1 - execs[0].t0 : null,
      capFirst: cur && list.length ? list[0].capAh : null,
      capLast: cur && list.length > 1 ? (list[list.length - 1].isLast && !finished ? list[list.length - 2] : list[list.length - 1]).capAh : null,
      ended,
    });
  });

  if (unchecked.length) add('info', 'not-checked', `Step${unchecked.length > 1 ? 's' : ''} ${unchecked.join(', ')}: step types this app doesn't model. Only their order and safety limits were checked.`);
  if (noEnd) add('info', 'no-timing', `${plural(noEnd, 'step run')} ${noEnd > 1 ? 'have' : 'has'} no timing at the end in the data, so what ended ${noEnd > 1 ? 'them' : 'it'} is not known.`);

  const order = { error: 0, warn: 1, info: 2 };
  findings.sort((a, b) => order[a.severity] - order[b.severity] || (a.stepIndex ?? -1) - (b.stepIndex ?? -1));
  const bad = findings.some((f) => f.severity !== 'info');
  const last = runs[runs.length - 1];
  const progress = finished ? `finished: ${total} of ${total} planned step runs`
    : allRan ? `all ${total} planned step runs were started, but the last one reached none of its limits: stopped or still running`
    : `${runs.length} of ${more ? `more than ${MAX_PLANNED}` : total} planned step runs${last ? `; the data ends in step ${last.step ?? '?'}` : ''}`;
  return {
    rows, findings, finished, inOrder, total: more ? null : total,
    summary: `${progress}. ${!runs.length ? 'The file holds no measured steps.' : bad ? 'It differs from the step file, see below.' : unchecked.length || noEnd ? 'What could be checked matches the step file, but not everything could be: see below.' : finished ? 'It did what the step file says.' : 'So far it matches the step file.'}`,
  };
}

// ---------- the plan vs. the step file the tester has ----------

const FIELDS = [
  ['curr', 'current', fmtAmps], ['volt', 'hold voltage', fmtVolt], ['stopVolt', 'cutoff voltage', fmtVolt], ['stopCurr', 'stop current', fmtAmps],
  ['time', 'time limit', (t) => fmtDuration(t, { precise: true })], ['capAh', 'capacity limit', fmtAh],
  ['startStep', 'loop start', (n) => `step ${n}`], ['count', 'repeat count', (n) => `×${n}`],
];
const SAFETY = [['vUpper', 'upper voltage safety', fmtVolt], ['vLower', 'lower voltage safety', fmtVolt], ['aUpper', 'current safety', fmtAmps]];
// Differences smaller than the file's own resolution are rounding: whole µA (plans), 0.1 mV, 1 ms.
const RESOLUTION = { curr: 0.51e-6, stopCurr: 0.51e-6, aUpper: 0.51e-6, volt: 0.6e-4, stopVolt: 0.6e-4, vUpper: 0.6e-4, vLower: 0.6e-4, time: 0.6e-3, capAh: 1e-9, startStep: 0, count: 0 };
const RELATIVE = { curr: 1e-4, stopCurr: 1e-4, aUpper: 1e-4, capAh: 1e-4 };
const same = (a, b, k) => (a == null || b == null ? a == null && b == null : Math.abs(a - b) <= Math.max(RESOLUTION[k], (RELATIVE[k] ?? 0) * Math.max(Math.abs(a), Math.abs(b))));

// Both from readNeware. Differences in what the steps do; recording and remarks are not compared.
export function comparePlans(planned, actual) {
  const out = [];
  const add = (code, message, stepIndex) => out.push({ severity: 'error', code, message, stepIndex });
  const a = planned.steps;
  const b = actual.steps;
  const n = Math.min(a.length, b.length);
  const extra = []; // steps with settings outside FIELDS and SAFETY
  const otherType = a.slice(0, n).filter((s, i) => s.code !== b[i].code).length;
  if (otherType > 2 && otherType > n / 3) {
    return [{ severity: 'error', code: 'plan-other', message: `This looks like a different protocol: ${otherType} of the first ${n} steps have another type (the plan has ${plural(a.length, 'step')}, the tester's file ${b.length}).` }];
  }
  if (a.length !== b.length) out.push({ severity: 'error', code: 'plan-length', message: `The plan has ${plural(a.length, 'step')}, the tester's file has ${b.length}.` });
  if (planned.meta.startStep !== actual.meta.startStep) out.push({ severity: 'error', code: 'plan-start', message: `The plan starts at step ${planned.meta.startStep}, the tester's file at step ${actual.meta.startStep}.` });
  for (let i = 0; i < n; i += 1) {
    if (a[i].code !== b[i].code) { add('plan-type', `Step ${i + 1}: planned ${label(a[i], i).replace(/^.*?\((.*)\)$/, '$1')}, the tester's file has ${label(b[i], i).replace(/^.*?\((.*)\)$/, '$1')}.`, i); continue; }
    const diffs = [];
    const check = (list, x, y) => {
      for (const [k, name, fmt] of list) if (!same(x[k], y[k], k)) diffs.push(`${name} ${x[k] == null ? 'off' : fmt(x[k])} → ${y[k] == null ? 'off' : fmt(y[k])}`);
    };
    check(FIELDS, a[i].si, b[i].si);
    if (a[i].type !== 'Cycle' && a[i].type !== 'End') check(SAFETY, a[i].protect, b[i].protect);
    if (a[i].type !== 'End' && (describeKeep(a[i]).length || describeKeep(b[i]).length)) extra.push(i + 1);
    if (diffs.length) add('plan-value', `${label(a[i], i)}, plan → tester's file: ${diffs.join('; ')}.`, i);
  }
  if (extra.length) out.push({ severity: 'info', code: 'plan-not-compared', message: `Step${extra.length > 1 ? 's' : ''} ${extra.join(', ')}: also ${extra.length > 1 ? 'have' : 'has'} settings this app doesn't model (e.g. power, temperature or capacity protection), which are not compared.` });
  return out;
}

// plans: from protocolAsFiles. A plan split at pauses is several files: the closest one counts.
export function compareToPlans(plans, actual) {
  const errors = (d) => d.filter((x) => x.severity === 'error').length + (d.some((x) => x.code === 'plan-other') ? 1e6 : 0);
  const all = plans.map((p) => ({ name: p.name, diff: comparePlans(p.file, actual) }));
  const best = all.reduce((a, b) => (errors(b.diff) < errors(a.diff) ? b : a));
  return plans.length > 1 ? [...best.diff, { severity: 'info', code: 'plan-part', message: `The plan is split into ${plans.length} files; compared with ${best.name}, the closest one.` }] : best.diff;
}
