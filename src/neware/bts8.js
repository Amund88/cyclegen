// Trial writer for BTS 8 step files (config version 17, Scale 1).
//
// Layout and units follow the exporter of Empa's aurora-unicycler (MIT, (c) 2025 Empa,
// github.com/EmpaEconversion/aurora-unicycler), which its authors tested on BTS 8.0.0:
//   voltage 0.1 mV, time ms, current mA with decimals, capacity mA*s.
// That exporter has no CC-CV step, no capacity limit on a step and no protection on a step.
// For those, two other public projects agree with the fields written here (read, not copied):
//   github.com/Interphases-Lab/neware8, a BTS 8 controller driver based on captures of the
//   manufacturer's own traffic: CC-CV with Curr/Volt/Stop_Curr, Cap in mA*s, signed limits per step
//   github.com/DigiBatt/bmgen, a protocol generator: CC-CV charge = 7 with the same fields
// Still unproven until a file has been opened in BTS 8; examples/bts8-check.xml holds one of each.
//
// Only protocols made here are written: a file's own settings that the model doesn't hold
// (noBts8 below) are refused rather than converted.

import { STEP_TYPES, isCurrentStep, usesCV, loopCount } from '../core/protocol.js';
import { toAscii } from '../core/format.js';

const attr = (s) => toAscii(String(s))
  .replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
  .replace(/[^\x00-\x7e]/gu, (c) => `&#${c.codePointAt(0)};`);
const FACTOR = { Volt: 1e4, Time: 1e3, Curr: 1e3, Cap: 3.6e6 };
// Whole 0.1 mV and ms; currents and capacities with up to 6 decimals.
const num = (kind, v) => String(kind === 'Volt' || kind === 'Time' ? Math.round(v * FACTOR[kind]) : +(v * FACTOR[kind]).toFixed(6));

const node = (name, attrs, kids = []) => ({ name, attrs, kids: kids.filter(Boolean) });
const field = (name, kind, v) => (v == null ? null : node(name, { Value: num(kind, v) }));
const group = (name, kids) => { const k = kids.filter(Boolean); return k.length ? node(name, {}, k) : null; };
function print(n, depth = 0) {
  const pad = '  '.repeat(depth);
  const at = Object.entries(n.attrs).map(([k, v]) => ` ${k}="${attr(v)}"`).join('');
  return n.kids.length ? [`${pad}<${n.name}${at}>`, ...n.kids.map((k) => print(k, depth + 1)), `${pad}</${n.name}>`].join('\r\n') : `${pad}<${n.name}${at}/>`;
}

const finite = (v) => (Number.isFinite(v) ? v : null);
const positive = (v) => (v > 0 ? v : null);
const key = (o) => JSON.stringify(o);

export function writeBts8(protocol, cell, { date = new Date(), guid = globalThis.crypto.randomUUID() } = {}) {
  const cap = cell.capacityAh;
  const amps = (c) => (c > 0 ? c * cap : null);
  // the pause is an End step, as in the version 15 file
  const steps = protocol.steps.map((s) => (s.type === 'Pause' ? { type: 'End' } : s));
  if (!steps.length || steps[steps.length - 1].type !== 'End') steps.push({ type: 'End' });
  const works = (s) => s.type === 'Rest' || isCurrentStep(s.type);

  const limitsOf = (s) => {
    const p = s.safety ?? protocol.safety ?? {};
    return { up: finite(p.vUpper), low: finite(p.vLower), amps: amps(p.cUpper) };
  };
  const recordOf = (s) => {
    const r = s.record ?? protocol.record ?? {};
    return { time: positive(r.time), volt: positive(r.volt), amps: amps(r.curr) };
  };
  // Current limits are signed: the upper one guards charge, a negative lower one discharge.
  const protectXml = (l) => group('Protect', [group('Main', [
    group('Volt', [field('Upper', 'Volt', l.up), field('Lower', 'Volt', l.low)]),
    group('Curr', [field('Upper', 'Curr', l.amps), field('Lower', 'Curr', l.amps == null ? null : -l.amps)]),
  ])]);
  const recordXml = (r) => group('Record', [group('Main', [field('Time', 'Time', r.time), field('Volt', 'Volt', r.volt), field('Curr', 'Curr', r.amps)])]);

  // One setting for the whole file, or one on every step. Never both: BTS 8 runs the file's
  // and the step's record conditions side by side, and which limit wins is not known.
  const live = steps.filter(works);
  const shared = (of) => new Set(live.map((s) => key(of(s)))).size <= 1;
  const oneLimit = shared(limitsOf);
  const oneRecord = shared(recordOf);
  const whole = live[0] ?? {};

  const stepNode = (s, i) => {
    const kids = [];
    if (works(s)) {
      const main = [];
      if (isCurrentStep(s.type)) main.push(field('Curr', 'Curr', amps(s.rate)));
      if (usesCV(s.type)) main.push(field('Volt', 'Volt', finite(s.volt)), field('Stop_Curr', 'Curr', amps(s.stopRate)));
      main.push(field('Time', 'Time', positive(s.time)));
      if (isCurrentStep(s.type)) {
        if (!usesCV(s.type)) main.push(field('Stop_Volt', 'Volt', finite(s.volt)));
        main.push(field('Cap', 'Cap', s.cap > 0 ? s.cap * cap : null));
      }
      if (!oneRecord) kids.push(recordXml(recordOf(s)));
      kids.push(group('Limit', [group('Main', main)]));
      if (!oneLimit) kids.push(protectXml(limitsOf(s)));
    } else if (s.type === 'Cycle') {
      const target = protocol.steps.findIndex((x) => x.id === s.target);
      kids.push(group('Limit', [group('Other', [
        target >= 0 ? node('Start_Step', { Value: target + 1 }) : null,
        loopCount(s) ? node('Cycle_Count', { Value: loopCount(s) }) : null,
      ])]));
    }
    return node(`Step${i + 1}`, { Step_ID: i + 1, Step_Type: STEP_TYPES[s.type].code }, kids);
  };

  const startAt = protocol.startId != null ? protocol.steps.findIndex((x) => x.id === protocol.startId) : -1;
  const value = (name, v) => node(name, { Value: v });
  const config = node('config', {
    type: 'Step File', version: '17', client_version: 'BTS Client 8.0.0.478(2024.06.24)(R3)',
    date: date.toISOString().replace(/\D/g, '').slice(0, 14), Guid: guid,
  }, [
    node('Head_Info', {}, [
      value('Operate', 66), value('Scale', 1),
      node('Start_Step', { Value: startAt >= 0 ? startAt + 1 : 1, Hide_Ctrl_Step: 0 }),
      value('Creator', protocol.creator || 'CycleGen'), value('Remark', protocol.remark || protocol.name || ''),
      value('RateType', 103), // currents given in mA, not as C-rates
      value('MultCap', num('Cap', cap)),
    ]),
    node('Whole_Prt', {}, [oneLimit ? protectXml(limitsOf(whole)) : null, oneRecord ? recordXml(recordOf(whole)) : null]),
    node('Step_Info', { Num: steps.length }, steps.map(stepNode)),
    node('SMBUS', {}, [node('SMBUS_Info', { Num: 0, AdjacentInterval: 0 })]),
  ]);
  return `<?xml version="1.0" encoding="UTF-8"?>\r\n${print(node('root', {}, [config]))}\r\n`;
}
