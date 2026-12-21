// Protocol model. Currents are C-rates (magnitudes, direction comes from the
// step type), voltages in V, time limits in s, capacity limits as a fraction
// of nominal capacity. Loops reference their start step by id, so reordering
// or deleting steps never silently retargets a loop.

export const STEP_TYPES = {
  Rest:      { label: 'Rest',         short: 'Rest',   kind: 'rest', code: 4 },
  CC_Chg:    { label: 'CC charge',    short: 'CC+',    kind: 'chg',  code: 1 },
  CC_DChg:   { label: 'CC discharge', short: 'CC−',    kind: 'dchg', code: 2 },
  CV_Chg:    { label: 'CV charge',    short: 'CV+',    kind: 'chg',  code: 3 },
  CV_DChg:   { label: 'CV discharge', short: 'CV−',    kind: 'dchg', code: 19 },
  CCCV_Chg:  { label: 'CC-CV charge', short: 'CCCV+',  kind: 'chg',  code: 7 },
  CCCV_DChg: { label: 'CC-CV discharge', short: 'CCCV−', kind: 'dchg', code: 20 },
  // code null: a file's own power steps (Neware types 8/9) stay Unknown and none is written,
  // because the unit of the file's Pow field is not known (see README).
  CP_Chg:    { label: 'CP charge',    short: 'CP+',    kind: 'chg',  code: null },
  CP_DChg:   { label: 'CP discharge', short: 'CP−',    kind: 'dchg', code: null },
  Cycle:     { label: 'Repeat',       short: 'Repeat', kind: 'loop', code: 5 },
  // Off the tester (e.g. degassing). Not a Neware step: the export splits into
  // separate files here. Its time is only the assumed duration for the timeline.
  Pause:     { label: 'Pause (off tester)', short: 'Pause', kind: 'pause', code: null },
  End:       { label: 'End',          short: 'End',    kind: 'end',  code: 6 },
  Unknown:   { label: 'Unsupported',  short: '?',      kind: 'unknown', code: null },
};

// Names of Neware step codes the app doesn't model (kept as-is, skipped in the simulation).
// From NewareNDA's state_dict (the status codes in BTS data files), which agrees with the
// codes above for every type both list; not checked against a BTS step file.
export const OTHER_CODES = {
  8: 'CP discharge', 9: 'CP charge', 10: 'CR discharge', 13: 'Pause', 16: 'Pulse', 17: 'SIM',
  21: 'Control', 22: 'OCV', 26: 'CP-CV discharge', 27: 'CP-CV charge',
};
export const codeName = (code) => (OTHER_CODES[code] ? `${OTHER_CODES[code]} (Neware type ${code})` : `Neware type ${code}`);

export const CODE_TO_TYPE = Object.fromEntries(
  Object.entries(STEP_TYPES).filter(([, d]) => d.code != null).map(([k, d]) => [d.code, k]),
);

// Which fields each step type uses, in display order.
// role: 'rate' (C), 'volt' (V), 'time' (s), 'cap' (fraction of nominal), 'count', 'target'
const F = {
  rate: { key: 'rate', label: 'Current', role: 'rate' },
  power: { key: 'power', label: 'Power', role: 'power' }, // W per Ah of nominal capacity, so it scales with the cell like C-rates
  rateLimit: { key: 'rate', label: 'Current limit', role: 'rate' },
  voltCut: { key: 'volt', label: 'Cutoff voltage', role: 'volt' },
  voltHold: { key: 'volt', label: 'Hold voltage', role: 'volt' },
  stopRate: { key: 'stopRate', label: 'Stop current', role: 'rate' },
  time: { key: 'time', label: 'Time limit', role: 'time' },
  cap: { key: 'cap', label: 'Capacity limit', role: 'cap' },
  target: { key: 'target', label: 'Loop back to', role: 'target' },
  count: { key: 'count', label: 'Repeat', role: 'count' },
};

export const STEP_FIELDS = {
  Rest: [F.time],
  CC_Chg: [F.rate, F.voltCut, F.time, F.cap],
  CC_DChg: [F.rate, F.voltCut, F.time, F.cap],
  CV_Chg: [F.voltHold, F.stopRate, F.rateLimit, F.time, F.cap],
  CV_DChg: [F.voltHold, F.stopRate, F.rateLimit, F.time, F.cap],
  CCCV_Chg: [F.rate, F.voltHold, F.stopRate, F.time, F.cap],
  CCCV_DChg: [F.rate, F.voltHold, F.stopRate, F.time, F.cap],
  CP_Chg: [F.power, F.voltCut, F.time, F.cap],
  CP_DChg: [F.power, F.voltCut, F.time, F.cap],
  Cycle: [F.target, F.count],
  Pause: [F.time],
  End: [],
  Unknown: [],
};

export const isCurrentStep = (type) => {
  const k = STEP_TYPES[type]?.kind;
  return k === 'chg' || k === 'dchg';
};
export const isCharge = (type) => STEP_TYPES[type]?.kind === 'chg';
// Repeat count as the tester and the simulation both use it: whole runs, >= 1.
export const loopCount = (step) => {
  const n = Math.floor(Number(step?.count));
  return Number.isFinite(n) && n >= 1 ? n : null;
};
export const isPower = (type) => type === 'CP_Chg' || type === 'CP_DChg';
export const usesCV = (type) => type.startsWith('CV_') || type.startsWith('CCCV_');

let counter = 0;
export function newId() {
  counter += 1;
  return `s${Date.now().toString(36)}${counter.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

export function makeStep(type, params = {}) {
  return { id: newId(), type, ...params };
}

// Sensible defaults relative to the cell, so a new step is runnable immediately.
export function defaultStep(type, cell) {
  switch (type) {
    case 'Rest': return makeStep(type, { time: 1800 });
    case 'CC_Chg': return makeStep(type, { rate: 0.5, volt: cell.vMax });
    case 'CC_DChg': return makeStep(type, { rate: 0.5, volt: cell.vMin });
    case 'CV_Chg': return makeStep(type, { volt: cell.vMax, stopRate: 0.05 });
    case 'CV_DChg': return makeStep(type, { volt: cell.vMin, stopRate: 0.05 });
    case 'CCCV_Chg': return makeStep(type, { rate: 0.5, volt: cell.vMax, stopRate: 0.05 });
    case 'CCCV_DChg': return makeStep(type, { rate: 0.5, volt: cell.vMin, stopRate: 0.05 });
    // C/2 at the middle of the voltage window
    case 'CP_Chg': return makeStep(type, { power: +((cell.vMax + cell.vMin) / 4).toFixed(2), volt: cell.vMax });
    case 'CP_DChg': return makeStep(type, { power: +((cell.vMax + cell.vMin) / 4).toFixed(2), volt: cell.vMin });
    case 'Cycle': return makeStep(type, { target: null, count: 10 });
    case 'Pause': return makeStep(type, { time: 2 * 3600, label: 'Degassing' });
    default: return makeStep(type);
  }
}

export function emptyProtocol() {
  return {
    name: 'Untitled protocol',
    remark: '',
    steps: [],
    safety: { vUpper: null, vLower: null, cUpper: null },
    record: { time: 10, volt: 0.01 },
  };
}

export function indexOfId(steps, id) {
  return steps.findIndex((s) => s.id === id);
}

// Loop spans [startIndex, cycleIndex] for every Cycle step with a valid backward target.
export function loopSpans(steps) {
  const spans = [];
  steps.forEach((s, i) => {
    if (s.type !== 'Cycle') return;
    const start = indexOfId(steps, s.target);
    spans.push({ cycleIndex: i, start, valid: start >= 0 && start < i, count: s.count });
  });
  return spans;
}

// Assign each valid loop a nesting depth for drawing brackets.
export function loopLevels(steps) {
  const spans = loopSpans(steps).filter((l) => l.valid);
  spans.sort((a, b) => (a.cycleIndex - a.start) - (b.cycleIndex - b.start));
  const placed = [];
  for (const sp of spans) {
    let level = 0;
    for (const p of placed) {
      const overlaps = !(p.cycleIndex < sp.start || p.start > sp.cycleIndex);
      if (overlaps && p.level >= level) level = p.level + 1;
    }
    placed.push({ ...sp, level });
  }
  return placed;
}

export function cloneProtocol(p) {
  return JSON.parse(JSON.stringify(p));
}

// Rewrites loop targets after steps were copied with new ids.
export function duplicateSteps(steps) {
  const map = new Map();
  const copies = steps.map((s) => {
    // deep copy: per-step safety and preserved file fields must not be shared
    const c = { ...JSON.parse(JSON.stringify(s)), id: newId() };
    map.set(s.id, c.id);
    return c;
  });
  for (const c of copies) {
    if (c.type === 'Cycle' && map.has(c.target)) c.target = map.get(c.target);
  }
  return copies;
}

// Every value stored relative to nominal capacity: step currents (C), capacity limits
// (fraction of nominal), current safety limits (C) and record-on-current steps (C).
const relativeValues = (p) => {
  const out = [];
  const at = (obj, key) => { if (obj && Number.isFinite(obj[key]) && obj[key] !== 0) out.push([obj, key]); };
  for (const s of p.steps ?? []) {
    at(s, 'rate'); at(s, 'power'); at(s, 'stopRate'); at(s, 'cap');
    at(s.safety, 'cUpper'); at(s.record, 'curr');
  }
  at(p.safety, 'cUpper');
  at(p.record, 'curr');
  return out;
};
export const hasRelativeValues = (p) => relativeValues(p).length > 0;

// Capacity changes from `from` to `to` Ah but the amps (and Ah) must stay what they
// were: multiply every capacity-relative value by from/to. Mutates p.
export function keepAmps(p, from, to) {
  const k = from / to;
  for (const [obj, key] of relativeValues(p)) obj[key] = +(obj[key] * k).toPrecision(9);
  return p;
}

// Split a protocol into the files a tester actually runs: one per stretch
// between Pause steps. Returns [{ protocol, pause }] where pause is the Pause
// step that ends the part (null for the last part).
export function splitAtPauses(protocol) {
  const parts = [];
  let cur = [];
  for (const s of protocol.steps) {
    if (s.type === 'Pause') {
      parts.push({ steps: cur, pause: s });
      cur = [];
    } else cur.push(s);
  }
  parts.push({ steps: cur, pause: null });
  return parts
    .filter((p) => p.steps.length)
    .map((p) => ({ protocol: { ...protocol, steps: p.steps }, pause: p.pause }));
}

// Where a protocol starts. Neware files don't say, so for an opened file guess
// from its first current step: a discharge means a charged cell; a charge with
// lower-voltage protection switched off means a fresh cell at 0 V.
export function inferStart(protocol, fallbackSoc) {
  // from the file's start step on: steps before it never run
  const at = protocol.startId != null ? indexOfId(protocol.steps, protocol.startId) : -1;
  const first = protocol.steps.slice(Math.max(at, 0)).find((s) => isCurrentStep(s.type));
  if (!first) return { empty: false, soc: fallbackSoc };
  if (STEP_TYPES[first.type].kind === 'dchg') return { empty: false, soc: 1 };
  const win = first.safety ?? protocol.safety ?? {};
  if (first.safety && !Number.isFinite(win.vLower)) return { empty: true, soc: 0 };
  return { empty: false, soc: fallbackSoc };
}
