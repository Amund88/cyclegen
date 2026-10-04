import { describe, it, expect } from 'vitest';
import { writeNeware, readNeware, fileToProtocol, UNITS } from '../src/neware/format.js';
import { defaultCell } from '../src/core/cell.js';
import { emptyProtocol, makeStep } from '../src/core/protocol.js';
import { EXAMPLES } from '../src/core/examples.js';

const cell = defaultCell('NMC');

const attr = (xml, step, path) => {
  // crude but explicit: find <StepN ...> block, then the element
  const block = xml.split(`<Step${step} `)[1].split(`</Step${step}>`)[0];
  const m = block.match(new RegExp(`<${path} Is_Select="(\\d)" Value="([^"]*)"`));
  return m ? { sel: m[1], value: m[2] } : null;
};

describe('neware writer', () => {
  const p = {
    ...emptyProtocol(),
    name: 'unit test',
    steps: [
      makeStep('Rest', { time: 3600 }),
      makeStep('CCCV_Chg', { rate: 0.5, volt: 4.2, stopRate: 0.05 }),
      makeStep('CC_DChg', { rate: 4.1 / 3, volt: 2.5 }),
    ],
    safety: { vUpper: 4.25, vLower: 2.4, cUpper: 2 },
  };
  p.steps.push(makeStep('Cycle', { target: p.steps[1].id, count: 100 }));
  const xml = writeNeware(p, cell);

  it('uses the reference unit scaling (V x1e4, A x1e6, s x1e3)', () => {
    expect(UNITS).toEqual({ volt: 1e4, curr: 1e6, time: 1e3, cap: 3.6e9 });
    expect(attr(xml, 1, 'Time')).toBeTruthy();
    expect(xml).toContain('<Time Is_Select="1" Value="3600000" />');
    expect(xml).toContain('<Curr Is_Select="1" Value="1500000" />'); // 0.5C x 3 Ah
    expect(xml).toContain('<Volt Is_Select="1" Value="42000" />');
    expect(xml).toContain('<Stop_Curr Is_Select="1" Value="150000" />');
  });

  it('writes integers only (4.1 A must not become 4099999.9999999995)', () => {
    expect(xml).toContain('<Curr Is_Select="1" Value="4100000" />');
    const values = [...xml.matchAll(/Is_Select="\d" Value="([^"]*)"/g)].map((m) => m[1]);
    for (const v of values) expect(v).toMatch(/^-?\d+$/);
  });

  it('CC steps use Stop_Volt, CC-CV steps use Volt', () => {
    const cc = xml.split('<Step3 ')[1].split('</Step3>')[0];
    expect(cc).toContain('<Stop_Volt Is_Select="1" Value="25000" />');
    expect(cc).toContain('<Volt Is_Select="0" Value="0" />');
  });

  it('loops point at the 1-based step number', () => {
    const loop = xml.split('<Step4 ')[1].split('</Step4>')[0];
    expect(loop).toContain('Step_Type="5"');
    expect(loop).toContain('<Start_Step Is_Select="1" Value="2" />');
    expect(loop).toContain('<Cycle_Count Is_Select="1" Value="100" />');
  });

  it('appends an End step and declares the right step count', () => {
    expect(xml).toContain('<Step_Info Num="5">');
    expect(xml).toContain('<Step5 Step_ID="5" Step_Type="6">');
  });

  it('keeps the 1024-character Pulse_StepArg intact', () => {
    expect(xml).toContain(`<Pulse_StepArg Value="${'0'.repeat(1024)}" />`);
  });

  it('writes ASCII only: accents dropped, other scripts as character references that read back', () => {
    const p = { ...emptyProtocol(), name: 'Før test', remark: 'Formasjon før aldring – 化成 & <ok>', steps: [makeStep('Rest', { time: 60 })] };
    const xml = writeNeware(p, cell);
    expect(/^[\x00-\x7e]*$/.test(xml)).toBe(true);
    expect(readNeware(xml).meta.remark).toBe('Formasjon for aldring - 化成 & <ok>');
  });

  it('writes the safety window into every working step', () => {
    for (const n of [1, 2, 3, 4]) {
      const block = xml.split(`<Step${n} `)[1].split(`</Step${n}>`)[0];
      expect(block).toMatch(/<Volt>\s*<Upper Is_Select="1" Value="42500" \/>\s*<Lower Is_Select="1" Value="24000" \/>/);
      expect(block).toMatch(/<Curr>\s*<Upper Is_Select="1" Value="6000000" \/>/);
    }
  });
});

describe('neware reader', () => {
  it('round-trips every example protocol', () => {
    for (const ex of Object.values(EXAMPLES)) {
      const p = ex.build(cell);
      if (p.steps.some((x) => x.type === 'Pause')) continue; // split exports: covered in formation.test.js
      const back = fileToProtocol(readNeware(writeNeware(p, cell)), cell.capacityAh);
      expect(back.steps).toHaveLength(p.steps.length);
      back.steps.forEach((s, i) => {
        const o = p.steps[i];
        expect(s.type).toBe(o.type);
        for (const k of ['rate', 'volt', 'stopRate', 'time', 'cap', 'count']) {
          if (o[k] == null) expect(s[k]).toBeUndefined();
          else expect(s[k]).toBeCloseTo(o[k], 6);
        }
        if (o.type === 'Cycle') {
          expect(back.steps.findIndex((x) => x.id === s.target)).toBe(p.steps.findIndex((x) => x.id === o.target));
        }
      });
      expect(back.safety.vUpper).toBeCloseTo(p.safety.vUpper, 6);
      expect(back.safety.vLower).toBeCloseTo(p.safety.vLower, 6);
    }
  });

  it('converts currents with the given capacity', () => {
    const p = { ...emptyProtocol(), steps: [makeStep('CC_Chg', { rate: 1, volt: 4.2 })] };
    const file = readNeware(writeNeware(p, cell)); // 3 A in the file
    expect(file.steps[0].si.curr).toBeCloseTo(3, 9);
    expect(fileToProtocol(file, 1.5).steps[0].rate).toBeCloseTo(2, 9);
  });

  it('keeps unknown step types and reports file problems', () => {
    const xml = writeNeware({ ...emptyProtocol(), steps: [makeStep('Rest', { time: 1 })] }, cell)
      .replace('Step_Type="4"', 'Step_Type="13"')
      .replace('<Scale Value="1000" />', '<Scale Value="100" />')
      .replace('<Step_Info Num="2">', '<Step_Info Num="3">');
    const file = readNeware(xml);
    expect(file.steps[0].type).toBe('Unknown');
    expect(file.steps[0].code).toBe(13);
    expect(file.warnings.join(' ')).toMatch(/Scale is 100/);
    expect(file.warnings.join(' ')).toMatch(/declares 3 steps but the file contains 2/);
  });

  it('per-step safety limits survive when steps disagree', () => {
    const xml = writeNeware({
      ...emptyProtocol(),
      steps: [makeStep('Rest', { time: 1 }), makeStep('Rest', { time: 1 })],
      safety: { vUpper: 4.25, vLower: 2.4 },
    }, cell).replace('<Upper Is_Select="1" Value="42500" />', '<Upper Is_Select="1" Value="43000" />');
    const p = fileToProtocol(readNeware(xml), cell.capacityAh);
    const eff = (s) => s.safety ?? p.safety;
    expect(eff(p.steps[0]).vUpper).toBeCloseTo(4.3, 6);
    expect(eff(p.steps[1]).vUpper).toBeCloseTo(4.25, 6);
  });

  it('keeps per-step record conditions (e.g. fast recording on pulses)', () => {
    const steps = [makeStep('Rest', { time: 600 }), makeStep('CC_DChg', { rate: 2, volt: 2.5, time: 10, record: { time: 0.1, volt: null, curr: null } }), makeStep('Rest', { time: 40 })];
    const p = { ...emptyProtocol(), name: 'r', steps };
    const back = fileToProtocol(readNeware(writeNeware(p, cell)), cell.capacityAh, 'r');
    expect(back.record.time).toBe(10);
    expect(back.steps[1].record.time).toBe(0.1);
    expect(back.steps[0].record).toBeUndefined();
    expect(writeNeware(back, cell)).toBe(writeNeware(p, cell));
  });

  it('rejects files that are not Neware step files', () => {
    expect(() => readNeware('<root><foo/></root>')).toThrow(/Not a Neware step file/);
    expect(() => readNeware('hello <<<')).toThrow(/^Not a valid XML file/);
  });
});

describe('neware: import -> export keeps what the model does not represent', () => {
  const base = writeNeware({
    ...emptyProtocol(),
    steps: [makeStep('CC_DChg', { rate: 0.5, volt: 2.5 }), makeStep('Rest', { time: 60 })],
    safety: { vUpper: 4.25, vLower: 2.4 },
  }, cell);

  it('keeps pulse/sim definitions, extra limits, protections, header and record current', () => {
    const block1 = base.split('<Step1 ')[1].split('</Step1>')[0];
    const edited = base.replace(block1, block1
      .replace('<Pow Is_Select="0" Value="0" />', '<Pow Is_Select="1" Value="5000" />')
      .replace('<Param1 Is_Select="0" Value="0" />', '<Param1 Is_Select="1" Value="7" />')
      .replace(/<Lower Is_Select="0" Value="0" \/>(\s*<\/Curr>)/, '<Lower Is_Select="1" Value="100" />$1')
      .replace('<Delay_Time Is_Select="0" Value="0" />', '<Delay_Time Is_Select="1" Value="2000" />')
      .replace('<Sim_FilePath Value="" />', '<Sim_FilePath Value="C:\\drive.csv" />')
      .replace('<Pulse_Mode Value="0" />', '<Pulse_Mode Value="2" />')
      .replace(/<Record>\s*<Main>\s*<Time Is_Select="1" Value="10000" \/>\s*<Volt Is_Select="1" Value="100" \/>\s*<Curr Is_Select="0" Value="0" \/>/,
        (m) => m.replace('<Curr Is_Select="0" Value="0" />', '<Curr Is_Select="1" Value="30000" />')))
      .replace('<Creator Value="" />', '<Creator Value="lab A" />')
      .replace(/<Remark Value="[^"]*" \/>/, '<Remark Value="keep me" />');
    const again = writeNeware(fileToProtocol(readNeware(edited), cell.capacityAh, 'x'), cell);
    const out1 = again.split('<Step1 ')[1].split('</Step1>')[0];
    expect(out1).toContain('<Pow Is_Select="1" Value="5000" />');
    expect(out1).toContain('<Param1 Is_Select="1" Value="7" />');
    expect(out1).toContain('<Lower Is_Select="1" Value="100" />');
    expect(out1).toContain('<Delay_Time Is_Select="1" Value="2000" />');
    expect(out1).toContain('<Sim_FilePath Value="C:\\drive.csv" />');
    expect(out1).toContain('<Pulse_Mode Value="2" />');
    expect(out1).toContain('<Curr Is_Select="1" Value="30000" />');
    expect(again).toContain('<Creator Value="lab A" />');
    expect(again).toContain('<Remark Value="keep me" />');
  });

  it('per-step safety: a loop step\'s Protect does not switch the file to per-step mode; new steps inherit the window', () => {
    const a = makeStep('CC_Chg', { rate: 0.5, volt: 4.2 });
    const xml = writeNeware({
      ...emptyProtocol(),
      steps: [a, makeStep('CC_DChg', { rate: 0.5, volt: 2.5 }), makeStep('Cycle', { target: a.id, count: 2 })],
      safety: { vUpper: 4.25, vLower: 2.4 },
    }, cell)
      // a loop step with no protection must not switch the file to per-step mode
      .replace(/(<Step3 [\s\S]*?<Volt>\s*)<Upper Is_Select="1" Value="42500" \/>\s*<Lower Is_Select="1" Value="24000" \/>/,
        '$1<Upper Is_Select="0" Value="0" />\n<Lower Is_Select="0" Value="0" />');
    const p = fileToProtocol(readNeware(xml), cell.capacityAh);
    // the loop keeps its own (empty) protection so the file round-trips; working steps share the window
    expect(p.steps.filter((s) => s.type !== 'Cycle').some((s) => s.safety)).toBe(false);
    expect(p.safety.vUpper).toBeCloseTo(4.25, 6);

    const mixed = xml.replace('<Upper Is_Select="1" Value="42500" />', '<Upper Is_Select="1" Value="43000" />');
    const q = fileToProtocol(readNeware(mixed), cell.capacityAh);
    expect(q.safety.vUpper).toBeCloseTo(4.3, 6);
    expect(q.steps[2].safety).toEqual({ vUpper: null, vLower: null, cUpper: null }); // as in the file
    expect(writeNeware(fileToProtocol(readNeware(xml), cell.capacityAh), cell)).toBe(writeNeware(p, cell));
  });
});
