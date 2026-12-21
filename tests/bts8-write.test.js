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
