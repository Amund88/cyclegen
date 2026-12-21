import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, existsSync } from 'fs';
import { join } from 'path';
import { XMLParser } from 'fast-xml-parser';
import {
  readNeware, fileToProtocol, writeNeware, exportFiles, describeKeep,
} from '../src/neware/format.js';
import { simulate } from '../src/core/simulate.js';
import { lint, cellMismatch } from '../src/core/lint.js';
import { defaultCell } from '../src/core/cell.js';
import {
  makeStep, emptyProtocol, cloneProtocol, keepAmps, hasRelativeValues, loopCount, inferStart,
} from '../src/core/protocol.js';
import { parseDuration } from '../src/core/format.js';
import {
  state, I, simCell, simOptions,
} from '../src/app/state.js';

const cell = defaultCell('NMC');

// Canonical form of a step file for comparison: order kept, whitespace ignored,
// fields that are switched off (Is_Select="0") or at their default dropped, since
// the writer always writes the full field set.
const ordered = new XMLParser({
  ignoreAttributes: false, attributeNamePrefix: '@_', parseAttributeValue: false, parseTagValue: false, preserveOrder: true, htmlEntities: true, trimValues: true,
});
const isDefault = (attrs) => {
  if (!attrs) return false;
  const keys = Object.keys(attrs);
  if (attrs['@_Is_Select'] === '0') return true;
  return keys.length === 1 && keys[0] === '@_Value' && /^0*$/.test(attrs['@_Value']);
};
function canon(nodes) {
  const out = [];
  for (const n of nodes) {
    const tag = Object.keys(n).find((k) => k !== ':@');
    if (tag === '?xml') continue;
    if (tag === '#text') { out.push({ text: n['#text'] }); continue; }
    if (isDefault(n[':@'])) continue;
    const kids = canon(n[tag]);
    const attrs = { ...(n[':@'] ?? {}) };
    if (tag === 'Step_Info') delete attrs['@_Num'];
    if (!kids.length && !Object.keys(attrs).length) continue; // empty container
    out.push({ tag, attrs, kids });
  }
  // Unknown fields are written back at the end of their container, so compare
  // siblings by name (stable for repeated names) rather than by position.
  return out.map((n, k) => [n, k]).sort(([a, i], [b, j]) => String(a.tag).localeCompare(String(b.tag)) || i - j).map(([n]) => n);
}
const canonOf = (xml) => JSON.stringify(canon(ordered.parse(xml)));
// On failure, show only the first difference instead of two whole files.
function expectSameFile(out, x) {
  const a = canonOf(out);
  const b = canonOf(x);
  if (a === b) return;
  let k = 0;
  while (a[k] === b[k]) k += 1;
  expect(a.slice(Math.max(0, k - 120), k + 120)).toBe(b.slice(Math.max(0, k - 120), k + 120));
}

// import -> (clone, browser storage) -> export
function roundTrip(xml, capacityAh = 3) {
  const p = fileToProtocol(readNeware(xml), capacityAh);
  const stored = JSON.parse(JSON.stringify(cloneProtocol(p)));
  return writeNeware(stored, { ...cell, capacityAh });
}

// A file with everything the model doesn't know: Aux protection and limits, an unknown
// step child and attribute, unknown Main fields, file-level blocks, PN, a start step, non-ASCII.
function craftedFile() {
  let x = readFileSync('examples/Formation_cycling.xml', 'utf8');
  x = x.replace(/(<Step2 [^>]*?)>/, '$1 Note="x&amp;y">');
  x = x.replace(/(<Step2 [\s\S]*?<Protect>[\s\S]*?<\/Main>\s*)<Aux \/>/, '$1<Aux><Temp><Upper Is_Select="1" Value="600" /><Lower Is_Select="1" Value="-100" /></Temp></Aux>');
  x = x.replace(/(<Step3 [\s\S]*?<Limit>[\s\S]*?<\/Main>\s*)<Aux \/>/, '$1<Aux><Temp Is_Select="1" Value="450" /><Volt Is_Select="1" Value="30000" /></Aux>');
  x = x.replace(/(<Step3 [\s\S]*?<Limit>\s*<Main>)/, '$1<Temp_Rate Is_Select="1" Value="5" />');
  x = x.replace(/(<Step4 [^>]*>)/, '$1<Jump Is_Select="1" Value="7"><Cond Value="&#248;" /></Jump>');
  x = x.replace('<PN Value="" />', '<PN Value="CELL-42" />');
  x = x.replace('<Start_Step Value="1" />', '<Start_Step Value="3" />');
  x = x.replace('<SCQ Is_Select="0" Value="0" />', '<SCQ Is_Select="1" Value="12" /><Barcode Value="B7" />');
  x = x.replace('<Step_Info', '<Global_Protect><Volt Upper="43000" /></Global_Protect>\r\n        <Step_Info');
  x = x.replace('</config>', '</config>\r\n    <Signature Value="abc" />');
  x = x.replace('</Step_Info>', '<Step_Note Value="n" />\r\n        </Step_Info>');
  // known fields on step types that don't use them, and values on End steps
  const inStep = (n, fn) => { x = x.replace(new RegExp(`<Step${n} [\\s\\S]*?</Step${n}>`), fn); };
  const inLimit = (b, f, v) => b.replace(new RegExp(`(<Limit>[\\s\\S]*?)<${f} Is_Select="0" Value="0" />`), `$1<${f} Is_Select="1" Value="${v}" />`);
  inStep(1, (b) => inLimit(b, 'Volt', '12345')); // Volt on a Rest
  inStep(2, (b) => inLimit(b, 'Stop_Curr', '7000')); // Stop_Curr on a CC step
  inStep(8, (b) => inLimit(b.replace('<Stop_Volt Is_Select="1" Value="25000" />', '<Stop_Volt Is_Select="0" Value="0" />'), 'Volt', '25000')); // CC with Volt, no Stop_Volt
  inStep(12, (b) => inLimit(b, 'Time', '5000')); // Time on a loop step
  inStep(7, (b) => b.replace(/(<Record>\s*<Main>\s*)<Time Is_Select="0" Value="0" \/>/, '$1<Time Is_Select="1" Value="5000" />')); // mid-file End
  inStep(19, (b) => b.replace(/(<Protect>\s*<Main>\s*<Volt>\s*)<Upper Is_Select="0" Value="0" \/>/, '$1<Upper Is_Select="1" Value="42500" />')); // trailing End
  return x;
}

describe('lossless round trip', () => {
  const fixtures = [
    ...readdirSync('examples').filter((f) => f.endsWith('.xml') && f !== 'bts8-check.xml').map((f) => join('examples', f)),
    ...(existsSync('tests/fixtures/bts') ? readdirSync('tests/fixtures/bts').filter((f) => f.endsWith('.xml')).map((f) => join('tests/fixtures/bts', f)) : []),
  ];
  for (const path of fixtures) {
    it(`keeps everything in ${path}`, () => {
      const x = readFileSync(path, 'utf8');
      expectSameFile(roundTrip(x), x);
    });
  }

  it('keeps Aux, unknown fields, file-level blocks, PN, SCQ and the start step', () => {
    const x = craftedFile();
    const out = roundTrip(x);
    expectSameFile(out, x);
    expect(out).toContain('<PN Value="CELL-42" />');
    expect(out).toContain('<Start_Step Value="3" />');
    expect(out).toMatch(/[\x00-\x7e]*/); // ASCII only
    expect(/[^\x00-\x7e]/.test(out)).toBe(false);
    expect(out).toContain('&#248;');
  });

  it('warns about what it keeps but does not model', () => {
    const f = readNeware(craftedFile());
    const w = f.warnings.join('\n');
    expect(w).toMatch(/Steps 2, 3: auxiliary-channel \(Aux\) settings/);
    expect(w).toMatch(/Step 4: fields this app doesn't know \(Step\/Jump\)/);
    expect(w).toMatch(/File-level settings .*Head_Info\/Barcode.*Global_Protect.*Signature/);
    const p = fileToProtocol(f, 3);
    expect(describeKeep(p.steps[1]).join(' ')).toMatch(/Aux protection \(Temp\/Upper=600, Temp\/Lower=-100\)/);
    expect(describeKeep(p.steps[2]).join(' ')).toMatch(/Aux end condition \(Temp=450, Volt=30000\)/);
    const issues = lint(p, cell, simulate(p, cell));
    // steps 2-4: Aux and unknown fields; 1, 7, 12: known fields on types that don't use them; 8: CC with only Volt
    expect(issues.filter((i) => i.code === 'kept-unmodelled').map((i) => i.stepIndex)).toEqual([0, 1, 2, 3, 6, 7, 11]);
  });

  it('keeps preserved fields when a step is duplicated or the file is split', () => {
    const p = fileToProtocol(readNeware(craftedFile()), 3);
    p.exportMode = 'split';
    p.steps.splice(5, 0, makeStep('Pause', { time: 3600, label: 'Degas' }));
    const files = exportFiles(p, cell); // the file's own mid-file End (degassing) plus this pause
    expect(files).toHaveLength(3);
    for (const f of files) expect(f.xml).toContain('<Global_Protect>');
    expect(files[0].xml).toContain('<Upper Is_Select="1" Value="600"/>');
  });

  it('the crafted fixture really contains the type-unused fields', () => {
    const x = craftedFile();
    expect(x).toMatch(/<Step1 [\s\S]*?<Volt Is_Select="1" Value="12345" \/>[\s\S]*?<\/Step1>/);
    expect(x).toMatch(/<Step12 [\s\S]*?<Time Is_Select="1" Value="5000" \/>[\s\S]*?<\/Step12>/);
    expect(x).toMatch(/<Step7 [\s\S]*?<Time Is_Select="1" Value="5000" \/>[\s\S]*?<\/Step7>/);
    expect(x).toMatch(/<Step19 [\s\S]*?<Upper Is_Select="1" Value="42500" \/>[\s\S]*?<\/Step19>/);
    const w = readNeware(x).warnings.join('\n');
    expect(w).toMatch(/Step 1: Volt set on a step type that doesn't use it/);
    expect(w).toMatch(/Step 8: Volt on a CC step — only Stop_Volt is taken as the cutoff/);
    expect(w).toMatch(/Step 12: Time set on a step type/);
    expect(w).toMatch(/Step_Info\/Step_Note/);
  });

  it('a CC step with Volt but no Stop_Volt is not given a cutoff', () => {
    const p = fileToProtocol(readNeware(craftedFile()), 3);
    expect(p.steps[7].type).toBe('CC_DChg');
    expect(p.steps[7].volt).toBeUndefined();
    expect(p.steps[7].keep.limit.Volt).toBe(25000);
    const issues = lint(p, cell, null).filter((i) => i.stepIndex === 7).map((i) => i.code);
    expect(issues).toContain('no-limit');
  });

  it('keeps Scale and the config version and type, and warns about a Scale other than 1000', () => {
    const x = readFileSync('examples/Formation_cycling.xml', 'utf8')
      .replace('<Scale Value="1000" />', '<Scale Value="100" />')
      .replace('<config version="15" type="Step File">', '<config version="16" type="Step File X">');
    const f = readNeware(x);
    expect(f.warnings.join(' ')).toMatch(/Scale is 100/);
    const p = fileToProtocol(f, 3);
    const out = writeNeware(p, cell);
    expect(out).toContain('<Scale Value="100" />');
    expect(out).toContain('<config version="16" type="Step File X">');
    expect(lint(p, cell, null).map((i) => i.code)).toContain('file-scale');
  });

  it('warns that extra attributes on known fields are not kept', () => {
    const x = readFileSync('examples/Formation_cycling.xml', 'utf8')
      .replace(/(<Step2 [\s\S]*?<Limit>\s*<Main>\s*)<Curr Is_Select="1" Value="60000" \/>/, '$1<Curr Is_Select="1" Value="60000" Unit="uA" />');
    expect(readNeware(x).warnings.join(' ')).toMatch(/Step 2: Limit\/Main\/Curr attribute Unit — not understood and not kept/);
  });

  it('guesses the start state from the start step, not from step 1', () => {
    const p = emptyProtocol();
    p.safety = { vUpper: 4.25, vLower: 2.4, cUpper: null };
    const pre = makeStep('CC_Chg', { rate: 0.05, volt: 2.5, safety: { vUpper: 4.25, vLower: null, cUpper: null } });
    const dis = makeStep('CC_DChg', { rate: 0.5, volt: 2.5 });
    p.steps = [pre, dis];
    expect(inferStart(p, 0.3)).toEqual({ empty: true, soc: 0 });
    p.startId = dis.id;
    expect(inferStart(p, 0.3)).toEqual({ empty: false, soc: 1 });
  });

  it('rejects a file with the same step tag twice', () => {
    const x = readFileSync('examples/Formation_cycling.xml', 'utf8');
    const step1 = /<Step1 [\s\S]*?<\/Step1>/.exec(x)[0];
    expect(() => readNeware(x.replace(step1, step1 + step1))).toThrow(/Step1 more than once/);
  });
});

describe('start step', () => {
  const file = () => {
    const p = emptyProtocol();
    p.safety = { vUpper: 4.25, vLower: 2.4, cUpper: null };
    p.steps = [makeStep('CC_DChg', { rate: 0.5, volt: 2.5 }), makeStep('Rest', { time: 600 }), makeStep('CCCV_Chg', { rate: 0.5, volt: 4.2, stopRate: 0.05 })];
    return writeNeware(p, cell).replace('<Start_Step Value="1" />', '<Start_Step Value="3" />');
  };
  it('simulates from it, writes it back and says so', () => {
    const p = fileToProtocol(readNeware(file()), 3);
    expect(p.startId).toBe(p.steps[2].id);
    const sim = simulate(p, cell);
    expect(sim.execs.map((e) => e.stepIndex)).toEqual([2]);
    expect(writeNeware(p, cell)).toContain('<Start_Step Value="3" />');
    expect(lint(p, cell, sim).map((i) => i.code)).toContain('start-not-1');
  });
  it('a deleted start step is reported and written as 1', () => {
    const p = fileToProtocol(readNeware(file()), 3);
    p.steps.pop();
    expect(writeNeware(p, cell)).toContain('<Start_Step Value="1" />');
    expect(lint(p, cell, simulate(p, cell)).map((i) => i.code)).toContain('start-missing');
  });
  it('a start outside the file warns on read', () => {
    const f = readNeware(file().replace('<Start_Step Value="3" />', '<Start_Step Value="9" />'));
    expect(f.warnings.join(' ')).toMatch(/Start_Step is 9/);
    expect(lint(fileToProtocol(f, 3), cell, null).map((i) => i.code)).toContain('start-missing');
  });
});

describe('mid-file End', () => {
  it('stops the Inspect run with a warning; restarted it runs on', () => {
    const p = emptyProtocol();
    p.safety = { vUpper: 4.25, vLower: 2.4, cUpper: null };
    p.steps = [makeStep('CCCV_Chg', { rate: 0.5, volt: 4.2, stopRate: 0.05 }), makeStep('End'), makeStep('CC_DChg', { rate: 0.5, volt: 2.5 })];
    const q = fileToProtocol(readNeware(writeNeware(p, cell)), 3);
    const sim = simulate(q, cell);
    expect(sim.stopped).toBe('end-mid');
    expect(sim.execs).toHaveLength(1);
    const end = lint(q, cell, sim).find((i) => i.code === 'end-mid');
    expect(end.severity).toBe('warn');
    expect(end.message).toMatch(/restarts the channel from step 3/);
    expect(simulate(q, cell, { restartAfterEnd: true }).execs).toHaveLength(3);
    // Build always restarts; Inspect only when asked
    expect(simOptions('build').restartAfterEnd).toBe(true);
    expect(simOptions('inspect').restartAfterEnd).toBe(false);
  });
});

describe('capacity', () => {
  it('keep amps: the exported file is unchanged by a capacity edit', () => {
    const x = readFileSync('examples/Formation_cycling.xml', 'utf8');
    const p = fileToProtocol(readNeware(x), 3);
    p.safety.cUpper = 1.5;
    p.steps[1].record = { time: 1, volt: null, curr: 0.1 };
    const before = writeNeware(p, { ...cell, capacityAh: 3 });
    const after = writeNeware(keepAmps(cloneProtocol(p), 3, 4.7), { ...cell, capacityAh: 4.7 });
    const nums = (s) => [...s.matchAll(/Is_Select="1" Value="(\d+)"/g)].map((m) => Number(m[1]));
    const a = nums(before);
    const b = nums(after);
    expect(b).toHaveLength(a.length);
    b.forEach((v, k) => expect(Math.abs(v - a[k])).toBeLessThanOrEqual(1));
  });
  it('keep C-rates: amps scale (the old behaviour)', () => {
    const p = emptyProtocol();
    p.steps = [makeStep('CC_Chg', { rate: 0.5, volt: 4.2 })];
    expect(writeNeware(p, { ...cell, capacityAh: 5 })).toContain('<Curr Is_Select="1" Value="2500000" />');
  });
  it('knows when there is nothing to rescale', () => {
    const p = emptyProtocol();
    p.steps = [makeStep('Rest', { time: 60 })];
    expect(hasRelativeValues(p)).toBe(false);
    p.steps.push(makeStep('CC_Chg', { rate: 0.5, volt: 4.2 }));
    expect(hasRelativeValues(p)).toBe(true);
  });
  it('Inspect has its own cell', () => {
    const saved = { b: state.cell, i: I.cell };
    try {
      state.cell = { ...cell, capacityAh: 3 };
      I.cell = { ...cell, capacityAh: 5 };
      expect(simCell('build').capacityAh).toBe(3);
      expect(simCell('inspect').capacityAh).toBe(5);
      I.cell = null;
      expect(simCell('inspect').capacityAh).toBe(3); // before any file: the Build cell
    } finally { state.cell = saved.b; I.cell = saved.i; }
  });
});

describe('cell mismatch', () => {
  const lfpFile = () => {
    const lfp = { ...defaultCell('LFP'), capacityAh: 0.005 };
    const p = emptyProtocol();
    p.safety = { vUpper: 3.8, vLower: 2.3, cUpper: null };
    p.steps = [makeStep('CCCV_Chg', { rate: 0.5, volt: 3.65, stopRate: 0.05 }), makeStep('CC_DChg', { rate: 0.5, volt: 2.5 })];
    return readNeware(writeNeware(p, lfp));
  };
  it('flags an LFP coin cell file opened with the default NMC cell and names the chemistry', () => {
    const m = cellMismatch(lfpFile(), cell);
    expect(m.code).toBe('cell-mismatch');
    expect(m.message).toMatch(/charges only to 3\.650 V/);
    expect(m.message).toMatch(/largest current is only/);
    expect(m.chemistry).toBe('LFP');
  });
  it('is quiet for the right cell', () => {
    expect(cellMismatch(lfpFile(), { ...defaultCell('LFP'), capacityAh: 0.005 })).toBeNull();
  });
});

describe('small fixes', () => {
  it('loop count: simulation and file agree on a fractional count', () => {
    const p = emptyProtocol();
    const a = makeStep('CC_Chg', { rate: 0.5, volt: 4.2 });
    p.steps = [a, makeStep('CC_DChg', { rate: 0.5, volt: 2.5 }), makeStep('Cycle', { target: a.id, count: 2.5 })];
    expect(loopCount(p.steps[2])).toBe(2);
    expect(writeNeware(p, cell)).toContain('<Cycle_Count Is_Select="1" Value="2" />');
    expect(simulate(p, cell).passes[0]).toBe(2);
    expect(loopCount({ count: 0.5 })).toBeNull();
  });
  it('two-part times are rejected as ambiguous', () => {
    expect(parseDuration('1:30')).toBeNaN();
    expect(parseDuration('1:30:00')).toBe(5400);
    expect(parseDuration('0:00:45')).toBe(45);
  });
});
