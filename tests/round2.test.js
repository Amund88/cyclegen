// Regressions from an independent review: each test failed before its fix.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { defaultCell } from '../src/core/cell.js';
import { emptyProtocol, makeStep } from '../src/core/protocol.js';
import { exportFiles, readNeware, writeNeware, fileToProtocol } from '../src/neware/format.js';
import { specToProtocol, protocolToSpec } from '../src/agent/spec.js';
import { parseRate, parsePower } from '../src/ui/describe.js';

const cell = defaultCell('NMC');
const SAFE = { vUpper: 4.25, vLower: 2.4, cUpper: null };
const proto = (steps, more = {}) => ({ ...emptyProtocol(), name: 'T', steps, safety: SAFE, ...more });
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
