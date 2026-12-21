// The trial BTS 8 writer. Expected raw values are worked out by hand from the units in
// aurora-unicycler's exporter: mA, 0.1 mV, ms, mA*s.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { defaultCell } from '../src/core/cell.js';
import { makeStep, emptyProtocol } from '../src/core/protocol.js';
import { buildFormation } from '../src/core/examples.js';
import { exportFiles, writeNeware, readNeware, fileToProtocol, noExport } from '../src/neware/format.js';
import { specToProtocol, protocolToSpec } from '../src/agent/spec.js';
import { lint } from '../src/core/lint.js';

const cell = { ...defaultCell('NMC'), capacityAh: 2 };
const make = (steps, more = {}) => ({ ...emptyProtocol(), name: 'x', safety: { vUpper: 4.25, vLower: 2.4, cUpper: 1 }, exportFormat: 'bts8', steps, ...more });
const xmlOf = (p, c = cell) => exportFiles(p, c)[0].xml;
const step = (xml, n) => xml.match(new RegExp(`<Step${n} [^>]*(?:/>|>[\\s\\S]*?</Step${n}>)`))[0].replace(/\s*\r\n\s*/g, '');

describe('BTS 8 export (trial)', () => {
  it('writes mA, 0.1 mV, ms and mA·s, and no Is_Select', () => {
    const xml = xmlOf(make([makeStep('CC_DChg', { rate: 0.5, volt: 2.5, time: 60, cap: 0.1 }), makeStep('CV_Chg', { rate: 0.1, volt: 4.1, stopRate: 0.01 }), makeStep('CV_DChg', { volt: 3, stopRate: 0.01 })]));
    expect(xml).toMatch(/version="17"/);
    expect(xml).toMatch(/<Scale Value="1"\/>/);
    expect(xml).not.toMatch(/Is_Select/);
    expect(step(xml, 1)).toBe('<Step1 Step_ID="1" Step_Type="2"><Limit><Main><Curr Value="1000"/><Time Value="60000"/><Stop_Volt Value="25000"/><Cap Value="720000"/></Main></Limit></Step1>');
    expect(step(xml, 2)).toContain('Step_Type="3"><Limit><Main><Curr Value="200"/><Volt Value="41000"/><Stop_Curr Value="20"/>');
    expect(step(xml, 3)).toContain('Step_Type="19"');
    expect(step(xml, 4)).toBe('<Step4 Step_ID="4" Step_Type="6"/>');
  });

  it('puts shared limits on the file, with a signed discharge current', () => {
    const xml = xmlOf(make([makeStep('Rest', { time: 1 })])).replace(/\s*\r\n\s*/g, '');
    expect(xml).toContain('<Whole_Prt><Protect><Main><Volt><Upper Value="42500"/><Lower Value="24000"/></Volt><Curr><Upper Value="2000"/><Lower Value="-2000"/></Curr></Main></Protect><Record><Main><Time Value="10000"/><Volt Value="100"/></Main></Record></Whole_Prt>');
  });

  it('writes differing limits or records on every step and none on the file', () => {
    const xml = xmlOf(make([makeStep('Rest', { time: 1, safety: { vUpper: 4.25, vLower: null, cUpper: null }, record: { time: 0.1 } }), makeStep('CC_Chg', { rate: 1, volt: 4.2 })]));
    expect(xml).toMatch(/<Whole_Prt\/>/);
    expect(step(xml, 1)).toContain('<Record><Main><Time Value="100"/></Main></Record>');
    expect(step(xml, 1)).toContain('<Protect><Main><Volt><Upper Value="42500"/></Volt></Main></Protect>');
    expect(step(xml, 2)).toContain('<Lower Value="24000"/>');
  });

  it('reads back as the same steps, limits and records as the BTS 7 file', () => {
    const c = { ...cell, capacityAh: 0.0004 }; // coin cell: currents below 1 mA
    const p = { ...buildFormation(cell, { degas: true }), exportFormat: 'bts8' };
    for (const k of [cell, c]) {
      const a = readNeware(xmlOf(p, k));
      const b = readNeware(writeNeware({ ...p, exportFormat: undefined }, k));
      expect(a.steps.map((s) => s.code)).toEqual(b.steps.map((s) => s.code));
      a.steps.forEach((s, i) => {
        for (const part of ['si', 'protect', 'record']) {
          if (s.type === 'End' || (s.type === 'Cycle' && part !== 'si')) continue; // carry none here
          for (const [key, v] of Object.entries(b.steps[i][part])) {
            if (key === 'aLower') continue;
            const tol = /curr|stopCurr|aUpper/i.test(key) ? 1e-6 : 1e-4; // the version 15 file rounds to µA
            if (v == null) expect(s[part][key], `${i} ${key}`).toBeNull(); else expect(Math.abs(s[part][key] - v), `${i} ${key}`).toBeLessThan(tol);
          }
        }
      });
      expect(a.warnings.join(' ')).not.toMatch(/Whole_Prt|differ|declares|Step\d/);
    }
  });

  it('is not limited to whole µA', () => {
    const p = make([makeStep('CC_Chg', { rate: 0.05, volt: 4.2 })]);
    const c = { ...cell, capacityAh: 0.00003 }; // 1.5 µA
    expect(step(xmlOf(p, c), 1)).toContain('<Curr Value="0.0015"/>');
    expect(lint(p, c, null).map((x) => x.code)).not.toContain('current-rounded');
    expect(lint({ ...p, exportFormat: undefined }, c, null).map((x) => x.code)).toContain('current-rounded');
  });

  it('never writes an opened BTS 8 file, nor settings it cannot convert', () => {
    const own = make([makeStep('CC_Chg', { rate: 1, volt: 4.2 })]);
    const opened = { ...fileToProtocol(readNeware(xmlOf(own)), 2), exportFormat: 'bts8' };
    expect(() => exportFiles(opened, cell)).toThrow(/opened from a BTS 8/);
    const v15 = readNeware(writeNeware({ ...own, exportFormat: undefined }, cell).replace('<Pow Is_Select="0" Value="0" />', '<Pow Is_Select="1" Value="5" />'));
    const kept = fileToProtocol(v15, 2);
    expect(noExport(kept)).toBeNull();
    expect(noExport({ ...kept, exportFormat: 'bts8' })).toMatch(/can't be converted/);
  });

  it('refuses every file setting it would lose, but converts this app\'s own BTS 7 files', () => {
    const v15 = writeNeware(make([makeStep('CC_Chg', { rate: 1, volt: 4.2 })], { exportFormat: undefined }), cell);
    const why = (xml) => noExport({ ...fileToProtocol(readNeware(xml), 2), exportFormat: 'bts8' });
    expect(why(v15)).toBeNull();
    for (const [a, b] of [
      ['<Scale Value="1000" />', '<Scale Value="1" />'], ['<PN Value="" />', '<PN Value="A1" />'], ['<Operate Value="65" />', '<Operate Value="64" />'],
      ['<SCQ Is_Select="0" Value="0" />', '<SCQ Is_Select="1" Value="5" />'], ['<Param1 Is_Select="0" Value="0" />', '<Param1 Is_Select="1" Value="7" />'],
      ['<Stop_Volt Is_Select="1"', '<Stop_Volt Mode="abs" Is_Select="1"'],
    ]) {
      expect(v15).toContain(a);
      expect(why(v15.replace(a, b)), b).toMatch(/can't be converted/);
    }
  });

  it('has its own file name, and an explicit BTS 7 choice in a spec survives', () => {
    const p = make([makeStep('CC_Chg', { rate: 1, volt: 4.2 })]);
    expect(exportFiles(p, cell)[0].name).toBe('x_bts8.xml');
    expect(exportFiles({ ...p, exportFormat: 'bts7' }, cell)[0].name).toBe('x.xml');
    const spec = protocolToSpec({ ...p, exportFormat: 'bts7' }, cell);
    expect(specToProtocol(spec).protocol.exportFormat).toBe('bts7');
  });

  it('reports values that would be written as 0', () => {
    const p = make([makeStep('CC_Chg', { rate: 0.01, volt: 4.2, time: 0.0004, record: { time: 0.0001 } })]);
    const codes = lint(p, { ...cell, capacityAh: 3e-8 }, null).filter((x) => x.severity === 'error').map((x) => x.code);
    expect(codes).toEqual(expect.arrayContaining(['current-zero', 'time-zero', 'record-zero']));
  });

  it('the check file in examples/ is what the app writes and reads back', () => {
    const f = readNeware(readFileSync('examples/bts8-check.xml', 'utf8'));
    expect(f.steps.map((s) => s.code)).toEqual([4, 5, 1, 3, 19, 20, 7, 6]);
    expect(f.steps[2].si).toMatchObject({ curr: 0.5, stopVolt: 4.2, capAh: 0.1 });
    expect(f.steps[6].protect).toMatchObject({ vUpper: 4, vLower: 3, aUpper: 0.5 });
  });
});

describe('C-rates stored beside the currents in a BTS 8 file', () => {
  const file = (steps, head = '') => `<?xml version="1.0"?><root><config type="Step File" version="17"><Head_Info><Scale Value="1"/><Start_Step Value="1"/>${head}</Head_Info><Step_Info Num="${steps.length + 1}">${
    [...steps, null].map((m, i) => `<Step${i + 1} Step_ID="${i + 1}" Step_Type="${m ? 1 : 6}">${m ? `<Limit><Main>${m}<Stop_Volt Value="42000"/></Main></Limit>` : ''}</Step${i + 1}>`).join('')}</Step_Info></config></root>`;
  const step1 = (mA, rate) => `${mA == null ? '' : `<Curr Value="${mA}"/>`}<Rate Value="${rate}"/>`;
  const warn = (...a) => readNeware(file(...a)).warnings.join('\n');

  it('names the capacity when they agree, allowing for the rounding to 0.001 mA', () => {
    const w = warn([step1(0.427, 0.2), step1(10.675, 5), step1(1.068, 0.5)]);
    expect(w).toMatch(/for a cell of 2\.135 mAh/);
    expect(w).not.toMatch(/doesn't know|don't agree/);
  });

  it('warns on the step where they disagree', () => {
    expect(warn([step1(400, 0.2), step1(2000, 1), step1(900, 0.5)])).toMatch(/Step 3: the current in mA and the C-rate don't agree \(for 2000 mAh\)/);
    expect(warn([step1(400, 0.2)], '<MultCap Value="3600000"/>')).toMatch(/Step 1: .*for 1000 mAh/); // MultCap 1000 mAh
  });

  it('says so when a step has only a C-rate', () => {
    expect(warn([step1(null, 0.2)])).toMatch(/Step 1: a C-rate is given without a current/);
  });

  it('still names the C-rate as unknown in other file versions', () => {
    expect(readNeware(file([step1(400, 0.2)]).replace('version="17"', 'version="15"')).warnings.join()).toMatch(/Limit\/Main\/Rate/);
  });
});

it('the check sheet in docs matches examples/bts8-check.xml', () => {
  const f = readNeware(readFileSync(new URL('../examples/bts8-check.xml', import.meta.url), 'utf8'));
  const rows = readFileSync(new URL('../docs/bts8-check.md', import.meta.url), 'utf8').split('\n').filter((l) => /^\| \d/.test(l)).map((l) => l.split('|').slice(1, -1).map((x) => x.trim()));
  const names = { Rest: 'Rest', Cycle: 'Cycle', CC_Chg: 'CC charge', CV_Chg: 'CV charge', CV_DChg: 'CV discharge', CCCV_DChg: 'CC-CV discharge', CCCV_Chg: 'CC-CV charge', End: 'End' };
  const mA = (a) => `${+(a * 1000).toFixed(3)} mA`;
  const want = f.steps.map(({ type, si }, i) => [String(i + 1), names[type], si.curr ? mA(si.curr) : '–', si.volt ? `${si.volt} V` : '–',
    type === 'Cycle' ? `back to step ${si.startStep}, ${si.count} times` : si.stopVolt ? `${si.stopVolt} V, or ${+(si.capAh * 1000).toFixed(3)} mAh` : si.stopCurr ? mA(si.stopCurr) : '–',
    si.time ? (si.time < 60 ? `${si.time} s` : `${si.time / 60} min`) : '–']);
  expect(rows).toEqual(want);
  const lim = (n) => { const p = f.steps[n - 1].protect; return [p.vLower, p.vUpper, p.aUpper]; };
  for (const n of [1, 3, 4, 5, 6]) expect(lim(n)).toEqual([3, 4.25, 1]);
  expect(lim(7)).toEqual([3, 4, 0.5]);
  expect(f.steps[2].record).toMatchObject({ time: 1, volt: 0.005, curr: null });
});
