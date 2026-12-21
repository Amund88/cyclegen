// Reading .ndax data and comparing it with the step file. The .ndax here is built by hand
// (invented values) in the layout src/neware/ndax.js describes, including zip64 entries.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { deflateRawSync } from 'node:zlib';
import { readNdax } from '../src/neware/ndax.js';
import { readNeware, protocolAsFiles, exportFiles, fileToProtocol } from '../src/neware/format.js';
import { compareRuns, comparePlans, compareToPlans } from '../src/core/compare.js';
import { emptyProtocol, makeStep } from '../src/core/protocol.js';
import { defaultCell } from '../src/core/cell.js';

const st = (id, type, main = '', other = '') => `<Step${id} Step_ID="${id}" Step_Type="${type}"><Limit><Main>${main}</Main><Other>${other}</Other></Limit><Protect><Main><Volt><Upper Value="42600" /><Lower Value="24000" /></Volt></Main></Protect></Step${id}>`;
const XML = `<?xml version="1.0" encoding="GB2312"?><root><config type="Step File" version="17"><Head_Info><Scale Value="1" /><Start_Step Value="1" /><Remark Value="x" /></Head_Info><Step_Info Num="5">${[
  st(1, 4, '<Time Value="60000" />'),
  st(2, 1, '<Curr Value="2" /><Stop_Volt Value="42000" />'),
  st(3, 2, '<Curr Value="2" /><Stop_Volt Value="30000" /><Cap Value="7200" />'),
  st(4, 5, '', '<Start_Step Value="2" /><Cycle_Count Value="2" />'),
  st(5, 6)].join('')}</Step_Info></config></root>`;

// run: { step, code, t (s), mA, v0, v1, cap (Ah) }, 5 records each
const rest = { step: 1, code: 4, t: 60, mA: 0, v0: 3.2, v1: 3.2, cap: 0 };
const chg = { step: 2, code: 1, t: 3600, mA: 2, v0: 3.3, v1: 4.2, cap: 0.002 };
const dchg = { step: 3, code: 2, t: 3600, mA: -2, v0: 4.1, v1: 3.4, cap: 0.002 };
const GOOD = [rest, chg, dchg, chg, dchg];

function table(type, version, rowSize, tail, rows) {
  const per = Math.floor((4096 - 132 - tail) / rowSize);
  const b = Buffer.alloc(4096 * (1 + Math.max(1, Math.ceil(rows.length / per))));
  b[0] = type; b[2] = version;
  rows.forEach((w, k) => w(b, 4096 * (1 + Math.floor(k / per)) + 132 + (k % per) * rowSize));
  return b;
}
// untimed(k, j): leave out the timing row of record j of run k
function tables(runs, version = 14, untimed = () => false) {
  const v11 = version === 11;
  const N = 5;
  const data = []; const info = [];
  runs.forEach((r, k) => {
    for (let j = 0; j < N; j += 1) {
      const f = j / (N - 1);
      data.push((b, at) => { b.writeFloatLE((r.v0 + (r.v1 - r.v0) * f) * (v11 ? 1e4 : 1), at); b.writeFloatLE(v11 ? r.mA : r.mA / 1000, at + 4); });
      if (!untimed(k, j)) info.push((b, at) => {
        b.writeInt32LE(Math.round(r.t * f * 1000), at);
        b.writeFloatLE(r.cap * f * (v11 ? 3.6e6 : 1), at + (r.mA < 0 ? 9 : 5));
        b.writeInt32LE(1700000000, at + 33); b.writeInt32LE(k + 1, at + 37); b.writeInt32LE(k * N + j + 1, at + 41);
      });
    }
  });
  return {
    'data.ndc': table(1, version, 8, 4, data),
    'data_runInfo.ndc': table(18, version, v11 ? 47 : 55, v11 ? 63 : 59, info),
    'data_step.ndc': table(7, version, 37, 5, runs.map((r) => (b, at) => { b.writeInt32LE(r.step, at + 4); b[at + 24] = r.code; })),
  };
}
function zip(files, { zip64 = false } = {}) {
  const parts = []; const dir = []; let off = 0;
  for (const [name, raw] of Object.entries(files)) {
    const body = Buffer.from(raw); const z = deflateRawSync(body); const nm = Buffer.from(name);
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8); local.writeUInt16LE(nm.length, 26);
    const extra = zip64 ? Buffer.alloc(28) : Buffer.alloc(0);
    if (zip64) { extra.writeUInt16LE(1, 0); extra.writeUInt16LE(24, 2); [body.length, z.length, off].forEach((n, k) => extra.writeBigUInt64LE(BigInt(n), 4 + 8 * k)); }
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(8, 10);
    [[20, z.length], [24, body.length], [42, off]].forEach(([at, n]) => c.writeUInt32LE(zip64 ? 0xffffffff : n, at));
    c.writeUInt16LE(nm.length, 28); c.writeUInt16LE(extra.length, 30);
    parts.push(local, nm, z); dir.push(c, nm, extra); off += 30 + nm.length + z.length;
  }
  const cd = Buffer.concat(dir); const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...parts, cd, end]);
}
export const ndax = (runs, opt = {}) => zip({ 'Step.xml': XML, ...tables(runs, opt.version, opt.untimed) }, opt);
const compare = async (runs, opt) => { const d = await readNdax(ndax(runs, opt)); return compareRuns(readNeware(d.stepXml), d.runs); };
const codes = (c) => c.findings.map((x) => x.code);

describe('ndax reader', () => {
  for (const opt of [{ version: 14 }, { version: 11 }, { version: 14, zip64: true }]) {
    it(`reads step runs (${JSON.stringify(opt)})`, async () => {
      const { runs, records } = await readNdax(ndax(GOOD, opt));
      expect(records).toBe(25);
      expect(runs.map((r) => r.step)).toEqual([1, 2, 3, 2, 3]);
      expect(runs[2]).toMatchObject({ code: 2, duration: 3600, points: 5, timed: true });
      expect(runs[2].capAh).toBeCloseTo(0.002, 8);
      expect(runs[2].iMedian).toBeCloseTo(-0.002, 8);
      expect(runs[2].vEnd).toBeCloseTo(3.4, 5);
    });
  }

  it('refuses files it cannot read, with a reason', async () => {
    await expect(readNdax(Buffer.from('not a zip, just some text here'))).rejects.toThrow(/not a zip/);
    await expect(readNdax(zip({ 'Step.xml': XML }))).rejects.toThrow(/no data\.ndc/);
    await expect(readNdax(zip({ 'Step.xml': XML, ...tables(GOOD, 5) }))).rejects.toThrow(/version 5/);
    await expect(readNdax(ndax(GOOD).subarray(40))).rejects.toThrow();
  });
});

describe('measured data vs. step file', () => {
  it('a test that did what the file says', async () => {
    const c = await compare(GOOD);
    expect(c.finished).toBe(true);
    expect(codes(c)).toEqual(['cap-confirmed']);
    expect(c.rows.map((r) => [r.step, r.runs, r.planned])).toEqual([[1, 1, 1], [2, 2, 2], [3, 2, 2]]);
    expect(c.rows[1].ended).toEqual({ 'cutoff voltage': 2 });
  });

  it('shows simulated times only from a simulation that ran, not one that tripped', async () => {
    const d = await readNdax(ndax(GOOD));
    const sim = (stopped) => ({ stopped, execs: [{ stepIndex: 0, t0: 0, t1: 60 }] });
    const first = (stopped) => compareRuns(readNeware(d.stepXml), d.runs, sim(stopped)).rows[0].simulated;
    expect(first('end')).toBe(60);
    expect(first('safety-lower')).toBeNull();
  });

  it('a test that is still running is not an error', async () => {
    const c = await compare([rest, chg, { ...dchg, t: 600, cap: 0.0003 }]);
    expect(c.finished).toBe(false);
    expect(c.findings).toEqual([]);
    expect(c.summary).toMatch(/3 of 5/);
  });

  it('finds wrong current, early ends, limits passed, wrong order, extra runs and safety', async () => {
    expect(codes(await compare([rest, { ...chg, mA: 1.8 }, dchg, chg, dchg]))).toContain('run-current');
    expect(codes(await compare([rest, { ...chg, v1: 3.9 }, dchg, chg, dchg]))).toContain('run-early');
    expect(codes(await compare([rest, chg, { ...dchg, cap: 0.004 }, chg, dchg]))).toContain('run-past-cap');
    expect(codes(await compare([rest, { ...chg, v1: 4.3 }, dchg, chg, dchg]))).toEqual(expect.arrayContaining(['run-safety', 'run-past-volt']));
    expect(codes(await compare([rest, dchg, chg]))).toContain('order');
    expect(codes(await compare([...GOOD, chg]))).toContain('extra-runs');
    expect(codes(await compare([rest, { ...chg, code: 2, mA: -2 }, dchg]))).toContain('run-ran-as');
  });
});

describe('no wrong verdicts (from an independent review)', () => {
  const cccv = (cur) => compareRuns(readNeware(XML.replace('Step_ID="2" Step_Type="1"', 'Step_ID="2" Step_Type="7"').replace('<Stop_Volt Value="42000" />', '<Volt Value="42000" /><Stop_Curr Value="0.1" />')), [
    { step: 1, code: 4, points: 5, duration: 60, timed: true, vEnd: 3.2, vMin: 3.2, vMax: 3.2, iMedian: 0, iAbsMax: 0, iEnd: 0 },
    { step: 2, code: 7, points: 50, duration: 3600, timed: true, capAh: 0.002, vEnd: 4.2, vMin: 3.3, vMax: 4.2, iMedian: cur, iBefore: cur, iAbsMax: cur, iEnd: 0.0001 },
  ]).findings.map((x) => x.code);

  it('a last step that was cut short is not "finished"', async () => {
    const c = await compare([rest, chg, dchg, chg, { ...dchg, t: 600, cap: 0.0003, v1: 3.9 }]);
    expect(c.finished).toBe(false);
    expect(c.summary).toMatch(/last one reached none of its limits/);
  });

  it('a CC-CV step at too low a current is found', () => {
    expect(cccv(0.002)).not.toContain('run-current-low');
    expect(cccv(0.001)).toContain('run-current-low');
  });

  it('missing timing rows give no false alarm and never shift runs', async () => {
    const bad = (c) => c.findings.filter((x) => x.severity !== 'info');
    expect(bad(await compare(GOOD, { untimed: (k, j) => k === 0 && j === 4 }))).toEqual([]); // end of the rest
    expect(bad(await compare(GOOD, { untimed: (k, j) => k === 2 && j === 0 }))).toEqual([]); // start of the next step
    const gone = await compare(GOOD, { untimed: (k) => k === 1 }); // a whole run
    expect(bad(gone)).toEqual([]);
    expect(gone.summary).toMatch(/not everything could be/);
  });

  it('short pulses are checked', () => {
    const f = readNeware(XML.replace('<Time Value="60000" />', '<Time Value="10" />').replace('Step_Type="4"', 'Step_Type="2"'));
    f.steps[0].si.curr = 0.01;
    const pulse = (x) => compareRuns(f, [{ step: 1, code: 2, points: 2, duration: 0.01, timed: true, capAh: 0, vEnd: 3.2, vMin: 3.2, vMax: 3.2, iMedian: -0.01, iAbsMax: 0.01, iEnd: -0.01, ...x }]).findings.map((y) => y.code);
    expect(pulse({})).toEqual([]);
    expect(pulse({ duration: 2 })).toContain('run-past-time');
    expect(pulse({ iEnd: 0.005 })).toEqual(expect.arrayContaining(['run-direction', 'run-current']));
  });

  it('a 0 V record is a record', async () => {
    const c = await compare([{ ...rest, v0: 0, v1: 0 }, chg, dchg, chg, dchg]);
    expect(c.findings.map((x) => x.code)).toEqual(['run-safety', 'cap-confirmed']);
    expect(c.rows[1].current).toBeCloseTo(0.002, 6);
  });

  it('a step type the app does not model is not called correct', () => {
    const f = readNeware(XML.replace('Step_ID="1" Step_Type="4"', 'Step_ID="1" Step_Type="8"'));
    const c = compareRuns(f, [{ step: 1, code: 8, points: 5, duration: 30, timed: true, capAh: 0, vEnd: 4, vMin: 4, vMax: 4, iMedian: -0.001, iAbsMax: 0.001, iEnd: -0.001 }]);
    expect(c.findings.map((x) => x.code)).toContain('not-checked');
    expect(c.summary).not.toMatch(/did what/);
  });
});

describe('plan vs. the tester\'s file', () => {
  const cell = { ...defaultCell('NMC'), capacityAh: 0.002 };
  const actual = readNeware(XML);
  const asFile = (p) => protocolAsFiles(p, cell)[0].file;
  const plan = () => fileToProtocol(actual, cell.capacityAh);

  it('the same steps give no difference, also from BTS 7 units to BTS 8 units', () => {
    expect(comparePlans(asFile(plan()), actual)).toEqual([]);
  });

  it('small but real differences are differences', () => {
    const f = readNeware(XML);
    f.steps[1].si.stopVolt = 4.204;
    f.steps[3].si.count = 1001;
    const g = readNeware(XML);
    g.steps[3].si.count = 1000;
    expect(comparePlans(g, f).map((x) => x.stepIndex)).toEqual([1, 3]);
  });

  it('says when a step has settings it does not compare', () => {
    const f = readNeware(XML.replace('<Cap Value="7200" />', '<Cap Value="7200" /><Pow Value="1000" />'));
    expect(comparePlans(actual, f)).toMatchObject([{ severity: 'info', code: 'plan-not-compared' }]);
  });

  it('a plan split at a pause is compared part by part', () => {
    const p = { ...emptyProtocol(), name: 'p', exportMode: 'split', steps: [makeStep('Rest', { time: 60 }), makeStep('Pause', { label: 'Degassing' }), makeStep('CC_DChg', { rate: 1, volt: 3 }), makeStep('Rest', { time: 30 })] };
    const parts = exportFiles(p, cell);
    expect(parts.length).toBe(2);
    for (const part of parts) expect(compareToPlans(protocolAsFiles(p, cell), readNeware(part.xml)).filter((x) => x.severity === 'error')).toEqual([]);
  });

  it('names what changed', () => {
    const p = plan();
    p.steps[2].cap = 0.5;
    p.steps[3].count = 3;
    const d = comparePlans(asFile(p), actual);
    expect(d.map((x) => x.stepIndex)).toEqual([2, 3]);
    expect(d[0].message).toMatch(/capacity limit 1 mAh → 2 mAh/);
    expect(d[1].message).toMatch(/×3 → ×2/);
    const short = { ...emptyProtocol(), steps: [makeStep('Rest', { time: 60 })] };
    expect(comparePlans(asFile(short), actual).map((x) => x.code)).toContain('plan-length');
  });
});

describe('compare on the command line', () => {
  it('exit 0 when the test followed the file, 2 when not', () => {
    const dir = path.resolve('tests/.out/compare');
    fs.mkdirSync(dir, { recursive: true });
    const run = (runs) => {
      fs.writeFileSync(path.join(dir, 'd.ndax'), ndax(runs));
      return spawnSync('node', ['tools/cyclegen.mjs', 'compare', path.join(dir, 'd.ndax')], { encoding: 'utf8' });
    };
    const ok = run(GOOD);
    expect(ok.stdout).toMatch(/did what the step file says/);
    expect(ok.status).toBe(0);
    expect(run([rest, dchg]).status).toBe(2);
  });
});
