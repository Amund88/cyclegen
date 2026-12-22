#!/usr/bin/env node
// CycleGen headless: the app's protocol model, simulator, checks and Neware writer
// behind a command line, so an AI agent (or a script) can build, check, plot and
// export a protocol without the browser. Same code as the app (src/core, src/neware).
//
//   node tools/cyclegen.mjs <command> [args]      (or: npm run cyclegen -- <command> …)
//
// Commands (input is a protocol spec .json, or a Neware step file .xml):
//   check   <in>              simulate + check; text report (--json for JSON)
//   plot    <in> [-o f.html]  self-contained HTML report with the V/I plot (--svg: plot only)
//   export  <spec.json> [-o dir] [--force] [--bts8]   write the Neware .xml file(s); refuses on errors.
//                              BTS 7 format, or BTS 8 on trial with --bts8
//   inspect <file.xml> --capacity <Ah> [--chemistry X] [-o spec.json]
//                              read a step file: report + a spec that exports it back unchanged
//   compare <data.ndax> [plan.json|plan.xml]   did the tester do what its step file says, and is
//                              that step file the plan? (--json; --capacity Ah adds simulated times)
//   formation [--capacity Ah] [--chemistry X] [--set key=value …] [-o spec.json]
//                              the app's formation builder (see FORMATION_DEFAULTS)
//   pulse [--capacity Ah] [--chemistry X] [--set key=value …] [-o spec.json]
//                              pulse resistance test at several SOCs (see PULSE_DEFAULTS)
//   example <name> --capacity Ah [--chemistry X] [-o spec.json]   formationCycling | cycleLife | …
//   help
//
// Cell options for .xml input (the file holds amps, the checks need the cell):
//   --capacity <Ah> (required)  --chemistry NMC|NCA|LFP|LCO|LTO|NVPF  --vmax <V>  --vmin <V>
// Run options: --restart-after-end (simulate past a mid-file End), --ignore-safety
//   (keep running after a safety trip), --full | --compressed (plot time axis).
// Exit codes: 0 ok · 1 bad input · 2 check found errors, or compare found differences · 3 export refused.

import fs from 'node:fs';
import path from 'node:path';
import { specToProtocol, protocolToSpec, SpecError } from '../src/agent/spec.js';
import { analyze, reportText } from '../src/agent/report.js';
import { plotSvg, reportHtml } from '../src/agent/plot.js';
import { readNeware, fileToProtocol, exportFiles, protocolAsFiles, describeKeep, isBts8, noExport, wantsBts8, BTS8_NO_EXPORT, BTS8_TRIAL } from '../src/neware/format.js';
import { readNdax } from '../src/neware/ndax.js';
import { compareRuns, comparePlans, compareToPlans } from '../src/core/compare.js';
import { compareText } from '../src/ui/compare.js';
import { inferStart } from '../src/core/protocol.js';
import { defaultCell, CHEMISTRIES } from '../src/core/cell.js';
import { buildFormation, formationProblem, buildPulse, pulseProblem, EXAMPLES, FORMATION_DEFAULTS, PULSE_DEFAULTS } from '../src/core/examples.js';

const argv = process.argv.slice(2);
const cmd = argv[0];
const pos = [];
const flags = {};
const multi = { set: [] };
for (let k = 1; k < argv.length; k += 1) {
  const a = argv[k];
  if (a === '-o') { flags.o = argv[++k]; continue; }
  if (a.startsWith('--')) {
    const [key, inline] = a.slice(2).split(/=(.*)/s);
    const takesValue = ['capacity', 'chemistry', 'vmax', 'vmin', 'set', 'width'].includes(key);
    const val = takesValue ? (inline ?? argv[++k]) : true;
    if (key === 'set') multi.set.push(val); else flags[key] = val;
    continue;
  }
  pos.push(a);
}

const out = (s) => process.stdout.write(`${s}\n`);
function fail(msg, code = 1) {
  if (flags.json) process.stdout.write(`${JSON.stringify({ ok: false, error: msg })}\n`);
  else process.stderr.write(`${msg}\n`);
  process.exit(code);
}

function decode(buf) {
  // BTS writes GB2312; other tools write UTF-8 under the same declaration.
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch {
    try { return new TextDecoder('gb18030').decode(buf); } catch { return new TextDecoder().decode(buf); }
  }
}

function cellFromFlags({ required }) {
  const chem = flags.chemistry ? String(flags.chemistry).toUpperCase() : 'NMC';
  if (!CHEMISTRIES[chem]) fail(`--chemistry must be one of ${Object.keys(CHEMISTRIES).join(', ')}.`);
  const cell = defaultCell(chem);
  if (flags.capacity == null) {
    if (required) fail('--capacity <Ah> is required: the file stores amps, and C-rates and checks depend on the nominal capacity.');
  } else {
    const c = Number(String(flags.capacity).replace(',', '.'));
    if (!(c > 0)) fail('--capacity must be > 0 (Ah).');
    cell.capacityAh = c;
  }
  if (flags.vmax != null) cell.vMax = Number(flags.vmax);
  if (flags.vmin != null) cell.vMin = Number(flags.vmin);
  if (!(cell.vMin < cell.vMax)) fail('--vmin must be below --vmax.');
  return cell;
}

// Load an input: { protocol, cell, mode, file, notes, warnings }
function load(input) {
  if (!input) fail('Missing input file.');
  if (!fs.existsSync(input)) fail(`No such file: ${input}`);
  const ext = path.extname(input).toLowerCase();
  if (ext === '.xml') {
    const cell = cellFromFlags({ required: true });
    let file;
    try { file = readNeware(decode(fs.readFileSync(input))); } catch (err) { fail(`Not a readable Neware step file: ${err.message}`); }
    const protocol = fileToProtocol(file, cell.capacityAh, path.basename(input).replace(/\.xml$/i, ''));
    protocol.start = inferStart(protocol, cell.initialSoc);
    return { protocol, cell, mode: 'inspect', file, notes: [], warnings: file.warnings };
  }
  let spec;
  try { spec = JSON.parse(fs.readFileSync(input, 'utf8')); } catch (err) { fail(`${input} is not valid JSON: ${err.message}`); }
  try {
    const { protocol, cell, notes } = specToProtocol(spec);
    return { protocol, cell, mode: 'build', file: null, notes, warnings: [] };
  } catch (err) {
    if (err instanceof SpecError) {
      if (flags.json) { out(JSON.stringify({ ok: false, problems: err.problems }, null, 1)); process.exit(1); }
      fail(err.message);
    }
    throw err;
  }
}

function run(loaded) {
  return analyze(loaded.protocol, loaded.cell, {
    mode: loaded.mode, file: loaded.file,
    restartAfterEnd: !!flags['restart-after-end'], ignoreSafety: !!flags['ignore-safety'],
  });
}

function writeOut(file, text) {
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  fs.writeFileSync(file, text);
}

function specJson(protocol, cell) {
  return `${JSON.stringify(protocolToSpec(protocol, cell), null, 2)}\n`;
}

const commands = {
  check() {
    const l = load(pos[0]);
    const a = run(l);
    if (flags.json) out(JSON.stringify({ ok: a.report.counts.error === 0, notes: l.notes, fileWarnings: l.warnings, report: a.report }, null, 1));
    else {
      for (const n of [...l.notes, ...l.warnings]) out(`Note: ${n}`);
      out(reportText(a.report));
    }
    process.exit(a.report.counts.error ? 2 : 0);
  },

  plot() {
    const l = load(pos[0]);
    const a = run(l);
    const compress = flags.full ? false : flags.compressed ? true : 'auto';
    const svg = plotSvg(a.sim, l.protocol, a.cell, a.issues, { width: Number(flags.width) || 1100, compress });
    const target = flags.o ?? `${pos[0].replace(/\.(json|xml)$/i, '')}${flags.svg ? '.svg' : '.html'}`;
    writeOut(target, flags.svg ? svg : reportHtml(a.report, svg));
    if (flags.json) out(JSON.stringify({ ok: true, file: path.resolve(target), counts: a.report.counts, run: a.report.run }));
    else out(`Wrote ${path.resolve(target)} (${a.report.run?.duration ?? 'no run'}, ${a.report.counts.error} errors, ${a.report.counts.warn} warnings).`);
  },

  export() {
    const l = load(pos[0]);
    if (flags.bts8) l.protocol.exportFormat = 'bts8';
    const refused = noExport(l.protocol);
    if (refused) fail(refused, 3); // --force doesn't change this
    const a = run(l);
    const errors = a.report.counts.error;
    if (errors && !flags.force) {
      const list = a.report.issues.filter((x) => x.severity === 'error').map((x) => `  - ${x.step ? `step ${x.step}: ` : ''}${x.message}`).join('\n');
      fail(`Export refused: the protocol has ${errors} error${errors > 1 ? 's' : ''}:\n${list}\nFix them, or pass --force if the user has decided to export anyway.`, 3);
    }
    let files = exportFiles(l.protocol, l.cell);
    const dir = flags.o ?? path.dirname(pos[0]);
    // A spec made from a step file has that file's name: never replace the original.
    const clash = l.protocol.fileMeta ? files.filter((f) => { const p = path.resolve(dir, f.name); return fs.existsSync(p) && decode(fs.readFileSync(p)) !== f.xml; }) : [];
    if (clash.length) files = files.map((f) => ({ ...f, name: f.name.replace(/\.xml$/, '_edited.xml') }));
    fs.mkdirSync(dir, { recursive: true });
    const written = files.map((f) => { const p = path.resolve(dir, f.name); fs.writeFileSync(p, f.xml); return p; });
    const p = l.protocol;
    const notes = [];
    if (clash.length) notes.push(`${clash.map((f) => f.name).join(', ')} already exists and was left as it is; the new file is named _edited.`);
    notes.push(`Currents are written in A for a ${l.cell.capacityAh} Ah cell.`);
    if (wantsBts8(l.protocol)) notes.push(BTS8_TRIAL);
    if (files.length > 1) notes.push(`${files.length} files: run them in order on the same channel.`);
    const stops = p.exportMode === 'split' ? [] : p.steps.map((x, i) => (x.type === 'Pause' && i < p.steps.length - 1 ? i + 1 : 0)).filter(Boolean);
    if (stops.length) notes.push(`The test stops at step${stops.length > 1 ? 's' : ''} ${stops.join(', ')} (End step for the off-tester pause); restart it from the step after.`);
    if (p.steps.some((x) => x.label)) notes.push('Step labels are not part of the Neware file.');
    const kept = p.steps.map((x, i) => (describeKeep(x).length ? i + 1 : 0)).filter(Boolean);
    if (kept.length || p.fileMeta?.extraXml) notes.push(`Settings kept from the imported file that are not simulated or checked${kept.length ? ` (steps ${kept.join(', ')})` : ''} — check them in BTS.`);
    if (errors) notes.push(`Exported with ${errors} error${errors > 1 ? 's' : ''} (--force).`);
    notes.push('Review currents, cutoffs, safety limits and end conditions in BTS before starting the test.');
    if (flags.json) out(JSON.stringify({ ok: true, files: written, counts: a.report.counts, notes }, null, 1));
    else { for (const w of written) out(`Wrote ${w}`); for (const n of notes) out(`Note: ${n}`); }
  },

  inspect() {
    if (!pos[0] || path.extname(pos[0]).toLowerCase() !== '.xml') fail('inspect takes a Neware step file (.xml).');
    const l = load(pos[0]);
    const a = run(l);
    const target = flags.o ?? pos[0].replace(/\.xml$/i, '.spec.json');
    writeOut(target, specJson(l.protocol, l.cell));
    if (flags.json) out(JSON.stringify({ ok: true, spec: path.resolve(target), fileWarnings: l.warnings, report: a.report }, null, 1));
    else {
      for (const w of l.warnings) out(`File: ${w}`);
      out(reportText(a.report));
      out(isBts8(l.protocol.fileMeta)
        ? `\nSpec written to ${path.resolve(target)}. ${BTS8_NO_EXPORT}`
        : `\nSpec written to ${path.resolve(target)} — edit it and run export to write the file back (data the spec doesn't model is kept under "_file").`);
    }
  },

  async compare() {
    const [data, plan] = pos;
    if (!data || path.extname(data).toLowerCase() !== '.ndax') fail('compare takes measured data (.ndax), and optionally the planned protocol (.json or .xml).');
    if (!fs.existsSync(data)) fail(`No such file: ${data}`);
    let file;
    let runs;
    try {
      const d = await readNdax(fs.readFileSync(data));
      runs = d.runs;
      file = readNeware(d.stepXml);
    } catch (err) { fail(`${data}: ${err.message}`); }
    let sim = null;
    if (flags.capacity != null) {
      const cell = cellFromFlags({ required: true });
      const p = fileToProtocol(file, cell.capacityAh);
      p.start = inferStart(p, cell.initialSoc);
      sim = analyze(p, cell, { mode: 'inspect', file }).sim;
    }
    let planDiff = null;
    if (plan) {
      if (!fs.existsSync(plan)) fail(`No such file: ${plan}`);
      if (path.extname(plan).toLowerCase() === '.xml') {
        try { planDiff = comparePlans(readNeware(decode(fs.readFileSync(plan))), file); } catch (err) { fail(`Not a readable Neware step file: ${err.message}`); }
      } else {
        const l = load(plan);
        try { planDiff = compareToPlans(protocolAsFiles(l.protocol, l.cell), file); } catch (err) { fail(`The plan can't be compared: ${err.message}`); }
      }
    }
    const c = compareRuns(file, runs, sim);
    const differs = [...c.findings, ...(planDiff ?? [])].some((x) => x.severity !== 'info');
    if (flags.json) out(JSON.stringify({ ok: !differs, fileWarnings: file.warnings, ...c, ...(planDiff ? { planDifferences: planDiff } : {}) }, null, 1));
    else { for (const w of file.warnings) out(`File: ${w}`); out(compareText(c, planDiff)); }
    process.exitCode = differs ? 2 : 0;
  },

  formation() {
    const cell = cellFromFlags({ required: true });
    const o = optionsFrom(FORMATION_DEFAULTS, 'formation');
    const bad = formationProblem({ ...FORMATION_DEFAULTS, ...o }, cell);
    if (bad) fail(`formation options: ${bad.message}`);
    emitSpec(buildFormation(cell, o), cell);
  },

  pulse() {
    const cell = cellFromFlags({ required: true });
    const o = optionsFrom(PULSE_DEFAULTS, 'pulse');
    const bad = pulseProblem({ ...PULSE_DEFAULTS, ...o });
    if (bad) fail(`pulse options: ${bad.message}`);
    emitSpec(buildPulse(cell, o), cell);
  },

  example() {
    const name = pos[0];
    const ex = EXAMPLES[name];
    if (!ex) fail(`Unknown example "${name}". Examples: ${Object.keys(EXAMPLES).join(', ')}.`);
    const cell = cellFromFlags({ required: true });
    emitSpec(ex.build(cell), cell);
  },

  help() {
    const src = fs.readFileSync(new URL(import.meta.url), 'utf8');
    out(src.split('\n').slice(1).filter((x) => x.startsWith('//')).map((x) => x.replace(/^\/\/ ?/, '')).join('\n'));
  },
};

// --set key=value … against a builder's defaults.
function optionsFrom(defaults, what) {
  const opts = {};
  for (const kv of multi.set) {
    const [k, v] = String(kv).split('=');
    if (!(k in defaults)) fail(`Unknown ${what} option "${k}". Options: ${Object.entries(defaults).map(([n, d]) => `${n}=${typeof d === 'number' ? +d.toPrecision(4) : d}`).join(', ')}`);
    opts[k] = v === 'true' ? true : v === 'false' ? false : v === 'null' ? null : Number(v);
    if (typeof opts[k] === 'number' && !Number.isFinite(opts[k])) fail(`${what} option ${k}: "${v}" is not a number.`);
  }
  return opts;
}

function emitSpec(p, cell) {
  const text = specJson(p, cell);
  if (flags.o) { writeOut(flags.o, text); out(`Wrote ${path.resolve(flags.o)}`); } else process.stdout.write(text);
}

if (!commands[cmd]) {
  commands.help();
  process.exit(cmd ? 1 : 0);
}
await commands[cmd]();
