// Neware BTS7 step file (config version 15) read/write.
//
// Units in the file (with Head_Info/Scale = 1000), as used by the original
// Python writer in reference/:
//   voltage  0.1 mV   (V  x 1e4)
//   current  uA       (A  x 1e6)
//   time     ms       (s  x 1e3)
//   capacity uA*s     (Ah x 3.6e9)
// All values are written as integers.

import { XMLParser } from 'fast-xml-parser';
import { STEP_TYPES, CODE_TO_TYPE, makeStep, splitAtPauses } from '../core/protocol.js';
import { toAscii } from '../core/format.js';

export const UNITS = { volt: 1e4, curr: 1e6, time: 1e3, cap: 3.6e9 };
const raw = (kind, value) => Math.round(value * UNITS[kind]);

const EOL = '\r\n';
const PULSE_ARG = '0'.repeat(1024);
const LIMIT_FIELDS = ['Curr', 'Volt', 'Time', 'Cap', 'Pow', 'RI', 'Stop_Curr', 'Stop_Volt', 'DV'];

const val = (name, v, ind) => (v == null
  ? `${ind}<${name} Is_Select="0" Value="0" />`
  : `${ind}<${name} Is_Select="1" Value="${v}" />`);

// `keep` carries raw values from an imported file that the model does not
// represent (pulse/sim definitions, extra limits and protections), so an
// import -> export round trip does not silently drop them.
const SIM_FIELDS = ['Sim_Mode', 'Sim_TimeUnit', 'Sim_ValueUnit', 'Sim_TimeColume', 'Sim_ValueColume', 'Sim_Mult', 'Sim_StartRow', 'Sim_EndRow', 'Sim_FilePath'];
const PULSE_FIELDS = ['Pulse_Mode', 'Pulse_VolHi', 'Pulse_VolLo', 'Pulse_StepArg'];
const PROTECT_EXTRA = ['Delay_Time', 'Plat_Volt1', 'Plat_Volt2', 'Plat_Volt3', 'Step_Delay_Time', 'Continue_Delay_Time', 'MainAux_Delay_Time'];

function stepXml(id, code, { limit = {}, other = {}, record = {}, protect = {}, keep = {} }) {
  const i = (n) => ' '.repeat(n);
  const kp = keep.protect ?? {};
  const plain = (name, v, ind, fallback) => `${ind}<${name} Value="${xmlAttr(v ?? fallback)}" />`;
  const L = [];
  L.push(`${i(12)}<Step${id} Step_ID="${id}" Step_Type="${code}">`);
  L.push(`${i(16)}<Record>`, `${i(20)}<Main>`);
  L.push(val('Time', record.Time, i(24)), val('Volt', record.Volt, i(24)), val('Curr', record.Curr, i(24)));
  L.push(`${i(20)}</Main>`, `${i(20)}<Aux />`, `${i(16)}</Record>`);
  L.push(`${i(16)}<Limit>`, `${i(20)}<Main>`);
  for (const f of LIMIT_FIELDS) L.push(val(f, limit[f], i(24)));
  L.push(`${i(20)}</Main>`, `${i(20)}<Aux />`, `${i(20)}<Other>`);
  L.push(val('Start_Step', other.Start_Step, i(24)), val('Cycle_Count', other.Cycle_Count, i(24)), val('Param1', keep.other?.Param1, i(24)));
  L.push(`${i(20)}</Other>`, `${i(16)}</Limit>`);
  L.push(`${i(16)}<Protect>`, `${i(20)}<Main>`);
  L.push(`${i(24)}<Volt>`, val('Upper', protect.VoltUpper, i(28)), val('Lower', protect.VoltLower, i(28)), `${i(24)}</Volt>`);
  L.push(`${i(24)}<Curr>`, val('Upper', protect.CurrUpper, i(28)), val('Lower', kp.CurrLower, i(28)), `${i(24)}</Curr>`);
  if (kp.CapUpper != null) L.push(`${i(24)}<Cap>`, val('Upper', kp.CapUpper, i(28)), `${i(24)}</Cap>`);
  L.push(val('Delay_Time', kp.Delay_Time, i(24)));
  L.push(`${i(24)}<Bgfs>`, val('Time', kp.BgfsTime, i(28)), val('Volt', kp.BgfsVolt, i(28)), `${i(24)}</Bgfs>`);
  for (const f of PROTECT_EXTRA.slice(1)) L.push(val(f, kp[f], i(24)));
  L.push(`${i(20)}</Main>`, `${i(20)}<Aux />`, `${i(16)}</Protect>`);
  L.push(`${i(16)}<Sim>`);
  for (const f of SIM_FIELDS) L.push(plain(f, keep.sim?.[f], i(20), f === 'Sim_FilePath' ? '' : '0'));
  L.push(`${i(16)}</Sim>`, `${i(16)}<Pulse>`);
  for (const f of PULSE_FIELDS) L.push(plain(f, keep.pulse?.[f], i(20), f === 'Pulse_StepArg' ? PULSE_ARG : '0'));
  L.push(`${i(16)}</Pulse>`);
  L.push(`${i(12)}</Step${id}>`);
  return L.join(EOL);
}

// The file is declared GB2312 but saved as UTF-8: write ASCII only (see toAscii);
// what toAscii can't spell becomes an XML character reference.
const xmlAttr = (s) => toAscii(s)
  .replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
  .replace(/[^\x00-\x7e]/gu, (c) => `&#${c.codePointAt(0)};`);

// protocol (C-rates) + cell capacity -> XML string
export function writeNeware(protocol, cell) {
  const cap = cell.capacityAh;
  const A = (c) => (c > 0 ? raw('curr', c * cap) : null);
  const V = (v) => (Number.isFinite(v) ? raw('volt', v) : null);
  const S = (t) => (t > 0 ? raw('time', t) : null);
  const Q = (f) => (f > 0 ? raw('cap', f * cap) : null);

  // An off-tester pause (degassing) becomes an End step: the test stops there and
  // the same file is started again from the next step. Indices stay 1:1, so loop
  // targets are unaffected.
  const steps = protocol.steps.map((x) => (x.type === 'Pause' ? { type: 'End' } : x));
  if (!steps.length || steps[steps.length - 1].type !== 'End') steps.push({ type: 'End' });

  const blocks = steps.map((s, idx) => {
    const id = idx + 1;
    const def = STEP_TYPES[s.type];
    const code = s.type === 'Unknown' ? s.code : def.code;
    const sf = s.safety ?? protocol.safety ?? {};
    const protect = s.type === 'End' ? {} : {
      VoltUpper: V(sf.vUpper),
      VoltLower: V(sf.vLower),
      CurrUpper: A(sf.cUpper),
    };
    const rec = s.record ?? protocol.record ?? {};
    const record = s.type === 'End' ? {} : { Time: S(rec.time), Volt: rec.volt > 0 ? raw('volt', rec.volt) : null, Curr: A(rec.curr) };
    const limit = { ...(s.keep?.limit ?? {}) };
    const other = {};
    switch (s.type) {
      case 'Rest':
        limit.Time = S(s.time);
        break;
      case 'CC_Chg': case 'CC_DChg':
        Object.assign(limit, { Curr: A(s.rate), Stop_Volt: V(s.volt), Time: S(s.time), Cap: Q(s.cap) });
        break;
      case 'CV_Chg': case 'CV_DChg':
      case 'CCCV_Chg': case 'CCCV_DChg':
        Object.assign(limit, { Curr: A(s.rate), Volt: V(s.volt), Stop_Curr: A(s.stopRate), Time: S(s.time), Cap: Q(s.cap) });
        break;
      case 'Cycle': {
        const target = protocol.steps.findIndex((x) => x.id === s.target);
        other.Start_Step = target >= 0 ? target + 1 : null;
        other.Cycle_Count = Number.isFinite(s.count) ? Math.round(s.count) : null;
        break;
      }
      case 'Unknown':
        Object.assign(limit, s.rawLimit ?? {});
        break;
      default:
        break;
    }
    return stepXml(id, code, { limit, other, record, protect, keep: s.keep ?? {} });
  });

  const remark = protocol.remark || protocol.name || '';
  const head = [
    '<?xml version="1.0" encoding="GB2312" ?>',
    '<root>',
    '    <config version="15" type="Step File">',
    '        <Head_Info>',
    '            <Operate Value="65" />',
    '            <Scale Value="1000" />',
    '            <Start_Step Value="1" />',
    `            <Creator Value="${xmlAttr(protocol.creator ?? '')}" />`,
    '            <PN Value="" />',
    `            <Remark Value="${xmlAttr(remark)}" />`,
    '            <SCQ Is_Select="0" Value="0" />',
    '        </Head_Info>',
    `        <Step_Info Num="${steps.length}">`,
  ];
  const tail = ['        </Step_Info>', '    </config>', '</root>', ''];
  return [...head, ...blocks, ...tail].join(EOL);
}

// One file per part of the protocol (split at off-tester pauses such as
// degassing). Returns [{ name, xml }]; a protocol without pauses is one file.
export function exportFiles(protocol, cell) {
  const base = toAscii(protocol.name || 'protocol').replace(/[^\w.-]+/g, '_');
  const parts = splitAtPauses(protocol);
  // Split mode always splits: a pause first or last leaves one part, and that part
  // must not fall back to one-file mode (which would write the pause as an End step).
  if (protocol.exportMode !== 'split' || !parts.length) {
    // One file: each pause is an End step; say in the remark where to restart.
    const stops = protocol.steps.map((x, i) => (x.type === 'Pause' ? i : -1)).filter((i) => i >= 0 && i < protocol.steps.length - 1);
    const note = stops.map((i) => `stops at step ${i + 1}${protocol.steps[i].label ? ` (${protocol.steps[i].label})` : ''}, restart from step ${i + 2}`).join('; ');
    const remark = [protocol.remark || protocol.name || '', note].filter(Boolean).join(' - ');
    return [{ name: `${base}.xml`, xml: writeNeware({ ...protocol, remark }, cell) }];
  }
  if (parts.length === 1) {
    const what = protocol.steps.find((x) => x.type === 'Pause')?.label;
    const remark = `${protocol.remark || protocol.name || ''}${what ? ` (${what} done off the tester)` : ''}`.trim();
    return [{ name: `${base}.xml`, xml: writeNeware({ ...parts[0].protocol, remark }, cell) }];
  }
  return parts.map((part, k) => {
    const before = k > 0 ? parts[k - 1].pause?.label : null;
    const after = part.pause?.label;
    const note = [`part ${k + 1}/${parts.length}`, before ? `after ${before}` : '', after ? `until ${after}` : ''].filter(Boolean).join(', ');
    const remark = `${protocol.remark || protocol.name || ''} (${note})`.trim();
    return { name: `${base}_part${k + 1}.xml`, xml: writeNeware({ ...part.protocol, remark }, cell) };
  });
}

// ---------- reading ----------

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  parseAttributeValue: false,
  parseTagValue: false,
  htmlEntities: true, // decode &#nnnn; character references in Remark/Creator
});

const selected = (node) => {
  if (!node || typeof node !== 'object') return null;
  if (String(node['@_Is_Select']) !== '1') return null;
  const n = Number(node['@_Value']);
  return Number.isFinite(n) ? n : null;
};

// XML string -> file description in SI units (A, V, s, Ah), independent of cell capacity.
export function readNeware(xmlText) {
  const warnings = [];
  let doc;
  try {
    doc = parser.parse(xmlText);
  } catch (e) {
    // the parser's own message is about its internals; keep only where it failed
    const at = /position (\d+)/.exec(e.message)?.[1];
    throw new Error(`Not a valid XML file${at ? ` (error at character ${at})` : ''}.`);
  }
  const config = doc?.root?.config;
  if (!config?.Step_Info) throw new Error('Not a Neware step file (no root/config/Step_Info).');

  const head = config.Head_Info ?? {};
  const hv = (k) => head[k]?.['@_Value'];
  const meta = {
    version: config['@_version'],
    fileType: config['@_type'],
    creator: hv('Creator') ?? '',
    remark: hv('Remark') ?? '',
    pn: hv('PN') ?? '',
    scale: Number(hv('Scale')),
    startStep: Number(hv('Start_Step') ?? 1),
    declaredSteps: Number(config.Step_Info['@_Num']),
  };
  if (String(meta.version) !== '15') warnings.push(`File is config version ${meta.version}; this reader was written for version 15.`);
  if (meta.scale !== 1000) warnings.push(`Head_Info Scale is ${meta.scale}, not 1000 — unit conversion may be off.`);
  if (meta.startStep !== 1) warnings.push(`Execution starts at step ${meta.startStep}, not 1; the simulation starts at step 1.`);

  const keys = Object.keys(config.Step_Info).filter((k) => /^Step\d+$/.test(k));
  const nodes = keys.map((k) => config.Step_Info[k]).sort((a, b) => Number(a['@_Step_ID']) - Number(b['@_Step_ID']));
  if (meta.declaredSteps !== nodes.length) warnings.push(`Step_Info declares ${meta.declaredSteps} steps but the file contains ${nodes.length}.`);

  const steps = nodes.map((n, idx) => {
    const id = Number(n['@_Step_ID']);
    if (id !== idx + 1) warnings.push(`Step IDs are not consecutive (found ${id} at position ${idx + 1}).`);
    const code = Number(n['@_Step_Type']);
    const type = CODE_TO_TYPE[code] ?? 'Unknown';
    const lm = n.Limit?.Main ?? {};
    const lo = n.Limit?.Other ?? {};
    const rawLimit = {};
    for (const f of LIMIT_FIELDS) {
      const v = selected(lm[f]);
      if (v != null) rawLimit[f] = v;
    }
    const rawOther = {};
    for (const f of ['Start_Step', 'Cycle_Count', 'Param1']) {
      const v = selected(lo[f]);
      if (v != null) rawOther[f] = v;
    }
    const pm = n.Protect?.Main ?? {};
    const protect = {
      vUpper: selected(pm.Volt?.Upper),
      vLower: selected(pm.Volt?.Lower),
      aUpper: selected(pm.Curr?.Upper),
      aLower: selected(pm.Curr?.Lower),
    };
    const rm = n.Record?.Main ?? {};
    const record = { time: selected(rm.Time), volt: selected(rm.Volt), curr: selected(rm.Curr) };

    const keep = {};
    const pick = (obj) => Object.fromEntries(Object.entries(obj).filter(([, v]) => v != null));
    const kLimit = pick({ Pow: rawLimit.Pow, RI: rawLimit.RI, DV: rawLimit.DV });
    if (Object.keys(kLimit).length) keep.limit = kLimit;
    if (rawOther.Param1 != null) keep.other = { Param1: rawOther.Param1 };
    const kProt = pick({
      CurrLower: protect.aLower,
      CapUpper: selected(pm.Cap?.Upper),
      BgfsTime: selected(pm.Bgfs?.Time),
      BgfsVolt: selected(pm.Bgfs?.Volt),
      ...Object.fromEntries(PROTECT_EXTRA.map((f) => [f, selected(pm[f])])),
    });
    if (Object.keys(kProt).length) keep.protect = kProt;
    const attrs = (node, fields, isDefault) => {
      const out = {};
      for (const f of fields) {
        const v = node?.[f]?.['@_Value'];
        if (v != null && !isDefault(f, String(v))) out[f] = String(v);
      }
      return Object.keys(out).length ? out : null;
    };
    const sim = attrs(n.Sim, SIM_FIELDS, (f, v) => v === (f === 'Sim_FilePath' ? '' : '0'));
    const pulse = attrs(n.Pulse, PULSE_FIELDS, (f, v) => (f === 'Pulse_StepArg' ? /^0*$/.test(v) : v === '0'));
    if (sim) keep.sim = sim;
    if (pulse) keep.pulse = pulse;

    const si = {
      curr: rawLimit.Curr != null ? rawLimit.Curr / UNITS.curr : null,
      volt: rawLimit.Volt != null ? rawLimit.Volt / UNITS.volt : null,
      stopVolt: rawLimit.Stop_Volt != null ? rawLimit.Stop_Volt / UNITS.volt : null,
      stopCurr: rawLimit.Stop_Curr != null ? rawLimit.Stop_Curr / UNITS.curr : null,
      time: rawLimit.Time != null ? rawLimit.Time / UNITS.time : null,
      capAh: rawLimit.Cap != null ? rawLimit.Cap / UNITS.cap : null,
      startStep: rawOther.Start_Step ?? null,
      count: rawOther.Cycle_Count ?? null,
    };
    const unmodelled = ['Pow', 'RI', 'DV'].filter((f) => rawLimit[f] != null);
    return {
      index: idx,
      code,
      type,
      rawLimit,
      rawOther,
      si,
      unmodelled,
      keep,
      protect: {
        vUpper: protect.vUpper != null ? protect.vUpper / UNITS.volt : null,
        vLower: protect.vLower != null ? protect.vLower / UNITS.volt : null,
        aUpper: protect.aUpper != null ? protect.aUpper / UNITS.curr : null,
        aLower: protect.aLower != null ? protect.aLower / UNITS.curr : null,
      },
      record: {
        time: record.time != null ? record.time / UNITS.time : null,
        volt: record.volt != null ? record.volt / UNITS.volt : null,
        curr: record.curr != null ? record.curr / UNITS.curr : null,
      },
    };
  });

  if (!steps.length || steps[steps.length - 1].type !== 'End') warnings.push('File does not end with an End step.');
  return { meta, steps, warnings };
}

const sameSafety = (a, b) => a.vUpper === b.vUpper && a.vLower === b.vLower && a.aUpper === b.aUpper;
const sameRecord = (a = {}, b = {}) => a.time === b.time && a.volt === b.volt && a.curr === b.curr;
// The most common value among the steps (first wins a tie).
const mostCommon = (list, same) => {
  let best = list[0];
  let bestN = 0;
  for (const x of list) {
    const n = list.filter((y) => same(x, y)).length;
    if (n > bestN) { bestN = n; best = x; }
  }
  return best;
};

// File (SI) + capacity -> protocol in C-rates. Trailing End is dropped (the writer re-adds it).
export function fileToProtocol(file, capacityAh, name = '') {
  const fsteps = file.steps.slice();
  if (fsteps.length && fsteps[fsteps.length - 1].type === 'End') fsteps.pop();
  // Round away float noise from the A -> C conversion (0.09999999 -> 0.1).
  const tidy = (x) => +x.toPrecision(9);
  const C = (a) => (a != null ? tidy(a / capacityAh) : undefined);
  const capFrac = (ah) => (ah != null ? tidy(ah / capacityAh) : undefined);
  const ids = fsteps.map(() => null);
  const steps = fsteps.map((f, i) => {
    // A mid-file End (the trailing one is already dropped) is where the test
    // stops and is restarted from the next step, e.g. for degassing.
    if (f.type === 'End') {
      const s = makeStep('Pause', { label: 'Stop (End step)' });
      ids[i] = s.id;
      return s;
    }
    const s = makeStep(f.type);
    ids[i] = s.id;
    const si = f.si;
    switch (f.type) {
      case 'Rest':
        s.time = si.time ?? undefined;
        break;
      case 'CC_Chg': case 'CC_DChg':
        Object.assign(s, { rate: C(si.curr), volt: si.stopVolt ?? si.volt ?? undefined, time: si.time ?? undefined, cap: capFrac(si.capAh) });
        break;
      case 'CV_Chg': case 'CV_DChg': case 'CCCV_Chg': case 'CCCV_DChg':
        Object.assign(s, { rate: C(si.curr), volt: si.volt ?? undefined, stopRate: C(si.stopCurr), time: si.time ?? undefined, cap: capFrac(si.capAh) });
        break;
      case 'Cycle':
        s.count = si.count ?? undefined;
        s.targetIndex = si.startStep != null ? si.startStep - 1 : null;
        break;
      case 'Unknown':
        s.code = f.code;
        s.rawLimit = f.rawLimit;
        break;
      default:
        break;
    }
    if (f.keep && Object.keys(f.keep).length) s.keep = f.keep;
    for (const k of Object.keys(s)) if (s[k] === undefined) delete s[k];
    return s;
  });
  steps.forEach((s) => {
    if (s.type === 'Cycle') {
      s.target = s.targetIndex != null && s.targetIndex >= 0 && s.targetIndex < steps.length ? ids[s.targetIndex] : null;
      delete s.targetIndex;
    }
  });

  // Safety: one global window if every working step agrees, otherwise per step.
  // Loop steps don't run current, so their (often empty) Protect is ignored.
  // The global window is the first working step's, so steps added later are protected.
  const live = fsteps.filter((f) => f.type !== 'End' && f.type !== 'Cycle');
  // The protocol window is the most common one (first wins a tie); steps that
  // differ (e.g. lower protection off while precharging from 0 V) keep their own.
  let first = live[0]?.protect ?? {};
  let best = 0;
  for (const f of live) {
    const n = live.filter((x) => sameSafety(x.protect, f.protect)).length;
    if (n > best) { best = n; first = f.protect; }
  }
  const toSafety = (p) => ({
    vUpper: p.vUpper ?? null,
    vLower: p.vLower ?? null,
    cUpper: p.aUpper != null ? p.aUpper / capacityAh : null,
  });
  const safety = toSafety(first);
  fsteps.forEach((f, i) => {
    // loop steps too: they run no current, but their Protect should survive a round trip
    if (f.type !== 'End' && !sameSafety(f.protect, first)) steps[i].safety = toSafety(f.protect);
  });

  // Record conditions the same way: e.g. pulse steps that record every 0.1 s keep it.
  const rec = live.length ? mostCommon(live.map((f) => f.record ?? {}), sameRecord) : {};
  const toRecord = (r) => ({ time: r.time ?? null, volt: r.volt ?? null, curr: r.curr != null ? r.curr / capacityAh : null });
  fsteps.forEach((f, i) => {
    if (f.type !== 'End' && !sameRecord(f.record ?? {}, rec)) steps[i].record = toRecord(f.record ?? {});
  });
  return {
    name: name || file.meta.remark || 'Imported protocol',
    remark: file.meta.remark ?? '',
    creator: file.meta.creator ?? '',
    steps,
    safety,
    record: toRecord(rec),
  };
}
