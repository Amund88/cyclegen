// Protocol spec: the JSON format an AI agent (or a person with a text editor) writes
// to describe a protocol. It is stricter than the app's internal model where a
// silent mistake would reach a channel (the cell capacity is required, unknown keys
// and fields a step type doesn't use are refused), and friendlier where it is safe:
// rates as "C/3" or "1.5A", times as "30m", loops point at a step's name, label or
// 1-based number instead of an internal id.
//
// specToProtocol(spec)  -> { protocol, cell, notes }   (throws SpecError listing every problem)
// protocolToSpec(p, cell) -> spec                      (for editing an opened file; lossless)

import { CHEMISTRIES, defaultCell } from '../core/cell.js';
import { STEP_TYPES, STEP_FIELDS, emptyProtocol, newId, inferStart } from '../core/protocol.js';
import { safetyFor } from '../core/examples.js';
import { parseDuration, thousandsComma } from '../core/format.js';
import { parseRate, parsePower } from '../ui/describe.js';

export class SpecError extends Error {
  constructor(problems) {
    super(`Spec has ${problems.length} problem${problems.length > 1 ? 's' : ''}:\n- ${problems.join('\n- ')}`);
    this.problems = problems;
  }
}

// Step types a spec may use. End is implicit (every file ends with one); Unknown only
// comes from an opened file (with its _file data).
export const SPEC_TYPES = ['Rest', 'CC_Chg', 'CC_DChg', 'CV_Chg', 'CV_DChg', 'CCCV_Chg', 'CCCV_DChg', 'CP_Chg', 'CP_DChg', 'Cycle', 'Pause'];
const ALIASES = {
  rest: 'Rest', cc_chg: 'CC_Chg', cc_dchg: 'CC_DChg', cv_chg: 'CV_Chg', cv_dchg: 'CV_DChg',
  cccv_chg: 'CCCV_Chg', cccv_dchg: 'CCCV_DChg', cp_chg: 'CP_Chg', cp_dchg: 'CP_DChg', cycle: 'Cycle', loop: 'Cycle', repeat: 'Cycle', pause: 'Pause',
};

const CELL_KEYS = ['chemistry', 'capacityAh', 'vMax', 'vMin', 'maxChargeC', 'maxDischargeC', 'r0', 'r1', 'tau'];
const TOP_KEYS = ['name', 'remark', 'cell', 'start', 'safety', 'record', 'exportMode', 'exportFormat', 'startStep', 'steps', '_file', '$schema', 'notes', 'basedOn'];
const STEP_COMMON = ['type', 'name', 'label', 'safety', 'record', '_file', 'note'];
const SAFETY_KEYS = ['vUpper', 'vLower', 'cUpper'];
const RECORD_KEYS = ['time', 'volt', 'curr'];

const isObj = (x) => x && typeof x === 'object' && !Array.isArray(x);
const num = (x) => (typeof x === 'number' ? x : typeof x === 'string' && x.trim() !== '' ? Number(x.trim().replace(',', '.')) : NaN);

function parseVolt(x) {
  if (typeof x === 'string') {
    const s = x.trim().toLowerCase().replace(',', '.');
    const m = s.match(/^(-?\d*\.?\d+)\s*(mv|v)?$/);
    if (!m || (m[2] === 'mv' && thousandsComma(x))) return NaN;
    return parseFloat(m[1]) * (m[2] === 'mv' ? 1e-3 : 1);
  }
  return num(x);
}
const finite = (x) => (Number.isFinite(x) ? x : NaN); // 1e999 in JSON reads as Infinity
const parseTime = (x) => finite(typeof x === 'number' ? x : parseDuration(String(x)));
// Added to a "not a current/voltage/…" problem when a comma is the reason.
const commaHint = (x) => (typeof x === 'string' && thousandsComma(x) ? ' A comma before three digits could be a thousands separator: write 1500 or 1.5.' : '');
// Capacity limit as a fraction of nominal: 0.8, "80%", "2.4Ah", "500mAh".
function parseCap(x, capAh) {
  if (typeof x === 'number') return finite(x);
  const s = String(x).trim().toLowerCase().replace(/\s+/g, '').replace(',', '.');
  let m = s.match(/^(\d*\.?\d+)%$/);
  if (m) return parseFloat(m[1]) / 100;
  m = s.match(/^(\d*\.?\d+)(mah|ah)$/);
  if (m && thousandsComma(x)) return NaN;
  if (m) return (parseFloat(m[1]) * (m[2] === 'mah' ? 1e-3 : 1)) / capAh;
  return num(s);
}
function parseSoc(x) {
  if (typeof x === 'number') return x > 1 ? x / 100 : x;
  const s = String(x).trim();
  const m = s.match(/^(\d*\.?\d+)\s*%$/);
  return m ? parseFloat(m[1]) / 100 : num(s);
}

export function specToProtocol(spec) {
  const problems = [];
  const bad = (msg) => problems.push(msg);
  if (!isObj(spec)) throw new SpecError(['The spec must be a JSON object.']);
  for (const k of Object.keys(spec)) if (!TOP_KEYS.includes(k)) bad(`Unknown top-level key "${k}" (allowed: ${TOP_KEYS.filter((x) => !x.startsWith('$') && x !== '_file').join(', ')}).`);

  // ---- cell: capacity is required, because every exported amp depends on it ----
  const c = spec.cell;
  let cell = defaultCell('NMC');
  if (!isObj(c)) bad(`"cell" is required: { "capacityAh": …, "chemistry": ${Object.keys(CHEMISTRIES).map((k) => `"${k}"`).join(' | ')} } (plus vMax/vMin if the window differs).`);
  else {
    for (const k of Object.keys(c)) if (!CELL_KEYS.includes(k)) bad(`cell: unknown key "${k}" (allowed: ${CELL_KEYS.join(', ')}).`);
    const chem = c.chemistry == null ? null : String(c.chemistry).toUpperCase();
    if (chem != null && !CHEMISTRIES[chem]) bad(`cell.chemistry "${c.chemistry}" is not one of ${Object.keys(CHEMISTRIES).join(', ')}.`);
    if (chem == null && !(c.vMax != null && c.vMin != null)) bad('cell: give "chemistry" or both "vMax" and "vMin".');
    cell = defaultCell(CHEMISTRIES[chem] ? chem : 'NMC');
    const capAh = typeof c.capacityAh === 'string' ? parseCap(c.capacityAh, 1) : num(c.capacityAh);
    if (!(capAh > 0)) bad('cell.capacityAh is required and must be > 0 (nominal capacity in Ah; "500mAh" is accepted).' + commaHint(c.capacityAh));
    else cell.capacityAh = capAh;
    for (const k of ['vMax', 'vMin']) {
      if (c[k] == null) continue;
      const v = parseVolt(c[k]);
      if (!Number.isFinite(v)) bad(`cell.${k} must be a voltage.${commaHint(c[k])}`); else cell[k] = v;
    }
    for (const k of ['maxChargeC', 'maxDischargeC']) {
      if (c[k] == null) continue;
      const r = parseRate(c[k], cell.capacityAh);
      if (!(r >= 0)) bad(`cell.${k} must be a C-rate.${commaHint(c[k])}`); else cell[k] = r;
    }
    for (const k of ['r0', 'r1', 'tau']) {
      if (c[k] == null) continue;
      const v = num(c[k]);
      if (!(v >= 0)) bad(`cell.${k} must be a number ≥ 0.`); else cell[k] = v;
    }
    if (!(cell.vMin < cell.vMax)) bad(`cell: vMin (${cell.vMin}) must be below vMax (${cell.vMax}).`);
  }
  const capAh = cell.capacityAh;

  const p = { ...emptyProtocol(), name: 'protocol' };
  if (spec.name != null) p.name = String(spec.name);
  if (spec.notes != null) p.notes = spec.notes; // free text, kept so a save from the app doesn't drop it
  if (spec.basedOn != null) p.basedOn = String(spec.basedOn); // the library file this protocol was made from
  if (spec.remark != null) p.remark = String(spec.remark);
  if (spec.exportMode != null) {
    if (!['one-file', 'split'].includes(spec.exportMode)) bad('exportMode must be "one-file" (pauses become End steps) or "split" (one file per part).');
    else if (spec.exportMode === 'split') p.exportMode = 'split';
  }

  if (spec.exportFormat != null) {
    if (!['bts7', 'bts8'].includes(spec.exportFormat)) bad('exportFormat must be "bts7" (default) or "bts8" (trial).');
    else p.exportFormat = spec.exportFormat;
  }

  const readSafety = (x, where) => {
    if (x === 'auto') return safetyFor(cell);
    if (!isObj(x)) { bad(`${where}: must be "auto" or { vUpper, vLower, cUpper } (null switches one off).`); return null; }
    const out = { vUpper: null, vLower: null, cUpper: null };
    for (const k of Object.keys(x)) if (!SAFETY_KEYS.includes(k)) bad(`${where}: unknown key "${k}" (allowed: ${SAFETY_KEYS.join(', ')}).`);
    for (const k of ['vUpper', 'vLower']) {
      if (x[k] == null) continue;
      const v = parseVolt(x[k]);
      if (!Number.isFinite(v)) bad(`${where}.${k} must be a voltage or null.${commaHint(x[k])}`); else out[k] = v;
    }
    if (x.cUpper != null) {
      const r = parseRate(x.cUpper, capAh);
      if (!(r > 0)) bad(`${where}.cUpper must be a current (C-rate, "C/2", "3A") or null.${commaHint(x.cUpper)}`); else out.cUpper = r;
    }
    return out;
  };
  const readRecord = (x, where) => {
    if (!isObj(x)) { bad(`${where}: must be { time, volt, curr }.`); return null; }
    for (const k of Object.keys(x)) if (!RECORD_KEYS.includes(k)) bad(`${where}: unknown key "${k}" (allowed: ${RECORD_KEYS.join(', ')}).`);
    const out = {};
    for (const k of RECORD_KEYS) if (x[k] === null) out[k] = null; // switched off, not "use the protocol's"
    if (x.time != null) { const t = parseTime(x.time); if (!(t > 0)) bad(`${where}.time must be a duration.${commaHint(x.time)}`); else out.time = t; }
    if (x.volt != null) { const v = parseVolt(x.volt); if (!(v > 0)) bad(`${where}.volt must be a voltage step (e.g. 0.01 or "10mV").${commaHint(x.volt)}`); else out.volt = v; }
    if (x.curr != null) { const r = parseRate(x.curr, capAh); if (!(r > 0)) bad(`${where}.curr must be a current step.${commaHint(x.curr)}`); else out.curr = r; }
    return out;
  };

  // Safety: default is the app's (cell window + 50 mV / − 100 mV). Saying nothing is a
  // choice the app would make too; saying null for a limit switches it off.
  p.safety = spec.safety == null ? safetyFor(cell) : (readSafety(spec.safety, 'safety') ?? p.safety);
  if (spec.record != null) p.record = { ...p.record, ...(readRecord(spec.record, 'record') ?? {}) };

  // ---- steps ----
  if (!Array.isArray(spec.steps) || !spec.steps.length) bad('"steps" must be a non-empty array.');
  const raw = Array.isArray(spec.steps) ? spec.steps : [];
  const steps = [];
  const names = new Map();
  raw.forEach((r, i) => {
    const where = `steps[${i}] (step ${i + 1})`;
    // An unusable step keeps its place, so later step numbers still mean what the spec says.
    const placeholder = () => steps.push({ id: newId(), type: 'Rest', invalid: true });
    if (!isObj(r)) { bad(`${where}: must be an object.`); placeholder(); return; }
    let type = r.type;
    if (typeof type === 'string' && !STEP_TYPES[type]) type = ALIASES[type.toLowerCase().replace(/[\s-]+/g, '_')] ?? type;
    const fromFile = isObj(r._file);
    if (!SPEC_TYPES.includes(type) && !(type === 'Unknown' && fromFile)) {
      bad(`${where}: unknown type "${r.type}" (one of ${SPEC_TYPES.join(', ')}; the final End step is added on export).`);
      if (r.name != null) names.set(String(r.name), i);
      placeholder();
      return;
    }
    const allowed = [...STEP_COMMON, ...STEP_FIELDS[type].map((f) => f.key)];
    for (const k of Object.keys(r)) {
      if (allowed.includes(k)) continue;
      const usedBy = SPEC_TYPES.filter((t) => STEP_FIELDS[t].some((f) => f.key === k));
      bad(`${where}: "${k}" is not a field of ${type}${usedBy.length ? ` (it is used by ${usedBy.join(', ')})` : ''}. ${type} takes: ${allowed.filter((x) => !['type', '_file'].includes(x)).join(', ')}.`);
    }
    const s = { id: newId(), type };
    if (r.name != null) {
      const n = String(r.name);
      if (names.has(n)) bad(`${where}: name "${n}" is already used by step ${names.get(n) + 1}.`);
      names.set(n, i);
    }
    if (r.label != null) s.label = String(r.label);
    if (r.rate != null) {
      const v = parseRate(r.rate, capAh);
      if (!(v > 0)) bad(`${where}: rate "${r.rate}" is not a current (0.5, "C/3", "1.5A", "150mA").${commaHint(r.rate)}`); else s.rate = v;
    }
    if (r.power != null) {
      const v = parsePower(r.power, capAh);
      if (!(v > 0)) bad(`${where}: power "${r.power}" is not a power (watts: 10, "10W", "500mW").${commaHint(r.power)}`); else s.power = v;
    }
    if (r.stopRate != null) {
      const v = parseRate(r.stopRate, capAh);
      if (!(v > 0)) bad(`${where}: stopRate "${r.stopRate}" is not a current.${commaHint(r.stopRate)}`); else s.stopRate = v;
    }
    if (r.volt != null) {
      const v = parseVolt(r.volt);
      if (!Number.isFinite(v)) bad(`${where}: volt "${r.volt}" is not a voltage.${commaHint(r.volt)}`); else s.volt = v;
    }
    if (r.time != null) {
      const v = parseTime(r.time);
      if (!(v > 0)) bad(`${where}: time "${r.time}" is not a duration (seconds, "90s", "30m", "1h30m", "2d", "1:30:00").${commaHint(r.time)}`); else s.time = v;
    }
    if (r.cap != null) {
      const v = parseCap(r.cap, capAh);
      if (!(v > 0)) bad(`${where}: cap "${r.cap}" is not a capacity limit (fraction of nominal like 0.8, "80%", "2.4Ah").${commaHint(r.cap)}`); else s.cap = v;
    }
    if (type === 'Cycle') {
      // An explicit null is a loop not set up yet (a draft saved from the app): allowed here,
      // reported as an error by the checks. Leaving the key out is a slip: refused.
      if (!('count' in r)) bad(`${where}: Cycle needs "count" (runs of the block in total).`);
      else if (r.count !== null) {
        const n = num(r.count);
        if (!(Number.isInteger(n) && n >= 1)) bad(`${where}: count must be a whole number ≥ 1.`); else s.count = n;
      }
      if (!('target' in r)) bad(`${where}: Cycle needs "target": the first step of the block (its name, label or 1-based step number).`);
      s.target = r.target ?? null; // resolved below, once every step has an id
    }
    if (r.safety != null) { const sf = readSafety(r.safety, `${where}.safety`); if (sf) s.safety = sf; }
    if (r.record != null) { const rc = readRecord(r.record, `${where}.record`); if (rc) s.record = { ...p.record, ...rc }; }
    if (fromFile) {
      for (const [k, v] of Object.entries(r._file)) {
        if (['keep', 'code', 'rawLimit', 'fromEnd'].includes(k)) s[k] = structuredClone(v);
        else bad(`${where}._file: unknown key "${k}" (it only carries data from an opened file: keep, code, rawLimit, fromEnd).`);
      }
    }
    if (r.name != null) s.name = String(r.name);
    steps.push(s);
  });

  // Steps refer to each other (loops, start step) by name, label or 1-based number.
  const resolve = (ref, i, what) => {
    if (typeof ref === 'number' || (typeof ref === 'string' && /^\d+$/.test(ref.trim()))) {
      const k = Number(ref) - 1;
      // A name or label made of digits, written as text: it may mean that step instead.
      const alias = typeof ref !== 'string' ? [] : raw.map((x, j) => (isObj(x) && [x.name, x.label].some((t) => t != null && String(t).trim() === ref.trim()) ? j : -1)).filter((j) => j >= 0 && j !== k);
      if (alias.length) { bad(`${what}: "${ref}" is the name or label of step ${alias.map((j) => j + 1).join(', ')}, but also means step ${k + 1}. Give the step a name that isn't a number.`); return -1; }
      if (Number.isInteger(k) && k >= 0 && k < steps.length) return k;
      bad(`${what}: step number ${ref} does not exist (there are ${steps.length} steps).`);
      return -1;
    }
    const key = String(ref);
    if (names.has(key)) return names.get(key);
    const byLabel = steps.map((s, k) => (s.label === key ? k : -1)).filter((k) => k >= 0);
    if (byLabel.length === 1) return byLabel[0];
    if (byLabel.length > 1) bad(`${what}: label "${key}" is on steps ${byLabel.map((k) => k + 1).join(', ')} — give the step a unique "name" and point at that.`);
    else bad(`${what}: no step is named or labelled "${key}".`);
    return -1;
  };
  steps.forEach((s, i) => {
    if (s.type !== 'Cycle' || s.target == null) return;
    const k = resolve(s.target, i, `steps[${i}] (step ${i + 1}) target`);
    if (k >= 0 && k >= i) bad(`steps[${i}] (step ${i + 1}): target step ${k + 1} must come before the loop step.`);
    s.target = k >= 0 ? steps[k].id : null;
  });
  if (spec.startStep != null) {
    const k = resolve(spec.startStep, -1, 'startStep');
    if (k >= 0) p.startId = steps[k].id;
  }

  if (isObj(spec._file)) {
    if (spec._file.fileMeta) p.fileMeta = structuredClone(spec._file.fileMeta);
    if (spec._file.creator != null) p.creator = String(spec._file.creator);
    if (spec._file.startId === 'missing-start') p.startId = 'missing-start';
  }

  // Start state: where the simulated cell begins.
  const notes = [];
  p.steps = steps.map(({ name, ...s }) => s);
  if (spec.start != null) {
    const st = spec.start;
    if (!isObj(st)) bad('start must be { "soc": 0.3 } or { "soc": "30%" } or { "empty": true } (fresh cell at 0 V).');
    else {
      for (const k of Object.keys(st)) if (!['soc', 'empty'].includes(k)) bad(`start: unknown key "${k}" (soc, empty).`);
      if (st.empty) p.start = { empty: true, soc: 0 };
      else {
        const soc = parseSoc(st.soc);
        if (!(soc >= 0 && soc <= 1)) bad('start.soc must be 0–1 or "0–100%".'); else p.start = { empty: false, soc };
      }
    }
  } else if (steps.length) {
    p.start = inferStart(p, cell.initialSoc);
    const fromStep = p.steps.some((s) => STEP_TYPES[s.type]?.kind === 'chg' || STEP_TYPES[s.type]?.kind === 'dchg');
    notes.push(`No "start" given: assumed ${p.start.empty ? 'a fresh cell at 0 V' : `${Math.round(p.start.soc * 100)} % SOC`} (${fromStep ? 'from the first current step' : 'no current step to go by'}).`);
  }

  if (problems.length) throw new SpecError(problems);
  return { protocol: p, cell, notes };
}

// ---- protocol -> spec (for an opened file, so the agent can edit it and export it again) ----

const r9 = (x) => +x.toPrecision(9);
export function protocolToSpec(protocol, cell) {
  const steps = protocol.steps;
  const targeted = new Set(steps.filter((s) => s.type === 'Cycle').map((s) => s.target));
  if (protocol.startId) targeted.add(protocol.startId);
  const nameOf = new Map();
  steps.forEach((s, i) => { if (targeted.has(s.id)) nameOf.set(s.id, `step${i + 1}`); });
  // A current limit or record condition of 0 in an opened file is off, as the writer treats it.
  const safetyOut = (sf) => ({ vUpper: sf?.vUpper ?? null, vLower: sf?.vLower ?? null, cUpper: sf?.cUpper > 0 ? sf.cUpper : null });
  const recordOut = (rec) => Object.fromEntries(Object.entries(rec ?? {}).map(([k, v]) => [k, v > 0 ? v : null]));
  const out = {
    name: protocol.name,
    ...(protocol.remark ? { remark: protocol.remark } : {}),
    cell: {
      chemistry: cell.chemistry, capacityAh: cell.capacityAh, vMax: cell.vMax, vMin: cell.vMin,
      maxChargeC: cell.maxChargeC, maxDischargeC: cell.maxDischargeC, r0: cell.r0, r1: cell.r1, tau: cell.tau,
    },
    ...(protocol.basedOn ? { basedOn: protocol.basedOn } : {}),
    ...(protocol.notes != null ? { notes: protocol.notes } : {}),
    ...(protocol.start ? { start: protocol.start.empty ? { empty: true } : { soc: r9(protocol.start.soc) } } : {}),
    safety: safetyOut(protocol.safety),
    record: recordOut(protocol.record),
    ...(protocol.exportMode === 'split' ? { exportMode: 'split' } : {}),
    ...(protocol.exportFormat ? { exportFormat: protocol.exportFormat } : {}),
    ...(protocol.startId && nameOf.has(protocol.startId) ? { startStep: nameOf.get(protocol.startId) } : {}),
    steps: steps.map((s) => {
      const o = { type: s.type };
      if (nameOf.has(s.id)) o.name = nameOf.get(s.id);
      if (s.label) o.label = s.label;
      for (const f of STEP_FIELDS[s.type] ?? []) {
        const v = s[f.key];
        if (f.key === 'target') { o.target = nameOf.get(v) ?? null; continue; }
        if (f.key === 'count') { o.count = Number.isFinite(v) ? v : null; continue; }
        // unset in the app (empty, 0 for a current/time/capacity): leave it out, as the writer does
        if (v == null || !Number.isFinite(v) || (f.key !== 'volt' && v <= 0)) continue;
        if (f.key === 'power') o.power = r9(v * cell.capacityAh); // the spec holds watts
        else o[f.key] = typeof v === 'number' ? r9(v) : v;
      }
      if (s.safety) o.safety = safetyOut(s.safety);
      if (s.record) o.record = recordOut(s.record);
      // Everything the spec doesn't express (raw file data, Unknown step codes, an End read as a pause).
      const file = {};
      for (const k of ['keep', 'code', 'rawLimit', 'fromEnd']) if (s[k] !== undefined) file[k] = s[k];
      if (Object.keys(file).length) o._file = file;
      return o;
    }),
  };
  const fileTop = {};
  if (protocol.fileMeta) fileTop.fileMeta = protocol.fileMeta;
  if (protocol.creator) fileTop.creator = protocol.creator;
  if (protocol.startId === 'missing-start') fileTop.startId = 'missing-start';
  if (Object.keys(fileTop).length) out._file = fileTop;
  return out;
}
