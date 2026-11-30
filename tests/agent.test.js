// The agent interface: protocol spec <-> protocol, the headless report, the CLI.
import { describe, it, expect } from 'vitest';
import { readFileSync, mkdirSync, writeFileSync, existsSync, rmSync } from 'fs';
import { join } from 'path';
import { spawnSync } from 'child_process';
import { specToProtocol, protocolToSpec, SpecError } from '../src/agent/spec.js';
import { analyze, reportText } from '../src/agent/report.js';
import { plotSvg, reportHtml } from '../src/agent/plot.js';
import { readNeware, fileToProtocol, exportFiles } from '../src/neware/format.js';
import { inferStart } from '../src/core/protocol.js';
import { defaultCell } from '../src/core/cell.js';
import { EXAMPLES, buildFormation } from '../src/core/examples.js';

const nmc = (capacityAh = 3) => ({ ...defaultCell('NMC'), capacityAh });
const problemsOf = (spec) => {
  try { specToProtocol(spec); } catch (e) { if (e instanceof SpecError) return e.problems; throw e; }
  return [];
};
const base = (steps, extra = {}) => ({ name: 't', cell: { chemistry: 'NMC', capacityAh: 3 }, steps, ...extra });

describe('spec -> protocol', () => {
  it('parses friendly values relative to the cell', () => {
    const { protocol: p } = specToProtocol(base([
      { type: 'CCCV_Chg', name: 'chg', rate: 'C/3', volt: '4.2V', stopRate: '150mA', time: '5h' },
      { type: 'Rest', time: '30m' },
      { type: 'CC_DChg', rate: '1.5A', volt: 2.5, cap: '80%' },
      { type: 'CC_Chg', rate: 0.5, volt: 4.2, cap: '0.6Ah' },
      { type: 'Cycle', target: 'chg', count: 10 },
    ]));
    const s = p.steps;
    expect(s[0].rate).toBeCloseTo(1 / 3);
    expect(s[0].stopRate).toBeCloseTo(0.05);
    expect(s[0].time).toBe(18000);
    expect(s[1].time).toBe(1800);
    expect(s[2].rate).toBeCloseTo(0.5);
    expect(s[2].cap).toBeCloseTo(0.8);
    expect(s[3].cap).toBeCloseTo(0.2);
    expect(s[4].target).toBe(s[0].id);
    expect(s[4].count).toBe(10);
    expect(p.safety).toEqual({ vUpper: 4.25, vLower: 2.4, cUpper: null }); // the app's default
  });

  it('resolves loop targets by label and by 1-based step number', () => {
    const { protocol: p } = specToProtocol(base([
      { type: 'CC_DChg', label: 'Check', rate: 1, volt: 2.5 },
      { type: 'CCCV_Chg', rate: 1, volt: 4.2, stopRate: 0.05 },
      { type: 'Cycle', target: 'Check', count: 3 },
      { type: 'Cycle', target: 2, count: 2 },
    ]));
    expect(p.steps[2].target).toBe(p.steps[0].id);
    expect(p.steps[3].target).toBe(p.steps[1].id);
  });

  it('requires the cell capacity: every exported amp depends on it', () => {
    expect(problemsOf({ steps: [{ type: 'Rest', time: 60 }] }).join(' ')).toMatch(/"cell" is required/);
    expect(problemsOf({ cell: { chemistry: 'NMC' }, steps: [{ type: 'Rest', time: 60 }] }).join(' ')).toMatch(/capacityAh is required/);
    expect(problemsOf({ cell: { capacityAh: 3 }, steps: [{ type: 'Rest', time: 60 }] }).join(' ')).toMatch(/chemistry/);
  });

  it('refuses unknown keys and fields the step type does not use, naming the right type', () => {
    const p = problemsOf(base([
      { type: 'CC_Chg', rate: 0.5, stopVolt: 4.2 },
      { type: 'Rest', time: 60, volt: 4.2 },
      { type: 'CC_Chg', rate: 0.5, volt: 4.2, stopRate: 0.05 },
    ], { colour: 'red' }));
    expect(p.join('\n')).toMatch(/Unknown top-level key "colour"/);
    expect(p.join('\n')).toMatch(/"stopVolt" is not a field of CC_Chg/);
    expect(p.join('\n')).toMatch(/"volt" is not a field of Rest/);
    expect(p.join('\n')).toMatch(/"stopRate" is not a field of CC_Chg \(it is used by CV_Chg/);
  });

  it('refuses bad values, types and loop targets, listing every problem at once', () => {
    const p = problemsOf(base([
      { type: 'CCCV_Charge', rate: 1 },
      { type: 'Rest', time: '1:30' },
      { type: 'CC_DChg', rate: 'fast', volt: 2.5 },
      { type: 'Cycle', target: 'nope', count: 2 },
      { type: 'Cycle', target: 9, count: 2.5 },
      { type: 'Cycle', target: 6, count: 2 },
    ]));
    expect(p.length).toBeGreaterThanOrEqual(6);
    const t = p.join('\n');
    expect(t).toMatch(/unknown type "CCCV_Charge"/);
    expect(t).toMatch(/time "1:30" is not a duration/);
    expect(t).toMatch(/rate "fast"/);
    expect(t).toMatch(/no step is named or labelled "nope"/);
    expect(t).toMatch(/step number 9 does not exist/);
    expect(t).toMatch(/count must be a whole number/);
    expect(t).toMatch(/must come before the loop step/);
  });

  it('keeps where a protocol came from (basedOn) through spec -> protocol -> spec', () => {
    const { protocol, cell } = specToProtocol(base([{ type: 'Rest', time: 60 }], { basedOn: 'Formation.json' }));
    expect(protocol.basedOn).toBe('Formation.json');
    expect(protocolToSpec(protocol, cell).basedOn).toBe('Formation.json');
  });

  it('infers the start state like the app and says so', () => {
    const { protocol, notes } = specToProtocol(base([{ type: 'CC_DChg', rate: 1, volt: 2.5 }]));
    expect(protocol.start).toEqual({ empty: false, soc: 1 });
    expect(notes[0]).toMatch(/100 % SOC/);
    expect(specToProtocol(base([{ type: 'Rest', time: 60 }], { start: { soc: '30%' } })).protocol.start.soc).toBeCloseTo(0.3);
  });
});

describe('protocol -> spec -> protocol', () => {
  it('a built-in example exports the same file through the spec', () => {
    for (const key of ['formationCycling', 'cycleLife']) {
      const cell = nmc(2.5);
      const p = EXAMPLES[key].build(cell);
      const spec = JSON.parse(JSON.stringify(protocolToSpec(p, cell)));
      const back = specToProtocol(spec);
      expect(back.cell.capacityAh).toBe(2.5);
      expect(exportFiles(back.protocol, back.cell).map((f) => f.xml)).toEqual(exportFiles(p, cell).map((f) => f.xml));
    }
  });

  it('an opened file exports the same through the spec (raw file data rides along in _file)', () => {
    for (const name of ['Formation_cycling.xml', 'Formation_cycling_part2.xml', 'bts-check.xml']) {
      const xml = readFileSync(join('examples', name), 'utf8');
      const cap = name === 'bts-check.xml' ? 1 : 3;
      const cell = nmc(cap);
      const p = fileToProtocol(readNeware(xml), cap, name);
      const spec = JSON.parse(JSON.stringify(protocolToSpec(p, cell)));
      const back = specToProtocol(spec);
      expect(back.protocol.steps.map((s) => s.type)).toEqual(p.steps.map((s) => s.type));
      expect(exportFiles(back.protocol, back.cell)[0].xml).toBe(exportFiles(p, cell)[0].xml);
    }
  });
});

describe('headless report', () => {
  it('an opened file stops at its mid-file End, like the channel', () => {
    const xml = readFileSync('examples/Formation_cycling.xml', 'utf8');
    const file = readNeware(xml);
    const cell = nmc(3);
    const p = fileToProtocol(file, 3, 'fc');
    p.start = inferStart(p, cell.initialSoc);
    const a = analyze(p, cell, { mode: 'inspect', file });
    expect(a.report.issues.some((x) => x.code === 'end-mid' && x.severity === 'warn')).toBe(true);
    expect(a.report.run.stoppedBy).toMatch(/End step/);
    const b = analyze(p, cell, { mode: 'inspect', file, restartAfterEnd: true });
    expect(b.report.run.stoppedBy).toBe('end of protocol');
    expect(b.report.steps[16].loopReached).toBe(4 * 47);
  });

  it('reports per step, with amps at the stated capacity, and draws a plot', () => {
    const cell = nmc(5);
    const p = buildFormation(cell);
    const a = analyze(p, cell);
    expect(a.report.counts.error).toBe(0);
    const formation = a.report.steps.find((s) => s.label === 'Formation charge');
    expect(formation.amps).toBe('C/10 = 500 mA, stop C/50 = 100 mA');
    expect(formation.endedBy).toEqual({ 'stop current': 1 });
    expect(reportText(a.report)).toMatch(/Formation charge/);
    const svg = plotSvg(a.sim, p, a.cell, a.issues);
    expect(svg).toMatch(/^<svg/);
    expect(svg).toMatch(/Aging/);
    expect(reportHtml(a.report, svg)).toMatch(/<title>Formation/);
    expect(JSON.stringify(a.report).length).toBeLessThan(20000); // no sample arrays in the report
  });
});

describe('cli', { timeout: 30000 }, () => {
  const cli = (...args) => spawnSync(process.execPath, ['tools/cyclegen.mjs', ...args], { encoding: 'utf8' });
  const dir = join('tests', '.out', 'cli'); // inside the project, git-ignored
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });

  it('refuses to export a protocol with errors unless forced', () => {
    const spec = join(dir, 'bad.json');
    writeFileSync(spec, JSON.stringify(base([{ type: 'CCCV_Chg', rate: 0.5, volt: 4.4, stopRate: 0.05 }])));
    const r = cli('export', spec, '-o', dir);
    expect(r.status).toBe(3);
    expect(r.stderr).toMatch(/above the cell max/);
    expect(cli('check', spec).status).toBe(2);
    expect(cli('export', spec, '-o', dir, '--force').status).toBe(0);
    expect(existsSync(join(dir, 't.xml'))).toBe(true);
  });

  it('reports spec problems as JSON', () => {
    const spec = join(dir, 'typo.json');
    writeFileSync(spec, JSON.stringify(base([{ type: 'Rest', tme: 60 }])));
    const r = cli('check', spec, '--json');
    expect(r.status).toBe(1);
    expect(JSON.parse(r.stdout).problems[0]).toMatch(/"tme" is not a field of Rest/);
  });

  it('needs the capacity to read a step file', () => {
    expect(cli('inspect', 'examples/Formation_cycling.xml').stderr).toMatch(/--capacity/);
  });
});
