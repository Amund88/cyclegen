// BTS 8 step files (config version 17). The fixture is hand-written with invented values;
// only its structure follows real files: no Is_Select, Scale 1, currents in mA, Whole_Prt.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { readNeware, fileToProtocol, writeNeware, exportFiles } from '../src/neware/format.js';
import { defaultCell } from '../src/core/cell.js';
import { analyze } from '../src/agent/report.js';
import { protocolToSpec, specToProtocol } from '../src/agent/spec.js';

const step = (id, type, body = '') => `<Step${id} Step_ID="${id}" Step_Type="${type}">${body}</Step${id}>`;
const limit = (x) => `<Limit><Main>${x}</Main></Limit>`;
const loop = (to, n) => `<Limit><Other><Start_Step Value="${to}" /><Cycle_Count Value="${n}" /></Other></Limit>`;
const volts = (lo, hi) => `<Protect><Main><Volt><Upper Value="${hi}" /><Lower Value="${lo}" /></Volt></Main></Protect>`;
const WHOLE = `<Protect><Main><Volt><Upper Value="42600" /><Lower Value="24000" /></Volt><Curr><Upper Value="7.5" /><Lower Value="-7.5" /></Curr></Main><Aux><Temp><Upper Value="500" /></Temp></Aux></Protect><Record><Main><Time Value="2000" /></Main></Record>`;
const STEPS = [
  step(1, 4, limit('<Time Value="90000" />')),
  step(2, 7, limit('<Curr Value="1.25" /><Volt Value="42000" /><Stop_Curr Value="0.125" />')),
  step(3, 2, `<Record><Main><Time Value="5000" /></Main></Record>${limit('<Curr Value="1.25" /><Stop_Volt Value="25000" /><Cap Value="9000" />')}`),
  step(4, 5, loop(2, 3)),
  step(5, 6),
];
const file = ({ whole = WHOLE, steps = STEPS, version = 17, scale = 1 } = {}) => `<?xml version="1.0" encoding="GB2312"?><root><config type="Step File" version="${version}"><Head_Info><Operate Value="65" /><Scale Value="${scale}" /><Start_Step Value="1" Hide_Ctrl_Step="0" /><Remark Value="made up" /></Head_Info><Whole_Prt>${whole}</Whole_Prt><Step_Info Num="${steps.length}">${steps.join('')}</Step_Info></config></root>`;
const cell = { ...defaultCell('NMC'), capacityAh: 0.0025 };

describe('BTS 8 step files', () => {
  it('reads values without Is_Select, with currents in mA at Scale 1', () => {
    const f = readNeware(file());
    expect(f.steps.map((s) => s.type)).toEqual(['Rest', 'CCCV_Chg', 'CC_DChg', 'Cycle', 'End']);
    expect(f.steps[0].si.time).toBe(90);
    expect(f.steps[1].si).toMatchObject({ curr: 0.00125, volt: 4.2, stopCurr: 0.000125 });
    expect(f.steps[2].si).toMatchObject({ stopVolt: 2.5 });
    expect(f.steps[2].si.capAh).toBeCloseTo(0.0025, 12); // 9000 mA*s
    expect(f.steps[3].si).toMatchObject({ startStep: 2, count: 3 });
    expect(f.warnings.join(' ')).not.toMatch(/Scale/);
  });

  it('checks and simulates without false errors, and runs the loop 3 times', () => {
    const p = fileToProtocol(readNeware(file()), cell.capacityAh);
    const a = analyze(p, cell, { mode: 'inspect' });
    expect(a.issues.filter((i) => i.severity === 'error')).toEqual([]);
    expect(a.report.steps[1].runs).toBe(3);
  });

  it('uses the file-level limits and recording where a step has none', () => {
    const f = readNeware(file());
    expect(f.steps[1].protect).toMatchObject({ vUpper: 4.26, vLower: 2.4, aUpper: 0.0075 });
    expect(f.steps[1].record.time).toBe(2);
    expect(f.steps[2].record.time).toBe(5);
    expect(f.warnings.join(' ')).toMatch(/Whole_Prt\/Protect\/Aux\/Temp\/Upper/);
  });

  it('a step\'s own limits win over the file-level ones, with a warning', () => {
    const steps = [...STEPS];
    steps[0] = step(1, 4, limit('<Time Value="90000" />') + volts(1000, 42600));
    const f = readNeware(file({ steps }));
    expect(f.steps[0].protect).toMatchObject({ vUpper: 4.26, vLower: 0.1 });
    expect(f.warnings.join(' ')).toMatch(/Step 1: safety limits differ/);
  });

  it('names every file-level setting it does not use', () => {
    const w = readNeware(file({ whole: `${WHOLE}<Protect2 Value="1" /><Limit><Main><Volt Value="1" /></Main></Limit>` })).warnings.join(' ');
    expect(w).toMatch(/Whole_Prt\/Protect2/);
    expect(w).toMatch(/Whole_Prt\/Limit\/Main\/Volt/);
  });

  it('a limit switched off on the step stays off; a partly set step gets the warning', () => {
    const steps = [...STEPS];
    steps[0] = step(1, 4, `${limit('<Time Value="90000" />')}<Protect><Main><Volt><Upper Value="42600" /><Lower Is_Select="0" Value="0" /></Volt></Main></Protect>`);
    const f = readNeware(file({ steps }));
    expect(f.steps[0].protect.vLower).toBeNull();
    expect(f.warnings.join(' ')).toMatch(/Step 1: safety limits differ/);
  });

  it('current limits are signed: the negative lower one guards discharge', () => {
    const whole = (hi, lo) => `<Protect><Main><Volt><Upper Value="42600" /><Lower Value="24000" /></Volt><Curr><Upper Value="${hi}" /><Lower Value="${lo}" /></Curr></Main></Protect>`;
    const codes = (hi, lo) => {
      const steps = [step(1, 2, limit('<Curr Value="5" /><Stop_Volt Value="25000" />')), step(2, 6)];
      const p = fileToProtocol(readNeware(file({ whole: whole(hi, lo), steps })), 0.005);
      return analyze(p, { ...cell, capacityAh: 0.005 }, { mode: 'inspect' }).issues.map((i) => i.code);
    };
    expect(codes(3, -7)).not.toContain('safety-at-target');
    expect(codes(7, -3)).toContain('safety-at-target');
  });

  it('keeps the unit warnings after a trip through a spec', () => {
    const again = (scale) => {
      const p = fileToProtocol(readNeware(file({ scale })), cell.capacityAh);
      const back = specToProtocol(JSON.parse(JSON.stringify(protocolToSpec(p, cell))));
      return analyze(back.protocol, back.cell).issues.map((i) => i.code);
    };
    expect(again(1)).toContain('bts8-cap');
    expect(again(10)).toContain('file-scale');
  });

  it('Is_Select="0" is still off, and Scale 1000 still means µA', () => {
    const steps = [step(1, 1, limit('<Curr Value="2000" /><Stop_Volt Is_Select="0" Value="42000" /><Time Value="1000" />')), step(2, 6)];
    const s = readNeware(file({ steps, scale: 1000 })).steps[0];
    expect(s.si.stopVolt).toBeNull();
    expect(s.si.curr).toBe(0.002);
  });

  it('a version 15 file still needs Is_Select', () => {
    expect(readNeware(file({ version: 15, scale: 1000 })).steps[0].si.time).toBeNull();
  });

  it('is never exported, also after a trip through a spec', () => {
    const p = fileToProtocol(readNeware(file()), cell.capacityAh);
    expect(() => writeNeware(p, cell)).toThrow(/BTS 8/);
    const back = specToProtocol(JSON.parse(JSON.stringify(protocolToSpec(p, cell))));
    expect(() => exportFiles(back.protocol, back.cell)).toThrow(/BTS 8/);
  });

  it('the command line refuses the export even with --force, and writes nothing', () => {
    const dir = path.resolve('tests/.out/bts8');
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'in.xml'), file());
    const r = spawnSync('node', ['tools/cyclegen.mjs', 'export', path.join(dir, 'in.xml'), '--capacity', '0.0025', '--force', '-o', path.join(dir, 'out')], { encoding: 'utf8' });
    expect(r.status).toBe(3);
    expect(r.stderr).toMatch(/BTS 8/);
    expect(fs.existsSync(path.join(dir, 'out'))).toBe(false);
  });
});
