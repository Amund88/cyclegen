// Background simulation of the built protocol and of the opened file, and opening files.

import { inferStart, cloneProtocol } from '../core/protocol.js';
import { lint, cellMismatch } from '../core/lint.js';
import { readNeware, fileToProtocol } from '../neware/format.js';
import { createRunner } from '../runner.js';
import {
  state, B, I, simCell, snapshotKey, simOptions,
} from './state.js';
import { preserveEdit, charts, released } from './dom.js';
import { render, rerender } from './render.js';
import { pickIssue } from './selection.js';

const runBuild = createRunner();
const runInspect = createRunner();
let simTimer = null;
let simGen = 0;

export function simulateBuild() {
  clearTimeout(simTimer);
  simTimer = setTimeout(async () => {
    const gen = ++simGen; // a newer request (even an empty one) supersedes this one
    const protocol = cloneProtocol(B.protocol);
    const cell = simCell('build');
    const options = simOptions('build');
    let sim = null;
    let issues;
    if (protocol.steps.length) {
      try {
        sim = await runBuild(protocol, cell, options);
        if (gen !== simGen) return;
        issues = lint(protocol, cell, sim);
      } catch (err) {
        if (gen !== simGen) return;
        issues = [{ severity: 'error', code: 'sim-failed', message: `Simulation failed: ${err.message}` }];
      }
    } else issues = lint(protocol, cell, null);
    await released();
    if (gen !== simGen) return;
    B.sim = sim;
    B.issues = issues;
    B.lintedFor = snapshotKey(protocol, cell, options);
    preserveEdit(render);
  }, 60);
}

let inspectGen = 0;
export async function simulateInspect() {
  const gen = ++inspectGen;
  I.sim = null;
  I.issues = [];
  rerender();
  try {
    const cell = simCell('inspect');
    const sim = await runInspect(cloneProtocol(I.protocol), cell, simOptions('inspect'));
    await released();
    if (gen !== inspectGen) return;
    I.sim = sim;
    // how a name would be written on export doesn't matter for a file being read
    const mismatch = cellMismatch(I.file, cell);
    I.issues = [...(mismatch ? [mismatch] : []), ...lint(I.protocol, cell, sim).filter((x) => x.code !== 'non-ascii')];
  } catch (err) {
    if (gen !== inspectGen) return;
    I.issues = [{ severity: 'error', code: 'sim-failed', message: `Simulation failed: ${err.message}` }];
  }
  preserveEdit(render);
}

// The opened file read again, e.g. after a capacity change (currents are in C).
export function reinterpretInspect() {
  const start = I.protocol?.start;
  // Re-reading gives the steps new ids: keep the selection by position.
  const selected = (I.protocol?.steps ?? []).map((s, i) => (I.selected.has(s.id) ? i : -1)).filter((i) => i >= 0);
  I.protocol = fileToProtocol(I.file, I.cell.capacityAh, I.fileName.replace(/\.(xml|ndax)$/i, ''));
  I.protocol.start = start ?? inferStart(I.protocol, I.cell.initialSoc);
  I.selected = new Set(selected.map((i) => I.protocol.steps[i]?.id).filter(Boolean));
  simulateInspect();
}

export function openFileText(text, name, runs = null) {
  try {
    const file = readNeware(text);
    I.file = file;
    I.fileName = name;
    I.runs = runs; // measured step runs, from an .ndax
    I.planOn = false;
    I.planFor = null;
    I.error = '';
    I.selected = new Set();
    I.detailPass = 1;
    // The Inspect cell starts as a copy of the Build cell, then stays the opened files' own.
    if (!I.cell) I.cell = { ...state.cell };
    I.restartAfterEnd = false;
    I.protocol = fileToProtocol(file, I.cell.capacityAh, name.replace(/\.(xml|ndax)$/i, ''));
    I.protocol.start = inferStart(I.protocol, I.cell.initialSoc);
    I.startGuessed = true;
    charts.inspect.run.fitNextRun(); // a different file: don't keep the old zoom
    // Pre-select the first step with an error so the zoom shows something useful.
    simulateInspect().then(() => {
      const first = I.issues.find((x) => x.severity === 'error' && x.stepIndex != null) ?? I.issues.find((x) => x.stepIndex != null);
      if (first && !I.selected.size) pickIssue('inspect', first);
    });
  } catch (err) {
    I.error = `${name}: ${err.message}`;
    rerender();
  }
}
