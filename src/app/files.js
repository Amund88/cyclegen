// Reading step files from disk and exporting the built protocol.

import { inferStart, cloneProtocol } from '../core/protocol.js';
import { specToProtocol, protocolToSpec, SpecError } from '../agent/spec.js';
import { toAscii } from '../core/format.js';
import { lint, cellMismatch } from '../core/lint.js';
import { simulate } from '../core/simulate.js';
import { readNdax } from '../neware/ndax.js';
import { readNeware, fileToProtocol, exportFiles, describeKeep, noExport, wantsBts8, BTS8_TRIAL } from '../neware/format.js';
import {
  state, B, simCell, snapshotKey, simOptions,
} from './state.js';
import { toast } from './dom.js';
import { replaceProtocol } from './edits.js';

// then(text, name, runs): runs only for an .ndax (the step file as run plus the measured data).
export function readFile(file, then) {
  if (/\.ndax$/i.test(file.name)) {
    file.arrayBuffer().then(readNdax)
      .then(({ stepXml, runs }) => then(stepXml, file.name, runs))
      .catch((err) => toast(`${file.name}: ${err.message}`, 'error'));
    return;
  }
  const reader = new FileReader();
  reader.onload = () => {
    // BTS writes GB2312; other tools (and this one, before it wrote ASCII only) write UTF-8
    // under the same declaration. Valid UTF-8 is almost never GB2312 text, so try it first.
    let text;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(reader.result); } catch {
      try { text = new TextDecoder('gb18030').decode(reader.result); } catch { text = new TextDecoder().decode(reader.result); }
    }
    then(text, file.name);
  };
  reader.readAsArrayBuffer(file);
}

function download(text, name, type = 'application/xml') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// The whole plan as a spec file (the format the library and the command line use): unlike a
// step file it keeps labels, the cell and the start state.
export function savePlan() {
  const p = B.protocol;
  if (!p.steps.length) { toast('Nothing to save yet.', 'error'); return; }
  const text = `${JSON.stringify(protocolToSpec(p, state.cell), null, 2)}\n`;
  try { specToProtocol(JSON.parse(text)); } catch (err) { toast(`Can't save the plan: ${err.message}`, 'error'); return; }
  const name = `${toAscii(p.name || 'protocol').replace(/[^\w.-]+/g, '_')}.json`;
  download(text, name, 'application/json');
  toast(`Saved ${name}. Import opens it again.`);
}
function openPlan(text, name) {
  let spec;
  try { spec = JSON.parse(text); } catch { toast(`${name} is not a plan saved from this app.`, 'error'); return; }
  try {
    const { protocol, cell, notes } = specToProtocol(spec);
    protocol.exportFormat ??= 'bts7'; // as saved, not the draft's
    replaceProtocol(protocol, { cell: { ...state.cell, ...cell } });
    toast(`Opened ${name} (${cell.chemistry} ${cell.capacityAh} Ah). Undo goes back to the previous protocol.${notes.length ? ` ${notes.join(' ')}` : ''}`);
  } catch (err) { toast(`${name}: ${err instanceof SpecError ? err.problems.join(' ') : err.message}`, 'error'); }
}

export function importToBuild(text, name) {
  if (/\.json$/i.test(name)) { openPlan(text, name); return; }
  try {
    const file = readNeware(text);
    const p = fileToProtocol(file, state.cell.capacityAh, name.replace(/\.(xml|ndax)$/i, ''));
    p.start = inferStart(p, state.cell.initialSoc);
    replaceProtocol(p);
    const msg = `Imported ${p.steps.length} step${p.steps.length === 1 ? '' : 's'}; currents converted at ${state.cell.capacityAh} Ah; starts at ${p.start.empty ? '0 V' : `${Math.round(p.start.soc * 100)} % SOC`} (change under Start).`;
    // The amps were turned into C-rates with the Build cell: say so when the file doesn't fit it.
    const mm = cellMismatch(file, state.cell);
    const extra = [...(mm ? [mm.message] : []), ...file.warnings];
    if (extra.length) toast(`${msg} ${extra.join(' ')}`, 'error'); else toast(msg);
  } catch (err) {
    toast(err.message, 'error');
  }
}

export function exportBuild() {
  const p = B.protocol;
  if (!p.steps.length) { toast('Nothing to export yet.', 'error'); return; }
  const refused = noExport(p);
  if (refused) { toast(refused, 'error'); return; }
  // The last background result may predate the latest edit: check what is being exported.
  const cell = simCell('build');
  const opts = simOptions('build');
  const fresh = B.lintedFor === snapshotKey(p, cell, opts);
  const issues = fresh ? B.issues : lint(p, cell, simulate(cloneProtocol(p), cell, opts));
  const errors = issues.filter((x) => x.severity === 'error').length;
  if (errors && !window.confirm(`This protocol has ${errors} error${errors > 1 ? 's' : ''}. Export anyway?`)) return;
  if (wantsBts8(p) && !window.confirm(`${BTS8_TRIAL} Export?`)) return;
  const files = exportFiles(p, state.cell);
  files.forEach((f, k) => setTimeout(() => download(f.xml, f.name), k * 400));
  const labelNote = p.steps.some((x) => x.label) ? ' Step labels are not part of the Neware file.' : '';
  // Settings kept from an imported file that the app neither models nor checks.
  const kept = p.steps.map((x, i) => (describeKeep(x).length ? i + 1 : 0)).filter(Boolean);
  const fileLevel = p.fileMeta?.extraXml ? ' and file-level settings' : '';
  const keptNote = kept.length || fileLevel
    ? ` The file keeps unmodelled settings from the imported file${kept.length ? ` on step${kept.length > 1 ? 's' : ''} ${kept.join(', ')}` : ''}${fileLevel} — check them in BTS.`
    : '';
  // one-file mode only: there each pause is an End step the test stops at
  const stops = p.exportMode === 'split' ? [] : p.steps.map((x, i) => (x.type === 'Pause' && i < p.steps.length - 1 ? i + 1 : 0)).filter(Boolean);
  const stopNote = stops.length ? ` It stops at step${stops.length > 1 ? 's' : ''} ${stops.length > 1 ? `${stops.slice(0, -1).join(', ')} and ${stops[stops.length - 1]}` : stops[0]}; restart it each time from the step after.` : '';
  toast((files.length > 1
    ? `Exported ${files.length} files: ${files.map((f) => f.name).join(', ')} — run them in order.`
    : `Exported ${files[0].name} — currents written in A at ${state.cell.capacityAh} Ah.${stopNote}`) + labelNote + keptNote);
}
