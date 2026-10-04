// Selecting a step from a chart click, a table row in Inspect, or a note.

import { state, B, viewState, save } from './state.js';
import { charts, preserveEdit } from './dom.js';
import { render } from './render.js';

export function pickStep(v, idx, pass = null, { scroll = true } = {}) {
  const S = viewState(v);
  const step = S.protocol?.steps[idx];
  if (!step) return;
  S.selected = new Set([step.id]);
  if (v === 'build') B.anchor = step.id;
  S.detailPass = pass ?? 1;
  preserveEdit(render);
  // not from a chart click: scrolling the table row into view would move the chart under the pointer
  if (scroll) document.querySelector(`#table-${v} tr[data-id="${step.id}"]`)?.scrollIntoView({ block: 'nearest' });
}

// Jump to a note: select its step, and zoom the run chart to the run where it happens.
export function pickIssue(v, iss) {
  const S = viewState(v);
  if (iss.stepIndex == null) return;
  let pass = 1;
  if (Number.isFinite(iss.t) && S.sim) {
    const runs = S.sim.execs.filter((e) => e.stepIndex === iss.stepIndex);
    const k = runs.findIndex((e) => iss.t >= e.t0 - 1e-6 && iss.t <= e.t1 + 1e-6);
    if (k >= 0) pass = k + 1;
    const ex = runs[pass - 1];
    if (ex) {
      let t0 = ex.t0;
      let t1 = ex.t1;
      if (state.compress && S.compressed) {
        // in the compressed view, zoom to where that run is drawn; if it was cut out, show the full run
        const a = S.compressed.mapT(t0);
        const b = S.compressed.mapT(t1);
        if (a == null || b == null) { state.compress = false; save(); render(); } else { t0 = a; t1 = b; }
      }
      const span = Math.max(t1 - t0, 600);
      charts[v].run.zoomTo(t0 - span * 0.6, t1 + span * 0.6);
    }
  }
  pickStep(v, iss.stepIndex, pass);
}
