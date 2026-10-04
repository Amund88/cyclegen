// CycleGen: build a Neware step file on a time axis, or inspect one.
//   app/state.js       state, persistence, selection helpers
//   app/dom.js         page skeleton, toast, focus-preserving redraw
//   app/render.js      drawing the app from state
//   app/selection.js   picking steps from charts and notes
//   app/simulation.js  background simulation, opening files in Inspect
//   app/edits.js       protocol and cell changes, undo
//   app/files.js       import / export
//   app/formation.js   formation template panel
//   app/events.js      event wiring

import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/500.css';
import '@fontsource/ibm-plex-sans/600.css';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';
import './style.css';

import { EXAMPLES } from './core/examples.js';
import { TimeChart } from './ui/chart.js';
import { state, B, load } from './app/state.js';
import { $, charts, buildLayout } from './app/dom.js';
import { render, renderRunInfo } from './app/render.js';
import { pickStep } from './app/selection.js';
import { simulateBuild } from './app/simulation.js';
import { wireEvents } from './app/events.js';

buildLayout($('#app'));
for (const v of ['build', 'inspect']) {
  charts[v] = {
    run: new TimeChart($(`#run-${v}`), {
      fitY: 'all', vH: 150, cH: 64,
      onPick: (idx, ex) => pickStep(v, idx, ex?.pass, { scroll: false }),
      onView: () => renderRunInfo(v), // keep the run-info line in sync with zoom/pan
    }),
    detail: new TimeChart($(`#detail-${v}`), { interactive: false, fitY: 'view', vH: 150, cH: 64 }),
  };
}
wireEvents();

if (!load()) B.protocol = EXAMPLES.formation.build(state.cell);
render();
simulateBuild();
