// Cell model: nominal capacity, voltage window, and a simple equivalent circuit
// (OCV(SOC) + R0 + one RC pair) used to simulate a protocol in time.
// Resistances are expressed in volts per C (overpotential at 1C), so the model
// scales with cell size the same way currents do.

// OCV tables: [soc (0..1), volts]. Typical shapes, not a specific cell. Each
// table spans the chemistry's default window; ocv() rescales it to the cell's
// own vMin..vMax so that 0-100 % SOC means "nominal capacity between the limits".
export const CHEMISTRIES = {
  NMC: {
    label: 'NMC / graphite',
    vMax: 4.2, vMin: 2.5,
    ocv: [[0, 2.5], [0.02, 3.3], [0.05, 3.45], [0.1, 3.55], [0.2, 3.62], [0.3, 3.66], [0.4, 3.71],
      [0.5, 3.77], [0.6, 3.84], [0.7, 3.92], [0.8, 4.0], [0.9, 4.08], [0.95, 4.13], [1, 4.2]],
  },
  NCA: {
    label: 'NCA / graphite',
    vMax: 4.2, vMin: 2.7,
    ocv: [[0, 2.7], [0.03, 3.3], [0.1, 3.47], [0.2, 3.56], [0.4, 3.66], [0.6, 3.8],
      [0.8, 3.97], [0.9, 4.06], [0.95, 4.12], [1, 4.2]],
  },
  LFP: {
    label: 'LFP / graphite',
    vMax: 3.65, vMin: 2.5,
    ocv: [[0, 2.5], [0.02, 2.95], [0.05, 3.15], [0.1, 3.22], [0.2, 3.26], [0.3, 3.28], [0.5, 3.3],
      [0.7, 3.32], [0.9, 3.34], [0.95, 3.38], [0.98, 3.48], [1, 3.65]],
  },
  LCO: {
    label: 'LCO / graphite',
    vMax: 4.35, vMin: 3.0,
    ocv: [[0, 3.0], [0.03, 3.5], [0.1, 3.68], [0.2, 3.75], [0.4, 3.85], [0.6, 3.97],
      [0.8, 4.1], [0.95, 4.27], [1, 4.35]],
  },
  LTO: {
    label: 'NMC / LTO',
    vMax: 2.8, vMin: 1.5,
    ocv: [[0, 1.5], [0.05, 2.1], [0.1, 2.2], [0.5, 2.3], [0.9, 2.4], [0.95, 2.55], [1, 2.8]],
  },
  // Sodium-ion with a vanadium phosphate cathode. Computed from the electrode curves of
  // Chayambuka et al., Electrochim. Acta 404 (2022) 139764, as published in PyBaMM (BSD-3),
  // from the paper's charged state down to 2.0 V; the last 2 % are drawn up to 4.2 V.
  // Layered-oxide sodium-ion cells have another shape and window: not covered.
  NVPF: {
    label: 'Na-ion: NVPF / hard carbon',
    vMax: 4.2, vMin: 2.0,
    ocv: [[0, 2.0], [0.02, 2.22], [0.05, 2.31], [0.1, 2.75], [0.15, 2.98], [0.2, 3.16], [0.3, 3.39], [0.4, 3.54],
      [0.5, 3.6], [0.6, 4.06], [0.7, 4.09], [0.8, 4.1], [0.9, 4.12], [0.98, 4.13], [1, 4.2]],
  },
};

export function defaultCell(chemistry = 'NMC') {
  const chem = CHEMISTRIES[chemistry];
  return {
    chemistry,
    capacityAh: 3.0,
    vMax: chem.vMax,
    vMin: chem.vMin,
    maxChargeC: 1,
    maxDischargeC: 2,
    initialSoc: 0.3,
    startEmpty: false, // fresh, unformed cell at 0 V (overrides initialSoc)
    // ~50 mΩ in total for a 3 Ah cell: a C/2 CC-CV spends ~20 min in CV, a 1C one ~35 min
    r0: 0.05,   // V per C, instantaneous
    r1: 0.10,   // V per C, polarisation (diffusion)
    tau: 900,   // s, polarisation time constant
  };
}

// Overcharge/overdischarge beyond the table is extrapolated steeply so an
// unreachable cutoff shows up as a runaway rather than an infinite step.
const OVER_SLOPE = 3;    // V per unit SOC above 100 %
const UNDER_SLOPE = 10;  // V per unit SOC below 0 V (cell reversal)

// A fresh cell sits at ~0 V. Getting it from 0 V up to vMin takes only a
// little charge (first SEI growth), modelled as this much of nominal capacity.
export const FRESH_SOC = -0.02;
export const startSoc = (cell) => (cell.startEmpty ? FRESH_SOC : cell.initialSoc);

// OCV as a function of SOC for one cell. The table is resampled once onto a dense
// grid (every table breakpoint lies on it, so the curve is the same piecewise-linear
// one) and rescaled to the cell's window, so the simulator's inner loop is an index
// and a lerp instead of a search.
const GRID = 1000;
let last = null; // { chemistry, vMin, vMax, fn } of the last cell asked for
export function ocvFor(cell) {
  if (last && last.chemistry === cell.chemistry && last.vMin === cell.vMin && last.vMax === cell.vMax) return last.fn;
  const table = CHEMISTRIES[cell.chemistry]?.ocv ?? CHEMISTRIES.NMC.ocv;
  const tMin = table[0][1];
  const tMax = table[table.length - 1][1];
  const { vMin, vMax } = cell;
  const dense = new Float64Array(GRID + 1);
  let j = 0;
  for (let k = 0; k <= GRID; k += 1) {
    const soc = k / GRID;
    while (j < table.length - 2 && table[j + 1][0] <= soc) j += 1;
    const [s0, v0] = table[j];
    const [s1, v1] = table[j + 1];
    const raw = v0 + ((soc - s0) / (s1 - s0)) * (v1 - v0);
    dense[k] = vMin + ((raw - tMin) / (tMax - tMin)) * (vMax - vMin);
  }
  const fn = (soc) => {
    if (soc >= 1) return vMax + (soc - 1) * OVER_SLOPE;
    if (soc <= 0) {
      if (soc >= FRESH_SOC) return vMin * (1 - soc / FRESH_SOC); // 0 V at FRESH_SOC → vMin at 0
      return (soc - FRESH_SOC) * UNDER_SLOPE;
    }
    const x = soc * GRID;
    const k = Math.floor(x);
    return dense[k] + (x - k) * (dense[k + 1] - dense[k]);
  };
  last = { chemistry: cell.chemistry, vMin, vMax, fn };
  return fn;
}

export function ocv(cell, soc) {
  return ocvFor(cell)(soc);
}

export function ocvSlope(cell, soc) {
  const f = ocvFor(cell);
  const h = 1e-3;
  return (f(soc + h) - f(soc - h)) / (2 * h);
}
