// App state: the protocol being built, the opened file, the cell, view options.
// Persisted to browser storage; loading tolerates old and damaged saves.

import { defaultCell, CHEMISTRIES } from '../core/cell.js';
import { emptyProtocol, STEP_TYPES } from '../core/protocol.js';
import { FORMATION_DEFAULTS, PULSE_DEFAULTS } from '../core/examples.js';

const STORE_KEY = 'cyclegen.v3';
const UNDO_KEY = 'cyclegen.undo';
const UNDO_CHARS = 1e6; // undo steps kept over a reload, newest first, up to this size

export const state = {
  tab: 'build',
  cell: defaultCell('NMC'),
  options: { ignoreSafety: false },
  compress: false,
  showModel: false,
  showFormation: false,
  formation: { ...FORMATION_DEFAULTS },
  showPulse: false,
  pulse: { ...PULSE_DEFAULTS },
  build: {
    protocol: emptyProtocol(), version: 0, selected: new Set(), anchor: null, sim: null, issues: [],
    safetyOpen: null, undo: [], redo: [], lintedFor: null, detailPass: 1, wrapCount: '10',
  },
  inspect: {
    file: null, fileName: '', protocol: null, sim: null, issues: [], selected: new Set(), error: '', detailPass: 1,
    cell: null, // the opened file's own cell (a copy of the Build cell when opened), so inspecting never rescales the Build draft
    restartAfterEnd: false, // simulate past a mid-file End step as if the channel were restarted
  },
};
export const B = state.build;
export const I = state.inspect;
export const viewState = (v) => (v === 'build' ? B : I);

export function cellProblem(c) {
  return [
    [!(c.capacityAh > 0), 'Capacity must be > 0 Ah.'],
    [!(c.vMin < c.vMax), 'Min voltage must be below max voltage.'],
    [!(c.tau > 0), 'τ must be > 0 s.'],
    [!(c.r0 >= 0 && c.r1 >= 0), 'Resistances must be ≥ 0.'],
    [!(c.maxChargeC >= 0 && c.maxDischargeC >= 0), 'Max rates must be ≥ 0.'],
    [!(c.initialSoc >= 0 && c.initialSoc <= 1), 'Start SOC must be 0–100 %.'],
  ].find(([bad]) => bad)?.[1] ?? null;
}

// Saved state comes from an older version or a damaged store: keep what is valid.
function loadCell(raw) {
  const base = defaultCell(CHEMISTRIES[raw?.chemistry] ? raw.chemistry : 'NMC');
  const c = { ...base };
  // the old model defaults, never changed by the user: take the new ones
  const oldModel = raw?.r0 === 0.03 && raw?.r1 === 0.02 && raw?.tau === 120;
  for (const k of Object.keys(base)) {
    if (oldModel && ['r0', 'r1', 'tau'].includes(k)) continue;
    if (typeof raw?.[k] === typeof base[k]) c[k] = raw[k];
  }
  return cellProblem(c) ? base : c;
}
function loadProtocol(raw) {
  const empty = emptyProtocol();
  const p = { ...empty, ...raw };
  if (typeof p.name !== 'string' || !p.name.trim()) p.name = empty.name;
  if (typeof p.remark !== 'string') p.remark = '';
  for (const k of ['safety', 'record']) if (!p[k] || typeof p[k] !== 'object') p[k] = empty[k];
  p.steps = Array.isArray(p.steps)
    ? p.steps.filter((s) => s && typeof s === 'object' && typeof s.id === 'string' && STEP_TYPES[s.type])
    : [];
  return p;
}

// Returns true when a saved protocol was restored.
export function load() {
  try {
    // This tab's own state first: another tab may have saved its plan since.
    let own = null;
    try { own = sessionStorage.getItem(STORE_KEY); } catch { /* not available */ }
    const saved = JSON.parse(own ?? localStorage.getItem(STORE_KEY) ?? 'null');
    try {
      const undo = own ? JSON.parse(sessionStorage.getItem(UNDO_KEY) ?? '[]') : [];
      if (Array.isArray(undo)) B.undo = undo.filter((x) => typeof x === 'string');
    } catch { /* no undo history */ }
    if (saved?.cell) state.cell = loadCell(saved.cell);
    if (saved?.options) state.options = { ...state.options, ...saved.options };
    if (saved?.formation) state.formation = { ...state.formation, ...saved.formation };
    if (saved?.pulse) state.pulse = { ...state.pulse, ...saved.pulse };
    if (saved?.compress) state.compress = true;
    if (saved?.protocol && typeof saved.protocol === 'object') {
      B.protocol = loadProtocol(saved.protocol);
      // older versions kept "starts at 0 V" on the cell; it belongs to the protocol
      if (state.cell.startEmpty && !B.protocol.start) B.protocol.start = { empty: true, soc: 0 };
      state.cell.startEmpty = false;
      return true;
    }
  } catch { /* unreadable storage: start fresh */ }
  return false;
}
export function save() {
  const text = JSON.stringify({
    cell: state.cell, protocol: B.protocol, options: state.options, formation: state.formation, pulse: state.pulse, compress: state.compress,
  });
  try { localStorage.setItem(STORE_KEY, text); } catch { /* storage unavailable */ }
  try {
    sessionStorage.setItem(STORE_KEY, text);
    const keep = [];
    let size = 0;
    for (let k = B.undo.length - 1; k >= 0 && (size += B.undo[k].length) <= UNDO_CHARS; k -= 1) keep.unshift(B.undo[k]);
    sessionStorage.setItem(UNDO_KEY, JSON.stringify(keep));
  } catch {
    // Never leave an older plan behind: it would win over the saved one on a reload.
    try { sessionStorage.removeItem(STORE_KEY); sessionStorage.removeItem(UNDO_KEY); } catch { /* not available */ }
  }
}

// Where the simulated cell starts belongs to the protocol (or opened file), not
// to the cell: a formation starts at 0 V, its part 2 starts charged.
// Each view has its own cell: Build's is state.cell, an opened file has I.cell.
export const cellOf = (v) => (v === 'inspect' && I.cell ? I.cell : state.cell);
export const startOf = (v) => viewState(v).protocol?.start ?? { empty: false, soc: cellOf(v).initialSoc };
export function simCell(v) {
  const st = startOf(v);
  const c = cellOf(v);
  return { ...c, startEmpty: !!st.empty, initialSoc: Number.isFinite(st.soc) ? st.soc : c.initialSoc };
}
// Simulation options per view. In Build a pause (even one read from an End step) is a
// planned stop the user restarts from; in Inspect an End step stops the run unless asked.
export const simOptions = (v) => ({ ...state.options, restartAfterEnd: v === 'build' ? true : !!I.restartAfterEnd });
// What a simulation result was computed for (to tell when it is stale).
export const snapshotKey = (p, c, o) => JSON.stringify([p, c, o]);

// ---- selection ----
export const isRange = (idx) => idx.length > 0 && idx[idx.length - 1] - idx[0] + 1 === idx.length;
export function selIdxOf(v) {
  const S = viewState(v);
  return S.protocol ? S.protocol.steps.map((s, i) => (S.selected.has(s.id) ? i : -1)).filter((i) => i >= 0) : [];
}
export const selectedIndices = () => selIdxOf('build');
export function selectIds(ids, anchor = ids[ids.length - 1] ?? null) {
  B.selected = new Set(ids);
  B.anchor = anchor;
  B.detailPass = 1;
}
