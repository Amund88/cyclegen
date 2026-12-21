// Simulate + check a protocol the way the app does, and summarize the result in a
// form an agent can read and relay: no sample arrays, one row per step, issues with
// step numbers and times.

import { simulate } from '../core/simulate.js';
import { lint, cellMismatch, summarize, countBySeverity } from '../core/lint.js';
import { cloneProtocol, STEP_TYPES, isCurrentStep, isPower, usesCV } from '../core/protocol.js';
import { fmtDuration, fmtRate, fmtAmps } from '../core/format.js';
import { describeStep, reasonText } from '../ui/describe.js';
import { describeKeep } from '../neware/format.js';
import { FRESH_SOC } from '../core/cell.js';

// The cell the simulation runs on: the protocol's start state on top of the cell.
export function simCellFor(protocol, cell) {
  const st = protocol.start ?? { empty: false, soc: cell.initialSoc };
  return { ...cell, startEmpty: !!st.empty, initialSoc: Number.isFinite(st.soc) ? st.soc : cell.initialSoc };
}

// mode 'build': a Pause is a planned stop and the run continues after it (as in Build).
// mode 'inspect': an opened file's mid-file End stops the run, as on the channel,
// unless restartAfterEnd; the cell is checked against the file (as in Inspect).
export function analyze(protocol, cell, { mode = 'build', file = null, restartAfterEnd = false, ignoreSafety = false } = {}) {
  const c = simCellFor(protocol, cell);
  const options = { ignoreSafety, restartAfterEnd: mode === 'build' ? true : restartAfterEnd };
  let sim = null;
  let issues;
  try {
    sim = simulate(cloneProtocol(protocol), c, options);
    issues = lint(protocol, c, sim);
  } catch (err) {
    issues = [{ severity: 'error', code: 'sim-failed', message: `Simulation failed: ${err.message}` }];
  }
  if (mode === 'inspect') {
    issues = issues.filter((x) => x.code !== 'non-ascii');
    const mm = file ? cellMismatch(file, c) : null;
    if (mm) issues.unshift(mm);
  }
  return { sim, issues, cell: c, options, report: buildReport(protocol, c, sim, issues) };
}

const pct = (x) => `${Math.round(x * 100)} %`;
const v3 = (x) => (Number.isFinite(x) ? `${+x.toFixed(3)} V` : null);

function currentText(step, cap) {
  const parts = [];
  if (step.rate > 0) parts.push(`${fmtRate(step.rate)} = ${fmtAmps(step.rate * cap)}`);
  if (usesCV(step.type) && step.stopRate > 0) parts.push(`stop ${fmtRate(step.stopRate)} = ${fmtAmps(step.stopRate * cap)}`);
  return parts.join(', ');
}

export function buildReport(protocol, cell, sim, issues) {
  const sum = summarize(sim);
  const execsBy = new Map();
  for (const e of sim?.execs ?? []) {
    if (!execsBy.has(e.stepIndex)) execsBy.set(e.stepIndex, []);
    execsBy.get(e.stepIndex).push(e);
  }
  const steps = protocol.steps.map((s, i) => {
    const d = describeStep(s, protocol.steps, cell.capacityAh);
    const ex = execsBy.get(i) ?? [];
    const ended = {};
    for (const e of ex) ended[reasonText(e.reason)] = (ended[reasonText(e.reason)] ?? 0) + 1;
    const total = ex.reduce((a, e) => a + (e.t1 - e.t0), 0);
    const kept = describeKeep(s);
    return {
      step: i + 1,
      type: s.type,
      typeLabel: STEP_TYPES[s.type]?.label ?? s.type,
      ...(s.label ? { label: s.label } : {}),
      does: [d.main, d.sub].filter(Boolean).join(' · '),
      ...(isCurrentStep(s.type) && !isPower(s.type) ? { amps: currentText(s, cell.capacityAh) } : {}),
      runs: ex.length,
      ...(s.type === 'Cycle' && sim ? { loopReached: sim.loopHits[i] } : {}),
      ...(ex.length ? { firstRun: fmtDuration(ex[0].t1 - ex[0].t0), totalTime: fmtDuration(total) } : {}),
      ...(ex.length ? { endedBy: ended } : {}),
      ...(s.safety ? { ownSafety: s.safety } : {}),
      ...(kept.length ? { keptFromFile: kept } : {}),
    };
  });
  return {
    name: protocol.name,
    cell: {
      chemistry: cell.chemistry, capacityAh: cell.capacityAh, window: `${cell.vMin}–${cell.vMax} V`,
      maxRates: `charge ${fmtRate(cell.maxChargeC)}, discharge ${fmtRate(cell.maxDischargeC)}`,
    },
    start: cell.startEmpty ? 'fresh cell at 0 V' : `${pct(cell.initialSoc)} SOC`,
    safety: {
      upper: v3(protocol.safety?.vUpper) ?? 'off',
      lower: v3(protocol.safety?.vLower) ?? 'off',
      current: protocol.safety?.cUpper > 0 ? `${fmtRate(protocol.safety.cUpper)} = ${fmtAmps(protocol.safety.cUpper * cell.capacityAh)}` : 'off',
    },
    ...(protocol.exportMode === 'split' ? { exportMode: 'split' } : {}),
    run: sum ? {
      // a run cut short by the simulation budget is at least this long
      duration: `${sum.stopped === 'budget' ? '≥ ' : ''}${fmtDuration(sum.duration)}`,
      durationS: Math.round(sum.duration),
      stepRuns: sum.execs,
      equivalentFullCycles: +sum.efc.toFixed(2),
      // below 0 % is the model's stand-in for a fresh cell at 0 V, not a real SOC
      socRange: `${cell.startEmpty && sum.socRange[0] <= FRESH_SOC + 5e-4 ? '0 V (fresh cell)' : pct(sum.socRange[0])} – ${pct(sum.socRange[1])}`,
      stoppedBy: sum.stopped === 'end' ? 'end of protocol'
        : sum.stopped === 'end-mid' ? 'End step in the middle of the file'
          : sum.stopped === 'budget' ? 'simulation budget (too long to simulate completely; the run is longer than shown)'
            : reasonText(sum.stopped),
    } : null,
    counts: countBySeverity(issues),
    issues: issues.map((x) => ({
      severity: x.severity,
      code: x.code,
      ...(x.stepIndex != null ? { step: x.stepIndex + 1 } : {}),
      ...(Number.isFinite(x.t) ? { at: fmtDuration(x.t) } : {}),
      message: x.message,
    })),
    steps,
  };
}

// Compact plain-text version for a terminal or a chat reply.
export function reportText(r) {
  const L = [];
  L.push(`${r.name} — ${r.cell.chemistry} ${r.cell.capacityAh} Ah, ${r.cell.window}, start ${r.start}`);
  L.push(`Safety: upper ${r.safety.upper}, lower ${r.safety.lower}, current ${r.safety.current}`);
  if (r.run) L.push(`Run: ${r.run.duration}, ${r.run.equivalentFullCycles} equivalent full cycles, SOC ${r.run.socRange}, stopped by ${r.run.stoppedBy}`);
  L.push(`Issues: ${r.counts.error} error, ${r.counts.warn} warn, ${r.counts.info} info`);
  for (const x of r.issues) L.push(`  [${x.severity}]${x.step ? ` step ${x.step}` : ''}${x.at ? ` @${x.at}` : ''} ${x.code}: ${x.message}`);
  L.push('Steps:');
  for (const s of r.steps) {
    const ended = s.endedBy ? Object.entries(s.endedBy).map(([k, n]) => (s.runs > 1 ? `${k} ×${n}` : k)).join(', ') : '';
    L.push(`  ${String(s.step).padStart(2)}. ${s.typeLabel}${s.label ? ` "${s.label}"` : ''}: ${s.does}${s.amps ? ` [${s.amps}]` : ''}`
      + `${s.type === 'Cycle' ? ` — reached ${s.loopReached ?? 0}×` : s.type === 'Unknown' ? ' — skipped in the simulation' : s.runs ? ` — ${s.runs > 1 ? `${s.runs} runs, first ${s.firstRun}, total ${s.totalTime}` : s.firstRun}${ended ? `, ended by ${ended}` : ''}` : ' — never runs'}`
      + `${s.keptFromFile ? ` (kept from file, not simulated: ${s.keptFromFile.join('; ')})` : ''}`);
  }
  return L.join('\n');
}
