// Protocol checks. Static checks look at the step list; dynamic checks look at
// what the simulated run actually did (end reasons, SOC, safety trips).
// Every issue: { severity: 'error'|'warn'|'info', code, message, stepIndex?, t? }

import { STEP_TYPES, isCharge, isCurrentStep, isPower, usesCV, loopSpans, codeName } from './protocol.js';
import { fmtAmps, fmtDuration, fmtRate, fmtVolt, toAscii } from './format.js';
import { describeKeep, isBts8, noExport, wantsBts8, CP_NO_EXPORT, BTS8_KEEP_NO_EXPORT } from '../neware/format.js';
import { CHEMISTRIES } from './cell.js';

const V_TOL = 0.005;
const SAFETY_MARGIN = 0.03;
const IMMEDIATE_S = 1;
const V_OUT = 0.02; // a simulated voltage this far outside the cell window is reported
const FRESH_MIN = 0.005; // a slow first step moving less charge than this (of nominal) is no precharge
const FRESH_C = 0.2; // twice the fast end of the usual first charge (C/20 to C/10)
const V_CHEM = 0.3; // high-voltage variants of a chemistry stay within this

const socPct = (soc) => `${Math.round(Math.max(0, soc) * 100)} %`;
const recTime = (s) => (s < 1 ? `${+(s * 1e3).toFixed(3)} ms` : fmtDuration(s, { precise: true }));

export function lint(protocol, cell, sim) {
  const issues = [];
  const add = (severity, code, message, extra = {}) => issues.push({ severity, code, message, ...extra });
  const steps = protocol.steps;
  const label = (i) => `Step ${i + 1} (${STEP_TYPES[steps[i].type]?.label ?? steps[i].type})`;

  if (steps.length === 0) {
    add('info', 'empty', 'No steps yet.');
    return issues;
  }

  // Goes to a version 15 file, with whole µA (BTS 8 holds decimals; an opened BTS 8 file is never written).
  const exported = !isBts8(protocol.fileMeta) && !wantsBts8(protocol);

  const chem = CHEMISTRIES[cell.chemistry];
  if (chem && cell.vMax > chem.vMax + V_CHEM) add('warn', 'window-chemistry', `The cell's max voltage ${fmtVolt(cell.vMax)} is far above the usual ${fmtVolt(chem.vMax)} for ${chem.label}. Check the chemistry and the window: the limits here are judged by them.`);

  // ---- per-step parameters ----
  steps.forEach((s, i) => {
    const at = { stepIndex: i };
    const chg = isCharge(s.type);
    if (s.type === 'Unknown') {
      add('warn', 'unknown-type', `${label(i)}: ${codeName(s.code)} is not modelled here and is skipped in the simulation — what it does to the cell is not shown or checked.`, at);
      return;
    }
    if (isCurrentStep(s.type)) {
      const needsRate = !s.type.startsWith('CV_') && !isPower(s.type);
      if (isPower(s.type) && !(s.power > 0)) add('error', 'no-power', `${label(i)}: power must be > 0.`, at);
      if (needsRate && !(s.rate > 0)) add('error', 'no-rate', `${label(i)}: current must be > 0.`, at);
      if (usesCV(s.type) && !Number.isFinite(s.volt)) add('error', 'no-volt', `${label(i)}: hold voltage is required.`, at);

      // The file holds whole µA: anything smaller is written as 0.
      if (exported) for (const [key, what] of [['rate', 'current'], ['stopRate', 'stop current']]) {
        const uA = s[key] * cell.capacityAh * 1e6;
        if (Math.round(uA) >= 1 && Math.abs(Math.round(uA) - uA) > 0.05 * uA) add('warn', 'current-rounded', `${label(i)}: ${what} ${fmtAmps(uA / 1e6)} is written as ${Math.round(uA)} µA, the file's nearest whole µA.`, at);
        if (uA > 0 && Math.round(uA) < 1) add('error', 'current-zero', `${label(i)}: ${what} ${fmtRate(s[key])} is below the file's 1 µA resolution and is written as 0.`, at);
      }

      // BTS 8 files hold currents down to 1 nA.
      if (wantsBts8(protocol)) for (const [key, what] of [['rate', 'current'], ['stopRate', 'stop current']]) {
        const nA = s[key] * cell.capacityAh * 1e9;
        if (nA > 0 && Math.round(nA) < 1) add('error', 'current-zero', `${label(i)}: ${what} ${fmtRate(s[key])} is below the file's 1 nA resolution and is written as 0.`, at);
      }

      const maxC = chg ? cell.maxChargeC : cell.maxDischargeC;
      if (s.rate > 0 && maxC > 0 && s.rate > maxC + 1e-9) {
        add('warn', 'rate-high', `${label(i)}: ${fmtRate(s.rate)} exceeds the cell's max ${chg ? 'charge' : 'discharge'} rate (${fmtRate(maxC)}).`, at);
      }
      if (Number.isFinite(s.volt)) {
        if (chg && s.volt > cell.vMax + V_TOL) add('error', 'over-vmax', `${label(i)}: ${fmtVolt(s.volt)} is above the cell max ${fmtVolt(cell.vMax)}.`, at);
        if (!chg && s.volt < cell.vMin - V_TOL) add('error', 'under-vmin', `${label(i)}: ${fmtVolt(s.volt)} is below the cell min ${fmtVolt(cell.vMin)}.`, at);
        if (chg && s.volt < cell.vMin) add('warn', 'odd-volt', `${label(i)}: charge limit ${fmtVolt(s.volt)} is below the cell min voltage — wrong direction?`, at);
        if (!chg && s.volt > cell.vMax) add('warn', 'odd-volt', `${label(i)}: discharge limit ${fmtVolt(s.volt)} is above the cell max voltage — wrong direction?`, at);
      }
      if (usesCV(s.type) && s.stopRate > 0 && s.rate > 0 && s.stopRate >= s.rate) {
        add('error', 'stop-ge-rate', `${label(i)}: stop current ${fmtRate(s.stopRate)} ≥ current ${fmtRate(s.rate)}, so the CV phase ends the moment it starts.`, at);
      }
      const hasTerm = (usesCV(s.type) ? s.stopRate > 0 : Number.isFinite(s.volt)) || s.time > 0 || s.cap > 0;
      if (!hasTerm) add('error', 'no-limit', `${label(i)}: no end condition (${usesCV(s.type) ? 'stop current' : 'cutoff voltage'}, time or capacity). It would run forever.`, at);
      if (!usesCV(s.type) && !Number.isFinite(s.volt) && hasTerm) {
        add('warn', 'no-cutoff', `${label(i)}: no cutoff voltage — only the ${s.time > 0 ? 'time' : 'capacity'} limit stops it, whatever the cell voltage does.`, at);
      }
      // A full charge should finish with a CV phase. A CC charge that stops at the
      // max voltage (no time/capacity limit making it a deliberate partial charge)
      // and isn't followed by a CV step leaves the cell short of full.
      if (s.type === 'CC_Chg' && Number.isFinite(s.volt) && s.volt >= cell.vMax - 0.05 && !(s.time > 0) && !(s.cap > 0)) {
        const next = steps[i + 1];
        if (!next || !(next.type === 'CV_Chg' || next.type === 'CCCV_Chg')) {
          add('warn', 'charge-no-cv', `${label(i)}: charge stops at ${fmtVolt(s.volt)} without a CV phase, so the cell is not fully charged. Use CC-CV charge (or follow it with a CV step).`, at);
        }
      }
      if (s.type.startsWith('CV_') && !(s.rate > 0)) {
        add('info', 'cv-no-limit', `${label(i)}: CV step with no current limit — inrush is limited only by the channel.`, at);
      }
    }
    if (s.type === 'Rest' && !(s.time > 0)) add('error', 'no-limit', `${label(i)}: rest needs a time limit.`, at);
    if (s.time > 0 && Math.round(s.time * 1e3) < 1) add('error', 'time-zero', `${label(i)}: time limit ${recTime(s.time)} is below 1 ms and is written as 0.`, at);
    else if (s.time > 0 && s.time < 1) add('warn', 'tiny-time', `${label(i)}: time limit ${s.time}s is shorter than a second.`, at);
    if (s.cap > 1.05) add('warn', 'cap-large', `${label(i)}: capacity limit is ${(s.cap * 100).toFixed(0)} % of nominal.`, at);
  });

  // A fresh cell at 0 V: the first charge forms the SEI and is normally slow.
  if (cell.startEmpty) {
    const from = Math.max(0, steps.findIndex((s) => s.id === protocol.startId));
    const token = (s) => isCharge(s.type) && !(s.rate > FRESH_C) && Math.min(s.cap > 0 ? s.cap : Infinity, s.time > 0 && s.rate > 0 ? (s.rate * s.time) / 3600 : Infinity) < FRESH_MIN;
    const i = steps.findIndex((s, k) => k >= from && isCurrentStep(s.type) && !token(s));
    if (i >= 0 && isCharge(steps[i].type) && steps[i].rate > FRESH_C * 1.01) add('warn', 'fresh-fast', `${label(i)}: a fresh cell at 0 V gets its first charge at ${fmtRate(steps[i].rate)}. Published formation protocols mostly use C/20 to C/10; faster can plate lithium. Add a slow precharge, or untick "0 V (fresh cell)" if the cell is already formed.`, { stepIndex: i });
  }

  const cp = steps.map((s, i) => (isPower(s.type) ? i + 1 : 0)).filter(Boolean);
  if (cp.length) add('warn', 'cp-no-export', `Step${cp.length > 1 ? 's' : ''} ${cp.join(', ')}: ${CP_NO_EXPORT}`, { stepIndex: cp[0] - 1 });

  if (noExport(protocol) === BTS8_KEEP_NO_EXPORT) add('warn', 'bts8-keep', BTS8_KEEP_NO_EXPORT);

  // ---- loops ----
  const spans = loopSpans(steps);
  for (const sp of spans) {
    const s = steps[sp.cycleIndex];
    const at = { stepIndex: sp.cycleIndex };
    if (sp.start < 0) add('error', 'loop-target', `${label(sp.cycleIndex)}: loop has no valid start step.`, at);
    else if (sp.start >= sp.cycleIndex) add('error', 'loop-forward', `${label(sp.cycleIndex)}: loop start (step ${sp.start + 1}) is not before the loop step.`, at);
    if (!(s.count >= 1) || !Number.isInteger(s.count)) add('error', 'loop-count', `${label(sp.cycleIndex)}: repeat count must be a whole number ≥ 1.`, at);
    else if (s.count === 1) add('info', 'loop-once', `${label(sp.cycleIndex)}: repeat ×1 runs the block once — the loop does nothing.`, at);
    if (sp.valid) {
      const body = steps.slice(sp.start, sp.cycleIndex);
      if (!body.some((b) => isCurrentStep(b.type))) add('warn', 'loop-empty', `${label(sp.cycleIndex)}: loop body has no charge or discharge.`, at);
    }
  }
  const valid = spans.filter((l) => l.valid);
  for (let a = 0; a < valid.length; a += 1) {
    for (let b = a + 1; b < valid.length; b += 1) {
      const A = valid[a];
      const B = valid[b];
      const cross = (A.start < B.start && B.start <= A.cycleIndex && A.cycleIndex < B.cycleIndex)
        || (B.start < A.start && A.start <= B.cycleIndex && B.cycleIndex < A.cycleIndex);
      if (cross) {
        add('error', 'loop-overlap', `Loops at steps ${A.cycleIndex + 1} and ${B.cycleIndex + 1} overlap without nesting; the repeat counts will interact unpredictably.`, { stepIndex: B.cycleIndex });
      }
    }
  }
  // Pauses (off tester, e.g. degassing): the test stops there (End step, or a file split).
  const pauses = steps.map((s, i) => (s.type === 'Pause' ? i : -1)).filter((i) => i >= 0);
  pauses.forEach((pi, k) => {
    const what = steps[pi].label || 'the pause';
    for (const sp of spans) {
      if (sp.valid && sp.start <= pi && pi < sp.cycleIndex) {
        const why = protocol.exportMode === 'split'
          ? 'The export splits into separate files here, and a loop can\'t run across files.'
          : 'It is written as an End step, so the test stops there; restarting from the next step loses the loop\'s count.';
        add('error', 'pause-in-loop', `${label(pi)}: ${what} is inside the loop at step ${sp.cycleIndex + 1}. ${why} Move it out of the loop.`, { stepIndex: pi });
      }
    }
    const next = steps.findIndex((s, j) => j > pi && s.type !== 'Pause');
    if (next < 0) {
      add('warn', 'pause-last', `${label(pi)}: nothing runs after ${what}.`, { stepIndex: pi });
    } else if (protocol.exportMode === 'split') {
      // number the files as the export does: only stretches with steps become files
      const before = steps.slice(0, pi).some((s) => s.type !== 'Pause');
      const partsBefore = steps.slice(0, pi).filter((s, j) => s.type !== 'Pause' && (j === 0 || steps[j - 1].type === 'Pause')).length;
      add('info', 'pause-split', before
        ? `Off tester: ${what}. Export splits here — part ${partsBefore} ends, part ${partsBefore + 1} starts at step ${next + 1}. Start it on the same channel afterwards.`
        : `Off tester: ${what}, before anything runs on the tester. The exported file begins with step ${next + 1} of the protocol.`, { stepIndex: pi });
    } else {
      add('info', 'pause-split', `Off tester: ${what}. The file has an End step here, so the test stops. Afterwards start the same file again from step ${next + 1}.`, { stepIndex: pi });
    }
  });

  // Start step named by the file (Head_Info Start_Step).
  if (protocol.startId != null) {
    const si = steps.findIndex((s) => s.id === protocol.startId);
    if (si < 0) {
      add('warn', 'start-missing', 'The file named a start step that is no longer here (deleted, or not a step of the file); the exported file starts at step 1.');
    } else if (['Cycle', 'End', 'Pause'].includes(steps[si].type)) {
      add('error', 'start-bad', `${label(si)}: execution starts here, on a ${steps[si].type === 'Cycle' ? 'loop' : 'stop'} step, so the test does nothing useful.`, { stepIndex: si });
    } else if (si > 0) {
      add('info', 'start-not-1', `${label(si)}: execution starts here (the file's start step); steps 1–${si} don't run.`, { stepIndex: si });
      const pauseBefore = steps.slice(0, si).some((s) => s.type === 'Pause');
      if (protocol.exportMode === 'split' && pauseBefore) {
        add('warn', 'start-later-part', `${label(si)}: the start step is in a later part of the split export; the earlier part files start at their step 1 and would run steps this protocol skips.`, { stepIndex: si });
      }
    }
  }

  // A file read with another Scale: the reader assumed 1000, and so does every value written.
  const fm = protocol.fileMeta ?? {};
  if (isBts8(fm)) {
    add('info', 'bts8-file', 'Opened from a BTS 8 step file: it can be viewed, edited and simulated here, but not exported.');
    const scale = Number(fm.scale);
    if (scale !== 1 && scale !== 1000) add('warn', 'file-scale', `The BTS 8 file declares Head_Info Scale ${fm.scale}, which this app doesn't know: currents and capacities may be off by a factor.`);
    const capAt = steps.map((s, i) => (s.cap > 0 ? i + 1 : 0)).filter(Boolean);
    if (scale === 1 && capAt.length) add('info', 'bts8-cap', `Step${capAt.length > 1 ? 's' : ''} ${capAt.join(', ')}: BTS 8 capacity limits are read as mA·s, as another exporter writes capacity for BTS 8. Not yet seen on a real step — compare them with BTS.`);
  } else if (fm.scale != null && String(fm.scale) !== '1000') {
    add('warn', 'file-scale', `The file declares Head_Info Scale ${fm.scale}; values were read and are written assuming Scale 1000, so currents, voltages and times may be off by a factor. The exported file keeps Scale ${fm.scale}.`);
  }

  // What steps carry from their file that the app doesn't model (Aux limits, unknown fields...).
  steps.forEach((st, i) => {
    const kept = describeKeep(st);
    if (kept.length) add('info', 'kept-unmodelled', `${label(i)}: kept from the file but not simulated or checked — ${kept.join('; ')}. Check these in BTS.`, { stepIndex: i });
  });

  const endAt = steps.findIndex((s) => s.type === 'End');
  if (endAt >= 0 && endAt < steps.length - 1) {
    add('warn', 'unreachable', `Steps ${endAt + 2}–${steps.length} come after an End step and never run.`, { stepIndex: endAt + 1 });
  }

  // ---- safety window vs. the protocol ----
  // Checked per effective window: files can carry different limits per step.
  const windowOf = (st) => st.safety ?? protocol.safety ?? {};
  const groups = new Map();
  steps.forEach((st, i) => {
    if (!isCurrentStep(st.type)) return;
    const w = windowOf(st);
    const key = `${w.vUpper}|${w.vLower}|${w.cUpper}`;
    if (!groups.has(key)) groups.set(key, { w, idx: [] });
    groups.get(key).idx.push(i);
  });
  if (!groups.size) groups.set('global', { w: protocol.safety ?? {}, idx: [] });
  const perStep = groups.size > 1;
  for (const { w: sf, idx } of groups.values()) {
    const gSteps = idx.map((i) => steps[i]);
    const where = perStep ? `Steps ${idx.map((i) => i + 1).join(', ')}: ` : '';
    const at = perStep ? { stepIndex: idx[0] } : {};
    const chargeVs = gSteps.filter((st) => isCharge(st.type) && Number.isFinite(st.volt)).map((st) => st.volt);
    const dchgVs = gSteps.filter((st) => STEP_TYPES[st.type]?.kind === 'dchg' && Number.isFinite(st.volt)).map((st) => st.volt);
    if (!Number.isFinite(sf.vUpper) && !Number.isFinite(sf.vLower)) {
      add('warn', 'no-safety', `${where}No voltage safety limits. A wrong cutoff will over- or under-charge the cell instead of stopping the test.`, at);
    } else if (!Number.isFinite(sf.vUpper) && gSteps.some((st) => isCharge(st.type))) {
      add('warn', 'no-safety', `${where}No upper voltage safety limit. A wrong cutoff will overcharge the cell instead of stopping the test.`, at);
    } else if (!Number.isFinite(sf.vLower) && gSteps.some((st) => STEP_TYPES[st.type]?.kind === 'dchg')) {
      add('warn', 'no-safety', `${where}No lower voltage safety limit. A wrong cutoff will over-discharge the cell instead of stopping the test.`, at);
    }
    if (Number.isFinite(sf.vUpper) && chargeVs.length) {
      const top = Math.max(...chargeVs);
      if (sf.vUpper <= top + V_TOL) add('error', 'safety-at-target', `${where}Safety upper ${fmtVolt(sf.vUpper)} is at or below the highest charge voltage ${fmtVolt(top)}: it trips at the end of the first charge.`, at);
      else if (sf.vUpper - top < SAFETY_MARGIN) add('warn', 'safety-tight', `${where}Safety upper ${fmtVolt(sf.vUpper)} is only ${((sf.vUpper - top) * 1000).toFixed(0)} mV above the charge voltage; CV overshoot or noise can trip it.`, at);
    }
    if (Number.isFinite(sf.vLower) && dchgVs.length) {
      const bottom = Math.min(...dchgVs);
      if (sf.vLower >= bottom - V_TOL) add('error', 'safety-at-target', `${where}Safety lower ${fmtVolt(sf.vLower)} is at or above the lowest discharge cutoff ${fmtVolt(bottom)}: it trips at the end of the first discharge.`, at);
      else if (bottom - sf.vLower < SAFETY_MARGIN) add('warn', 'safety-tight', `${where}Safety lower ${fmtVolt(sf.vLower)} is only ${((bottom - sf.vLower) * 1000).toFixed(0)} mV below the discharge cutoff.`, at);
    }
    if (Number.isFinite(sf.vUpper) && sf.vUpper > cell.vMax + 0.15) add('warn', 'safety-loose', `${where}Safety upper ${fmtVolt(sf.vUpper)} is far above the cell max ${fmtVolt(cell.vMax)} and won't protect it.`, at);
    if (Number.isFinite(sf.vLower) && sf.vLower < cell.vMin - 0.3) add('warn', 'safety-loose', `${where}Safety lower ${fmtVolt(sf.vLower)} is far below the cell min ${fmtVolt(cell.vMin)} and won't protect it.`, at);
    if (Number.isFinite(sf.cUpper)) {
      const maxRate = Math.max(0, ...gSteps.map((st) => st.rate || 0));
      if (maxRate > 0 && sf.cUpper <= maxRate) add('error', 'safety-at-target', `${where}Current safety ${fmtRate(sf.cUpper)} is at or below a programmed current (${fmtRate(maxRate)}).`, at);
    }
  }

  // Make per-step protection visible: it is easy to miss and it ends up in the file.
  const g = protocol.safety ?? {};
  const fmtLim = (v) => (Number.isFinite(v) ? fmtVolt(v) : 'off');
  steps.forEach((st, i) => {
    if (!st.safety || st.type === 'Cycle' || st.type === 'Pause') return;
    const w = st.safety;
    if (w.vUpper === g.vUpper && w.vLower === g.vLower && w.cUpper === g.cUpper) return;
    // Both off reads as one; a step's own set replaces the protocol's, current limit included.
    const cOf = (x) => (x.cUpper > 0 ? fmtRate(x.cUpper) : 'off');
    const curr = cOf(w) === cOf(g) ? ['', ''] : [`, current ${cOf(w)}`, ` / ${cOf(g)}`];
    const lost = g.cUpper > 0 && !(w.cUpper > 0) && isCurrentStep(st.type);
    add(lost ? 'warn' : 'info', 'step-safety', `${label(i)}: own safety limits — lower ${fmtLim(w.vLower)}, upper ${fmtLim(w.vUpper)}${curr[0]} (protocol: ${fmtLim(g.vLower)} / ${fmtLim(g.vUpper)}${curr[1]}).${lost ? ' The protocol\'s current limit does not apply to this step.' : ''}`, { stepIndex: i });
  });

  // Steps with their own record conditions (kept from an opened file).
  const recText = (r) => [r.time > 0 ? `every ${recTime(r.time)}` : '', r.volt > 0 ? `on ${+(r.volt * 1000).toFixed(1)} mV` : ''].filter(Boolean).join(' or ') || 'off';
  steps.forEach((st, i) => {
    if (!st.record || st.type === 'Cycle' || st.type === 'Pause') return;
    add('info', 'step-record', `${label(i)}: own record condition — ${recText(st.record)} (protocol: ${recText(protocol.record ?? {})}).`, { stepIndex: i });
    if (st.record.time > 0 && Math.round(st.record.time * 1e3) < 1) add('error', 'record-zero', `${label(i)}: record time ${recTime(st.record.time)} is below 1 ms and is written as 0 — no time-based recording.`, { stepIndex: i });
    if (st.record.volt > 0 && Math.round(st.record.volt * 1e4) < 1) add('error', 'record-zero', `${label(i)}: record voltage step ${st.record.volt} V is below the file's 0.1 mV resolution and is written as 0.`, { stepIndex: i });
    if (exported && st.record.curr > 0 && Math.round(st.record.curr * cell.capacityAh * 1e6) < 1) add('error', 'record-zero', `${label(i)}: record current step ${fmtAmps(st.record.curr * cell.capacityAh)} is below the file's 1 µA resolution and is written as 0.`, { stepIndex: i });
  });

  // Record conditions: the file holds whole ms and whole 0.1 mV.
  const rec = protocol.record ?? {};
  const silent = steps.map((st, i) => (['Cycle', 'Pause', 'End', 'Unknown'].includes(st.type) || ['time', 'volt', 'curr'].some((k) => (st.record ?? rec)[k] > 0) ? 0 : i + 1)).filter(Boolean);
  if (silent.length) add('warn', 'record-off', `Step${silent.length > 1 ? 's' : ''} ${silent.join(', ')}: no recording condition is set, so the file asks BTS for no data points there.`);
  if (rec.time > 0 && Math.round(rec.time * 1e3) < 1) add('error', 'record-zero', `Record time ${recTime(rec.time)} is below 1 ms and is written as 0 — no time-based recording.`);
  if (rec.volt > 0 && Math.round(rec.volt * 1e4) < 1) add('error', 'record-zero', `Record voltage step ${rec.volt} V is below the file's 0.1 mV resolution and is written as 0 — no voltage-based recording.`);
  if (exported && rec.curr > 0 && Math.round(rec.curr * cell.capacityAh * 1e6) < 1) add('error', 'record-zero', `Record current step ${fmtAmps(rec.curr * cell.capacityAh)} is below the file's 1 µA resolution and is written as 0 — no current-based recording.`);
  if (rec.time > 600) add('info', 'record-sparse', `Recording only every ${recTime(rec.time)}${rec.volt > 0 ? ' (or on voltage change)' : ''}: shorter steps get few or no points.`);

  // The file is written as ASCII (see toAscii): accents are dropped, other scripts become
  // XML character references, which BTS may or may not show.
  const ascii = /^[\x20-\x7e]*$/;
  const texts = [protocol.name ?? '', protocol.remark ?? ''];
  const changed = texts.find((x) => !ascii.test(x));
  if (changed) {
    const out = toAscii(changed);
    if (ascii.test(out)) add('info', 'non-ascii', `Name and remark are written without accents (“${changed}” → “${out}”).`);
    else add('warn', 'non-ascii', 'Name or remark has characters outside the Latin alphabet; they are written as XML character references (&#…;) — check that BTS shows them.');
  }

  if (sim) lintRun(protocol, cell, sim, add, label);

  const order = { error: 0, warn: 1, info: 2 };
  issues.sort((a, b) => order[a.severity] - order[b.severity] || (a.stepIndex ?? -1) - (b.stepIndex ?? -1));
  return issues;
}

function lintRun(protocol, cell, sim, add, label) {
  const steps = protocol.steps;
  const last = sim.execs[sim.execs.length - 1];
  const stopMsg = {
    'safety-upper': 'Upper voltage safety limit trips here — the channel stops the test.',
    'safety-lower': 'Lower voltage safety limit trips here — the channel stops the test.',
    'safety-current': 'Current safety limit trips here — the channel stops the test.',
    runaway: 'SOC runs away (>30 % beyond nominal) — the cutoff is unreachable for this cell. A real cell would be destroyed or the channel would trip.',
    stuck: 'Step ran for 60 days without reaching a limit; simulation stopped.',
    power: 'The set power is more than the cell can give or take here (within 10C). On the channel the voltage would collapse or the current would hit its limit.',
    budget: 'Protocol is too long to simulate completely; the plot shows the first part only.',
  };
  if (stopMsg[sim.stopped] && last) {
    const hint = sim.stopped.startsWith('safety') ? ' Turn on "Run past safety trips" to see what happens after it.' : '';
    add(sim.stopped === 'budget' ? 'warn' : 'error', `run-${sim.stopped}`, `${label(last.stepIndex)}: ${stopMsg[sim.stopped]}${hint}`, { stepIndex: last.stepIndex, t: last.t1 });
  }

  // Aggregate per step so a 500-cycle loop gives one message, not 500.
  const byStep = new Map();
  for (const ex of sim.execs) {
    if (!byStep.has(ex.stepIndex)) byStep.set(ex.stepIndex, []);
    byStep.get(ex.stepIndex).push(ex);
  }
  for (const [idx, list] of byStep) {
    const s = steps[idx];
    const n = list.length;
    const of = (k) => (n > 1 ? `${k}/${n} runs` : 'its run');

    const immediate = list.filter((e) => e.t1 - e.t0 < IMMEDIATE_S && ['voltage', 'current', 'capacity'].includes(e.reason));
    if (immediate.length) {
      const cellAt = fmtVolt(immediate[0].vEnd);
      let why;
      if (immediate[0].reason === 'current' && s.rate > 0 && s.stopRate >= s.rate) {
        why = 'the stop current is at or above the current limit';
      } else if (immediate[0].reason === 'current') {
        why = `the cell (at ${cellAt}) is already ${isCharge(s.type) ? 'at/above' : 'at/below'} ${fmtVolt(s.volt)}, so the current is below the stop current`;
      } else if (immediate[0].reason === 'capacity') {
        why = 'the capacity limit is met when it starts';
      } else {
        why = `the cutoff ${fmtVolt(s.volt)} is already met when it starts (cell at ${cellAt})`;
      }
      add('warn', 'immediate', `${label(idx)}: ends immediately in ${of(immediate.length)} — ${why}.`, { stepIndex: idx, t: immediate[0].t0 });
    }

    if (isCurrentStep(s.type)) {
      // A capacity limit is a deliberate "move this much charge" — only a time
      // limit cutting a step short is worth pointing out.
      const byTime = list.filter((e) => e.reason === 'time');
      const hasMain = usesCV(s.type) ? s.stopRate > 0 : Number.isFinite(s.volt);
      if (hasMain && byTime.length) {
        const what = usesCV(s.type) ? 'stop current' : 'cutoff voltage';
        // On a CC pulse the time is usually the point; on a CV step it means the
        // charge (or discharge) never finished.
        const cv = usesCV(s.type);
        add(cv ? 'warn' : 'info', 'limit-first', `${label(idx)}: the ${byTime[0].reason} limit ended the step before its ${what} in ${of(byTime.length)}${cv ? ` — at ${socPct(byTime[0].socEnd)} SOC` : ''}.`, { stepIndex: idx, t: byTime[0].t0 });
      }
      // Only blame the step that moved SOC out of range, not the one after it.
      const over = isCharge(s.type) && list.find((e) => e.peakSoc > 1.02 && e.peakSoc > e.socStart + 1e-9);
      if (over) add('error', 'overcharge', `${label(idx)}: charges the cell to ${(over.peakSoc * 100).toFixed(0)} % of nominal capacity.`, { stepIndex: idx, t: over.t0 });
      const under = !isCharge(s.type) && list.find((e) => e.minSoc < -0.02 && e.minSoc < e.socStart - 1e-9);
      if (under) add('error', 'overdischarge', `${label(idx)}: discharges the cell to ${(under.minSoc * 100).toFixed(0)} % of nominal capacity.`, { stepIndex: idx, t: under.t0 });
      // The voltage reached without a cutoff; a cutoff outside the window has its own error.
      const outside = (e) => e.vEnd != null && !e.safetyHit && !e.reason.startsWith('safety');
      const high = !over && isCharge(s.type) && !(s.volt > cell.vMax) && list.filter((e) => outside(e) && e.vEnd > cell.vMax + V_OUT).sort((a, b) => b.vEnd - a.vEnd)[0];
      if (high) add('error', 'run-over-vmax', `${label(idx)}: the cell reaches ${fmtVolt(high.vEnd)}, above its max ${fmtVolt(cell.vMax)}. Set a cutoff voltage.`, { stepIndex: idx, t: high.t1 });
      const low = !under && !isCharge(s.type) && !(s.volt < cell.vMin) && list.filter((e) => outside(e) && e.vEnd < cell.vMin - V_OUT).sort((a, b) => a.vEnd - b.vEnd)[0];
      if (low) add('error', 'run-under-vmin', `${label(idx)}: the cell falls to ${fmtVolt(low.vEnd)}, below its min ${fmtVolt(cell.vMin)}. Set a cutoff voltage.`, { stepIndex: idx, t: low.t1 });
      // The current of a power step follows the voltage: highest where the voltage is lowest.
      // A CV step without a current limit starts with whatever the voltage difference drives.
      const maxC = isCharge(s.type) ? cell.maxChargeC : cell.maxDischargeC;
      const free = usesCV(s.type) && !(s.rate > 0) && !list.some((e) => e.inrush);
      const peak = isPower(s.type) || free ? Math.max(...list.map((e) => e.peakRate)) : 0;
      if (maxC > 0 && peak > maxC * (free ? 1.05 : 1.001)) add('warn', 'rate-high', `${label(idx)}: the current reaches ${free ? `${+peak.toPrecision(3)}C without a current limit` : `${fmtRate(peak)} at this power`}, above the cell's max ${isCharge(s.type) ? 'charge' : 'discharge'} rate (${fmtRate(maxC)}).`, { stepIndex: idx });
      if (list.some((e) => e.inrush)) add('warn', 'inrush', `${label(idx)}: CV current hits the 10C placeholder limit — set a current limit.`, { stepIndex: idx });
    }
  }

  // With "run past safety trips": report where each kind of limit trips first.
  const firstTrip = new Map();
  for (const ex of sim.execs) {
    if (!ex.safetyHit) continue;
    const k = ex.safetyHit.kind;
    if (!firstTrip.has(k)) firstTrip.set(k, { ex, n: 0 });
    firstTrip.get(k).n += 1;
  }
  for (const [kind, { ex, n }] of firstTrip) {
    const more = n > 1 ? ` It is exceeded in ${n - 1} later step run${n > 2 ? 's' : ''} too.` : '';
    add('error', 'run-safety-ignored', `${label(ex.stepIndex)}: the ${kind.replace('safety-', '')} safety limit trips here; on the channel the test stops at this point.${more}`, { stepIndex: ex.stepIndex, t: ex.safetyHit.t });
  }

  // SOC drift across loop iterations: an unbalanced loop walks into a limit.
  for (const sp of loopSpans(steps)) {
    if (!sp.valid || !(sp.count > 2)) continue;
    // One start per iteration of this loop: an inner loop may share its start step.
    const firsts = (byStep.get(sp.start) ?? []).filter((e, k, all) => k === 0 || e.iters[sp.cycleIndex] !== all[k - 1].iters[sp.cycleIndex]);
    const starts = firsts.map((e) => e.socStart);
    if (starts.length < 3) continue;
    const d1 = starts[1] - starts[0];
    const d2 = starts[2] - starts[1];
    if (Math.abs(d2) > 0.01 && Math.sign(d1) === Math.sign(d2)) {
      // Deliberate SOC stepping (HPPC, GITT...): a capacity-limited step in the body, or a body
      // that only charges or only discharges, which cannot balance. Running into a limit is
      // still reported by the other checks. An unknown step could be the other half.
      const body = steps.slice(sp.start, sp.cycleIndex);
      const kinds = new Set(body.map((b) => STEP_TYPES[b.type]?.kind));
      const oneWay = kinds.has('chg') !== kinds.has('dchg') && !kinds.has('unknown');
      const deliberate = oneWay || body.some((b) => b.cap > 0);
      const why = oneWay ? `the loop only ${kinds.has('chg') ? 'charges' : 'discharges'}` : 'charge and discharge are not balanced';
      add(deliberate ? 'info' : 'warn', 'soc-drift', `Repeat at step ${sp.cycleIndex + 1}: SOC ${d2 > 0 ? 'rises' : 'falls'} ~${Math.abs(d2 * 100).toFixed(1)} % per iteration (${why}).`, { stepIndex: sp.cycleIndex, t: firsts[1].t0 });
    }
  }

  for (const ev of sim.events) {
    if (ev.kind === 'end-mid') {
      const next = ev.stepIndex + 2;
      add('warn', 'end-mid', `${label(ev.stepIndex)}: the file has an End step here — the channel stops the test.${next <= steps.length ? ` Steps ${next}–${steps.length} only run if someone restarts the channel from step ${next}. Turn on "Simulate as restarted after End" to see them.` : ''}`, { stepIndex: ev.stepIndex, t: ev.t });
    }
    if (ev.kind === 'bad-loop') add('error', 'run-bad-loop', `${label(ev.stepIndex)}: invalid loop skipped during simulation.`, { stepIndex: ev.stepIndex, t: ev.t });
  }

  const rec = protocol.record ?? {};
  if (rec.time > 0 && sim.duration > 0) {
    const points = sim.duration / rec.time;
    if (points > 5e6) add('warn', 'record-dense', `Recording every ${recTime(rec.time)} over ${fmtDuration(sim.duration)} gives ~${(points / 1e6).toFixed(0)}M points per channel.`);
  }
}

// Does the cell row look like the cell an opened file was written for? The checks
// compare the file against the cell row, so a wrong cell gives confidently wrong
// results. Works on the file's own values (V, A), not on the C-rates derived from them.
// Returns an issue, with `chemistry` set when a built-in chemistry's window matches.
export function cellMismatch(file, cell) {
  const steps = file?.steps ?? [];
  const chg = [];
  const dchg = [];
  const amps = [];
  for (const s of steps) {
    const kind = STEP_TYPES[s.type]?.kind;
    if (kind !== 'chg' && kind !== 'dchg') continue;
    const v = s.type.startsWith('CC_') ? s.si.stopVolt ?? s.si.volt : s.si.volt;
    if (Number.isFinite(v)) (kind === 'chg' ? chg : dchg).push(v);
    if (s.si.curr > 0) amps.push(s.si.curr);
  }
  const why = [];
  const top = chg.length ? Math.max(...chg) : null;
  const bottom = dchg.length ? Math.min(...dchg) : null;
  if (top != null && top > cell.vMax + V_TOL) why.push(`it charges to ${fmtVolt(top)}, above the cell max ${fmtVolt(cell.vMax)}`);
  else if (top != null && top < cell.vMax - 0.25) why.push(`it charges only to ${fmtVolt(top)}, well below the cell max ${fmtVolt(cell.vMax)}`);
  if (bottom != null && bottom < cell.vMin - V_TOL) why.push(`it discharges to ${fmtVolt(bottom)}, below the cell min ${fmtVolt(cell.vMin)}`);
  else if (bottom != null && bottom > cell.vMin + 0.5) why.push(`it discharges only to ${fmtVolt(bottom)}, well above the cell min ${fmtVolt(cell.vMin)}`);
  if (amps.length && cell.capacityAh > 0) {
    const hi = Math.max(...amps) / cell.capacityAh;
    if (hi > 5) why.push(`its largest current is ${fmtRate(hi)} at ${cell.capacityAh} Ah`);
    else if (hi < 0.02) why.push(`its largest current is only ${fmtRate(hi)} at ${cell.capacityAh} Ah`);
  }
  if (!why.length) return null;
  const near = (a, b) => a != null && Math.abs(a - b) <= 0.01;
  const match = Object.entries(CHEMISTRIES).find(([, c]) => near(top, c.vMax) && (bottom == null || near(bottom, c.vMin)));
  return {
    severity: 'warn',
    code: 'cell-mismatch',
    message: `The cell row may not be the cell this file was written for: ${why.join('; ')}. The checks compare the file against the cell row — set the capacity and voltage window of the file's cell.${match && match[0] !== cell.chemistry ? ` The voltages match ${match[1].label}.` : ''}`,
    chemistry: match && match[0] !== cell.chemistry ? match[0] : null,
  };
}

export function summarize(sim) {
  if (!sim) return null;
  const socs = sim.soc;
  let lo = Infinity;
  let hi = -Infinity;
  for (let k = 0; k < socs.length; k += 1) {
    if (socs[k] < lo) lo = socs[k];
    if (socs[k] > hi) hi = socs[k];
  }
  return {
    duration: sim.duration,
    execs: sim.execs.length,
    efc: sim.throughput / 2,
    socRange: [lo, hi],
    stopped: sim.stopped,
  };
}

export function countBySeverity(issues) {
  const c = { error: 0, warn: 0, info: 0 };
  for (const i of issues) c[i.severity] += 1;
  return c;
}

export function issuesForStep(issues, idx) {
  return issues.filter((i) => i.stepIndex === idx);
}

