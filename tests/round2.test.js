// Regressions from an independent review: each test failed before its fix.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { lint } from '../src/core/lint.js';
import { simulate } from '../src/core/simulate.js';
import { defaultCell } from '../src/core/cell.js';
import { emptyProtocol, makeStep } from '../src/core/protocol.js';
import { EXAMPLES, buildFormation, buildPulse } from '../src/core/examples.js';
import { compareRuns } from '../src/core/compare.js';
import { exportFiles, readNeware, writeNeware, fileToProtocol } from '../src/neware/format.js';
import { specToProtocol, protocolToSpec } from '../src/agent/spec.js';
import { parseRate, parsePower } from '../src/ui/describe.js';

const cell = defaultCell('NMC');
const SAFE = { vUpper: 4.25, vLower: 2.4, cUpper: null };
const proto = (steps, more = {}) => ({ ...emptyProtocol(), name: 'T', steps, safety: SAFE, ...more });
// the start state lives on the protocol; the simulator takes it from the cell
const check = (p, c0 = cell) => { const c = p.start ? { ...c0, initialSoc: p.start.soc, startEmpty: p.start.empty } : c0; return lint(p, c, simulate(p, c)); };
const codes = (issues) => issues.map((i) => i.code);
const spec = (steps, more = {}) => ({ cell: { chemistry: 'NMC', capacityAh: 3 }, start: { soc: 0.5 }, steps, ...more });
const cli = (...args) => spawnSync('node', ['tools/cyclegen.mjs', ...args], { encoding: 'utf8' });

describe('spec: values that end up in the file', () => {
  const CC = { type: 'CC_Chg', rate: 0.1, volt: 4.2 };
  const D = { type: 'CC_DChg', rate: 0.1, volt: 3 };

  it('refuses a loop target that is both a step number and another step\'s name or label', () => {
    for (const key of ['name', 'label']) {
      const steps = [CC, D, CC, D, { ...CC, [key]: '2' }, D, { type: 'Cycle', target: '2', count: 3 }];
      expect(() => specToProtocol(spec(steps))).toThrow(/step 5.*step 2|step 2.*step 5/i);
      expect(() => specToProtocol(spec(steps.slice(0, 6), { startStep: '2' }))).toThrow(/startStep/);
    }
    const same = specToProtocol(spec([CC, { ...D, name: '2' }, { type: 'Cycle', target: '2', count: 3 }])).protocol;
    expect(same.steps[2].target).toBe(same.steps[1].id);
  });

  it('refuses a fractional step number instead of crashing', () => {
    expect(() => specToProtocol(spec([CC, D, { type: 'Cycle', target: 1.5, count: 3 }]))).toThrow(/Spec has 1 problem/);
  });

  it('refuses a comma that could be a thousands separator, keeps the decimal comma', () => {
    expect(parseRate('1,500mA', 3)).toBeNaN();
    expect(parseRate('1,500 A', 3)).toBeNaN();
    expect(parsePower('1,500mW', 3)).toBeNaN();
    expect(parseRate('1,5A', 3)).toBeCloseTo(0.5);
    expect(parseRate('0,125A', 1)).toBeCloseTo(0.125);
    expect(parseRate('0,5', 3)).toBe(0.5);
    expect(() => specToProtocol({ ...spec([CC]), cell: { chemistry: 'NMC', capacityAh: '3,000mAh' } })).toThrow(/thousands/);
    expect(() => specToProtocol(spec([{ ...CC, rate: '1,500mA' }]))).toThrow(/thousands/);
    expect(() => specToProtocol(spec([{ ...CC, volt: '4,200mV' }]))).toThrow(/thousands/);
    expect(() => specToProtocol(spec([{ ...CC, time: '1,800s' }]))).toThrow(/thousands/);
    expect(specToProtocol(spec([{ ...CC, volt: '4,200' }])).protocol.steps[0].volt).toBeCloseTo(4.2);
  });

  it('refuses an infinite time', () => {
    expect(() => specToProtocol(spec([{ ...CC, time: Infinity }]))).toThrow(/time/);
    expect(() => specToProtocol(spec([{ ...CC, cap: Infinity }]))).toThrow(/cap/);
  });

  it('keeps the creator, and reads back what an opened file can hold (0 = off)', () => {
    const xml = writeNeware(proto([makeStep('CC_Chg', { rate: 0.5, volt: 4.2 })], { creator: 'lab', record: { time: 1, volt: 0.005, curr: null }, safety: { ...SAFE, cUpper: 1 } }), cell);
    const trip = (x) => { const p = fileToProtocol(readNeware(x), 3); return writeNeware(specToProtocol(JSON.parse(JSON.stringify(protocolToSpec(p, cell)))).protocol, cell); };
    expect(trip(xml)).toContain('<Creator Value="lab" />');
    const zero = xml.replace('<Time Is_Select="1" Value="1000" />', '<Time Is_Select="1" Value="0" />').replace('<Upper Is_Select="1" Value="3000000" />', '<Upper Is_Select="1" Value="0" />');
    expect(zero).not.toBe(xml);
    expect(() => trip(zero)).not.toThrow();
  });
});

describe('opening and exporting again', () => {
  const remarkOf = (xml) => xml.match(/<Remark Value="([^"]*)"/)[1];
  const paused = () => proto([makeStep('CC_Chg', { rate: 0.1, volt: 4.2 }), makeStep('Pause', { time: 60, label: 'Degassing' }), makeStep('CC_DChg', { rate: 0.1, volt: 3 })]);

  it('replaces the old restart instruction in the remark', () => {
    const first = exportFiles(paused(), cell)[0].xml;
    expect(remarkOf(first)).toBe('T - stops at step 2 (Degassing), restart from step 3');
    const opened = fileToProtocol(readNeware(first), 3, 'T');
    expect(remarkOf(exportFiles(opened, cell)[0].xml)).toBe(remarkOf(first)); // unchanged: still right
    opened.steps.unshift(makeStep('Rest', { time: 60 }));
    const again = remarkOf(exportFiles(opened, cell)[0].xml);
    expect(again.match(/stops at step/g)).toHaveLength(1);
    expect(again).toMatch(/^T - stops at step 3 .*restart from step 4$/);
    opened.steps = opened.steps.filter((s) => s.type !== 'Pause');
    expect(remarkOf(exportFiles(opened, cell)[0].xml)).toBe('T');
  });

  it('the command line never replaces the file a spec was made from', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-'));
    try {
      const f = path.join(dir, 'foo.xml');
      const xml = writeNeware(proto([makeStep('CC_Chg', { rate: 0.5, volt: 4.2, time: 7200 })]), cell);
      fs.writeFileSync(f, xml);
      expect(cli('inspect', f, '--capacity', '3').status).toBe(0);
      const sf = path.join(dir, 'foo.spec.json');
      fs.writeFileSync(sf, fs.readFileSync(sf, 'utf8').replace('"rate": 0.5', '"rate": 0.4'));
      const r = cli('export', sf);
      expect(r.status).toBe(0);
      expect(fs.readFileSync(f, 'utf8')).toBe(xml);
      expect(r.stdout).toMatch(/foo_edited\.xml/);
      expect(fs.readFileSync(path.join(dir, 'foo_edited.xml'), 'utf8')).toContain('Value="1200000"');
    } finally { fs.rmSync(dir, { recursive: true }); }
  });

  it('names limits of an opened file that can\'t be used', () => {
    const xml = writeNeware(proto([makeStep('CCCV_Chg', { rate: 0.5, volt: 4.2, stopRate: 0.05, time: 7200 })]), cell);
    const w = (a, b) => { expect(xml).toContain(a); return readNeware(xml.replace(a, b)).warnings.join('\n'); };
    expect(readNeware(xml).warnings).toEqual([]);
    expect(w('<Stop_Curr Is_Select="1" Value="150000" />', '<Stop_Curr Is_Select="1" Value="-150000" />')).toMatch(/Step 1.*Limit\/Stop_Curr/);
    expect(w('<Time Is_Select="1" Value="7200000" />', '<Time Is_Select="1" Value="7200000ms" />')).toMatch(/Step 1.*Limit\/Time/);
    expect(w('<Upper Is_Select="1" Value="42500" />', '<Upper Value="42500" />')).toMatch(/Step 1.*Protect\/Volt\/Upper/);
    expect(w('<Upper Is_Select="1" Value="42500" />', '<Upper Is_Select="true" Value="42500" />')).toMatch(/Step 1.*Protect\/Volt\/Upper/);
  });
});

describe('checks', () => {
  const cycle = [makeStep('CCCV_Chg', { rate: 0.5, volt: 4.2, stopRate: 0.05 }), makeStep('Rest', { time: 600 }), makeStep('CC_DChg', { rate: 0.5, volt: 2.5 })];
  const msg = (p, code, c) => check(p, c).filter((x) => x.code === code).map((x) => `${x.severity} ${x.message}`).join('\n');

  it('warn when one of the two voltage safety limits is off', () => {
    expect(msg(proto(cycle, { safety: { ...SAFE, vUpper: null } }), 'no-safety')).toMatch(/^warn .*upper/i);
    expect(msg(proto(cycle, { safety: { ...SAFE, vLower: null } }), 'no-safety')).toMatch(/^warn .*lower/i);
    for (const ex of Object.keys(EXAMPLES).filter((k) => k !== 'buggy')) for (const chem of ['NMC', 'LFP', 'LTO']) {
      const c = defaultCell(chem);
      expect(codes(check(EXAMPLES[ex].build(c), c)), `${ex} ${chem}`).not.toEqual(expect.arrayContaining(['no-safety']));
    }
  });

  it('report a simulated voltage outside the cell window', () => {
    const p = proto([makeStep('CC_Chg', { rate: 1, time: 360 })], { safety: { ...SAFE, vUpper: null }, start: { empty: false, soc: 0.9 } });
    expect(msg(p, 'run-over-vmax')).toMatch(/^error .*4\.2[5-9]/);
    const d = proto([makeStep('CC_DChg', { rate: 1, time: 400 })], { safety: { ...SAFE, vLower: null }, start: { empty: false, soc: 0.1 } });
    expect(msg(d, 'run-under-vmin')).toMatch(/^error/);
    for (const x of [buildFormation(cell), buildPulse(cell), proto(cycle)]) expect(codes(check(x)).filter((k) => /^run-(over|under)-v/.test(k))).toEqual([]);
  });

  it('warn when a CV step without a current limit goes above the cell\'s max rate', () => {
    expect(msg(proto([makeStep('CV_Chg', { volt: 4.2, stopRate: 0.05 })], { start: { empty: false, soc: 0.6 } }), 'rate-high')).toMatch(/reaches 7\.\d+C/);
    const after = proto([makeStep('CC_Chg', { rate: 1, volt: 4.2 }), makeStep('CV_Chg', { volt: 4.2, stopRate: 0.05 })]);
    expect(msg(after, 'rate-high')).toBe('');
  });

  it('measure drift per iteration of the loop itself when an inner loop shares its start', () => {
    const inner = makeStep('CC_DChg', { rate: 0.2, volt: 2.5, time: 600 });
    const drift = proto([inner, makeStep('CC_Chg', { rate: 0.2, volt: 4.2, time: 600 }), makeStep('Cycle', { target: inner.id, count: 3 }),
      makeStep('CC_DChg', { rate: 0.5, volt: 2.5, time: 3600 }), makeStep('CC_Chg', { rate: 0.5, volt: 4.2, time: 2880 }), makeStep('Cycle', { target: inner.id, count: 6 })], { start: { empty: false, soc: 0.8 } });
    expect(msg(drift, 'soc-drift')).toMatch(/step 6: SOC falls ~10/);
    const a = makeStep('CC_DChg', { rate: 0.5, volt: 2.5, time: 720 });
    const fine = proto([a, makeStep('Rest', { time: 60 }), makeStep('Cycle', { target: a.id, count: 5 }), makeStep('CCCV_Chg', { rate: 0.5, volt: 4.2, stopRate: 0.05 }), makeStep('Cycle', { target: a.id, count: 3 })], { start: { empty: false, soc: 1 } });
    expect(msg(fine, 'soc-drift')).not.toMatch(/step 5/);
  });

  it('say when nothing is recorded, and when a step\'s record current rounds to 0', () => {
    expect(msg(proto(cycle, { record: { time: null, volt: null, curr: null } }), 'record-off')).toMatch(/^warn/);
    expect(codes(check(proto(cycle)))).not.toContain('record-off');
    const c = { ...cell, capacityAh: 0.001 };
    expect(msg(proto([makeStep('CC_Chg', { rate: 0.5, volt: 4.2, time: 60, record: { time: 1, volt: null, curr: 0.0001 } })]), 'record-zero', c)).toMatch(/^error Step 1/);
  });

  it('warn when a step loses the protocol\'s current limit', () => {
    const p = proto([makeStep('CCCV_Chg', { rate: 0.5, volt: 4.2, stopRate: 0.05, safety: { vUpper: 4.25, vLower: 2.4, cUpper: null } })], { safety: { ...SAFE, cUpper: 0.8 } });
    expect(msg(p, 'step-safety')).toMatch(/^warn .*current/);
  });

  it('warn when the window is far above the chemistry\'s', () => {
    expect(msg(proto(cycle), 'window-chemistry', { ...defaultCell('LFP'), vMax: 4.2 })).toMatch(/^warn .*LFP/);
    expect(codes(check(proto(cycle, { safety: { ...SAFE, vUpper: 4.5 } }), { ...cell, vMax: 4.4 }))).not.toContain('window-chemistry');
  });

  it('formation options on the command line are checked', () => {
    for (const bad of ['agingSocPct=150', 'agingSocPct=-20', 'formRate=0', 'checkCycles=1.5', 'zeroVolt=2']) {
      const r = cli('formation', '--capacity', '3', '--set', bad);
      expect(r.status, bad).toBe(1);
      expect(r.stderr).toMatch(new RegExp(bad.split('=')[0]));
    }
    expect(cli('formation', '--capacity', '3', '--set', 'agingSocPct=50').status).toBe(0);
  });
});

describe('comparing measured data', () => {
  const file = (steps) => readNeware(writeNeware(proto(steps), cell));
  const run = (o) => ({ points: 50, timed: true, capAh: 0, vEnd: 3.7, vMin: 3.7, vMax: 3.7, iMedian: 0, iBefore: null, iAbsMax: 0, iEnd: 0, ...o });
  const cc = [makeStep('CC_Chg', { rate: 0.5, time: 3600 }), makeStep('Rest', { time: 60 })];
  const charge = run({ step: 1, code: 1, duration: 3600, iMedian: 1.5, iAbsMax: 1.5, iEnd: 1.5, vEnd: 4.1, vMax: 4.1 });

  it('a test that stopped halfway is not called done', () => {
    const c = compareRuns(file(cc), [{ ...charge, duration: 1800 }]);
    expect(c.summary).toMatch(/So far/);
    expect(c.summary).not.toMatch(/It did what/);
    const at = compareRuns(file(cc), [{ ...charge, duration: 1800, vEnd: 4.2499, vMax: 4.2499 }]);
    expect(at.findings.map((x) => x.code)).toContain('run-at-safety');
  });

  it('a current during a rest is found', () => {
    const c = compareRuns(file(cc), [charge, run({ step: 2, code: 4, duration: 60, iMedian: -1, iAbsMax: 1, iEnd: -1 })]);
    expect(c.findings.map((x) => x.code)).toContain('run-rest-current');
    const ok = compareRuns(file(cc), [charge, run({ step: 2, code: 4, duration: 60, iMedian: 0.0004, iAbsMax: 1.5 })]);
    expect(ok.findings).toEqual([]);
  });

  it('a CC-CV that ran too low on a flat plateau is found', () => {
    const f = file([makeStep('CCCV_Chg', { rate: 0.5, volt: 3.65, stopRate: 0.05, time: 600 })]);
    const r = run({ step: 1, code: 7, duration: 600, iMedian: 0.3, iAbsMax: 0.3, iEnd: 0.3, vMin: 3.33, vMax: 3.34, vEnd: 3.34 });
    expect(compareRuns(f, [r]).findings.map((x) => x.code)).toContain('run-current-low');
    expect(compareRuns(f, [{ ...r, iMedian: 1.5, iAbsMax: 1.5, iEnd: 1.5 }]).findings).toEqual([]);
  });
});
